import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import type { Locale, RoleCode } from '../../shared/types.ts';
import {
  assertProductionAuthSecrets,
  authenticateRequest,
  checkRateLimit,
  generateCsrfToken,
  hashSessionToken,
  recordLoginAttempt,
  verifyCsrfForMutation,
  writeAuditLog,
} from '../core/auth.ts';
import {
  generateOpaqueToken,
  hashPassword,
  randomId,
  verifyPassword,
} from '../core/crypto.ts';
import {
  buildCookieHeader,
  CSRF_COOKIE_NAME,
  errorResponse,
  getClientIp,
  isHttpsRequest,
  isValidEmail,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
  SESSION_COOKIE_NAME,
} from '../core/http.ts';
import { isWebPushConfigured } from '../core/webpush.ts';

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

async function issueSessionForUser(
  request: Request,
  env: ServerRuntimeEnv,
  params: {
    userId: string;
    activeTenantId: string | null;
    activeRole: RoleCode;
  },
): Promise<{
  sessionId: string;
  csrfToken: string;
  setCookies: string[];
}> {
  assertProductionAuthSecrets(env);
  const sessionId = randomId();
  const rawToken = generateOpaqueToken(32);
  const tokenHash = await hashSessionToken(rawToken, env);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO sessions (
       id, user_id, token_hash, active_tenant_id, active_role, ip_address, user_agent, expires_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      sessionId,
      params.userId,
      tokenHash,
      params.activeTenantId,
      params.activeRole,
      getClientIp(request),
      sanitizeString(request.headers.get('user-agent') || '', 250),
      expiresAt,
      now,
    )
    .run();

  const csrfToken = await generateCsrfToken(sessionId, env);
  const https = isHttpsRequest(request, env.APP_ENV);

  return {
    sessionId,
    csrfToken,
    setCookies: [
      buildCookieHeader(SESSION_COOKIE_NAME, rawToken, {
        maxAgeSeconds: SESSION_TTL_SECONDS,
        httpOnly: true,
        https,
      }),
      buildCookieHeader(CSRF_COOKIE_NAME, csrfToken, {
        maxAgeSeconds: SESSION_TTL_SECONDS,
        httpOnly: false,
        https,
      }),
    ],
  };
}

