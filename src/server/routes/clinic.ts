import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import type { Locale, ToothCondition } from '../../shared/types.ts';
import {
  authenticateRequest,
  createNotification,
  verifyClinicSubscriptionPolicy,
  verifyCsrfForMutation,
  writeAuditLog,
} from '../core/auth.ts';
import {
  generateOpaqueToken,
  hashPassword,
  randomId,
  sha256Hex,
} from '../core/crypto.ts';
import {
  errorResponse,
  isValidEmail,
  isValidIsoDate,
  isValidTime24,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../core/http.ts';

const VALID_TOOTH_CONDITIONS: ReadonlySet<ToothCondition> = new Set([
  'healthy',
  'caries',
  'filled',
  'crown',
  'root_canal',
  'extraction_needed',
  'missing',
  'implant',
  'bridge',
]);

function generateCodePrefix(prefix: string): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${prefix}-${hex.slice(0, 6)}`;
}

function isValidFdiTooth(n: number): boolean {
  if (!Number.isInteger(n)) return false;
  const quad = Math.floor(n / 10);
  const pos = n % 10;
  return quad >= 1 && quad <= 4 && pos >= 1 && pos <= 8;
}

export async function handleClinicRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  if (!path.startsWith('/api/clinic/')) {
    return null;
  }

  const method = request.method.toUpperCase();
  const auth = await authenticateRequest(request, env);
  if (!auth.ok) return auth.response;

  const { user } = auth;
  if (
    !user.tenantId ||
    (user.role !== 'clinic_admin' && user.role !== 'doctor' && user.role !== 'receptionist')
  ) {
    return errorResponse(
      'FORBIDDEN_CLINIC_ACCESS',
      'الوصول مقتصر على طاقم العيادة المصرح لهم فقط.',
      'Access restricted to authorized clinic personnel.',
      403,
    );
  }

  const tenantId = user.tenantId;

  if (method !== 'GET' && method !== 'HEAD') {
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;
  }

  const isMutation = method !== 'GET' && method !== 'HEAD';
  const subBlock = await verifyClinicSubscriptionPolicy(env.DB, tenantId, isMutation);
  if (subBlock) return subBlock;

  // 1. Dashboard Overview (zero mock data)
  if (path === '/api/clinic/dashboard' && method === 'GET') {
    const today = new Date().toISOString().slice(0, 10);
    const doctorFilter = user.role === 'doctor' && user.doctorId ? user.doctorId : null;

    const doctorsCnt = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM doctors WHERE tenant_id = ? AND is_active = 1',
    )
      .bind(tenantId)
      .first<{ cnt: number }>();

    const patientsCnt = doctorFilter
      ? await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM patients p
           JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
           WHERE p.tenant_id = ? AND l.doctor_id = ? AND p.approval_status = 'approved'`,
        )
          .bind(tenantId, doctorFilter)
          .first<{ cnt: number }>()
      : await env.DB.prepare(
          "SELECT COUNT(*) AS cnt FROM patients WHERE tenant_id = ? AND approval_status = 'approved'",
        )
          .bind(tenantId)
          .first<{ cnt: number }>();

    const pendingCnt = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM patients WHERE tenant_id = ? AND approval_status = 'pending_approval'",
    )
      .bind(tenantId)
      .first<{ cnt: number }>();

    const todayAppts = doctorFilter
      ? await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM appointments
           WHERE tenant_id = ? AND doctor_id = ? AND appointment_date = ? AND status IN ('scheduled', 'confirmed')`,
        )
          .bind(tenantId, doctorFilter, today)
          .first<{ cnt: number }>()
      : await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM appointments
           WHERE tenant_id = ? AND appointment_date = ? AND status IN ('scheduled', 'confirmed')`,
        )
          .bind(tenantId, today)
          .first<{ cnt: number }>();

    const activePlans = doctorFilter
      ? await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM treatment_plans
           WHERE tenant_id = ? AND doctor_id = ? AND status IN ('proposed', 'in_progress')`,
        )
          .bind(tenantId, doctorFilter)
          .first<{ cnt: number }>()
      : await env.DB.prepare(
          `SELECT COUNT(*) AS cnt
           FROM treatment_plans
           WHERE tenant_id = ? AND status IN ('proposed', 'in_progress')`,
        )
          .bind(tenantId)
          .first<{ cnt: number }>();

    const financial = await env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status != 'void' THEN paid_cents ELSE 0 END), 0) AS collectedCents,
         COALESCE(SUM(CASE WHEN status IN ('unpaid', 'partial') THEN remaining_cents ELSE 0 END), 0) AS outstandingCents,
         SUM(CASE WHEN status IN ('unpaid', 'partial') AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdueInvoicesCount
       FROM invoices
       WHERE tenant_id = ?`,
    )
      .bind(today, tenantId)
      .first<{
        collectedCents: number;
        outstandingCents: number;
        overdueInvoicesCount: number | null;
      }>();

    const clinic = await env.DB.prepare(
      `SELECT c.id, c.slug, c.name, c.phone, c.email, c.address, c.logo_url, c.default_locale, c.timezone,
              s.status AS subscription_status, s.ends_at AS subscription_ends_at,
              p.name_ar AS plan_name_ar, p.name_en AS plan_name_en
       FROM clinics c
       LEFT JOIN subscriptions s ON s.tenant_id = c.tenant_id
       LEFT JOIN subscription_plans p ON p.id = s.plan_id
       WHERE c.tenant_id = ?
       ORDER BY s.created_at DESC
       LIMIT 1`,
    )
      .bind(tenantId)
      .first();

    return jsonResponse({
      clinic,
      metrics: {
        activeDoctors: doctorsCnt?.cnt ?? 0,
        approvedPatients: patientsCnt?.cnt ?? 0,
        pendingApprovals: pendingCnt?.cnt ?? 0,
        todayAppointments: todayAppts?.cnt ?? 0,
        activeTreatmentPlans: activePlans?.cnt ?? 0,
        collectedCents: financial?.collectedCents ?? 0,
        outstandingCents: financial?.outstandingCents ?? 0,
        overdueInvoicesCount: financial?.overdueInvoicesCount ?? 0,
      },
      storageNotice: {
        mode: env.STORAGE_MODE || 'unconfigured',
        r2Enabled: false,
      },
    });
  }

  // 2. Clinic Settings
  if (path === '/api/clinic/settings' && method === 'GET') {
    const clinic = await env.DB.prepare(
      'SELECT id, tenant_id, slug, name, phone, email, address, logo_url, default_locale, timezone, settings_json FROM clinics WHERE tenant_id = ? LIMIT 1',
    )
      .bind(tenantId)
      .first();
    return jsonResponse({ clinic });
  }

  if (path === '/api/clinic/settings' && method === 'PATCH') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'تعديل إعدادات العيادة مقتصر على مدير العيادة.', 'Clinic Admin access required.', 403);
    }

    const parsed = await parseJsonBody<{
      name?: string;
      phone?: string;
      email?: string;
      address?: string;
      logoUrl?: string;
      defaultLocale?: Locale;
      timezone?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const current = await env.DB.prepare('SELECT * FROM clinics WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<Record<string, unknown>>();
    if (!current) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const name = sanitizeString(parsed.body.name, 140) || (current.name as string);
    const phone = parsed.body.phone !== undefined ? sanitizeString(parsed.body.phone, 40) || null : (current.phone as string | null);
    const email = parsed.body.email !== undefined ? sanitizeString(parsed.body.email, 180) || null : (current.email as string | null);
    const address = parsed.body.address !== undefined ? sanitizeString(parsed.body.address, 250) || null : (current.address as string | null);
    const logoUrl = parsed.body.logoUrl !== undefined ? sanitizeString(parsed.body.logoUrl, 300) || null : (current.logo_url as string | null);
    if (logoUrl && !/^https:\/\//i.test(logoUrl) && !logoUrl.startsWith('/')) {
      return errorResponse('INVALID_LOGO_URL', 'رابط الشعار يجب أن يبدأ بـ https:// أو /.', 'Logo URL must start with https:// or /.', 400);
    }
    const defaultLocale: Locale =
      parsed.body.defaultLocale === 'en' ? 'en' : parsed.body.defaultLocale === 'ar' ? 'ar' : (current.default_locale as Locale);
    const timezone = sanitizeString(parsed.body.timezone, 64) || (current.timezone as string);
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE clinics
         SET name = ?, phone = ?, email = ?, address = ?, logo_url = ?, default_locale = ?, timezone = ?, updated_at = ?
         WHERE tenant_id = ?`,
      ).bind(name, phone, email, address, logoUrl, defaultLocale, timezone, now, tenantId),
      env.DB.prepare('UPDATE tenants SET name = ?, updated_at = ? WHERE id = ?').bind(name, now, tenantId),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'clinic.settings_updated',
      entityType: 'clinic',
      entityId: current.id as string,
      request,
    });

    return jsonResponse({ updated: true });
  }

  // 3. Staff Management (Clinic Admin & Receptionists)
  if (path === '/api/clinic/staff' && method === 'GET') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'إدارة الموظفين مقتصرة على مدير العيادة.', 'Clinic Admin access required.', 403);
    }
    const staff = await env.DB.prepare(
      `SELECT u.id, u.email, u.full_name, u.phone, u.is_active AS user_active, ur.role_code, ur.is_active AS role_active, u.created_at
       FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.tenant_id = ? AND ur.role_code IN ('clinic_admin', 'receptionist')
       ORDER BY u.created_at DESC`,
    )
      .bind(tenantId)
      .all();
    return jsonResponse({ staff: staff.results });
  }

  if (path === '/api/clinic/staff' && method === 'POST') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'إضافة الموظفين مقتصرة على مدير العيادة.', 'Clinic Admin access required.', 403);
    }
    const parsed = await parseJsonBody<{
      fullName?: string;
      email?: string;
      password?: string;
      phone?: string;
      role?: 'clinic_admin' | 'receptionist';
    }>(request);
    if (!parsed.ok) return parsed.response;

    const fullName = sanitizeString(parsed.body.fullName, 120);
    const email = sanitizeString(parsed.body.email, 180).toLowerCase();
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const phone = sanitizeString(parsed.body.phone, 40) || null;
    const role = parsed.body.role === 'clinic_admin' ? 'clinic_admin' : 'receptionist';

    if (!fullName || !isValidEmail(email) || password.length < 8) {
      return errorResponse(
        'INVALID_STAFF_INPUT',
        'الاسم والبريد الإلكتروني وكلمة مرور (8 أحرف على الأقل) مطلوبة.',
        'Valid name, email, and 8+ character password are required.',
        400,
      );
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').bind(email).first();
    if (existing) {
      return errorResponse('EMAIL_EXISTS', 'البريد الإلكتروني مستخدم مسبقًا.', 'Email already registered.', 409);
    }

    const { hashHex, saltHex } = await hashPassword(password);
    const userId = randomId();
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ar', 1, ?, ?)`,
      ).bind(userId, email, hashHex, saltHex, fullName, phone, now, now),
      env.DB.prepare(
        `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      ).bind(randomId(), userId, role, tenantId, now, now),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'clinic.staff_created',
      entityType: 'user',
      entityId: userId,
      metadata: { role, email },
      request,
    });

    return jsonResponse({ userId }, 201);
  }

  const staffToggleMatch = path.match(/^\/api\/clinic\/staff\/([A-Za-z0-9-]+)$/);
  if (staffToggleMatch && method === 'PATCH') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'صلاحية مدير العيادة مطلوبة.', 'Clinic Admin access required.', 403);
    }
    const targetUserId = staffToggleMatch[1]!;
    if (targetUserId === user.userId) {
      return errorResponse('CANNOT_DISABLE_SELF', 'لا يمكنك تعطيل حسابك الحالي.', 'Cannot disable your own active account.', 400);
    }
    const parsed = await parseJsonBody<{ isActive?: boolean }>(request);
    if (!parsed.ok) return parsed.response;

    const isActive = parsed.body.isActive ? 1 : 0;
    const res = await env.DB.prepare(
      `UPDATE user_roles SET is_active = ?, updated_at = ?
       WHERE tenant_id = ? AND user_id = ? AND role_code IN ('clinic_admin', 'receptionist')`,
    )
      .bind(isActive, new Date().toISOString(), tenantId, targetUserId)
      .run();

    if (res.meta.changes === 0) {
      return errorResponse('STAFF_NOT_FOUND', 'الموظف غير موجود في هذه العيادة.', 'Staff member not found in this clinic.', 404);
    }
    return jsonResponse({ updated: true });
  }

  // 4. Doctors Management
  if (path === '/api/clinic/doctors' && method === 'GET') {
    const doctors = await env.DB.prepare(
      `SELECT d.*, u.email
       FROM doctors d
       JOIN users u ON u.id = d.user_id
       WHERE d.tenant_id = ?
       ORDER BY d.created_at DESC`,
    )
      .bind(tenantId)
      .all();

    return jsonResponse({ doctors: doctors.results });
  }

  if (path === '/api/clinic/doctors' && method === 'POST') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'إضافة الأطباء مقتصرة على مدير العيادة.', 'Clinic Admin access required.', 403);
    }

    const parsed = await parseJsonBody<{
      fullName?: string;
      email?: string;
      password?: string;
      specialtyAr?: string;
      specialtyEn?: string;
      phone?: string;
      licenseNumber?: string;
      slotDurationMinutes?: number;
      workScheduleJson?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const fullName = sanitizeString(parsed.body.fullName, 120);
    const email = sanitizeString(parsed.body.email, 180).toLowerCase();
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const specialtyAr = sanitizeString(parsed.body.specialtyAr, 120);
    const specialtyEn = sanitizeString(parsed.body.specialtyEn, 120) || specialtyAr;
    const phone = sanitizeString(parsed.body.phone, 40) || null;
    const licenseNumber = sanitizeString(parsed.body.licenseNumber, 60) || null;
    const slotDuration = Math.max(10, Math.min(180, Number(parsed.body.slotDurationMinutes ?? 30)));
    const workScheduleJson = sanitizeString(parsed.body.workScheduleJson || '{}', 4000) || '{}';

    if (!fullName || !isValidEmail(email) || password.length < 8 || !specialtyAr) {
      return errorResponse(
        'INVALID_DOCTOR_INPUT',
        'الاسم والبريد الإلكتروني والتخصص وكلمة المرور (8 أحرف+) مطلوبة.',
        'Valid doctor name, email, specialty, and 8+ character password are required.',
        400,
      );
    }

    const existingUser = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').bind(email).first();
    if (existingUser) {
      return errorResponse('EMAIL_EXISTS', 'البريد الإلكتروني مستخدم مسبقًا.', 'Email already exists.', 409);
    }

    const { hashHex, saltHex } = await hashPassword(password);
    const userId = randomId();
    const doctorId = randomId();
    const doctorCode = generateCodePrefix('DR');
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ar', 1, ?, ?)`,
      ).bind(userId, email, hashHex, saltHex, fullName, phone, now, now),
      env.DB.prepare(
        `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, 'doctor', ?, 1, ?, ?)`,
      ).bind(randomId(), userId, tenantId, now, now),
      env.DB.prepare(
        `INSERT INTO doctors (
           id, tenant_id, user_id, doctor_code, full_name, specialty_ar, specialty_en,
           phone, license_number, work_schedule_json, slot_duration_minutes, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).bind(
        doctorId,
        tenantId,
        userId,
        doctorCode,
        fullName,
        specialtyAr,
        specialtyEn,
        phone,
        licenseNumber,
        workScheduleJson,
        slotDuration,
        now,
        now,
      ),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'doctor.created',
      entityType: 'doctor',
      entityId: doctorId,
      metadata: { doctorCode, email },
      request,
    });

    return jsonResponse({ doctorId, doctorCode }, 201);
  }

  const doctorEditMatch = path.match(/^\/api\/clinic\/doctors\/([A-Za-z0-9-]+)$/);
  if (doctorEditMatch && method === 'PATCH') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'تعديل بيانات الأطباء مقتصر على مدير العيادة.', 'Clinic Admin access required.', 403);
    }
    const doctorId = doctorEditMatch[1]!;
    const existing = await env.DB.prepare(
      'SELECT * FROM doctors WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, doctorId)
      .first<Record<string, unknown>>();

    if (!existing) {
      return errorResponse('DOCTOR_NOT_FOUND', 'الطبيب غير موجود في هذه العيادة.', 'Doctor not found.', 404);
    }

    const parsed = await parseJsonBody<{
      fullName?: string;
      specialtyAr?: string;
      specialtyEn?: string;
      phone?: string;
      licenseNumber?: string;
      workScheduleJson?: string;
      slotDurationMinutes?: number;
      isActive?: boolean;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const fullName = sanitizeString(parsed.body.fullName, 120) || (existing.full_name as string);
    const specialtyAr = sanitizeString(parsed.body.specialtyAr, 120) || (existing.specialty_ar as string);
    const specialtyEn = sanitizeString(parsed.body.specialtyEn, 120) || (existing.specialty_en as string);
    const phone = parsed.body.phone !== undefined ? sanitizeString(parsed.body.phone, 40) || null : (existing.phone as string | null);
    const licenseNumber =
      parsed.body.licenseNumber !== undefined
        ? sanitizeString(parsed.body.licenseNumber, 60) || null
        : (existing.license_number as string | null);
    const workScheduleJson =
      parsed.body.workScheduleJson !== undefined
        ? sanitizeString(parsed.body.workScheduleJson, 4000) || '{}'
        : (existing.work_schedule_json as string);
    const slotDuration =
      parsed.body.slotDurationMinutes !== undefined
        ? Math.max(10, Math.min(180, Number(parsed.body.slotDurationMinutes)))
        : (existing.slot_duration_minutes as number);
    const isActive =
      parsed.body.isActive !== undefined ? (parsed.body.isActive ? 1 : 0) : (existing.is_active as number);
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE doctors
         SET full_name = ?, specialty_ar = ?, specialty_en = ?, phone = ?, license_number = ?,
             work_schedule_json = ?, slot_duration_minutes = ?, is_active = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      ).bind(
        fullName,
        specialtyAr,
        specialtyEn,
        phone,
        licenseNumber,
        workScheduleJson,
        slotDuration,
        isActive,
        now,
        tenantId,
        doctorId,
      ),
      env.DB.prepare('UPDATE users SET full_name = ?, phone = ?, updated_at = ? WHERE id = ?').bind(
        fullName,
        phone,
        now,
        existing.user_id as string,
      ),
      env.DB.prepare(
        "UPDATE user_roles SET is_active = ?, updated_at = ? WHERE tenant_id = ? AND user_id = ? AND role_code = 'doctor'",
      ).bind(isActive, now, tenantId, existing.user_id as string),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'doctor.updated',
      entityType: 'doctor',
      entityId: doctorId,
      metadata: { isActive },
      request,
    });

    return jsonResponse({ updated: true });
  }

  // 5. Patients Management & Approvals
  if (path === '/api/clinic/patients' && method === 'GET') {
    const query =
      user.role === 'doctor' && user.doctorId
        ? `SELECT
             p.*,
             l.doctor_id,
             l.patient_code,
             d.full_name AS doctor_name,
             d.doctor_code
           FROM patients p
           JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
           JOIN doctors d ON d.tenant_id = p.tenant_id AND d.id = l.doctor_id
           WHERE p.tenant_id = ? AND l.doctor_id = ?
           ORDER BY p.created_at DESC`
        : `SELECT
             p.*,
             l.doctor_id,
             l.patient_code,
             COALESCE(d.full_name, rd.full_name) AS doctor_name,
             COALESCE(d.doctor_code, rd.doctor_code) AS doctor_code
           FROM patients p
           LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
           LEFT JOIN doctors d ON d.tenant_id = p.tenant_id AND d.id = l.doctor_id
           LEFT JOIN doctors rd ON rd.tenant_id = p.tenant_id AND rd.id = p.requested_doctor_id
           WHERE p.tenant_id = ?
           ORDER BY CASE p.approval_status WHEN 'pending_approval' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, p.created_at DESC`;

    const res =
      user.role === 'doctor' && user.doctorId
        ? await env.DB.prepare(query).bind(tenantId, user.doctorId).all()
        : await env.DB.prepare(query).bind(tenantId).all();

    return jsonResponse({ patients: res.results });
  }

  if (path === '/api/clinic/patients' && method === 'POST') {
    if (user.role !== 'clinic_admin' && user.role !== 'receptionist') {
      return errorResponse(
        'FORBIDDEN',
        'إنشاء ملفات المرضى مقتصر على موظف الاستقبال أو مدير العيادة.',
        'Patient creation is restricted to clinic admin or receptionist.',
        403,
      );
    }

    const parsed = await parseJsonBody<{
      fullName?: string;
      phone?: string;
      email?: string;
      password?: string;
      doctorId?: string;
      dateOfBirth?: string;
      gender?: 'male' | 'female' | 'other';
      nationalId?: string;
      address?: string;
      emergencyContact?: string;
      medicalHistorySummary?: string;
      allergiesSummary?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const fullName = sanitizeString(parsed.body.fullName, 120);
    const phone = sanitizeString(parsed.body.phone, 40);
    const email = sanitizeString(parsed.body.email, 180).toLowerCase() || null;
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const doctorId = sanitizeString(parsed.body.doctorId, 80);
    const dateOfBirth = sanitizeString(parsed.body.dateOfBirth, 20) || null;
    const gender =
      parsed.body.gender === 'male' || parsed.body.gender === 'female' || parsed.body.gender === 'other'
        ? parsed.body.gender
        : null;
    const nationalId = sanitizeString(parsed.body.nationalId, 40) || null;
    const address = sanitizeString(parsed.body.address, 250) || null;
    const emergencyContact = sanitizeString(parsed.body.emergencyContact, 140) || null;
    const medicalHistorySummary = sanitizeString(parsed.body.medicalHistorySummary, 1000);
    const allergiesSummary = sanitizeString(parsed.body.allergiesSummary, 500);

    if (fullName.length < 2 || phone.length < 6 || !doctorId) {
      return errorResponse(
        'INVALID_PATIENT_INPUT',
        'اسم المريض ورقم الهاتف والطبيب المتابع مطلوبة.',
        'Patient full name, phone, and assigned doctor are required.',
        400,
      );
    }
    if (email && !isValidEmail(email)) {
      return errorResponse('INVALID_EMAIL', 'البريد الإلكتروني غير صالح.', 'Invalid email address.', 400);
    }
    if (dateOfBirth && !isValidIsoDate(dateOfBirth)) {
      return errorResponse('INVALID_DOB', 'تاريخ الميلاد غير صالح.', 'Invalid date of birth.', 400);
    }

    const doctor = await env.DB.prepare(
      'SELECT id, full_name FROM doctors WHERE tenant_id = ? AND id = ? AND is_active = 1 LIMIT 1',
    )
      .bind(tenantId, doctorId)
      .first<{ id: string; full_name: string }>();

    if (!doctor) {
      return errorResponse(
        'DOCTOR_NOT_FOUND',
        'الطبيب المحدد غير موجود أو معطل في هذه العيادة.',
        'Selected doctor is not active in this clinic.',
        404,
      );
    }

    let userId: string | null = null;
    const now = new Date().toISOString();

    if (email) {
      const existingUser = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
        .bind(email)
        .first<{ id: string }>();
      if (existingUser) {
        return errorResponse('EMAIL_EXISTS', 'البريد الإلكتروني مستخدم لحساب آخر.', 'Email already exists.', 409);
      }

      if (password) {
        if (password.length < 8) {
          return errorResponse('WEAK_PASSWORD', 'كلمة المرور يجب أن تكون 8 أحرف على الأقل.', 'Password must be at least 8 characters.', 400);
        }
        const { hashHex, saltHex } = await hashPassword(password);
        userId = randomId();
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'ar', 1, ?, ?)`,
          ).bind(userId, email, hashHex, saltHex, fullName, phone, now, now),
          env.DB.prepare(
            `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
             VALUES (?, ?, 'patient', ?, 1, ?, ?)`,
          ).bind(randomId(), userId, tenantId, now, now),
        ]);
      }
    }

    const patientId = randomId();
    const linkId = randomId();
    const patientCode = generateCodePrefix('PT');

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO patients (
           id, tenant_id, user_id, full_name, phone, email, date_of_birth, gender, national_id,
           address, emergency_contact, medical_history_summary, allergies_summary,
           approval_status, registration_source, requested_doctor_id, approved_by_user_id, approved_at,
           is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', 'staff', ?, ?, ?, 1, ?, ?)`,
      ).bind(
        patientId,
        tenantId,
        userId,
        fullName,
        phone,
        email,
        dateOfBirth,
        gender,
        nationalId,
        address,
        emergencyContact,
        medicalHistorySummary,
        allergiesSummary,
        doctor.id,
        user.userId,
        now,
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO patient_doctor_links (id, tenant_id, patient_id, doctor_id, patient_code, status, linked_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      ).bind(linkId, tenantId, patientId, doctor.id, patientCode, now, now, now),
    ]);

    let invitationToken: string | null = null;
    if (email && !userId) {
      invitationToken = generateOpaqueToken(24);
      const tokenHash = await sha256Hex(invitationToken);
      const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
      await env.DB.prepare(
        `INSERT INTO patient_invitations (id, tenant_id, patient_id, doctor_id, token_hash, expires_at, created_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(randomId(), tenantId, patientId, doctor.id, tokenHash, expiresAt, user.userId, now)
        .run();
    }

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'patient.created_by_staff',
      entityType: 'patient',
      entityId: patientId,
      metadata: { doctorId: doctor.id, patientCode },
      request,
    });

    return jsonResponse({ patientId, patientCode, invitationToken }, 201);
  }

  // Patient Approval / Rejection
  const decisionMatch = path.match(/^\/api\/clinic\/patients\/([A-Za-z0-9-]+)\/decision$/);
  if (decisionMatch && method === 'POST') {
    if (user.role !== 'clinic_admin' && user.role !== 'receptionist') {
      return errorResponse(
        'FORBIDDEN',
        'مراجعة طلبات المرضى مقتصرة على الإدارة والاستقبال.',
        'Only clinic admin or receptionist can approve/reject patient requests.',
        403,
      );
    }

    const patientId = decisionMatch[1]!;
    const parsed = await parseJsonBody<{
      decision?: 'approve' | 'reject';
      doctorId?: string;
      rejectionReason?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const patient = await env.DB.prepare(
      'SELECT * FROM patients WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, patientId)
      .first<{
        id: string;
        user_id: string | null;
        full_name: string;
        approval_status: string;
        requested_doctor_id: string | null;
      }>();

    if (!patient) {
      return errorResponse('PATIENT_NOT_FOUND', 'المريض غير موجود في هذه العيادة.', 'Patient not found.', 404);
    }

    const now = new Date().toISOString();

    if (parsed.body.decision === 'reject') {
      const reason = sanitizeString(parsed.body.rejectionReason, 300) || 'تم رفض الطلب من العيادة';
      await env.DB.prepare(
        `UPDATE patients
         SET approval_status = 'rejected', rejection_reason = ?, approved_by_user_id = ?, approved_at = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      )
        .bind(reason, user.userId, now, now, tenantId, patientId)
        .run();

      if (patient.user_id) {
        await createNotification(env.DB, env, {
          tenantId,
          userId: patient.user_id,
          type: 'registration_rejected',
          titleAr: 'تحديث حالة طلب التسجيل',
          titleEn: 'Registration Request Update',
          bodyAr: `تم رفض طلب انضمامك للعيادة. السبب: ${reason}`,
          bodyEn: `Your clinic registration request was declined. Reason: ${reason}`,
          pushSafeTitleAr: 'تحديث حالة الطلب',
          pushSafeTitleEn: 'Registration update',
          pushSafeBodyAr: 'تم تحديث حالة طلب انضمامك للعيادة.',
          pushSafeBodyEn: 'Your clinic registration request has been updated.',
          relatedEntityType: 'patient',
          relatedEntityId: patientId,
        });
      }

      await writeAuditLog(env.DB, {
        tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: 'patient.rejected',
        entityType: 'patient',
        entityId: patientId,
        metadata: { reason },
        request,
      });

      return jsonResponse({ approvalStatus: 'rejected' });
    }

    const doctorId = sanitizeString(parsed.body.doctorId, 80) || patient.requested_doctor_id;
    if (!doctorId) {
      return errorResponse(
        'DOCTOR_REQUIRED',
        'يجب تحديد الطبيب المتابع عند قبول المريض.',
        'Assigned doctor is required to approve a patient.',
        400,
      );
    }

    const doctor = await env.DB.prepare(
      'SELECT id, full_name FROM doctors WHERE tenant_id = ? AND id = ? AND is_active = 1 LIMIT 1',
    )
      .bind(tenantId, doctorId)
      .first<{ id: string; full_name: string }>();

    if (!doctor) {
      return errorResponse('DOCTOR_NOT_FOUND', 'الطبيب المحدد غير موجود أو معطل.', 'Assigned doctor not found or inactive.', 404);
    }

    const existingLink = await env.DB.prepare(
      "SELECT id, patient_code FROM patient_doctor_links WHERE tenant_id = ? AND patient_id = ? AND status = 'active' LIMIT 1",
    )
      .bind(tenantId, patientId)
      .first<{ id: string; patient_code: string }>();

    const patientCode = existingLink?.patient_code || generateCodePrefix('PT');

    await env.DB.prepare(
      `UPDATE patients
       SET approval_status = 'approved', rejection_reason = NULL, approved_by_user_id = ?, approved_at = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
    )
      .bind(user.userId, now, now, tenantId, patientId)
      .run();

    if (!existingLink) {
      await env.DB.prepare(
        `INSERT INTO patient_doctor_links (id, tenant_id, patient_id, doctor_id, patient_code, status, linked_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
        .bind(randomId(), tenantId, patientId, doctor.id, patientCode, now, now, now)
        .run();
    }

    if (patient.user_id) {
      await createNotification(env.DB, env, {
        tenantId,
        userId: patient.user_id,
        type: 'registration_approved',
        titleAr: 'تمت الموافقة على انضمامك',
        titleEn: 'Registration Approved',
        bodyAr: `تمت الموافقة على طلبك وربطك بالطبيب ${doctor.full_name} برقم متابعة ${patientCode}.`,
        bodyEn: `Your registration was approved and linked to Dr. ${doctor.full_name} with patient code ${patientCode}.`,
        pushSafeTitleAr: 'تمت الموافقة على طلبك',
        pushSafeTitleEn: 'Registration approved',
        pushSafeBodyAr: 'يمكنك الآن الدخول إلى بوابة المريض ومتابعة مواعيدك.',
        pushSafeBodyEn: 'You can now access the patient portal.',
        relatedEntityType: 'patient',
        relatedEntityId: patientId,
      });
    }

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'patient.approved',
      entityType: 'patient',
      entityId: patientId,
      metadata: { doctorId: doctor.id, patientCode },
      request,
    });

    return jsonResponse({ approvalStatus: 'approved', patientCode, doctorId: doctor.id });
  }

  // 6. Appointments & Conflict Prevention
  if (path === '/api/clinic/appointments' && method === 'GET') {
    const url = new URL(request.url);
    const dateFilter = sanitizeString(url.searchParams.get('date') || '', 20);
    const doctorParam = sanitizeString(url.searchParams.get('doctorId') || '', 80);
    const effectiveDoctorId = user.role === 'doctor' && user.doctorId ? user.doctorId : doctorParam;

    const conditions = ['a.tenant_id = ?'];
    const params: unknown[] = [tenantId];

    if (effectiveDoctorId) {
      conditions.push('a.doctor_id = ?');
      params.push(effectiveDoctorId);
    }
    if (dateFilter && isValidIsoDate(dateFilter)) {
      conditions.push('a.appointment_date = ?');
      params.push(dateFilter);
    }

    const sql = `SELECT
                   a.*,
                   p.full_name AS patient_name,
                   l.patient_code,
                   d.full_name AS doctor_name
                 FROM appointments a
                 JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
                 LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
                 JOIN doctors d ON d.tenant_id = a.tenant_id AND d.id = a.doctor_id
                 WHERE ${conditions.join(' AND ')}
                 ORDER BY a.appointment_date ASC, a.start_time ASC`;

    const res = await env.DB.prepare(sql).bind(...params).all();
    return jsonResponse({ appointments: res.results });
  }

  if (path === '/api/clinic/appointments' && method === 'POST') {
    const parsed = await parseJsonBody<{
      patientId?: string;
      doctorId?: string;
      appointmentDate?: string;
      startTime?: string;
      endTime?: string;
      visitType?: string;
      notes?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const patientId = sanitizeString(parsed.body.patientId, 80);
    const requestedDoctorId = sanitizeString(parsed.body.doctorId, 80);
    const doctorId = user.role === 'doctor' && user.doctorId ? user.doctorId : requestedDoctorId;
    const appointmentDate = sanitizeString(parsed.body.appointmentDate, 20);
    const startTime = sanitizeString(parsed.body.startTime, 10);
    const endTime = sanitizeString(parsed.body.endTime, 10);
    const visitType = sanitizeString(parsed.body.visitType || 'consultation', 60);
    const notes = sanitizeString(parsed.body.notes || '', 500);

    if (!patientId || !doctorId || !isValidIsoDate(appointmentDate) || !isValidTime24(startTime) || !isValidTime24(endTime)) {
      return errorResponse(
        'INVALID_APPOINTMENT',
        'بيانات الموعد غير مكتملة أو التنسيق غير صحيح.',
        'Valid patient, doctor, date (YYYY-MM-DD), and times (HH:MM) are required.',
        400,
      );
    }
    if (startTime >= endTime) {
      return errorResponse(
        'INVALID_TIME_RANGE',
        'وقت الانتهاء يجب أن يكون بعد وقت البداية.',
        'End time must be after start time.',
        400,
      );
    }

    const patient = await env.DB.prepare(
      `SELECT p.id, p.user_id, p.full_name, p.approval_status, l.doctor_id AS linked_doctor_id
       FROM patients p
       LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
       WHERE p.tenant_id = ? AND p.id = ?
       LIMIT 1`,
    )
      .bind(tenantId, patientId)
      .first<{
        id: string;
        user_id: string | null;
        full_name: string;
        approval_status: string;
        linked_doctor_id: string | null;
      }>();

    if (!patient) {
      return errorResponse('PATIENT_NOT_FOUND', 'المريض غير موجود في العيادة.', 'Patient not found.', 404);
    }
    if (patient.approval_status !== 'approved') {
      return errorResponse(
        'PATIENT_NOT_APPROVED',
        'لا يمكن حجز موعد لمريض قبل الموافقة على تسجيله.',
        'Cannot schedule appointment before patient approval.',
        400,
      );
    }
    if (patient.linked_doctor_id && patient.linked_doctor_id !== doctorId) {
      return errorResponse(
        'DOCTOR_MISMATCH',
        'المريض مرتبط بطبيب متابع آخر في هذه العيادة.',
        'Patient is linked to a different assigned doctor.',
        400,
      );
    }

    const doctor = await env.DB.prepare(
      'SELECT id, user_id, full_name FROM doctors WHERE tenant_id = ? AND id = ? AND is_active = 1 LIMIT 1',
    )
      .bind(tenantId, doctorId)
      .first<{ id: string; user_id: string; full_name: string }>();

    if (!doctor) {
      return errorResponse('DOCTOR_NOT_FOUND', 'الطبيب غير موجود أو معطل.', 'Doctor not found or inactive.', 404);
    }

    // Backend overlap conflict guard
    const conflict = await env.DB.prepare(
      `SELECT id, start_time, end_time
       FROM appointments
       WHERE tenant_id = ?
         AND doctor_id = ?
         AND appointment_date = ?
         AND status IN ('scheduled', 'confirmed')
         AND start_time < ?
         AND end_time > ?
       LIMIT 1`,
    )
      .bind(tenantId, doctorId, appointmentDate, endTime, startTime)
      .first<{ id: string; start_time: string; end_time: string }>();

    if (conflict) {
      return errorResponse(
        'APPOINTMENT_CONFLICT',
        `يوجد تعارض مع موعد آخر للطبيب في الفترة ${conflict.start_time} - ${conflict.end_time}.`,
        `Doctor already has a conflicting appointment (${conflict.start_time} - ${conflict.end_time}).`,
        409,
      );
    }

    const appointmentId = randomId();
    const now = new Date().toISOString();

    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO appointments (
             id, tenant_id, patient_id, doctor_id, appointment_date, start_time, end_time,
             status, visit_type, notes, created_by_user_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?)`,
        ).bind(
          appointmentId,
          tenantId,
          patientId,
          doctorId,
          appointmentDate,
          startTime,
          endTime,
          visitType,
          notes,
          user.userId,
          now,
          now,
        ),
        env.DB.prepare(
          `INSERT INTO appointment_history (
             id, tenant_id, appointment_id, changed_by_user_id, previous_status, new_status,
             new_date, new_start_time, change_reason, created_at
           ) VALUES (?, ?, ?, ?, NULL, 'scheduled', ?, ?, 'Initial booking', ?)`,
        ).bind(randomId(), tenantId, appointmentId, user.userId, appointmentDate, startTime, now),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return errorResponse(
          'APPOINTMENT_CONFLICT',
          'الوقت المحدد محجوز بالفعل لهذا الطبيب.',
          'Time slot is already booked for this doctor.',
          409,
        );
      }
      throw err;
    }

    if (patient.user_id) {
      await createNotification(env.DB, env, {
        tenantId,
        userId: patient.user_id,
        type: 'appointment_booked',
        titleAr: 'تم حجز موعد جديد',
        titleEn: 'New Appointment Scheduled',
        bodyAr: `تم حجز موعد مع د. ${doctor.full_name} بتاريخ ${appointmentDate} الساعة ${startTime}.`,
        bodyEn: `An appointment with Dr. ${doctor.full_name} is scheduled on ${appointmentDate} at ${startTime}.`,
        pushSafeTitleAr: 'تحديث المواعيد',
        pushSafeTitleEn: 'Appointment update',
        pushSafeBodyAr: 'لديك موعد مجدول جديد في العيادة.',
        pushSafeBodyEn: 'You have a new scheduled clinic appointment.',
        relatedEntityType: 'appointment',
        relatedEntityId: appointmentId,
      });
    }

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'appointment.created',
      entityType: 'appointment',
      entityId: appointmentId,
      metadata: { doctorId, patientId, appointmentDate, startTime, endTime },
      request,
    });

    return jsonResponse({ appointmentId }, 201);
  }

  const apptMatch = path.match(/^\/api\/clinic\/appointments\/([A-Za-z0-9-]+)$/);
  if (apptMatch && method === 'PATCH') {
    const appointmentId = apptMatch[1]!;
    const existing = await env.DB.prepare(
      `SELECT a.*, p.user_id AS patient_user_id
       FROM appointments a
       JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
       WHERE a.tenant_id = ? AND a.id = ?
       LIMIT 1`,
    )
      .bind(tenantId, appointmentId)
      .first<{
        id: string;
        patient_id: string;
        patient_user_id: string | null;
        doctor_id: string;
        appointment_date: string;
        start_time: string;
        end_time: string;
        status: string;
        visit_type: string;
        notes: string;
      }>();

    if (!existing) {
      return errorResponse('APPOINTMENT_NOT_FOUND', 'الموعد غير موجود.', 'Appointment not found.', 404);
    }
    if (user.role === 'doctor' && user.doctorId !== existing.doctor_id) {
      return errorResponse('FORBIDDEN', 'لا يمكنك تعديل موعد طبيب آخر.', 'Cannot modify another doctor appointment.', 403);
    }

    const parsed = await parseJsonBody<{
      appointmentDate?: string;
      startTime?: string;
      endTime?: string;
      status?: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
      visitType?: string;
      notes?: string;
      changeReason?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const newDate = parsed.body.appointmentDate ? sanitizeString(parsed.body.appointmentDate, 20) : existing.appointment_date;
    const newStart = parsed.body.startTime ? sanitizeString(parsed.body.startTime, 10) : existing.start_time;
    const newEnd = parsed.body.endTime ? sanitizeString(parsed.body.endTime, 10) : existing.end_time;
    const newStatus = parsed.body.status || (existing.status as 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show');
    const newVisitType = parsed.body.visitType !== undefined ? sanitizeString(parsed.body.visitType, 60) : existing.visit_type;
    const newNotes = parsed.body.notes !== undefined ? sanitizeString(parsed.body.notes, 500) : existing.notes;
    const changeReason = sanitizeString(parsed.body.changeReason || '', 300) || null;

    if (!isValidIsoDate(newDate) || !isValidTime24(newStart) || !isValidTime24(newEnd) || newStart >= newEnd) {
      return errorResponse('INVALID_APPOINTMENT_UPDATE', 'بيانات التاريخ أو الوقت غير صالحة.', 'Invalid date or time range.', 400);
    }

    if (newStatus === 'scheduled' || newStatus === 'confirmed') {
      const conflict = await env.DB.prepare(
        `SELECT id, start_time, end_time
         FROM appointments
         WHERE tenant_id = ?
           AND doctor_id = ?
           AND appointment_date = ?
           AND id != ?
           AND status IN ('scheduled', 'confirmed')
           AND start_time < ?
           AND end_time > ?
         LIMIT 1`,
      )
        .bind(tenantId, existing.doctor_id, newDate, appointmentId, newEnd, newStart)
        .first<{ id: string; start_time: string; end_time: string }>();

      if (conflict) {
        return errorResponse(
          'APPOINTMENT_CONFLICT',
          `يوجد تعارض مع موعد آخر للطبيب (${conflict.start_time} - ${conflict.end_time}).`,
          `Conflicts with another appointment (${conflict.start_time} - ${conflict.end_time}).`,
          409,
        );
      }
    }

    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE appointments
         SET appointment_date = ?, start_time = ?, end_time = ?, status = ?, visit_type = ?, notes = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      ).bind(newDate, newStart, newEnd, newStatus, newVisitType, newNotes, now, tenantId, appointmentId),
      env.DB.prepare(
        `INSERT INTO appointment_history (
           id, tenant_id, appointment_id, changed_by_user_id, previous_status, new_status,
           previous_date, new_date, previous_start_time, new_start_time, change_reason, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        randomId(),
        tenantId,
        appointmentId,
        user.userId,
        existing.status,
        newStatus,
        existing.appointment_date,
        newDate,
        existing.start_time,
        newStart,
        changeReason,
        now,
      ),
    ]);

    if (existing.patient_user_id && (existing.status !== newStatus || existing.appointment_date !== newDate || existing.start_time !== newStart)) {
      await createNotification(env.DB, env, {
        tenantId,
        userId: existing.patient_user_id,
        type: 'appointment_updated',
        titleAr: newStatus === 'confirmed' ? 'تم تأكيد الموعد' : newStatus === 'cancelled' ? 'تم إلغاء الموعد' : 'تم تعديل الموعد',
        titleEn: newStatus === 'confirmed' ? 'Appointment Confirmed' : newStatus === 'cancelled' ? 'Appointment Cancelled' : 'Appointment Updated',
        bodyAr: `موعدك بتاريخ ${newDate} الساعة ${newStart} حالته الآن: ${newStatus}.`,
        bodyEn: `Your appointment on ${newDate} at ${newStart} is now ${newStatus}.`,
        pushSafeTitleAr: 'تحديث المواعيد',
        pushSafeTitleEn: 'Appointment update',
        pushSafeBodyAr: 'تم تحديث حالة أو وقت موعدك في العيادة.',
        pushSafeBodyEn: 'Your clinic appointment has been updated.',
        relatedEntityType: 'appointment',
        relatedEntityId: appointmentId,
      });
    }

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'appointment.updated',
      entityType: 'appointment',
      entityId: appointmentId,
      metadata: { previousStatus: existing.status, newStatus, newDate, newStart },
      request,
    });

    return jsonResponse({ updated: true, status: newStatus });
  }

  const apptHistoryMatch = path.match(/^\/api\/clinic\/appointments\/([A-Za-z0-9-]+)\/history$/);
  if (apptHistoryMatch && method === 'GET') {
    const appointmentId = apptHistoryMatch[1]!;
    const rows = await env.DB.prepare(
      `SELECT h.*, u.full_name AS changed_by_name
       FROM appointment_history h
       LEFT JOIN users u ON u.id = h.changed_by_user_id
       WHERE h.tenant_id = ? AND h.appointment_id = ?
       ORDER BY h.created_at DESC`,
    )
      .bind(tenantId, appointmentId)
      .all();
    return jsonResponse({ history: rows.results });
  }

  // 7. Dental Records & Tooth Charts
  const patientRecordsMatch = path.match(/^\/api\/clinic\/patients\/([A-Za-z0-9-]+)\/records$/);
  if (patientRecordsMatch && method === 'GET') {
    const patientId = patientRecordsMatch[1]!;
    if (user.role === 'doctor' && user.doctorId) {
      const linked = await env.DB.prepare(
        "SELECT id FROM patient_doctor_links WHERE tenant_id = ? AND patient_id = ? AND doctor_id = ? AND status = 'active' LIMIT 1",
      )
        .bind(tenantId, patientId, user.doctorId)
        .first();
      if (!linked) {
        return errorResponse('FORBIDDEN_PATIENT_SCOPE', 'هذا المريض غير تابع لك.', 'Patient is not assigned to your doctor account.', 403);
      }
    }

    const records = await env.DB.prepare(
      `SELECT r.*, d.full_name AS doctor_name
       FROM dental_records r
       JOIN doctors d ON d.tenant_id = r.tenant_id AND d.id = r.doctor_id
       WHERE r.tenant_id = ? AND r.patient_id = ?
       ORDER BY r.visit_date DESC, r.created_at DESC`,
    )
      .bind(tenantId, patientId)
      .all();

    const revisions = await env.DB.prepare(
      `SELECT rev.*, u.full_name AS changed_by_name
       FROM dental_record_revisions rev
       LEFT JOIN users u ON u.id = rev.changed_by_user_id
       WHERE rev.tenant_id = ? AND rev.patient_id = ?
       ORDER BY rev.created_at DESC
       LIMIT 50`,
    )
      .bind(tenantId, patientId)
      .all();

    return jsonResponse({ records: records.results, revisions: revisions.results });
  }

  if (patientRecordsMatch && method === 'POST') {
    if (user.role !== 'doctor' && user.role !== 'clinic_admin') {
      return errorResponse(
        'FORBIDDEN_CLINICAL_WRITE',
        'تعديل أو إضافة التشخيصات الطبية مقتصر على الطبيب أو مدير العيادة.',
        'Receptionists cannot create or modify clinical dental diagnoses.',
        403,
      );
    }

    const patientId = patientRecordsMatch[1]!;
    const parsed = await parseJsonBody<{
      doctorId?: string;
      appointmentId?: string;
      medicalHistory?: string;
      allergies?: string;
      medications?: string;
      chiefComplaint?: string;
      diagnosis?: string;
      proceduresPerformed?: string;
      doctorNotes?: string;
      visitDate?: string;
      visibleToPatient?: boolean;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const link = await env.DB.prepare(
      "SELECT doctor_id FROM patient_doctor_links WHERE tenant_id = ? AND patient_id = ? AND status = 'active' LIMIT 1",
    )
      .bind(tenantId, patientId)
      .first<{ doctor_id: string }>();

    const doctorId =
      user.role === 'doctor' && user.doctorId
        ? user.doctorId
        : sanitizeString(parsed.body.doctorId, 80) || link?.doctor_id || '';

    if (!doctorId) {
      return errorResponse('DOCTOR_REQUIRED', 'يجب تحديد الطبيب.', 'Doctor ID is required.', 400);
    }
    if (user.role === 'doctor' && link && link.doctor_id !== user.doctorId) {
      return errorResponse('FORBIDDEN_PATIENT_SCOPE', 'هذا المريض غير مرتبط بك.', 'Patient is not assigned to this doctor.', 403);
    }

    const visitDate = sanitizeString(parsed.body.visitDate || new Date().toISOString().slice(0, 10), 20);
    if (!isValidIsoDate(visitDate)) {
      return errorResponse('INVALID_VISIT_DATE', 'تاريخ الزيارة غير صالح.', 'Invalid visit date.', 400);
    }

    const recordId = randomId();
    const now = new Date().toISOString();
    const snapshot = {
      medicalHistory: sanitizeString(parsed.body.medicalHistory || '', 2000),
      allergies: sanitizeString(parsed.body.allergies || '', 1000),
      medications: sanitizeString(parsed.body.medications || '', 1000),
      chiefComplaint: sanitizeString(parsed.body.chiefComplaint || '', 1000),
      diagnosis: sanitizeString(parsed.body.diagnosis || '', 2000),
      proceduresPerformed: sanitizeString(parsed.body.proceduresPerformed || '', 2000),
      doctorNotes: sanitizeString(parsed.body.doctorNotes || '', 2000),
      visitDate,
      visibleToPatient: parsed.body.visibleToPatient !== false ? 1 : 0,
    };

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO dental_records (
           id, tenant_id, patient_id, doctor_id, appointment_id,
           medical_history, allergies, medications, chief_complaint, diagnosis,
           procedures_performed, doctor_notes, visit_date, visible_to_patient,
           created_by_user_id, updated_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        recordId,
        tenantId,
        patientId,
        doctorId,
        sanitizeString(parsed.body.appointmentId, 80) || null,
        snapshot.medicalHistory,
        snapshot.allergies,
        snapshot.medications,
        snapshot.chiefComplaint,
        snapshot.diagnosis,
        snapshot.proceduresPerformed,
        snapshot.doctorNotes,
        visitDate,
        snapshot.visibleToPatient,
        user.userId,
        user.userId,
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO dental_record_revisions (
           id, tenant_id, patient_id, dental_record_id, changed_by_user_id,
           change_type, previous_snapshot_json, new_snapshot_json, created_at
         ) VALUES (?, ?, ?, ?, ?, 'record_created', '{}', ?, ?)`,
      ).bind(randomId(), tenantId, patientId, recordId, user.userId, JSON.stringify(snapshot), now),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'dental_record.created',
      entityType: 'dental_record',
      entityId: recordId,
      metadata: { patientId },
      request,
    });

    return jsonResponse({ recordId }, 201);
  }

  const patientChartMatch = path.match(/^\/api\/clinic\/patients\/([A-Za-z0-9-]+)\/chart$/);
  if (patientChartMatch && method === 'GET') {
    const patientId = patientChartMatch[1]!;
    const teeth = await env.DB.prepare(
      'SELECT * FROM dental_charts WHERE tenant_id = ? AND patient_id = ? ORDER BY tooth_number ASC',
    )
      .bind(tenantId, patientId)
      .all();
    return jsonResponse({ teeth: teeth.results });
  }

  if (patientChartMatch && method === 'PUT') {
    if (user.role !== 'doctor' && user.role !== 'clinic_admin') {
      return errorResponse(
        'FORBIDDEN_CLINICAL_WRITE',
        'تحديث مخطط الأسنان مقتصر على الطبيب أو مدير العيادة.',
        'Receptionists cannot modify dental charts.',
        403,
      );
    }

    const patientId = patientChartMatch[1]!;
    const parsed = await parseJsonBody<{
      toothNumber?: number;
      condition?: ToothCondition;
      surface?: string;
      needsTreatment?: boolean;
      notes?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const toothNumber = Number(parsed.body.toothNumber);
    const condition = parsed.body.condition;
    if (!isValidFdiTooth(toothNumber) || !condition || !VALID_TOOTH_CONDITIONS.has(condition)) {
      return errorResponse(
        'INVALID_TOOTH_UPDATE',
        'رقم السن (نظام FDI من 11 إلى 48) أو الحالة غير صالحة.',
        'Valid FDI tooth number (11-48) and tooth condition are required.',
        400,
      );
    }

    const previous = await env.DB.prepare(
      'SELECT * FROM dental_charts WHERE tenant_id = ? AND patient_id = ? AND tooth_number = ? LIMIT 1',
    )
      .bind(tenantId, patientId, toothNumber)
      .first<Record<string, unknown>>();

    const surface = sanitizeString(parsed.body.surface || '', 40) || null;
    const needsTreatment = parsed.body.needsTreatment ? 1 : 0;
    const notes = sanitizeString(parsed.body.notes || '', 500);
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO dental_charts (
           id, tenant_id, patient_id, tooth_number, condition, surface, needs_treatment, notes, updated_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, patient_id, tooth_number) DO UPDATE SET
           condition = excluded.condition,
           surface = excluded.surface,
           needs_treatment = excluded.needs_treatment,
           notes = excluded.notes,
           updated_by_user_id = excluded.updated_by_user_id,
           updated_at = excluded.updated_at`,
      ).bind(
        randomId(),
        tenantId,
        patientId,
        toothNumber,
        condition,
        surface,
        needsTreatment,
        notes,
        user.userId,
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO dental_record_revisions (
           id, tenant_id, patient_id, tooth_number, changed_by_user_id,
           change_type, previous_snapshot_json, new_snapshot_json, created_at
         ) VALUES (?, ?, ?, ?, ?, 'tooth_chart_updated', ?, ?, ?)`,
      ).bind(
        randomId(),
        tenantId,
        patientId,
        toothNumber,
        user.userId,
        JSON.stringify(previous ?? {}),
        JSON.stringify({ toothNumber, condition, surface, needsTreatment, notes }),
        now,
      ),
    ]);

    return jsonResponse({ updated: true, toothNumber, condition });
  }

  // 8. Treatment Plans & Sessions
  if (path === '/api/clinic/treatment-plans' && method === 'GET') {
    const query =
      user.role === 'doctor' && user.doctorId
        ? `SELECT tp.*, p.full_name AS patient_name, d.full_name AS doctor_name
           FROM treatment_plans tp
           JOIN patients p ON p.tenant_id = tp.tenant_id AND p.id = tp.patient_id
           JOIN doctors d ON d.tenant_id = tp.tenant_id AND d.id = tp.doctor_id
           WHERE tp.tenant_id = ? AND tp.doctor_id = ?
           ORDER BY tp.created_at DESC`
        : `SELECT tp.*, p.full_name AS patient_name, d.full_name AS doctor_name
           FROM treatment_plans tp
           JOIN patients p ON p.tenant_id = tp.tenant_id AND p.id = tp.patient_id
           JOIN doctors d ON d.tenant_id = tp.tenant_id AND d.id = tp.doctor_id
           WHERE tp.tenant_id = ?
           ORDER BY tp.created_at DESC`;

    const plans =
      user.role === 'doctor' && user.doctorId
        ? await env.DB.prepare(query).bind(tenantId, user.doctorId).all<{ id: string }>()
        : await env.DB.prepare(query).bind(tenantId).all<{ id: string }>();

    const sessions = await env.DB.prepare(
      'SELECT * FROM treatment_sessions WHERE tenant_id = ? ORDER BY session_number ASC',
    )
      .bind(tenantId)
      .all<{ treatment_plan_id: string }>();

    const byPlan = new Map<string, unknown[]>();
    for (const s of sessions.results) {
      const list = byPlan.get(s.treatment_plan_id) ?? [];
      list.push(s);
      byPlan.set(s.treatment_plan_id, list);
    }

    return jsonResponse({
      treatmentPlans: plans.results.map((p) => ({
        ...p,
        sessions: byPlan.get(p.id) ?? [],
      })),
    });
  }

  if (path === '/api/clinic/treatment-plans' && method === 'POST') {
    if (user.role !== 'doctor' && user.role !== 'clinic_admin') {
      return errorResponse(
        'FORBIDDEN_CLINICAL_WRITE',
        'إنشاء خطط العلاج مقتصر على الطبيب أو مدير العيادة.',
        'Only doctors or clinic admins can create treatment plans.',
        403,
      );
    }

    const parsed = await parseJsonBody<{
      patientId?: string;
      doctorId?: string;
      title?: string;
      description?: string;
      estimatedTotalCents?: number;
      currency?: string;
      sessions?: Array<{
        title?: string;
        toothNumber?: number | null;
        plannedProcedure?: string;
        sessionDate?: string | null;
      }>;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const patientId = sanitizeString(parsed.body.patientId, 80);
    const link = await env.DB.prepare(
      "SELECT doctor_id FROM patient_doctor_links WHERE tenant_id = ? AND patient_id = ? AND status = 'active' LIMIT 1",
    )
      .bind(tenantId, patientId)
      .first<{ doctor_id: string }>();

    const doctorId =
      user.role === 'doctor' && user.doctorId
        ? user.doctorId
        : sanitizeString(parsed.body.doctorId, 80) || link?.doctor_id || '';
    const title = sanitizeString(parsed.body.title, 140);
    const description = sanitizeString(parsed.body.description || '', 1500);
    const estimatedTotalCents = Math.max(0, Math.floor(Number(parsed.body.estimatedTotalCents ?? 0)));
    const currency = sanitizeString(parsed.body.currency || 'EGP', 10).toUpperCase();

    if (!patientId || !doctorId || !title) {
      return errorResponse('INVALID_TREATMENT_PLAN', 'المريض والطبيب وعنوان الخطة مطلوبة.', 'Patient, doctor, and plan title are required.', 400);
    }

    const planId = randomId();
    const now = new Date().toISOString();
    const stmts = [
      env.DB.prepare(
        `INSERT INTO treatment_plans (
           id, tenant_id, patient_id, doctor_id, title, description, status, estimated_total_cents, currency,
           created_by_user_id, updated_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?)`,
      ).bind(
        planId,
        tenantId,
        patientId,
        doctorId,
        title,
        description,
        estimatedTotalCents,
        currency,
        user.userId,
        user.userId,
        now,
        now,
      ),
    ];

    const sessionsInput = Array.isArray(parsed.body.sessions) ? parsed.body.sessions : [];
    sessionsInput.forEach((s, idx) => {
      const sTitle = sanitizeString(s.title, 120);
      if (!sTitle) return;
      const tooth = s.toothNumber !== undefined && s.toothNumber !== null ? Number(s.toothNumber) : null;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO treatment_sessions (
             id, tenant_id, treatment_plan_id, session_number, title, tooth_number,
             planned_procedure, performed_procedure, status, session_date, notes,
             updated_by_user_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'pending', ?, '', ?, ?, ?)`,
        ).bind(
          randomId(),
          tenantId,
          planId,
          idx + 1,
          sTitle,
          tooth && isValidFdiTooth(tooth) ? tooth : null,
          sanitizeString(s.plannedProcedure || '', 500),
          s.sessionDate && isValidIsoDate(s.sessionDate) ? s.sessionDate : null,
          user.userId,
          now,
          now,
        ),
      );
    });

    await env.DB.batch(stmts);
    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'treatment_plan.created',
      entityType: 'treatment_plan',
      entityId: planId,
      metadata: { patientId, sessionsCount: sessionsInput.length },
      request,
    });

    return jsonResponse({ treatmentPlanId: planId }, 201);
  }

  const planSessionAddMatch = path.match(/^\/api\/clinic\/treatment-plans\/([A-Za-z0-9-]+)\/sessions$/);
  if (planSessionAddMatch && method === 'POST') {
    if (user.role !== 'doctor' && user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN_CLINICAL_WRITE', 'صلاحية الطبيب مطلوبة.', 'Doctor or clinic admin required.', 403);
    }
    const planId = planSessionAddMatch[1]!;
    const parsed = await parseJsonBody<{
      title?: string;
      toothNumber?: number | null;
      plannedProcedure?: string;
      sessionDate?: string | null;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const title = sanitizeString(parsed.body.title, 120);
    if (!title) {
      return errorResponse('TITLE_REQUIRED', 'عنوان الجلسة مطلوب.', 'Session title is required.', 400);
    }

    const maxSeq = await env.DB.prepare(
      'SELECT COALESCE(MAX(session_number), 0) AS maxNum FROM treatment_sessions WHERE tenant_id = ? AND treatment_plan_id = ?',
    )
      .bind(tenantId, planId)
      .first<{ maxNum: number }>();

    const sessionId = randomId();
    const now = new Date().toISOString();
    const tooth = parsed.body.toothNumber !== undefined && parsed.body.toothNumber !== null ? Number(parsed.body.toothNumber) : null;

    await env.DB.prepare(
      `INSERT INTO treatment_sessions (
         id, tenant_id, treatment_plan_id, session_number, title, tooth_number,
         planned_procedure, performed_procedure, status, session_date, notes,
         updated_by_user_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 'pending', ?, '', ?, ?, ?)`,
    )
      .bind(
        sessionId,
        tenantId,
        planId,
        (maxSeq?.maxNum ?? 0) + 1,
        title,
        tooth && isValidFdiTooth(tooth) ? tooth : null,
        sanitizeString(parsed.body.plannedProcedure || '', 500),
        parsed.body.sessionDate && isValidIsoDate(parsed.body.sessionDate) ? parsed.body.sessionDate : null,
        user.userId,
        now,
        now,
      )
      .run();

    return jsonResponse({ sessionId }, 201);
  }

  const sessionEditMatch = path.match(/^\/api\/clinic\/treatment-sessions\/([A-Za-z0-9-]+)$/);
  if (sessionEditMatch && method === 'PATCH') {
    if (user.role !== 'doctor' && user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN_CLINICAL_WRITE', 'صلاحية الطبيب مطلوبة.', 'Doctor or clinic admin required.', 403);
    }
    const sessionId = sessionEditMatch[1]!;
    const existing = await env.DB.prepare(
      'SELECT * FROM treatment_sessions WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, sessionId)
      .first<Record<string, unknown>>();
    if (!existing) {
      return errorResponse('SESSION_NOT_FOUND', 'الجلسة غير موجودة.', 'Treatment session not found.', 404);
    }

    const parsed = await parseJsonBody<{
      status?: 'pending' | 'scheduled' | 'completed' | 'cancelled';
      performedProcedure?: string;
      sessionDate?: string | null;
      notes?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const status = parsed.body.status || (existing.status as 'pending' | 'scheduled' | 'completed' | 'cancelled');
    const performedProcedure =
      parsed.body.performedProcedure !== undefined
        ? sanitizeString(parsed.body.performedProcedure, 1000)
        : (existing.performed_procedure as string);
    const sessionDate =
      parsed.body.sessionDate !== undefined
        ? parsed.body.sessionDate && isValidIsoDate(parsed.body.sessionDate)
          ? parsed.body.sessionDate
          : null
        : (existing.session_date as string | null);
    const notes = parsed.body.notes !== undefined ? sanitizeString(parsed.body.notes, 1000) : (existing.notes as string);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `UPDATE treatment_sessions
       SET status = ?, performed_procedure = ?, session_date = ?, notes = ?, updated_by_user_id = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
    )
      .bind(status, performedProcedure, sessionDate, notes, user.userId, now, tenantId, sessionId)
      .run();

    // Auto-advance parent treatment plan status based on sessions
    const planId = existing.treatment_plan_id as string;
    const allSessions = await env.DB.prepare(
      'SELECT status FROM treatment_sessions WHERE tenant_id = ? AND treatment_plan_id = ?',
    )
      .bind(tenantId, planId)
      .all<{ status: string }>();

    if (allSessions.results.length > 0) {
      const nonCancelled = allSessions.results.filter((s) => s.status !== 'cancelled');
      const completed = nonCancelled.filter((s) => s.status === 'completed');
      const nextPlanStatus =
        nonCancelled.length > 0 && completed.length === nonCancelled.length
          ? 'completed'
          : completed.length > 0 || nonCancelled.some((s) => s.status === 'scheduled')
            ? 'in_progress'
            : 'proposed';
      await env.DB.prepare(
        'UPDATE treatment_plans SET status = ?, updated_by_user_id = ?, updated_at = ? WHERE tenant_id = ? AND id = ?',
      )
        .bind(nextPlanStatus, user.userId, now, tenantId, planId)
        .run();
    }

    return jsonResponse({ updated: true, status });
  }

  // 9. Invoices, Manual Payments & Reversals (NO external payment gateways)
  if (path === '/api/clinic/invoices' && method === 'GET') {
    const invoices = await env.DB.prepare(
      `SELECT i.*, p.full_name AS patient_name, l.patient_code, d.full_name AS doctor_name
       FROM invoices i
       JOIN patients p ON p.tenant_id = i.tenant_id AND p.id = i.patient_id
       LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
       LEFT JOIN doctors d ON d.tenant_id = i.tenant_id AND d.id = i.doctor_id
       WHERE i.tenant_id = ?
       ORDER BY i.created_at DESC`,
    )
      .bind(tenantId)
      .all<{ id: string }>();

    const items = await env.DB.prepare(
      'SELECT * FROM invoice_items WHERE tenant_id = ? ORDER BY created_at ASC',
    )
      .bind(tenantId)
      .all<{ invoice_id: string }>();

    const payments = await env.DB.prepare(
      `SELECT py.*, pr.reason AS reversal_reason, pr.created_at AS reversed_at
       FROM payments py
       LEFT JOIN payment_reversals pr ON pr.tenant_id = py.tenant_id AND pr.payment_id = py.id
       WHERE py.tenant_id = ?
       ORDER BY py.paid_at DESC`,
    )
      .bind(tenantId)
      .all<{ invoice_id: string }>();

    const itemsMap = new Map<string, unknown[]>();
    for (const item of items.results) {
      const list = itemsMap.get(item.invoice_id) ?? [];
      list.push(item);
      itemsMap.set(item.invoice_id, list);
    }

    const paymentsMap = new Map<string, unknown[]>();
    for (const pay of payments.results) {
      const list = paymentsMap.get(pay.invoice_id) ?? [];
      list.push(pay);
      paymentsMap.set(pay.invoice_id, list);
    }

    return jsonResponse({
      invoices: invoices.results.map((inv) => ({
        ...inv,
        items: itemsMap.get(inv.id) ?? [],
        payments: paymentsMap.get(inv.id) ?? [],
      })),
    });
  }

  if (path === '/api/clinic/invoices' && method === 'POST') {
    if (user.role !== 'clinic_admin' && user.role !== 'receptionist') {
      return errorResponse(
        'FORBIDDEN_BILLING',
        'إنشاء الفواتير مقتصر على الإدارة وموظف الاستقبال.',
        'Invoice creation is restricted to clinic admin or receptionist.',
        403,
      );
    }

    const parsed = await parseJsonBody<{
      patientId?: string;
      doctorId?: string;
      treatmentPlanId?: string;
      discountCents?: number;
      currency?: string;
      dueDate?: string;
      isInstallment?: boolean;
      installmentCount?: number;
      notes?: string;
      items?: Array<{
        description?: string;
        toothNumber?: number | null;
        quantity?: number;
        unitPriceCents?: number;
      }>;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const patientId = sanitizeString(parsed.body.patientId, 80);
    const itemsInput = Array.isArray(parsed.body.items) ? parsed.body.items : [];
    if (!patientId || itemsInput.length === 0) {
      return errorResponse('INVALID_INVOICE', 'المريض وبنود الفاتورة مطلوبة.', 'Patient and at least one invoice item are required.', 400);
    }

    const patient = await env.DB.prepare(
      `SELECT p.id, p.user_id, l.doctor_id
       FROM patients p
       LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
       WHERE p.tenant_id = ? AND p.id = ?
       LIMIT 1`,
    )
      .bind(tenantId, patientId)
      .first<{ id: string; user_id: string | null; doctor_id: string | null }>();

    if (!patient) {
      return errorResponse('PATIENT_NOT_FOUND', 'المريض غير موجود.', 'Patient not found.', 404);
    }

    let subtotalCents = 0;
    const normalizedItems: Array<{
      description: string;
      toothNumber: number | null;
      quantity: number;
      unitPriceCents: number;
      lineTotalCents: number;
    }> = [];

    for (const item of itemsInput) {
      const description = sanitizeString(item.description, 200);
      const quantity = Math.max(1, Math.floor(Number(item.quantity ?? 1)));
      const unitPriceCents = Math.max(0, Math.floor(Number(item.unitPriceCents ?? 0)));
      if (!description) {
        return errorResponse('INVALID_ITEM', 'وصف البند مطلوب.', 'Invoice item description is required.', 400);
      }
      const lineTotalCents = quantity * unitPriceCents;
      subtotalCents += lineTotalCents;
      const tooth = item.toothNumber !== undefined && item.toothNumber !== null ? Number(item.toothNumber) : null;
      normalizedItems.push({
        description,
        toothNumber: tooth && isValidFdiTooth(tooth) ? tooth : null,
        quantity,
        unitPriceCents,
        lineTotalCents,
      });
    }

    const discountCents = Math.max(0, Math.min(subtotalCents, Math.floor(Number(parsed.body.discountCents ?? 0))));
    const totalCents = Math.max(0, subtotalCents - discountCents);
    const invoiceId = randomId();
    const invoiceNumber = generateCodePrefix('INV');
    const now = new Date().toISOString();
    const dueDate = parsed.body.dueDate && isValidIsoDate(parsed.body.dueDate) ? parsed.body.dueDate : null;
    const isInstallment = parsed.body.isInstallment ? 1 : 0;
    const installmentCount = Math.max(1, Math.min(48, Math.floor(Number(parsed.body.installmentCount ?? 1))));

    const stmts = [
      env.DB.prepare(
        `INSERT INTO invoices (
           id, tenant_id, patient_id, doctor_id, treatment_plan_id, invoice_number, status,
           subtotal_cents, discount_cents, total_cents, paid_cents, remaining_cents,
           currency, due_date, is_installment, installment_count, notes, created_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        invoiceId,
        tenantId,
        patientId,
        sanitizeString(parsed.body.doctorId, 80) || patient.doctor_id,
        sanitizeString(parsed.body.treatmentPlanId, 80) || null,
        invoiceNumber,
        totalCents === 0 ? 'paid' : 'unpaid',
        subtotalCents,
        discountCents,
        totalCents,
        totalCents,
        sanitizeString(parsed.body.currency || 'EGP', 10).toUpperCase(),
        dueDate,
        isInstallment,
        installmentCount,
        sanitizeString(parsed.body.notes || '', 500),
        user.userId,
        now,
        now,
      ),
      ...normalizedItems.map((it) =>
        env.DB.prepare(
          `INSERT INTO invoice_items (id, tenant_id, invoice_id, description, tooth_number, quantity, unit_price_cents, line_total_cents, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(randomId(), tenantId, invoiceId, it.description, it.toothNumber, it.quantity, it.unitPriceCents, it.lineTotalCents, now),
      ),
    ];

    await env.DB.batch(stmts);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'invoice.created',
      entityType: 'invoice',
      entityId: invoiceId,
      metadata: { invoiceNumber, totalCents },
      request,
    });

    return jsonResponse({ invoiceId, invoiceNumber, totalCents }, 201);
  }

  // Documented total correction on paid/partial invoice
  const invoiceEditMatch = path.match(/^\/api\/clinic\/invoices\/([A-Za-z0-9-]+)$/);
  if (invoiceEditMatch && method === 'PATCH') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'تصحيح إجمالي الفاتورة مقتصر على مدير العيادة.', 'Only clinic admin can adjust invoice totals.', 403);
    }
    const invoiceId = invoiceEditMatch[1]!;
    const existing = await env.DB.prepare(
      'SELECT * FROM invoices WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, invoiceId)
      .first<{
        id: string;
        total_cents: number;
        paid_cents: number;
        subtotal_cents: number;
        discount_cents: number;
      }>();

    if (!existing) {
      return errorResponse('INVOICE_NOT_FOUND', 'الفاتورة غير موجودة.', 'Invoice not found.', 404);
    }

    const parsed = await parseJsonBody<{
      discountCents?: number;
      correctionReason?: string;
      dueDate?: string | null;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const newDiscount =
      parsed.body.discountCents !== undefined
        ? Math.max(0, Math.min(existing.subtotal_cents, Math.floor(Number(parsed.body.discountCents))))
        : existing.discount_cents;
    const newTotal = Math.max(0, existing.subtotal_cents - newDiscount);
    const reason = sanitizeString(parsed.body.correctionReason, 300);

    if (existing.paid_cents > 0 && newTotal !== existing.total_cents && reason.length < 4) {
      return errorResponse(
        'CORRECTION_REASON_REQUIRED',
        'لا يمكن تعديل إجمالي فاتورة مدفوعة أو مدفوعة جزئيًا بدون تسجيل سبب تصحيح موثق.',
        'Modifying the total of a paid/partially paid invoice requires a documented correction reason.',
        400,
      );
    }
    if (newTotal < existing.paid_cents) {
      return errorResponse(
        'TOTAL_BELOW_PAID',
        'لا يمكن أن يكون الإجمالي الجديد أقل من المبلغ المدفوع فعليًا.',
        'New total cannot be less than already paid amount.',
        400,
      );
    }

    const remaining = newTotal - existing.paid_cents;
    const status = remaining === 0 ? 'paid' : existing.paid_cents > 0 ? 'partial' : 'unpaid';
    const now = new Date().toISOString();
    const dueDate =
      parsed.body.dueDate !== undefined
        ? parsed.body.dueDate && isValidIsoDate(parsed.body.dueDate)
          ? parsed.body.dueDate
          : null
        : undefined;

    const stmts = [
      env.DB.prepare(
        `UPDATE invoices
         SET discount_cents = ?, total_cents = ?, remaining_cents = ?, status = ?,
             due_date = COALESCE(?, due_date), updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      ).bind(newDiscount, newTotal, remaining, status, dueDate ?? null, now, tenantId, invoiceId),
    ];

    if (newTotal !== existing.total_cents) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO invoice_corrections (id, tenant_id, invoice_id, previous_total_cents, new_total_cents, reason, corrected_by_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(randomId(), tenantId, invoiceId, existing.total_cents, newTotal, reason || 'Manual discount adjustment', user.userId, now),
      );
    }

    await env.DB.batch(stmts);
    return jsonResponse({ updated: true, totalCents: newTotal, remainingCents: remaining, status });
  }

  // Record Manual Cash or Bank Transfer Payment
  const invoicePayMatch = path.match(/^\/api\/clinic\/invoices\/([A-Za-z0-9-]+)\/payments$/);
  if (invoicePayMatch && method === 'POST') {
    if (user.role !== 'clinic_admin' && user.role !== 'receptionist') {
      return errorResponse('FORBIDDEN_BILLING', 'تسجيل المدفوعات مقتصر على الإدارة والاستقبال.', 'Payment recording restricted to admin or receptionist.', 403);
    }

    const invoiceId = invoicePayMatch[1]!;
    const invoice = await env.DB.prepare(
      `SELECT i.*, p.user_id AS patient_user_id
       FROM invoices i
       JOIN patients p ON p.tenant_id = i.tenant_id AND p.id = i.patient_id
       WHERE i.tenant_id = ? AND i.id = ?
       LIMIT 1`,
    )
      .bind(tenantId, invoiceId)
      .first<{
        id: string;
        patient_id: string;
        patient_user_id: string | null;
        invoice_number: string;
        total_cents: number;
        paid_cents: number;
        remaining_cents: number;
        status: string;
      }>();

    if (!invoice) {
      return errorResponse('INVOICE_NOT_FOUND', 'الفاتورة غير موجودة.', 'Invoice not found.', 404);
    }
    if (invoice.status === 'void') {
      return errorResponse('INVOICE_VOID', 'لا يمكن تسجيل دفعة على فاتورة ملغاة.', 'Cannot record payment on void invoice.', 400);
    }

    const parsed = await parseJsonBody<{
      amountCents?: number;
      method?: 'cash' | 'bank_transfer';
      paymentType?: 'full' | 'partial' | 'installment';
      referenceNumber?: string;
      installmentNumber?: number | null;
      notes?: string;
      paidAt?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const amountCents = Math.floor(Number(parsed.body.amountCents ?? 0));
    const payMethod = parsed.body.method === 'bank_transfer' ? 'bank_transfer' : parsed.body.method === 'cash' ? 'cash' : null;
    const payType =
      parsed.body.paymentType === 'installment'
        ? 'installment'
        : parsed.body.paymentType === 'partial'
          ? 'partial'
          : 'full';

    if (!payMethod) {
      return errorResponse(
        'INVALID_PAYMENT_METHOD',
        'وسيلة الدفع المسموحة هي نقدي (cash) أو تحويل بنكي (bank_transfer) فقط.',
        'Allowed payment methods are manual cash or bank_transfer only.',
        400,
      );
    }
    if (amountCents <= 0 || amountCents > invoice.remaining_cents) {
      return errorResponse(
        'INVALID_PAYMENT_AMOUNT',
        'قيمة الدفعة يجب أن تكون أكبر من صفر وألا تتجاوز المبلغ المتبقي.',
        'Payment amount must be positive and cannot exceed remaining balance.',
        400,
      );
    }

    const newPaid = invoice.paid_cents + amountCents;
    const newRemaining = invoice.total_cents - newPaid;
    const newStatus = newRemaining === 0 ? 'paid' : 'partial';
    const paymentId = randomId();
    const now = new Date().toISOString();
    const paidAt = parsed.body.paidAt ? new Date(parsed.body.paidAt).toISOString() : now;

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO payments (
           id, tenant_id, invoice_id, patient_id, amount_cents, method, payment_type,
           reference_number, installment_number, notes, status, recorded_by_user_id, paid_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?)`,
      ).bind(
        paymentId,
        tenantId,
        invoiceId,
        invoice.patient_id,
        amountCents,
        payMethod,
        payType,
        sanitizeString(parsed.body.referenceNumber || '', 80) || null,
        parsed.body.installmentNumber ? Math.max(1, Math.floor(Number(parsed.body.installmentNumber))) : null,
        sanitizeString(parsed.body.notes || '', 300),
        user.userId,
        paidAt,
        now,
      ),
      env.DB.prepare(
        'UPDATE invoices SET paid_cents = ?, remaining_cents = ?, status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?',
      ).bind(newPaid, newRemaining, newStatus, now, tenantId, invoiceId),
    ]);

    if (invoice.patient_user_id) {
      await createNotification(env.DB, env, {
        tenantId,
        userId: invoice.patient_user_id,
        type: 'payment_recorded',
        titleAr: 'تم تسجيل دفعة مالية',
        titleEn: 'Payment Recorded',
        bodyAr: `تم تسجيل دفعة على الفاتورة ${invoice.invoice_number}. الحالة الحالية: ${newStatus}.`,
        bodyEn: `A payment was recorded on invoice ${invoice.invoice_number}. Status: ${newStatus}.`,
        pushSafeTitleAr: 'تحديث مالي في حسابك',
        pushSafeTitleEn: 'Billing update',
        pushSafeBodyAr: 'تم تسجيل معاملة مالية جديدة في ملفك بالعيادة.',
        pushSafeBodyEn: 'A billing transaction was recorded in your clinic account.',
        relatedEntityType: 'invoice',
        relatedEntityId: invoiceId,
      });
    }

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'payment.recorded',
      entityType: 'payment',
      entityId: paymentId,
      metadata: { invoiceId, amountCents, method: payMethod, payType },
      request,
    });

    return jsonResponse(
      { paymentId, paidCents: newPaid, remainingCents: newRemaining, status: newStatus },
      201,
    );
  }

  // Authorized Payment Reversal
  const paymentReverseMatch = path.match(/^\/api\/clinic\/payments\/([A-Za-z0-9-]+)\/reverse$/);
  if (paymentReverseMatch && method === 'POST') {
    if (user.role !== 'clinic_admin') {
      return errorResponse(
        'FORBIDDEN_REVERSAL',
        'عكس المدفوعات يتطلب صلاحية مدير العيادة.',
        'Payment reversals require Clinic Admin authorization.',
        403,
      );
    }

    const paymentId = paymentReverseMatch[1]!;
    const parsed = await parseJsonBody<{ reason?: string }>(request);
    if (!parsed.ok) return parsed.response;

    const reason = sanitizeString(parsed.body.reason, 400);
    if (reason.length < 4) {
      return errorResponse('REVERSAL_REASON_REQUIRED', 'يجب إدخال سبب واضح لعكس الدفعة.', 'A clear reversal reason is required.', 400);
    }

    const payment = await env.DB.prepare(
      'SELECT * FROM payments WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, paymentId)
      .first<{
        id: string;
        invoice_id: string;
        amount_cents: number;
        status: string;
      }>();

    if (!payment) {
      return errorResponse('PAYMENT_NOT_FOUND', 'الدفعة غير موجودة.', 'Payment not found.', 404);
    }
    if (payment.status === 'reversed') {
      return errorResponse('ALREADY_REVERSED', 'تم عكس هذه الدفعة مسبقًا.', 'This payment has already been reversed.', 409);
    }

    const invoice = await env.DB.prepare(
      'SELECT id, total_cents, paid_cents FROM invoices WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(tenantId, payment.invoice_id)
      .first<{ id: string; total_cents: number; paid_cents: number }>();

    if (!invoice) {
      return errorResponse('INVOICE_NOT_FOUND', 'الفاتورة غير موجودة.', 'Invoice not found.', 404);
    }

    const newPaid = Math.max(0, invoice.paid_cents - payment.amount_cents);
    const newRemaining = Math.max(0, invoice.total_cents - newPaid);
    const newStatus = newPaid === 0 ? 'unpaid' : newRemaining === 0 ? 'paid' : 'partial';
    const reversalId = randomId();
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare("UPDATE payments SET status = 'reversed' WHERE tenant_id = ? AND id = ?").bind(tenantId, paymentId),
      env.DB.prepare(
        `INSERT INTO payment_reversals (id, tenant_id, payment_id, invoice_id, amount_cents, reason, reversed_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(reversalId, tenantId, paymentId, invoice.id, payment.amount_cents, reason, user.userId, now),
      env.DB.prepare(
        'UPDATE invoices SET paid_cents = ?, remaining_cents = ?, status = ?, updated_at = ? WHERE tenant_id = ? AND id = ?',
      ).bind(newPaid, newRemaining, newStatus, now, tenantId, invoice.id),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: 'payment.reversed',
      entityType: 'payment_reversal',
      entityId: reversalId,
      metadata: { paymentId, invoiceId: invoice.id, amountCents: payment.amount_cents, reason },
      request,
    });

    return jsonResponse({
      reversalId,
      paidCents: newPaid,
      remainingCents: newRemaining,
      status: newStatus,
    });
  }

  // 10. Clinic Audit Logs
  if (path === '/api/clinic/audit-logs' && method === 'GET') {
    if (user.role !== 'clinic_admin') {
      return errorResponse('FORBIDDEN', 'سجل العمليات مقتصر على مدير العيادة.', 'Clinic Admin access required.', 403);
    }
    const logs = await env.DB.prepare(
      `SELECT a.*, u.full_name AS actor_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.tenant_id = ?
       ORDER BY a.created_at DESC
       LIMIT 120`,
    )
      .bind(tenantId)
      .all();

    return jsonResponse({ logs: logs.results });
  }

  return null;
}
