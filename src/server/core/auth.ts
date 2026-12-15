import type { D1DatabaseLike, ServerRuntimeEnv } from '../../shared/d1.ts';
import type { AuthUserContext, Locale, RoleCode } from '../../shared/types.ts';
import {
  constantTimeEqualHex,
  hmacSha256Hex,
  randomId,
} from './crypto.ts';
import {
  CSRF_COOKIE_NAME,
  errorResponse,
  getClientIp,
  parseCookies,
  SESSION_COOKIE_NAME,
} from './http.ts';
import { dispatchUserWebPush } from './webpush.ts';

export const MIN_SIGNING_SECRET_LENGTH = 32;

export class AuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigurationError';
  }
}

// Dev/test-only ephemeral fallback secrets (strictly forbidden in production and preview).
let devEphemeralSessionSecret: string | null = null;
let devEphemeralCsrfSecret: string | null = null;

export function isProductionOrPreview(env: ServerRuntimeEnv): boolean {
  const appEnv = env.APP_ENV?.trim().toLowerCase() ?? '';
  return appEnv === 'production' || appEnv === 'preview';
}

function generateRandomDevSecret(): string {
  const buf = new Uint8Array(32);
  globalThis.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getSessionSecret(env: ServerRuntimeEnv): string {
  const configured = env.SESSION_SECRET?.trim() ?? '';
  const csrfConfigured = env.CSRF_SECRET?.trim() ?? '';

  if (isProductionOrPreview(env)) {
    if (!configured || configured.length < MIN_SIGNING_SECRET_LENGTH) {
      throw new AuthConfigurationError(
        `SESSION_SECRET must be configured with at least ${MIN_SIGNING_SECRET_LENGTH} characters in ${env.APP_ENV?.trim()} environment.`,
      );
    }
    if (csrfConfigured && configured === csrfConfigured) {
      throw new AuthConfigurationError(
        'SESSION_SECRET and CSRF_SECRET must be independent and distinct in production/preview.',
      );
    }
    return configured;
  }

  if (configured) {
    return configured;
  }

  if (!devEphemeralSessionSecret) {
    devEphemeralSessionSecret = generateRandomDevSecret();
  }
  return devEphemeralSessionSecret;
}

export function getCsrfSecret(env: ServerRuntimeEnv): string {
  const configured = env.CSRF_SECRET?.trim() ?? '';
  const sessionConfigured = env.SESSION_SECRET?.trim() ?? '';

  if (isProductionOrPreview(env)) {
    if (!configured || configured.length < MIN_SIGNING_SECRET_LENGTH) {
      throw new AuthConfigurationError(
        `CSRF_SECRET must be configured with at least ${MIN_SIGNING_SECRET_LENGTH} characters in ${env.APP_ENV?.trim()} environment.`,
      );
    }
    if (sessionConfigured && configured === sessionConfigured) {
      throw new AuthConfigurationError(
        'SESSION_SECRET and CSRF_SECRET must be independent and distinct in production/preview.',
      );
    }
    return configured;
  }

  if (configured) {
    return configured;
  }

  if (!devEphemeralCsrfSecret) {
    devEphemeralCsrfSecret = generateRandomDevSecret();
  }
  return devEphemeralCsrfSecret;
}

export function assertProductionAuthSecrets(env: ServerRuntimeEnv): void {
  if (!isProductionOrPreview(env)) {
    return;
  }
  const sessionSecret = getSessionSecret(env);
  const csrfSecret = getCsrfSecret(env);
  if (sessionSecret === csrfSecret) {
    throw new AuthConfigurationError(
      'SESSION_SECRET and CSRF_SECRET must be independent and distinct in production/preview.',
    );
  }
}

export async function hashSessionToken(
  rawToken: string,
  env: ServerRuntimeEnv,
): Promise<string> {
  return hmacSha256Hex(getSessionSecret(env), rawToken);
}

export async function generateCsrfToken(
  sessionId: string,
  env: ServerRuntimeEnv,
): Promise<string> {
  return hmacSha256Hex(getCsrfSecret(env), sessionId);
}

export interface SessionVerificationResult {
  ok: true;
  sessionId: string;
  user: AuthUserContext;
}

export interface SessionFailureResult {
  ok: false;
  response: Response;
}

export async function authenticateRequest(
  request: Request,
  env: ServerRuntimeEnv,
): Promise<SessionVerificationResult | SessionFailureResult> {
  assertProductionAuthSecrets(env);

  const cookies = parseCookies(request);
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const rawToken = cookies[SESSION_COOKIE_NAME] || bearerToken;

  if (!rawToken) {
    return {
      ok: false,
      response: errorResponse(
        'UNAUTHENTICATED',
        'يرجى تسجيل الدخول للمتابعة.',
        'Authentication required.',
        401,
      ),
    };
  }

  const tokenHash = await hashSessionToken(rawToken, env);
  const row = await env.DB.prepare(
    `SELECT
       s.id AS session_id,
       s.user_id,
       s.active_tenant_id,
       s.active_role,
       s.expires_at,
       s.revoked_at,
       u.email,
       u.full_name,
       u.phone,
       u.locale,
       u.is_active AS user_active,
       ur.is_active AS role_active,
       c.slug AS clinic_slug,
       c.name AS clinic_name,
       c.is_active AS clinic_active,
       t.status AS tenant_status
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN user_roles ur ON ur.user_id = s.user_id
       AND ur.role_code = s.active_role
       AND (
         (s.active_tenant_id IS NULL AND ur.tenant_id IS NULL)
         OR ur.tenant_id = s.active_tenant_id
       )
     LEFT JOIN tenants t ON t.id = s.active_tenant_id
     LEFT JOIN clinics c ON c.tenant_id = s.active_tenant_id
     WHERE s.token_hash = ?
     LIMIT 1`,
  )
    .bind(tokenHash)
    .first<{
      session_id: string;
      user_id: string;
      active_tenant_id: string | null;
      active_role: RoleCode;
      expires_at: string;
      revoked_at: string | null;
      email: string;
      full_name: string;
      phone: string | null;
      locale: Locale;
      user_active: number;
      role_active: number;
      clinic_slug: string | null;
      clinic_name: string | null;
      clinic_active: number | null;
      tenant_status: string | null;
    }>();

  if (!row || row.revoked_at !== null) {
    return {
      ok: false,
      response: errorResponse(
        'SESSION_INVALID',
        'الجلسة غير صالحة أو منتهية.',
        'Session is invalid or revoked.',
        401,
      ),
    };
  }

  if (Date.parse(row.expires_at) <= Date.now()) {
    return {
      ok: false,
      response: errorResponse(
        'SESSION_EXPIRED',
        'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجددًا.',
        'Session expired, please sign in again.',
        401,
      ),
    };
  }

  if (row.user_active !== 1 || row.role_active !== 1) {
    return {
      ok: false,
      response: errorResponse(
        'ACCOUNT_DISABLED',
        'هذا الحساب معطل حاليًا.',
        'This account is currently disabled.',
        403,
      ),
    };
  }

  let doctorId: string | null = null;
  let doctorCode: string | null = null;
  let patientId: string | null = null;
  let patientApprovalStatus: 'pending_approval' | 'approved' | 'rejected' | null = null;
  let subscriptionStatus: string | null = null;
  let subscriptionEndsAt: string | null = null;

  if (row.active_tenant_id) {
    const sub = await env.DB.prepare(
      `SELECT status, ends_at
       FROM subscriptions
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
      .bind(row.active_tenant_id)
      .first<{ status: string; ends_at: string }>();

    if (sub) {
      subscriptionStatus = sub.status;
      subscriptionEndsAt = sub.ends_at;
    }

    if (row.active_role === 'doctor') {
      const doc = await env.DB.prepare(
        'SELECT id, doctor_code, is_active FROM doctors WHERE tenant_id = ? AND user_id = ? LIMIT 1',
      )
        .bind(row.active_tenant_id, row.user_id)
        .first<{ id: string; doctor_code: string; is_active: number }>();
      if (!doc || doc.is_active !== 1) {
        return {
          ok: false,
          response: errorResponse(
            'DOCTOR_DISABLED',
            'حساب الطبيب معطل في هذه العيادة.',
            'Doctor profile is disabled for this clinic.',
            403,
          ),
        };
      }
      doctorId = doc.id;
      doctorCode = doc.doctor_code;
    } else if (row.active_role === 'patient') {
      const pat = await env.DB.prepare(
        'SELECT id, approval_status, is_active FROM patients WHERE tenant_id = ? AND user_id = ? LIMIT 1',
      )
        .bind(row.active_tenant_id, row.user_id)
        .first<{
          id: string;
          approval_status: 'pending_approval' | 'approved' | 'rejected';
          is_active: number;
        }>();
      if (!pat || pat.is_active !== 1) {
        return {
          ok: false,
          response: errorResponse(
            'PATIENT_DISABLED',
            'حساب المريض معطل.',
            'Patient account is disabled.',
            403,
          ),
        };
      }
      patientId = pat.id;
      patientApprovalStatus = pat.approval_status;
    }
  }

  return {
    ok: true,
    sessionId: row.session_id,
    user: {
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name,
      phone: row.phone,
      locale: row.locale,
      role: row.active_role,
      tenantId: row.active_tenant_id,
      clinicSlug: row.clinic_slug,
      clinicName: row.clinic_name,
      doctorId,
      doctorCode,
      patientId,
      patientApprovalStatus,
      subscriptionStatus,
      subscriptionEndsAt,
    },
  };
}

export async function verifyCsrfForMutation(
  request: Request,
  env: ServerRuntimeEnv,
  sessionId: string,
): Promise<Response | null> {
  assertProductionAuthSecrets(env);

  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return null;
  }

  // Origin check when browser sends Origin header
  const origin = request.headers.get('origin');
  if (origin) {
    const expectedHost =
      request.headers.get('x-forwarded-host') ||
      request.headers.get('host') ||
      (env.APP_URL ? new URL(env.APP_URL).host : '');
    try {
      const originHost = new URL(origin).host;
      if (expectedHost && originHost !== expectedHost) {
        return errorResponse(
          'CSRF_ORIGIN_MISMATCH',
          'مصدر الطلب غير مصرح به.',
          'Cross-origin request rejected.',
          403,
        );
      }
    } catch {
      return errorResponse(
        'CSRF_INVALID_ORIGIN',
        'مصدر الطلب غير صالح.',
        'Invalid request origin.',
        403,
      );
    }
  }

  const cookies = parseCookies(request);
  const csrfCookie = cookies[CSRF_COOKIE_NAME];
  const csrfHeader = request.headers.get('x-csrf-token');
  const requestedWith = request.headers.get('x-requested-with');
  const authHeader = request.headers.get('authorization');

  // Allow Bearer-authenticated API callers or verified CSRF double-submit
  if (authHeader?.startsWith('Bearer ')) {
    return null;
  }

  if (csrfCookie && csrfHeader) {
    const expected = await generateCsrfToken(sessionId, env);
    if (constantTimeEqualHex(csrfCookie, expected) && constantTimeEqualHex(csrfHeader, expected)) {
      return null;
    }
    return errorResponse(
      'CSRF_TOKEN_INVALID',
      'رمز الحماية CSRF غير صالح.',
      'Invalid CSRF token.',
      403,
    );
  }

  if (requestedWith === 'XMLHttpRequest') {
    return null;
  }

  return errorResponse(
    'CSRF_REQUIRED',
    'يلزم وجود رمز الحماية CSRF لإتمام هذه العملية.',
    'CSRF validation required for state-changing requests.',
    403,
  );
}

export async function verifyClinicSubscriptionPolicy(
  db: D1DatabaseLike,
  tenantId: string,
  isMutation: boolean,
): Promise<Response | null> {
  const clinic = await db
    .prepare(
      `SELECT c.is_active AS clinic_active, t.status AS tenant_status
       FROM clinics c
       JOIN tenants t ON t.id = c.tenant_id
       WHERE c.tenant_id = ?
       LIMIT 1`,
    )
    .bind(tenantId)
    .first<{ clinic_active: number; tenant_status: string }>();

  if (!clinic) {
    return errorResponse(
      'CLINIC_NOT_FOUND',
      'العيادة غير موجودة.',
      'Clinic not found.',
      404,
    );
  }

  if (clinic.clinic_active !== 1 || clinic.tenant_status === 'suspended') {
    return errorResponse(
      'CLINIC_SUSPENDED',
      'العيادة موقوفة حاليًا. تواصل مع مالك المنصة للتفعيل.',
      'This clinic is currently suspended. Contact the platform owner to reactivate.',
      403,
    );
  }

  const latestSub = await db
    .prepare(
      `SELECT id, status, ends_at, auto_suspend_on_expiry
       FROM subscriptions
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(tenantId)
    .first<{
      id: string;
      status: string;
      ends_at: string;
      auto_suspend_on_expiry: number;
    }>();

  if (!latestSub) {
    return errorResponse(
      'SUBSCRIPTION_MISSING',
      'لا يوجد اشتراك فعال لهذه العيادة.',
      'No active subscription found for this clinic.',
      403,
    );
  }

  const nowIso = new Date().toISOString();
  const isPastEnd = Date.parse(latestSub.ends_at) < Date.now();

  if (isPastEnd && (latestSub.status === 'active' || latestSub.status === 'trialing')) {
    if (latestSub.auto_suspend_on_expiry === 1) {
      await db
        .prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?")
        .bind(nowIso, latestSub.id)
        .run();
      await db
        .prepare("UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?")
        .bind(nowIso, tenantId)
        .run();
      return errorResponse(
        'SUBSCRIPTION_EXPIRED',
        'انتهى اشتراك العيادة وتم تقييد الوصول مع الحفاظ على كافة البيانات.',
        'Clinic subscription expired; access restricted while preserving all clinic data.',
        403,
      );
    }
  }

  if (latestSub.status === 'expired' || latestSub.status === 'suspended' || latestSub.status === 'cancelled') {
    if (isMutation || latestSub.auto_suspend_on_expiry === 1) {
      return errorResponse(
        'SUBSCRIPTION_INACTIVE',
        'اشتراك العيادة غير نشط حاليًا.',
        'Clinic subscription is not active.',
        403,
      );
    }
  }

  return null;
}

export async function checkRateLimit(
  db: D1DatabaseLike,
  identifier: string,
  ipAddress: string,
  maxFailures = 8,
  windowMinutes = 15,
): Promise<boolean> {
  const cutoffIso = new Date(Date.now() - windowMinutes * 60_000).toISOString();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM login_attempts
       WHERE (identifier = ? OR ip_address = ?)
         AND success = 0
         AND attempted_at >= ?`,
    )
    .bind(identifier.toLowerCase(), ipAddress, cutoffIso)
    .first<{ cnt: number }>();

  return (row?.cnt ?? 0) < maxFailures;
}

export async function recordLoginAttempt(
  db: D1DatabaseLike,
  identifier: string,
  ipAddress: string,
  success: boolean,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO login_attempts (id, identifier, ip_address, attempted_at, success)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(randomId(), identifier.toLowerCase(), ipAddress, new Date().toISOString(), success ? 1 : 0)
    .run();
}

export async function writeAuditLog(
  db: D1DatabaseLike,
  params: {
    tenantId: string | null;
    actorUserId: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
    request?: Request;
  },
): Promise<void> {
  const ip = params.request ? getClientIp(params.request) : 'system';
  await db
    .prepare(
      `INSERT INTO audit_logs (
         id, tenant_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata_json, ip_address, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      randomId(),
      params.tenantId,
      params.actorUserId,
      params.actorRole,
      params.action,
      params.entityType,
      params.entityId ?? null,
      JSON.stringify(params.metadata ?? {}),
      ip,
      new Date().toISOString(),
    )
    .run();
}

export async function createNotification(
  db: D1DatabaseLike,
  env: ServerRuntimeEnv,
  params: {
    tenantId: string | null;
    userId: string;
    type: string;
    titleAr: string;
    titleEn: string;
    bodyAr: string;
    bodyEn: string;
    pushSafeTitleAr?: string;
    pushSafeTitleEn?: string;
    pushSafeBodyAr?: string;
    pushSafeBodyEn?: string;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
  },
): Promise<string> {
  const id = randomId();
  const now = new Date().toISOString();
  // Lock-screen safe defaults: never include sensitive medical/financial data
  const pushSafeTitleAr = params.pushSafeTitleAr || 'تنبيه جديد من DENTVERSE';
  const pushSafeTitleEn = params.pushSafeTitleEn || 'New update from DENTVERSE';
  const pushSafeBodyAr =
    params.pushSafeBodyAr || 'لديك تحديث جديد في حسابك. افتح التطبيق للاطلاع على التفاصيل.';
  const pushSafeBodyEn =
    params.pushSafeBodyEn || 'You have a new account update. Open the app to view details.';

  await db
    .prepare(
      `INSERT INTO notifications (
         id, tenant_id, user_id, type,
         title_ar, title_en, body_ar, body_en,
         push_safe_title_ar, push_safe_title_en, push_safe_body_ar, push_safe_body_en,
         related_entity_type, related_entity_id, is_read, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      id,
      params.tenantId,
      params.userId,
      params.type,
      params.titleAr,
      params.titleEn,
      params.bodyAr,
      params.bodyEn,
      pushSafeTitleAr,
      pushSafeTitleEn,
      pushSafeBodyAr,
      pushSafeBodyEn,
      params.relatedEntityType ?? null,
      params.relatedEntityId ?? null,
      now,
    )
    .run();

  const pushRes = await dispatchUserWebPush(db, env, params.userId, id);
  if (pushRes.sent > 0) {
    await db
      .prepare('UPDATE notifications SET sent_push_at = ? WHERE id = ?')
      .bind(now, id)
      .run();
  }

  return id;
}
