import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import type { Locale } from '../../shared/types.ts';
import {
  checkRateLimit,
  createNotification,
  recordLoginAttempt,
  verifyClinicSubscriptionPolicy,
  writeAuditLog,
} from '../core/auth.ts';
import { hashPassword, randomId } from '../core/crypto.ts';
import {
  errorResponse,
  getClientIp,
  isValidEmail,
  isValidIsoDate,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../core/http.ts';

export async function handlePublicRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  const method = request.method.toUpperCase();

  // Match /api/public/clinic/:slug/doctor/:doctorCode
  const doctorMatch = path.match(/^\/api\/public\/clinic\/([a-z0-9-]+)\/doctor\/([A-Za-z0-9_-]+)$/);
  if (doctorMatch && method === 'GET') {
    const clinicSlug = doctorMatch[1]!;
    const doctorCode = doctorMatch[2]!;

    const clinic = await env.DB.prepare(
      `SELECT c.id, c.tenant_id, c.slug, c.name, c.phone, c.email, c.address, c.logo_url, c.default_locale, c.is_active
       FROM clinics c
       WHERE c.slug = ?
       LIMIT 1`,
    )
      .bind(clinicSlug)
      .first<{
        id: string;
        tenant_id: string;
        slug: string;
        name: string;
        phone: string | null;
        email: string | null;
        address: string | null;
        logo_url: string | null;
        default_locale: Locale;
        is_active: number;
      }>();

    if (!clinic) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const subBlock = await verifyClinicSubscriptionPolicy(env.DB, clinic.tenant_id, false);
    if (subBlock) return subBlock;

    const doctor = await env.DB.prepare(
      `SELECT id, doctor_code, full_name, specialty_ar, specialty_en, work_schedule_json, slot_duration_minutes, is_active
       FROM doctors
       WHERE tenant_id = ? AND doctor_code = ? AND is_active = 1
       LIMIT 1`,
    )
      .bind(clinic.tenant_id, doctorCode)
      .first<{
        id: string;
        doctor_code: string;
        full_name: string;
        specialty_ar: string;
        specialty_en: string;
        work_schedule_json: string;
        slot_duration_minutes: number;
        is_active: number;
      }>();

    if (!doctor) {
      return errorResponse(
        'DOCTOR_NOT_FOUND',
        'الطبيب غير موجود أو غير متاح في هذه العيادة.',
        'Doctor not found or inactive in this clinic.',
        404,
      );
    }

    return jsonResponse({
      clinic: {
        id: clinic.id,
        slug: clinic.slug,
        name: clinic.name,
        phone: clinic.phone,
        email: clinic.email,
        address: clinic.address,
        logoUrl: clinic.logo_url,
        defaultLocale: clinic.default_locale,
      },
      doctor: {
        id: doctor.id,
        doctorCode: doctor.doctor_code,
        fullName: doctor.full_name,
        specialtyAr: doctor.specialty_ar,
        specialtyEn: doctor.specialty_en,
        workScheduleJson: doctor.work_schedule_json,
        slotDurationMinutes: doctor.slot_duration_minutes,
      },
    });
  }

  // Match /api/public/clinic/:slug
  const clinicMatch = path.match(/^\/api\/public\/clinic\/([a-z0-9-]+)$/);
  if (clinicMatch && method === 'GET') {
    const clinicSlug = clinicMatch[1]!;
    const clinic = await env.DB.prepare(
      `SELECT c.id, c.tenant_id, c.slug, c.name, c.phone, c.email, c.address, c.logo_url, c.default_locale, c.is_active
       FROM clinics c
       WHERE c.slug = ?
       LIMIT 1`,
    )
      .bind(clinicSlug)
      .first<{
        id: string;
        tenant_id: string;
        slug: string;
        name: string;
        phone: string | null;
        email: string | null;
        address: string | null;
        logo_url: string | null;
        default_locale: Locale;
        is_active: number;
      }>();

    if (!clinic) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const subBlock = await verifyClinicSubscriptionPolicy(env.DB, clinic.tenant_id, false);
    if (subBlock) return subBlock;

    const doctors = await env.DB.prepare(
      `SELECT id, doctor_code, full_name, specialty_ar, specialty_en, slot_duration_minutes
       FROM doctors
       WHERE tenant_id = ? AND is_active = 1
       ORDER BY full_name ASC`,
    )
      .bind(clinic.tenant_id)
      .all<{
        id: string;
        doctor_code: string;
        full_name: string;
        specialty_ar: string;
        specialty_en: string;
        slot_duration_minutes: number;
      }>();

    return jsonResponse({
      clinic: {
        id: clinic.id,
        slug: clinic.slug,
        name: clinic.name,
        phone: clinic.phone,
        email: clinic.email,
        address: clinic.address,
        logoUrl: clinic.logo_url,
        defaultLocale: clinic.default_locale,
      },
      doctors: doctors.results.map((d) => ({
        id: d.id,
        doctorCode: d.doctor_code,
        fullName: d.full_name,
        specialtyAr: d.specialty_ar,
        specialtyEn: d.specialty_en,
        slotDurationMinutes: d.slot_duration_minutes,
      })),
    });
  }

  // Self-registration from public clinic or doctor link -> Pending Approval
  if (path === '/api/public/register-patient' && method === 'POST') {
    const parsed = await parseJsonBody<{
      clinicSlug?: string;
      doctorCode?: string;
      fullName?: string;
      email?: string;
      password?: string;
      phone?: string;
      dateOfBirth?: string;
      gender?: 'male' | 'female' | 'other';
      address?: string;
      allergiesSummary?: string;
      medicalHistorySummary?: string;
      locale?: Locale;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const ip = getClientIp(request);
    const allowed = await checkRateLimit(env.DB, 'patient_self_register', ip, 15, 15);
    if (!allowed) {
      return errorResponse(
        'RATE_LIMITED',
        'تم تجاوز حد محاولات التسجيل مؤقتًا.',
        'Too many registration attempts. Please try again later.',
        429,
      );
    }

    const clinicSlug = sanitizeString(parsed.body.clinicSlug, 80).toLowerCase();
    const doctorCode = sanitizeString(parsed.body.doctorCode, 60);
    const fullName = sanitizeString(parsed.body.fullName, 120);
    const email = sanitizeString(parsed.body.email, 180).toLowerCase();
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    const phone = sanitizeString(parsed.body.phone, 40);
    const dateOfBirth = sanitizeString(parsed.body.dateOfBirth, 20);
    const gender =
      parsed.body.gender === 'male' || parsed.body.gender === 'female' || parsed.body.gender === 'other'
        ? parsed.body.gender
        : null;
    const address = sanitizeString(parsed.body.address, 240) || null;
    const allergiesSummary = sanitizeString(parsed.body.allergiesSummary, 500);
    const medicalHistorySummary = sanitizeString(parsed.body.medicalHistorySummary, 1000);
    const locale: Locale = parsed.body.locale === 'en' ? 'en' : 'ar';

    if (!clinicSlug) {
      return errorResponse('CLINIC_REQUIRED', 'معرف العيادة مطلوب.', 'Clinic slug is required.', 400);
    }
    if (fullName.length < 2) {
      return errorResponse('INVALID_NAME', 'الاسم الكامل مطلوب.', 'Full name is required.', 400);
    }
    if (!isValidEmail(email)) {
      return errorResponse('INVALID_EMAIL', 'البريد الإلكتروني غير صالح.', 'Valid email is required.', 400);
    }
    if (password.length < 8 || password.length > 128) {
      return errorResponse(
        'WEAK_PASSWORD',
        'كلمة المرور يجب أن تكون 8 أحرف على الأقل.',
        'Password must be at least 8 characters.',
        400,
      );
    }
    if (phone.length < 6) {
      return errorResponse('INVALID_PHONE', 'رقم الهاتف مطلوب.', 'Phone number is required.', 400);
    }
    if (dateOfBirth && !isValidIsoDate(dateOfBirth)) {
      return errorResponse('INVALID_DOB', 'تاريخ الميلاد غير صالح.', 'Invalid date of birth.', 400);
    }

    const clinic = await env.DB.prepare(
      'SELECT id, tenant_id, name, slug FROM clinics WHERE slug = ? LIMIT 1',
    )
      .bind(clinicSlug)
      .first<{ id: string; tenant_id: string; name: string; slug: string }>();

    if (!clinic) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const subBlock = await verifyClinicSubscriptionPolicy(env.DB, clinic.tenant_id, true);
    if (subBlock) return subBlock;

    let requestedDoctorId: string | null = null;
    let registrationSource: 'clinic_link' | 'doctor_link' = 'clinic_link';

    if (doctorCode) {
      const doctor = await env.DB.prepare(
        'SELECT id FROM doctors WHERE tenant_id = ? AND doctor_code = ? AND is_active = 1 LIMIT 1',
      )
        .bind(clinic.tenant_id, doctorCode)
        .first<{ id: string }>();
      if (!doctor) {
        return errorResponse(
          'DOCTOR_NOT_IN_CLINIC',
          'الطبيب المحدد غير تابع لهذه العيادة أو غير نشط.',
          'Specified doctor does not belong to this clinic or is inactive.',
          404,
        );
      }
      requestedDoctorId = doctor.id;
      registrationSource = 'doctor_link';
    }

    const existingUser = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
      .bind(email)
      .first<{ id: string }>();

    if (existingUser) {
      await recordLoginAttempt(env.DB, 'patient_self_register', ip, false);
      return errorResponse(
        'EMAIL_IN_USE',
        'البريد الإلكتروني مسجل مسبقًا.',
        'Email address is already registered.',
        409,
      );
    }

    const { hashHex, saltHex } = await hashPassword(password);
    const userId = randomId();
    const roleId = randomId();
    const patientId = randomId();
    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).bind(userId, email, hashHex, saltHex, fullName, phone, locale, now, now),
      env.DB.prepare(
        `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, 'patient', ?, 1, ?, ?)`,
      ).bind(roleId, userId, clinic.tenant_id, now, now),
      env.DB.prepare(
        `INSERT INTO patients (
           id, tenant_id, user_id, full_name, phone, email, date_of_birth, gender, address,
           medical_history_summary, allergies_summary, approval_status, registration_source,
           requested_doctor_id, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, 1, ?, ?)`,
      ).bind(
        patientId,
        clinic.tenant_id,
        userId,
        fullName,
        phone,
        email,
        dateOfBirth || null,
        gender,
        address,
        medicalHistorySummary,
        allergiesSummary,
        registrationSource,
        requestedDoctorId,
        now,
        now,
      ),
    ]);

    // Notify clinic admins and receptionists
    const staffUsers = await env.DB.prepare(
      `SELECT user_id FROM user_roles
       WHERE tenant_id = ? AND role_code IN ('clinic_admin', 'receptionist') AND is_active = 1`,
    )
      .bind(clinic.tenant_id)
      .all<{ user_id: string }>();

    for (const staff of staffUsers.results) {
      await createNotification(env.DB, env, {
        tenantId: clinic.tenant_id,
        userId: staff.user_id,
        type: 'patient_registration_pending',
        titleAr: 'طلب تسجيل مريض جديد',
        titleEn: 'New Patient Registration Request',
        bodyAr: `طلب المريض ${fullName} الانضمام إلى العيادة وبانتظار المراجعة والموافقة.`,
        bodyEn: `${fullName} submitted a patient registration request awaiting clinic approval.`,
        pushSafeTitleAr: 'طلب تسجيل جديد',
        pushSafeTitleEn: 'New registration request',
        pushSafeBodyAr: 'يوجد طلب انضمام جديد بانتظار المراجعة في لوحة العيادة.',
        pushSafeBodyEn: 'A new registration request is waiting for clinic review.',
        relatedEntityType: 'patient',
        relatedEntityId: patientId,
      });
    }

    await writeAuditLog(env.DB, {
      tenantId: clinic.tenant_id,
      actorUserId: userId,
      actorRole: 'patient',
      action: 'patient.self_registered',
      entityType: 'patient',
      entityId: patientId,
      metadata: { registrationSource, requestedDoctorId },
      request,
    });

    return jsonResponse(
      {
        patientId,
        approvalStatus: 'pending_approval',
        clinicName: clinic.name,
        clinicSlug: clinic.slug,
      },
      201,
    );
  }

  return null;
}