export async function handleAuthRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  const method = request.method.toUpperCase();

  if (path === '/api/auth/bootstrap-status' && method === 'GET') {
    const ownerRow = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt
       FROM user_roles
       WHERE role_code = 'platform_owner' AND is_active = 1`,
    ).first<{ cnt: number }>();

    return jsonResponse({
      hasPlatformOwner: (ownerRow?.cnt ?? 0) > 0,
      requiresSetupToken: Boolean(env.BOOTSTRAP_SETUP_TOKEN?.trim()),
      storageMode: env.STORAGE_MODE || 'unconfigured',
      webPushConfigured: isWebPushConfigured(env),
      vapidPublicKey: isWebPushConfigured(env) ? env.VAPID_PUBLIC_KEY!.trim() : null,
    });
  }

  if (path === '/api/auth/setup-platform-owner' && method === 'POST') {
    const parsed = await parseJsonBody<{
      email?: string;
      password?: string;
      fullName?: string;
      phone?: string;
      setupToken?: string;
      locale?: Locale;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const ip = getClientIp(request);
    const allowed = await checkRateLimit(env.DB, 'bootstrap_owner', ip, 10, 15);
    if (!allowed) {
      return errorResponse(
        'RATE_LIMITED',
        'تم تجاوز عدد المحاولات المسموح بها مؤقتًا.',
        'Too many setup attempts. Please wait and try again.',
        429,
      );
    }

    const requiredToken = env.BOOTSTRAP_SETUP_TOKEN?.trim();
    if (requiredToken) {
      const providedToken = sanitizeString(parsed.body.setupToken, 200);
      if (!providedToken || providedToken !== requiredToken) {
        await recordLoginAttempt(env.DB, 'bootstrap_owner', ip, false);
        return errorResponse(
          'INVALID_SETUP_TOKEN',
          'رمز التأسيس غير صحيح.',
          'Invalid bootstrap setup token.',
          403,
        );
      }
    }

    const existingOwner = await env.DB.prepare(
      `SELECT id FROM user_roles WHERE role_code = 'platform_owner' LIMIT 1`,
    ).first<{ id: string }>();

    if (existingOwner) {
      return errorResponse(
        'PLATFORM_OWNER_EXISTS',
        'تم إعداد حساب مالك المنصة مسبقًا ولا يمكن تكرار التأسيس.',
        'Platform owner is already configured.',
        409,
      );
    }

    const email = sanitizeString(parsed.body.email, 180).toLowerCase();
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const fullName = sanitizeString(parsed.body.fullName, 120);
    const phone = sanitizeString(parsed.body.phone, 40) || null;
    const locale: Locale = parsed.body.locale === 'en' ? 'en' : 'ar';

    if (!isValidEmail(email)) {
      return errorResponse('INVALID_EMAIL', 'البريد الإلكتروني غير صالح.', 'Valid email is required.', 400);
    }
    if (password.length < 10 || password.length > 128) {
      return errorResponse(
        'WEAK_PASSWORD',
        'كلمة مرور مالك المنصة يجب أن تكون 10 أحرف على الأقل.',
        'Platform owner password must be at least 10 characters.',
        400,
      );
    }
    if (fullName.length < 2) {
      return errorResponse('INVALID_NAME', 'الاسم الكامل مطلوب.', 'Full name is required.', 400);
    }

    const { hashHex, saltHex } = await hashPassword(password);
    const userId = randomId();
    const roleId = randomId();
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, last_login_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).bind(userId, email, hashHex, saltHex, fullName, phone, locale, now, now, now),
      env.DB.prepare(
        `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
         SELECT ?, ?, 'platform_owner', NULL, 1, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE role_code = 'platform_owner')`,
      ).bind(roleId, userId, now, now),
    ]);

    const verifyOwner = await env.DB.prepare(
      `SELECT id FROM user_roles WHERE user_id = ? AND role_code = 'platform_owner' LIMIT 1`,
    )
      .bind(userId)
      .first<{ id: string }>();

    if (!verifyOwner) {
      return errorResponse(
        'PLATFORM_OWNER_EXISTS',
        'تم إعداد مالك المنصة بالفعل.',
        'Platform owner already exists.',
        409,
      );
    }

    await recordLoginAttempt(env.DB, 'bootstrap_owner', ip, true);
    await writeAuditLog(env.DB, {
      tenantId: null,
      actorUserId: userId,
      actorRole: 'platform_owner',
      action: 'platform_owner.claimed',
      entityType: 'user',
      entityId: userId,
      request,
    });

    const issued = await issueSessionForUser(request, env, {
      userId,
      activeTenantId: null,
      activeRole: 'platform_owner',
    });

    return jsonResponse(
      {
        csrfToken: issued.csrfToken,
        user: {
          userId,
          email,
          fullName,
          phone,
          locale,
          role: 'platform_owner' as RoleCode,
          tenantId: null,
          clinicSlug: null,
          clinicName: null,
          doctorId: null,
          doctorCode: null,
          patientId: null,
          patientApprovalStatus: null,
          subscriptionStatus: null,
          subscriptionEndsAt: null,
        },
      },
      201,
      { 'Set-Cookie': issued.setCookies },
    );
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const parsed = await parseJsonBody<{
      email?: string;
      password?: string;
      clinicSlug?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const email = sanitizeString(parsed.body.email, 180).toLowerCase();
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const clinicSlug = sanitizeString(parsed.body.clinicSlug, 80).toLowerCase();
    const ip = getClientIp(request);

    if (!isValidEmail(email) || !password) {
      return errorResponse(
        'INVALID_CREDENTIALS',
        'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
        'Invalid email or password.',
        401,
      );
    }

    const allowed = await checkRateLimit(env.DB, email, ip, 10, 15);
    if (!allowed) {
      return errorResponse(
        'RATE_LIMITED',
        'تم تعليق تسجيل الدخول مؤقتًا لكثرة المحاولات الفاشلة.',
        'Too many failed login attempts. Try again later.',
        429,
      );
    }

    const user = await env.DB.prepare(
      `SELECT id, email, password_hash, password_salt, full_name, phone, locale, is_active
       FROM users
       WHERE email = ?
       LIMIT 1`,
    )
      .bind(email)
      .first<{
        id: string;
        email: string;
        password_hash: string;
        password_salt: string;
        full_name: string;
        phone: string | null;
        locale: Locale;
        is_active: number;
      }>();

    if (!user || user.is_active !== 1) {
      await recordLoginAttempt(env.DB, email, ip, false);
      return errorResponse(
        'INVALID_CREDENTIALS',
        'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
        'Invalid email or password.',
        401,
      );
    }

    const validPass = await verifyPassword(password, user.password_hash, user.password_salt);
    if (!validPass) {
      await recordLoginAttempt(env.DB, email, ip, false);
      return errorResponse(
        'INVALID_CREDENTIALS',
        'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
        'Invalid email or password.',
        401,
      );
    }

    const rolesRes = await env.DB.prepare(
      `SELECT ur.role_code, ur.tenant_id, c.slug AS clinic_slug, c.name AS clinic_name
       FROM user_roles ur
       LEFT JOIN clinics c ON c.tenant_id = ur.tenant_id
       WHERE ur.user_id = ? AND ur.is_active = 1
       ORDER BY CASE ur.role_code
         WHEN 'platform_owner' THEN 1
         WHEN 'clinic_admin' THEN 2
         WHEN 'doctor' THEN 3
         WHEN 'receptionist' THEN 4
         ELSE 5
       END ASC`,
    )
      .bind(user.id)
      .all<{
        role_code: RoleCode;
        tenant_id: string | null;
        clinic_slug: string | null;
        clinic_name: string | null;
      }>();

    if (rolesRes.results.length === 0) {
      await recordLoginAttempt(env.DB, email, ip, false);
      return errorResponse(
        'NO_ACTIVE_ROLE',
        'لا توجد صلاحية نشطة لهذا الحساب.',
        'No active role assigned to this account.',
        403,
      );
    }

    const chosenRole = clinicSlug
      ? rolesRes.results.find((r) => r.clinic_slug === clinicSlug)
      : rolesRes.results[0];

    if (!chosenRole) {
      return errorResponse(
        'CLINIC_ROLE_NOT_FOUND',
        'هذا الحساب غير مرتبط بالعيادة المحددة.',
        'Account has no active role for the specified clinic.',
        403,
      );
    }

    await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), user.id)
      .run();

    await recordLoginAttempt(env.DB, email, ip, true);
    await writeAuditLog(env.DB, {
      tenantId: chosenRole.tenant_id,
      actorUserId: user.id,
      actorRole: chosenRole.role_code,
      action: 'auth.login',
      entityType: 'session',
      request,
    });

    const issued = await issueSessionForUser(request, env, {
      userId: user.id,
      activeTenantId: chosenRole.tenant_id,
      activeRole: chosenRole.role_code,
    });

    // Fetch enriched auth context
    let doctorId: string | null = null;
    let doctorCode: string | null = null;
    let patientId: string | null = null;
    let patientApprovalStatus: 'pending_approval' | 'approved' | 'rejected' | null = null;
    let subscriptionStatus: string | null = null;
    let subscriptionEndsAt: string | null = null;

    if (chosenRole.tenant_id) {
      const sub = await env.DB.prepare(
        'SELECT status, ends_at FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1',
      )
        .bind(chosenRole.tenant_id)
        .first<{ status: string; ends_at: string }>();
      subscriptionStatus = sub?.status ?? null;
      subscriptionEndsAt = sub?.ends_at ?? null;

      if (chosenRole.role_code === 'doctor') {
        const doc = await env.DB.prepare(
          'SELECT id, doctor_code FROM doctors WHERE tenant_id = ? AND user_id = ? LIMIT 1',
        )
          .bind(chosenRole.tenant_id, user.id)
          .first<{ id: string; doctor_code: string }>();
        doctorId = doc?.id ?? null;
        doctorCode = doc?.doctor_code ?? null;
      } else if (chosenRole.role_code === 'patient') {
        const pat = await env.DB.prepare(
          'SELECT id, approval_status FROM patients WHERE tenant_id = ? AND user_id = ? LIMIT 1',
        )
          .bind(chosenRole.tenant_id, user.id)
          .first<{ id: string; approval_status: 'pending_approval' | 'approved' | 'rejected' }>();
        patientId = pat?.id ?? null;
        patientApprovalStatus = pat?.approval_status ?? null;
      }
    }

    return jsonResponse(
      {
        csrfToken: issued.csrfToken,
        user: {
          userId: user.id,
          email: user.email,
          fullName: user.full_name,
          phone: user.phone,
          locale: user.locale,
          role: chosenRole.role_code,
          tenantId: chosenRole.tenant_id,
          clinicSlug: chosenRole.clinic_slug,
          clinicName: chosenRole.clinic_name,
          doctorId,
          doctorCode,
          patientId,
          patientApprovalStatus,
          subscriptionStatus,
          subscriptionEndsAt,
        },
      },
      200,
      { 'Set-Cookie': issued.setCookies },
    );
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const auth = await authenticateRequest(request, env);
    if (auth.ok) {
      const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
      if (csrfErr) return csrfErr;
      await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?')
        .bind(new Date().toISOString(), auth.sessionId)
        .run();
      await writeAuditLog(env.DB, {
        tenantId: auth.user.tenantId,
        actorUserId: auth.user.userId,
        actorRole: auth.user.role,
        action: 'auth.logout',
        entityType: 'session',
        entityId: auth.sessionId,
        request,
      });
    }

    const https = isHttpsRequest(request, env.APP_ENV);
    return jsonResponse(
      { loggedOut: true },
      200,
      {
        'Set-Cookie': [
          buildCookieHeader(SESSION_COOKIE_NAME, '', { maxAgeSeconds: 0, httpOnly: true, https }),
          buildCookieHeader(CSRF_COOKIE_NAME, '', { maxAgeSeconds: 0, httpOnly: false, https }),
        ],
      },
    );
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;

    const csrfToken = await generateCsrfToken(auth.sessionId, env);
    const https = isHttpsRequest(request, env.APP_ENV);
    return jsonResponse(
      {
        csrfToken,
        user: auth.user,
      },
      200,
      {
        'Set-Cookie': buildCookieHeader(CSRF_COOKIE_NAME, csrfToken, {
          maxAgeSeconds: SESSION_TTL_SECONDS,
          httpOnly: false,
          https,
        }),
      },
    );
  }

  if (path === '/api/auth/preferences' && method === 'PATCH') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;

    const parsed = await parseJsonBody<{ locale?: Locale }>(request);
    if (!parsed.ok) return parsed.response;
    const locale: Locale = parsed.body.locale === 'en' ? 'en' : 'ar';

    await env.DB.prepare('UPDATE users SET locale = ?, updated_at = ? WHERE id = ?')
      .bind(locale, new Date().toISOString(), auth.user.userId)
      .run();

    return jsonResponse({ locale });
  }

  return null;
}
