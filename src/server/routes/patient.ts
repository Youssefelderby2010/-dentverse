import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import {
  authenticateRequest,
  verifyClinicSubscriptionPolicy,
  verifyCsrfForMutation,
  writeAuditLog,
} from '../core/auth.ts';
import { hashPassword, randomId, sha256Hex } from '../core/crypto.ts';
import {
  errorResponse,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../core/http.ts';

export async function handlePatientRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  const method = request.method.toUpperCase();

  // Accept patient invitation token to set password
  if (path === '/api/patient/invitations/accept' && method === 'POST') {
    const parsed = await parseJsonBody<{ token?: string; password?: string }>(request);
    if (!parsed.ok) return parsed.response;

    const rawToken = sanitizeString(parsed.body.token, 200);
    const password = typeof parsed.body.password === 'string' ? parsed.body.password : '';
    if (!rawToken || password.length < 8) {
      return errorResponse(
        'INVALID_INVITATION_INPUT',
        'الرمز وكلمة المرور (8 أحرف على الأقل) مطلوبان.',
        'Valid invitation token and 8+ character password are required.',
        400,
      );
    }

    const tokenHash = await sha256Hex(rawToken);
    const invite = await env.DB.prepare(
      `SELECT id, tenant_id, patient_id, expires_at, used_at
       FROM patient_invitations
       WHERE token_hash = ?
       LIMIT 1`,
    )
      .bind(tokenHash)
      .first<{
        id: string;
        tenant_id: string;
        patient_id: string;
        expires_at: string;
        used_at: string | null;
      }>();

    if (!invite || invite.used_at !== null || Date.parse(invite.expires_at) <= Date.now()) {
      return errorResponse(
        'INVITATION_INVALID',
        'رابط الدعوة غير صالح أو منتهي الصلاحية.',
        'Invitation token is invalid or expired.',
        400,
      );
    }

    const patient = await env.DB.prepare(
      'SELECT id, user_id, full_name, email, phone FROM patients WHERE tenant_id = ? AND id = ? LIMIT 1',
    )
      .bind(invite.tenant_id, invite.patient_id)
      .first<{
        id: string;
        user_id: string | null;
        full_name: string;
        email: string | null;
        phone: string;
      }>();

    if (!patient || !patient.email) {
      return errorResponse(
        'PATIENT_EMAIL_MISSING',
        'لا يوجد بريد إلكتروني مرتبط بملف المريض.',
        'Patient profile has no email address.',
        400,
      );
    }

    const { hashHex, saltHex } = await hashPassword(password);
    const now = new Date().toISOString();

    if (patient.user_id) {
      await env.DB.prepare(
        'UPDATE users SET password_hash = ?, password_salt = ?, updated_at = ? WHERE id = ?',
      )
        .bind(hashHex, saltHex, now, patient.user_id)
        .run();
    } else {
      const userId = randomId();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'ar', 1, ?, ?)`,
        ).bind(userId, patient.email.toLowerCase(), hashHex, saltHex, patient.full_name, patient.phone, now, now),
        env.DB.prepare(
          `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
           VALUES (?, ?, 'patient', ?, 1, ?, ?)`,
        ).bind(randomId(), userId, invite.tenant_id, now, now),
        env.DB.prepare('UPDATE patients SET user_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?').bind(
          userId,
          now,
          patient.id,
          invite.tenant_id,
        ),
      ]);
    }

    await env.DB.prepare('UPDATE patient_invitations SET used_at = ? WHERE id = ?')
      .bind(now, invite.id)
      .run();

    await writeAuditLog(env.DB, {
      tenantId: invite.tenant_id,
      actorUserId: patient.user_id,
      actorRole: 'patient',
      action: 'patient.invitation_accepted',
      entityType: 'patient',
      entityId: patient.id,
      request,
    });

    return jsonResponse({ activated: true });
  }

  if (!path.startsWith('/api/patient/')) {
    return null;
  }

  const auth = await authenticateRequest(request, env);
  if (!auth.ok) return auth.response;

  if (auth.user.role !== 'patient' || !auth.user.tenantId || !auth.user.patientId) {
    return errorResponse(
      'FORBIDDEN_PATIENT_PORTAL',
      'بوابة المريض متاحة لحسابات المرضى فقط.',
      'Patient portal access is restricted to patient accounts.',
      403,
    );
  }

  if (method !== 'GET' && method !== 'HEAD') {
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;
  }

  const subBlock = await verifyClinicSubscriptionPolicy(env.DB, auth.user.tenantId, false);
  if (subBlock) return subBlock;

  if (path === '/api/patient/portal' && method === 'GET') {
    const patient = await env.DB.prepare(
      `SELECT
         p.*,
         l.doctor_id,
         l.patient_code,
         d.full_name AS doctor_name,
         d.doctor_code,
         d.specialty_ar AS doctor_specialty_ar,
         d.specialty_en AS doctor_specialty_en,
         d.work_schedule_json AS doctor_schedule_json
       FROM patients p
       LEFT JOIN patient_doctor_links l ON l.tenant_id = p.tenant_id AND l.patient_id = p.id AND l.status = 'active'
       LEFT JOIN doctors d ON d.tenant_id = p.tenant_id AND d.id = l.doctor_id
       WHERE p.tenant_id = ? AND p.id = ?
       LIMIT 1`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .first<Record<string, unknown>>();

    if (!patient) {
      return errorResponse('PATIENT_NOT_FOUND', 'ملف المريض غير موجود.', 'Patient profile not found.', 404);
    }

    const clinic = await env.DB.prepare(
      'SELECT id, slug, name, phone, email, address FROM clinics WHERE tenant_id = ? LIMIT 1',
    )
      .bind(auth.user.tenantId)
      .first();

    // Zero medical access before clinic approval
    if (patient.approval_status !== 'approved') {
      return jsonResponse({
        clinic,
        patient,
        approved: false,
        appointments: [],
        dentalRecords: [],
        dentalChart: [],
        treatmentPlans: [],
        invoices: [],
        payments: [],
      });
    }

    const appointments = await env.DB.prepare(
      `SELECT a.*, d.full_name AS doctor_name
       FROM appointments a
       JOIN doctors d ON d.tenant_id = a.tenant_id AND d.id = a.doctor_id
       WHERE a.tenant_id = ? AND a.patient_id = ?
       ORDER BY a.appointment_date DESC, a.start_time DESC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all();

    const dentalRecords = await env.DB.prepare(
      `SELECT r.id, r.visit_date, r.chief_complaint, r.diagnosis, r.procedures_performed,
              r.allergies, r.medications, r.doctor_notes, r.created_at, d.full_name AS doctor_name
       FROM dental_records r
       JOIN doctors d ON d.tenant_id = r.tenant_id AND d.id = r.doctor_id
       WHERE r.tenant_id = ? AND r.patient_id = ? AND r.visible_to_patient = 1
       ORDER BY r.visit_date DESC, r.created_at DESC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all();

    const dentalChart = await env.DB.prepare(
      `SELECT tooth_number, condition, surface, needs_treatment, notes, updated_at
       FROM dental_charts
       WHERE tenant_id = ? AND patient_id = ?
       ORDER BY tooth_number ASC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all();

    const plans = await env.DB.prepare(
      `SELECT tp.*, d.full_name AS doctor_name
       FROM treatment_plans tp
       JOIN doctors d ON d.tenant_id = tp.tenant_id AND d.id = tp.doctor_id
       WHERE tp.tenant_id = ? AND tp.patient_id = ?
       ORDER BY tp.created_at DESC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all<{ id: string }>();

    const planIds = plans.results.map((p) => p.id);
    const sessionsByPlan = new Map<string, unknown[]>();
    if (planIds.length > 0) {
      const sessions = await env.DB.prepare(
        `SELECT ts.*
         FROM treatment_sessions ts
         JOIN treatment_plans tp ON tp.tenant_id = ts.tenant_id AND tp.id = ts.treatment_plan_id
         WHERE ts.tenant_id = ? AND tp.patient_id = ?
         ORDER BY ts.session_number ASC`,
      )
        .bind(auth.user.tenantId, auth.user.patientId)
        .all<{ treatment_plan_id: string }>();
      for (const s of sessions.results) {
        const list = sessionsByPlan.get(s.treatment_plan_id) ?? [];
        list.push(s);
        sessionsByPlan.set(s.treatment_plan_id, list);
      }
    }

    const treatmentPlans = plans.results.map((p) => ({
      ...p,
      sessions: sessionsByPlan.get(p.id) ?? [],
    }));

    const invoices = await env.DB.prepare(
      `SELECT i.*, d.full_name AS doctor_name
       FROM invoices i
       LEFT JOIN doctors d ON d.tenant_id = i.tenant_id AND d.id = i.doctor_id
       WHERE i.tenant_id = ? AND i.patient_id = ?
       ORDER BY i.created_at DESC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all<{ id: string }>();

    const itemsRes = await env.DB.prepare(
      `SELECT ii.*
       FROM invoice_items ii
       JOIN invoices i ON i.tenant_id = ii.tenant_id AND i.id = ii.invoice_id
       WHERE ii.tenant_id = ? AND i.patient_id = ?`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all<{ invoice_id: string }>();

    const paymentsRes = await env.DB.prepare(
      `SELECT p.*, pr.reason AS reversal_reason, pr.created_at AS reversed_at
       FROM payments p
       LEFT JOIN payment_reversals pr ON pr.tenant_id = p.tenant_id AND pr.payment_id = p.id
       WHERE p.tenant_id = ? AND p.patient_id = ?
       ORDER BY p.paid_at DESC`,
    )
      .bind(auth.user.tenantId, auth.user.patientId)
      .all<{ invoice_id: string }>();

    const itemsByInv = new Map<string, unknown[]>();
    for (const item of itemsRes.results) {
      const arr = itemsByInv.get(item.invoice_id) ?? [];
      arr.push(item);
      itemsByInv.set(item.invoice_id, arr);
    }

    const paymentsByInv = new Map<string, unknown[]>();
    for (const pay of paymentsRes.results) {
      const arr = paymentsByInv.get(pay.invoice_id) ?? [];
      arr.push(pay);
      paymentsByInv.set(pay.invoice_id, arr);
    }

    return jsonResponse({
      clinic,
      patient,
      approved: true,
      appointments: appointments.results,
      dentalRecords: dentalRecords.results,
      dentalChart: dentalChart.results,
      treatmentPlans,
      invoices: invoices.results.map((inv) => ({
        ...inv,
        items: itemsByInv.get(inv.id) ?? [],
        payments: paymentsByInv.get(inv.id) ?? [],
      })),
      payments: paymentsRes.results,
    });
  }

  return null;
}
