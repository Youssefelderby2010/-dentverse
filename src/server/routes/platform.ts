import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import type { Locale } from '../../shared/types.ts';
import {
  authenticateRequest,
  verifyCsrfForMutation,
  writeAuditLog,
} from '../core/auth.ts';
import { hashPassword, randomId } from '../core/crypto.ts';
import {
  errorResponse,
  isValidEmail,
  isValidSlug,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../core/http.ts';

function requirePlatformOwner(role: string): Response | null {
  if (role !== 'platform_owner') {
    return errorResponse(
      'FORBIDDEN_PLATFORM_OWNER',
      'هذه الصلاحية مخصصة لمالك المنصة فقط.',
      'Access restricted to Platform Owner.',
      403,
    );
  }
  return null;
}

export async function handlePlatformRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  if (!path.startsWith('/api/platform/')) {
    return null;
  }

  const method = request.method.toUpperCase();
  const auth = await authenticateRequest(request, env);
  if (!auth.ok) return auth.response;

  const ownerCheck = requirePlatformOwner(auth.user.role);
  if (ownerCheck) return ownerCheck;

  if (method !== 'GET' && method !== 'HEAD') {
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;
  }

  if (path === '/api/platform/overview' && method === 'GET') {
    const clinicStats = await env.DB.prepare(
      `SELECT
         COUNT(*) AS totalClinics,
         SUM(CASE WHEN c.is_active = 1 AND t.status = 'active' THEN 1 ELSE 0 END) AS activeClinics,
         SUM(CASE WHEN c.is_active = 0 OR t.status = 'suspended' THEN 1 ELSE 0 END) AS suspendedClinics,
         SUM(CASE WHEN t.status = 'trial' THEN 1 ELSE 0 END) AS trialClinics
       FROM clinics c
       JOIN tenants t ON t.id = c.tenant_id`,
    ).first<{
      totalClinics: number;
      activeClinics: number | null;
      suspendedClinics: number | null;
      trialClinics: number | null;
    }>();

    const doctorCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM doctors').first<{ cnt: number }>();
    const patientCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM patients').first<{ cnt: number }>();
    const subStats = await env.DB.prepare(
      `SELECT
         SUM(CASE WHEN status IN ('active', 'trialing') THEN 1 ELSE 0 END) AS activeSubscriptions,
         SUM(CASE WHEN status IN ('expired', 'suspended') THEN 1 ELSE 0 END) AS inactiveSubscriptions
       FROM subscriptions`,
    ).first<{
      activeSubscriptions: number | null;
      inactiveSubscriptions: number | null;
    }>();

    return jsonResponse({
      totalClinics: clinicStats?.totalClinics ?? 0,
      activeClinics: clinicStats?.activeClinics ?? 0,
      suspendedClinics: clinicStats?.suspendedClinics ?? 0,
      trialClinics: clinicStats?.trialClinics ?? 0,
      totalDoctors: doctorCount?.cnt ?? 0,
      totalPatients: patientCount?.cnt ?? 0,
      activeSubscriptions: subStats?.activeSubscriptions ?? 0,
      inactiveSubscriptions: subStats?.inactiveSubscriptions ?? 0,
    });
  }

  // Plans management
  if (path === '/api/platform/plans' && method === 'GET') {
    const plans = await env.DB.prepare(
      `SELECT id, code, name_ar, name_en, billing_cycle, price_cents, currency, trial_days,
              max_doctors, max_patients, features_json, is_active, created_at, updated_at
       FROM subscription_plans
       ORDER BY price_cents ASC, created_at ASC`,
    ).all();
    return jsonResponse({ plans: plans.results });
  }

  if (path === '/api/platform/plans' && method === 'POST') {
    const parsed = await parseJsonBody<{
      code?: string;
      nameAr?: string;
      nameEn?: string;
      billingCycle?: 'trial' | 'monthly' | 'yearly';
      priceCents?: number;
      currency?: string;
      trialDays?: number;
      maxDoctors?: number;
      maxPatients?: number;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const code = sanitizeString(parsed.body.code, 40).toLowerCase();
    const nameAr = sanitizeString(parsed.body.nameAr, 100);
    const nameEn = sanitizeString(parsed.body.nameEn, 100);
    const billingCycle = parsed.body.billingCycle;
    const priceCents = Number(parsed.body.priceCents ?? 0);
    const currency = sanitizeString(parsed.body.currency || 'EGP', 10).toUpperCase();
    const trialDays = Number(parsed.body.trialDays ?? 14);
    const maxDoctors = Number(parsed.body.maxDoctors ?? 5);
    const maxPatients = Number(parsed.body.maxPatients ?? 500);

    if (!isValidSlug(code)) {
      return errorResponse('INVALID_PLAN_CODE', 'رمز الخطة غير صالح.', 'Valid plan code slug is required.', 400);
    }
    if (!nameAr || !nameEn) {
      return errorResponse('PLAN_NAME_REQUIRED', 'اسم الخطة بالعربية والإنجليزية مطلوب.', 'Plan name in Arabic and English is required.', 400);
    }
    if (billingCycle !== 'trial' && billingCycle !== 'monthly' && billingCycle !== 'yearly') {
      return errorResponse('INVALID_BILLING_CYCLE', 'دورة الفوترة غير صالحة.', 'Invalid billing cycle.', 400);
    }
    if (!Number.isInteger(priceCents) || priceCents < 0) {
      return errorResponse('INVALID_PRICE', 'السعر غير صالح.', 'Price must be a non-negative integer in cents.', 400);
    }
    if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) {
      return errorResponse('INVALID_TRIAL_DAYS', 'مدة التجربة غير صالحة.', 'Invalid trial days.', 400);
    }

    const planId = randomId();
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO subscription_plans (
         id, code, name_ar, name_en, billing_cycle, price_cents, currency, trial_days,
         max_doctors, max_patients, features_json, is_active, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', 1, ?, ?)`,
    )
      .bind(
        planId,
        code,
        nameAr,
        nameEn,
        billingCycle,
        priceCents,
        currency,
        trialDays,
        Math.max(1, maxDoctors),
        Math.max(1, maxPatients),
        now,
        now,
      )
      .run();

    await writeAuditLog(env.DB, {
      tenantId: null,
      actorUserId: auth.user.userId,
      actorRole: auth.user.role,
      action: 'platform.plan_created',
      entityType: 'subscription_plan',
      entityId: planId,
      metadata: { code, billingCycle, priceCents, trialDays },
      request,
    });

    return jsonResponse({ planId }, 201);
  }

  const planMatch = path.match(/^\/api\/platform\/plans\/([A-Za-z0-9-]+)$/);
  if (planMatch && method === 'PATCH') {
    const planId = planMatch[1]!;
    const parsed = await parseJsonBody<{
      nameAr?: string;
      nameEn?: string;
      priceCents?: number;
      trialDays?: number;
      maxDoctors?: number;
      maxPatients?: number;
      isActive?: boolean;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const existing = await env.DB.prepare('SELECT * FROM subscription_plans WHERE id = ? LIMIT 1')
      .bind(planId)
      .first<Record<string, unknown>>();
    if (!existing) {
      return errorResponse('PLAN_NOT_FOUND', 'الخطة غير موجودة.', 'Plan not found.', 404);
    }

    const nameAr = sanitizeString(parsed.body.nameAr, 100) || (existing.name_ar as string);
    const nameEn = sanitizeString(parsed.body.nameEn, 100) || (existing.name_en as string);
    const priceCents =
      parsed.body.priceCents !== undefined ? Number(parsed.body.priceCents) : (existing.price_cents as number);
    const trialDays =
      parsed.body.trialDays !== undefined ? Number(parsed.body.trialDays) : (existing.trial_days as number);
    const maxDoctors =
      parsed.body.maxDoctors !== undefined ? Number(parsed.body.maxDoctors) : (existing.max_doctors as number);
    const maxPatients =
      parsed.body.maxPatients !== undefined ? Number(parsed.body.maxPatients) : (existing.max_patients as number);
    const isActive =
      parsed.body.isActive !== undefined ? (parsed.body.isActive ? 1 : 0) : (existing.is_active as number);

    await env.DB.prepare(
      `UPDATE subscription_plans
       SET name_ar = ?, name_en = ?, price_cents = ?, trial_days = ?, max_doctors = ?, max_patients = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
    )
      .bind(
        nameAr,
        nameEn,
        Math.max(0, Math.floor(priceCents)),
        Math.max(0, Math.floor(trialDays)),
        Math.max(1, Math.floor(maxDoctors)),
        Math.max(1, Math.floor(maxPatients)),
        isActive,
        new Date().toISOString(),
        planId,
      )
      .run();

    await writeAuditLog(env.DB, {
      tenantId: null,
      actorUserId: auth.user.userId,
      actorRole: auth.user.role,
      action: 'platform.plan_updated',
      entityType: 'subscription_plan',
      entityId: planId,
      request,
    });

    return jsonResponse({ updated: true });
  }

  // Clinics list
  if (path === '/api/platform/clinics' && method === 'GET') {
    const clinics = await env.DB.prepare(
      `SELECT
         c.id,
         c.tenant_id,
         c.slug,
         c.name,
         c.phone,
         c.email,
         c.address,
         c.logo_url,
         c.default_locale,
         c.timezone,
         c.settings_json,
         c.is_active,
         t.status AS tenant_status,
         c.created_at,
         c.updated_at,
         (SELECT s.id FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS subscription_id,
         (SELECT s.status FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS subscription_status,
         (SELECT s.plan_id FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS plan_id,
         (SELECT p.name_ar FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS plan_name_ar,
         (SELECT p.name_en FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS plan_name_en,
         (SELECT s.starts_at FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS starts_at,
         (SELECT s.ends_at FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS ends_at,
         (SELECT s.trial_ends_at FROM subscriptions s WHERE s.tenant_id = c.tenant_id ORDER BY s.created_at DESC LIMIT 1) AS trial_ends_at,
         (SELECT COUNT(*) FROM doctors d WHERE d.tenant_id = c.tenant_id) AS doctor_count,
         (SELECT COUNT(*) FROM patients pt WHERE pt.tenant_id = c.tenant_id) AS patient_count
       FROM clinics c
       JOIN tenants t ON t.id = c.tenant_id
       ORDER BY c.created_at DESC`,
    ).all();

    return jsonResponse({ clinics: clinics.results });
  }

  // Create clinic + tenant + admin user + initial subscription
  if (path === '/api/platform/clinics' && method === 'POST') {
    const parsed = await parseJsonBody<{
      name?: string;
      slug?: string;
      phone?: string;
      email?: string;
      address?: string;
      defaultLocale?: Locale;
      adminFullName?: string;
      adminEmail?: string;
      adminPassword?: string;
      planId?: string;
      mode?: 'trial' | 'active';
      trialDays?: number;
      durationDays?: number;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const name = sanitizeString(parsed.body.name, 140);
    const slug = sanitizeString(parsed.body.slug, 64).toLowerCase();
    const phone = sanitizeString(parsed.body.phone, 40) || null;
    const email = sanitizeString(parsed.body.email, 180) || null;
    const address = sanitizeString(parsed.body.address, 250) || null;
    const defaultLocale: Locale = parsed.body.defaultLocale === 'en' ? 'en' : 'ar';
    const adminFullName = sanitizeString(parsed.body.adminFullName, 120);
    const adminEmail = sanitizeString(parsed.body.adminEmail, 180).toLowerCase();
    const adminPassword = typeof parsed.body.adminPassword === 'string' ? parsed.body.adminPassword : '';
    const planId = sanitizeString(parsed.body.planId, 80);
    const mode = parsed.body.mode === 'active' ? 'active' : 'trial';
    const trialDays = Math.max(1, Math.min(365, Number(parsed.body.trialDays ?? 14)));
    const durationDays = Math.max(1, Math.min(1095, Number(parsed.body.durationDays ?? 30)));

    if (name.length < 2) {
      return errorResponse('CLINIC_NAME_REQUIRED', 'اسم العيادة مطلوب.', 'Clinic name is required.', 400);
    }
    if (!isValidSlug(slug)) {
      return errorResponse(
        'INVALID_SLUG',
        'رابط العيادة يجب أن يحتوي على أحرف إنجليزية صغيرة وأرقام وشرطات فقط.',
        'Clinic slug must contain lowercase letters, numbers, and hyphens only.',
        400,
      );
    }
    if (!adminFullName || !isValidEmail(adminEmail) || adminPassword.length < 8) {
      return errorResponse(
        'INVALID_CLINIC_ADMIN',
        'بيانات مدير العيادة غير مكتملة (الاسم، البريد، كلمة مرور 8 أحرف على الأقل).',
        'Valid clinic admin name, email, and 8+ character password are required.',
        400,
      );
    }

    const existingSlug = await env.DB.prepare('SELECT id FROM clinics WHERE slug = ? LIMIT 1')
      .bind(slug)
      .first();
    if (existingSlug) {
      return errorResponse('SLUG_EXISTS', 'رابط العيادة مستخدم بالفعل.', 'Clinic slug is already in use.', 409);
    }

    const existingAdmin = await env.DB.prepare('SELECT id FROM users WHERE email = ? LIMIT 1')
      .bind(adminEmail)
      .first();
    if (existingAdmin) {
      return errorResponse('ADMIN_EMAIL_EXISTS', 'بريد مدير العيادة مستخدم مسبقًا.', 'Admin email is already in use.', 409);
    }

    const plan = planId
      ? await env.DB.prepare('SELECT id, trial_days FROM subscription_plans WHERE id = ? LIMIT 1')
          .bind(planId)
          .first<{ id: string; trial_days: number }>()
      : await env.DB.prepare('SELECT id, trial_days FROM subscription_plans WHERE is_active = 1 ORDER BY price_cents ASC LIMIT 1')
          .first<{ id: string; trial_days: number }>();

    let resolvedPlanId = plan?.id;
    const now = new Date().toISOString();

    if (!resolvedPlanId) {
      // Create a baseline monthly plan if none exists yet
      resolvedPlanId = randomId();
      await env.DB.prepare(
        `INSERT INTO subscription_plans (
           id, code, name_ar, name_en, billing_cycle, price_cents, currency, trial_days, max_doctors, max_patients, is_active, created_at, updated_at
         ) VALUES (?, 'standard-monthly', 'الخطة القياسية الشهرية', 'Standard Monthly', 'monthly', 0, 'EGP', ?, 10, 2000, 1, ?, ?)`,
      )
        .bind(resolvedPlanId, trialDays, now, now)
        .run();
    }

    const tenantId = randomId();
    const clinicId = randomId();
    const adminUserId = randomId();
    const userRoleId = randomId();
    const subscriptionId = randomId();
    const { hashHex, saltHex } = await hashPassword(adminPassword);

    const effectiveDays = mode === 'trial' ? trialDays : durationDays;
    const endsAt = new Date(Date.now() + effectiveDays * 86400_000).toISOString();
    const trialEndsAt = mode === 'trial' ? endsAt : null;
    const tenantStatus = mode === 'trial' ? 'trial' : 'active';
    const subStatus = mode === 'trial' ? 'trialing' : 'active';

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tenants (id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ).bind(tenantId, name, tenantStatus, now, now),
      env.DB.prepare(
        `INSERT INTO clinics (id, tenant_id, slug, name, phone, email, address, default_locale, timezone, settings_json, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Africa/Cairo', '{}', 1, ?, ?)`,
      ).bind(clinicId, tenantId, slug, name, phone, email, address, defaultLocale, now, now),
      env.DB.prepare(
        `INSERT INTO users (id, email, password_hash, password_salt, full_name, phone, locale, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).bind(adminUserId, adminEmail, hashHex, saltHex, adminFullName, phone, defaultLocale, now, now),
      env.DB.prepare(
        `INSERT INTO user_roles (id, user_id, role_code, tenant_id, is_active, created_at, updated_at)
         VALUES (?, ?, 'clinic_admin', ?, 1, ?, ?)`,
      ).bind(userRoleId, adminUserId, tenantId, now, now),
      env.DB.prepare(
        `INSERT INTO subscriptions (
           id, tenant_id, plan_id, status, starts_at, ends_at, trial_ends_at, auto_suspend_on_expiry, updated_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).bind(
        subscriptionId,
        tenantId,
        resolvedPlanId,
        subStatus,
        now,
        endsAt,
        trialEndsAt,
        auth.user.userId,
        now,
        now,
      ),
    ]);

    await writeAuditLog(env.DB, {
      tenantId,
      actorUserId: auth.user.userId,
      actorRole: auth.user.role,
      action: 'platform.clinic_created',
      entityType: 'clinic',
      entityId: clinicId,
      metadata: { slug, mode, endsAt, adminEmail },
      request,
    });

    return jsonResponse({ clinicId, tenantId, slug, subscriptionId }, 201);
  }

  // Update clinic info / toggle active
  const clinicEditMatch = path.match(/^\/api\/platform\/clinics\/([A-Za-z0-9-]+)$/);
  if (clinicEditMatch && method === 'PATCH') {
    const clinicId = clinicEditMatch[1]!;
    const parsed = await parseJsonBody<{
      name?: string;
      phone?: string;
      email?: string;
      address?: string;
      isActive?: boolean;
      tenantStatus?: 'active' | 'suspended' | 'trial';
    }>(request);
    if (!parsed.ok) return parsed.response;

    const existing = await env.DB.prepare(
      `SELECT c.*, t.status AS tenant_status
       FROM clinics c
       JOIN tenants t ON t.id = c.tenant_id
       WHERE c.id = ? LIMIT 1`,
    )
      .bind(clinicId)
      .first<{
        id: string;
        tenant_id: string;
        name: string;
        phone: string | null;
        email: string | null;
        address: string | null;
        is_active: number;
        tenant_status: 'active' | 'suspended' | 'trial';
      }>();

    if (!existing) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const name = sanitizeString(parsed.body.name, 140) || existing.name;
    const phone = parsed.body.phone !== undefined ? sanitizeString(parsed.body.phone, 40) || null : existing.phone;
    const email = parsed.body.email !== undefined ? sanitizeString(parsed.body.email, 180) || null : existing.email;
    const address = parsed.body.address !== undefined ? sanitizeString(parsed.body.address, 250) || null : existing.address;
    const isActive = parsed.body.isActive !== undefined ? (parsed.body.isActive ? 1 : 0) : existing.is_active;
    const tenantStatus =
      parsed.body.tenantStatus === 'active' ||
      parsed.body.tenantStatus === 'suspended' ||
      parsed.body.tenantStatus === 'trial'
        ? parsed.body.tenantStatus
        : isActive === 0
          ? 'suspended'
          : existing.tenant_status;

    const now = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare(
        `UPDATE clinics SET name = ?, phone = ?, email = ?, address = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      ).bind(name, phone, email, address, isActive, now, clinicId),
      env.DB.prepare('UPDATE tenants SET name = ?, status = ?, updated_at = ? WHERE id = ?').bind(
        name,
        tenantStatus,
        now,
        existing.tenant_id,
      ),
    ]);

    await writeAuditLog(env.DB, {
      tenantId: existing.tenant_id,
      actorUserId: auth.user.userId,
      actorRole: auth.user.role,
      action: 'platform.clinic_updated',
      entityType: 'clinic',
      entityId: clinicId,
      metadata: { isActive, tenantStatus },
      request,
    });

    return jsonResponse({ updated: true });
  }

  // Manage clinic subscription (manual renew, trial extension, suspend, reactivate)
  const clinicSubMatch = path.match(/^\/api\/platform\/clinics\/([A-Za-z0-9-]+)\/subscription$/);
  if (clinicSubMatch && method === 'POST') {
    const clinicId = clinicSubMatch[1]!;
    const parsed = await parseJsonBody<{
      action: 'renew' | 'set_trial' | 'suspend' | 'activate';
      planId?: string;
      startsAt?: string;
      endsAt?: string;
      days?: number;
      notes?: string;
    }>(request);
    if (!parsed.ok) return parsed.response;

    const clinic = await env.DB.prepare('SELECT id, tenant_id, name FROM clinics WHERE id = ? LIMIT 1')
      .bind(clinicId)
      .first<{ id: string; tenant_id: string; name: string }>();

    if (!clinic) {
      return errorResponse('CLINIC_NOT_FOUND', 'العيادة غير موجودة.', 'Clinic not found.', 404);
    }

    const latestSub = await env.DB.prepare(
      'SELECT * FROM subscriptions WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1',
    )
      .bind(clinic.tenant_id)
      .first<{
        id: string;
        plan_id: string;
        status: string;
        starts_at: string;
        ends_at: string;
        trial_ends_at: string | null;
      }>();

    const now = new Date().toISOString();
    const action = parsed.body.action;
    const notes = sanitizeString(parsed.body.notes, 400) || null;
    const days = Math.max(1, Math.min(1095, Number(parsed.body.days ?? 30)));

    if (action === 'suspend') {
      if (latestSub) {
        await env.DB.prepare(
          `UPDATE subscriptions SET status = 'suspended', notes = COALESCE(?, notes), updated_by_user_id = ?, updated_at = ? WHERE id = ?`,
        )
          .bind(notes, auth.user.userId, now, latestSub.id)
          .run();
      }
      await env.DB.prepare("UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?")
        .bind(now, clinic.tenant_id)
        .run();
      await env.DB.prepare('UPDATE clinics SET is_active = 0, updated_at = ? WHERE id = ?')
        .bind(now, clinic.id)
        .run();

      await writeAuditLog(env.DB, {
        tenantId: clinic.tenant_id,
        actorUserId: auth.user.userId,
        actorRole: auth.user.role,
        action: 'platform.subscription_suspended',
        entityType: 'clinic',
        entityId: clinic.id,
        metadata: { notes },
        request,
      });

      return jsonResponse({ status: 'suspended' });
    }

    const planId = sanitizeString(parsed.body.planId, 80) || latestSub?.plan_id;
    if (!planId) {
      return errorResponse('PLAN_REQUIRED', 'يرجى تحديد خطة الاشتراك.', 'Subscription plan ID is required.', 400);
    }

    const startsAt = parsed.body.startsAt ? new Date(parsed.body.startsAt).toISOString() : now;
    const endsAt = parsed.body.endsAt
      ? new Date(parsed.body.endsAt).toISOString()
      : new Date(Date.now() + days * 86400_000).toISOString();

    const newSubStatus = action === 'set_trial' ? 'trialing' : 'active';
    const newTenantStatus = action === 'set_trial' ? 'trial' : 'active';
    const trialEndsAt = action === 'set_trial' ? endsAt : null;

    const subId = randomId();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO subscriptions (
           id, tenant_id, plan_id, status, starts_at, ends_at, trial_ends_at, auto_suspend_on_expiry, notes, updated_by_user_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      ).bind(
        subId,
        clinic.tenant_id,
        planId,
        newSubStatus,
        startsAt,
        endsAt,
        trialEndsAt,
        notes,
        auth.user.userId,
        now,
        now,
      ),
      env.DB.prepare('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?').bind(
        newTenantStatus,
        now,
        clinic.tenant_id,
      ),
      env.DB.prepare('UPDATE clinics SET is_active = 1, updated_at = ? WHERE id = ?').bind(now, clinic.id),
    ]);

    await writeAuditLog(env.DB, {
      tenantId: clinic.tenant_id,
      actorUserId: auth.user.userId,
      actorRole: auth.user.role,
      action: `platform.subscription_${action}`,
      entityType: 'subscription',
      entityId: subId,
      metadata: { planId, startsAt, endsAt, notes },
      request,
    });

    return jsonResponse({ subscriptionId: subId, status: newSubStatus, endsAt });
  }

  if (path === '/api/platform/audit-logs' && method === 'GET') {
    const url = new URL(request.url);
    const tenantFilter = sanitizeString(url.searchParams.get('tenantId') || '', 80);

    const query = tenantFilter
      ? `SELECT a.*, u.full_name AS actor_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE a.tenant_id = ?
         ORDER BY a.created_at DESC
         LIMIT 120`
      : `SELECT a.*, u.full_name AS actor_name
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         ORDER BY a.created_at DESC
         LIMIT 120`;

    const res = tenantFilter
      ? await env.DB.prepare(query).bind(tenantFilter).all()
      : await env.DB.prepare(query).all();

    return jsonResponse({ logs: res.results });
  }

  return null;
}
