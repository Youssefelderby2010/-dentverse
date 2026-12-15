import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ServerRuntimeEnv } from '../src/shared/d1.ts';
import { handleApiRequest } from '../src/server/app.ts';
import { runScheduledJobs } from '../src/server/cron/jobs.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';

function extractCookies(res: Response): string {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  return list.map((c) => c.split(';')[0]!.trim()).join('; ');
}

describe('Phase 2 — End-to-End Clinical, Financial & Subscription Lifecycle', () => {
  let tmpDir: string;
  let db: LocalSqliteD1Adapter;
  let env: ServerRuntimeEnv;

  let ownerCookie = '';
  let ownerCsrf = '';
  let clinicId = '';
  let clinicCookie = '';
  let clinicCsrf = '';
  let receptionCookie = '';
  let receptionCsrf = '';
  let doctorId = '';
  let doctorCode = '';
  let doctorCookie = '';
  let doctorCsrf = '';
  let patientId = '';
  let patientCookie = '';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentverse-e2e-'));
    db = new LocalSqliteD1Adapter(path.join(tmpDir, 'e2e.sqlite'));
    await runLocalMigrations(db);
    env = {
      DB: db,
      APP_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      CSRF_SECRET: 'test-csrf-secret-0123456789abcdef',
      STORAGE_MODE: 'unconfigured',
    };

    const claim = await handleApiRequest(
      new Request('http://localhost/api/auth/setup-platform-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Owner',
          email: 'owner@e2e.test',
          password: 'OwnerPassword123!',
        }),
      }),
      env,
    );
    ownerCookie = extractCookies(claim);
    ownerCsrf = ((await claim.json()) as { data: { csrfToken: string } }).data.csrfToken;

    const clinicRes = await handleApiRequest(
      new Request('http://localhost/api/platform/clinics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf },
        body: JSON.stringify({
          name: 'Nile Dental Care',
          slug: 'nile-dental',
          adminFullName: 'Clinic Admin',
          adminEmail: 'admin@niledental.test',
          adminPassword: 'AdminPassword123!',
          mode: 'active',
          durationDays: 30,
        }),
      }),
      env,
    );
    clinicId = ((await clinicRes.json()) as { data: { clinicId: string } }).data.clinicId;

    const adminLogin = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@niledental.test', password: 'AdminPassword123!' }),
      }),
      env,
    );
    clinicCookie = extractCookies(adminLogin);
    clinicCsrf = ((await adminLogin.json()) as { data: { csrfToken: string } }).data.csrfToken;

    // Create Receptionist & Doctor
    await handleApiRequest(
      new Request('http://localhost/api/clinic/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: clinicCookie, 'X-CSRF-Token': clinicCsrf },
        body: JSON.stringify({
          fullName: 'Sara Reception',
          email: 'sara@niledental.test',
          password: 'ReceptionPassword123!',
          role: 'receptionist',
        }),
      }),
      env,
    );
    const recLogin = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'sara@niledental.test', password: 'ReceptionPassword123!' }),
      }),
      env,
    );
    receptionCookie = extractCookies(recLogin);
    receptionCsrf = ((await recLogin.json()) as { data: { csrfToken: string } }).data.csrfToken;

    const docRes = await handleApiRequest(
      new Request('http://localhost/api/clinic/doctors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: clinicCookie, 'X-CSRF-Token': clinicCsrf },
        body: JSON.stringify({
          fullName: 'Dr. Omar',
          email: 'omar@niledental.test',
          password: 'DoctorPassword123!',
          specialtyAr: 'علاج الجذور',
        }),
      }),
      env,
    );
    const docData = ((await docRes.json()) as { data: { doctorId: string; doctorCode: string } }).data;
    doctorId = docData.doctorId;
    doctorCode = docData.doctorCode;

    const docLogin = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'omar@niledental.test', password: 'DoctorPassword123!' }),
      }),
      env,
    );
    doctorCookie = extractCookies(docLogin);
    doctorCsrf = ((await docLogin.json()) as { data: { csrfToken: string } }).data.csrfToken;
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('enforces doctor link validation, pending approval gate, and permanent patient code assignment', async () => {
    // Reject wrong doctorCode in clinic
    const badDocLink = await handleApiRequest(
      new Request('http://localhost/api/public/register-patient', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clinicSlug: 'nile-dental',
          doctorCode: 'DR-NONEXISTENT',
          fullName: 'Ali Patient',
          email: 'ali@patient.test',
          phone: '01001234567',
          password: 'PatientPassword123!',
        }),
      }),
      env,
    );
    assert.equal(badDocLink.status, 404);

    // Valid doctor registration link -> pending_approval
    const regRes = await handleApiRequest(
      new Request('http://localhost/api/public/register-patient', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clinicSlug: 'nile-dental',
          doctorCode,
          fullName: 'Ali Patient',
          email: 'ali@patient.test',
          phone: '01001234567',
          password: 'PatientPassword123!',
        }),
      }),
      env,
    );
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as { data: { patientId: string; approvalStatus: string } };
    patientId = regJson.data.patientId;
    assert.equal(regJson.data.approvalStatus, 'pending_approval');

    // Patient logs in -> portal must withhold clinical records while pending
    const pLogin = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ali@patient.test', password: 'PatientPassword123!' }),
      }),
      env,
    );
    patientCookie = extractCookies(pLogin);

    const portalPending = await handleApiRequest(
      new Request('http://localhost/api/patient/portal', { headers: { Cookie: patientCookie } }),
      env,
    );
    const pendingData = ((await portalPending.json()) as { data: { approved: boolean } }).data;
    assert.equal(pendingData.approved, false);

    // Receptionist approves patient -> assigns permanent PT- code & single active doctor link
    const approveRes = await handleApiRequest(
      new Request(`http://localhost/api/clinic/patients/${patientId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({ decision: 'approve', doctorId }),
      }),
      env,
    );
    assert.equal(approveRes.status, 200);
    const approveData = ((await approveRes.json()) as { data: { patientCode: string } }).data;
    assert.ok(approveData.patientCode.startsWith('PT-'));
  });

  it('prevents overlapping appointment conflicts and enforces clinical RBAC (receptionist blocked)', async () => {
    const appt1 = await handleApiRequest(
      new Request('http://localhost/api/clinic/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({
          patientId,
          doctorId,
          appointmentDate: '2026-12-20',
          startTime: '10:00',
          endTime: '10:30',
        }),
      }),
      env,
    );
    assert.equal(appt1.status, 201);

    // Overlap check (10:15 - 10:45 overlaps 10:00 - 10:30)
    const conflict = await handleApiRequest(
      new Request('http://localhost/api/clinic/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({
          patientId,
          doctorId,
          appointmentDate: '2026-12-20',
          startTime: '10:15',
          endTime: '10:45',
        }),
      }),
      env,
    );
    assert.equal(conflict.status, 409);

    // Receptionist cannot edit tooth chart or create clinical record
    const recTooth = await handleApiRequest(
      new Request(`http://localhost/api/clinic/patients/${patientId}/chart`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({ toothNumber: 16, condition: 'caries', needsTreatment: true }),
      }),
      env,
    );
    assert.equal(recTooth.status, 403);

    // Doctor updates tooth chart and clinical record -> visible in patient portal
    const docTooth = await handleApiRequest(
      new Request(`http://localhost/api/clinic/patients/${patientId}/chart`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: doctorCookie, 'X-CSRF-Token': doctorCsrf },
        body: JSON.stringify({ toothNumber: 16, condition: 'root_canal', needsTreatment: true, notes: 'RCT needed' }),
      }),
      env,
    );
    assert.equal(docTooth.status, 200);

    const portalApproved = await handleApiRequest(
      new Request('http://localhost/api/patient/portal', { headers: { Cookie: patientCookie } }),
      env,
    );
    const portalData = ((await portalApproved.json()) as {
      data: { approved: boolean; dentalChart: Array<{ tooth_number: number; condition: string }> };
    }).data;
    assert.equal(portalData.approved, true);
    assert.equal(portalData.dentalChart[0]?.tooth_number, 16);
    assert.equal(portalData.dentalChart[0]?.condition, 'root_canal');
  });

  it('handles invoices, manual cash/bank payments, correction reasons, and admin-only payment reversals', async () => {
    const invRes = await handleApiRequest(
      new Request('http://localhost/api/clinic/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({
          patientId,
          isInstallment: true,
          installmentCount: 2,
          items: [{ description: 'Root Canal Molar 16', quantity: 1, unitPriceCents: 200000 }],
        }),
      }),
      env,
    );
    assert.equal(invRes.status, 201);
    const invoiceId = ((await invRes.json()) as { data: { invoiceId: string } }).data.invoiceId;

    // Record manual installment cash payment (1000 EGP = 100000 cents)
    const payRes = await handleApiRequest(
      new Request(`http://localhost/api/clinic/invoices/${invoiceId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({
          amountCents: 100000,
          method: 'cash',
          paymentType: 'installment',
          installmentNumber: 1,
        }),
      }),
      env,
    );
    assert.equal(payRes.status, 201);
    const payData = ((await payRes.json()) as {
      data: { paymentId: string; remainingCents: number; status: string };
    }).data;
    assert.equal(payData.remainingCents, 100000);
    assert.equal(payData.status, 'partial');

    // Paid/partial invoice adjustment without reason must fail
    const badAdjust = await handleApiRequest(
      new Request(`http://localhost/api/clinic/invoices/${invoiceId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: clinicCookie, 'X-CSRF-Token': clinicCsrf },
        body: JSON.stringify({ discountCents: 10000 }),
      }),
      env,
    );
    assert.equal(badAdjust.status, 400);

    // Receptionist cannot reverse payment
    const recReverse = await handleApiRequest(
      new Request(`http://localhost/api/clinic/payments/${payData.paymentId}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: receptionCookie, 'X-CSRF-Token': receptionCsrf },
        body: JSON.stringify({ reason: 'Entered by mistake' }),
      }),
      env,
    );
    assert.equal(recReverse.status, 403);

    // Clinic Admin reverses payment cleanly
    const adminReverse = await handleApiRequest(
      new Request(`http://localhost/api/clinic/payments/${payData.paymentId}/reverse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: clinicCookie, 'X-CSRF-Token': clinicCsrf },
        body: JSON.stringify({ reason: 'Cashier receipt cancelled' }),
      }),
      env,
    );
    assert.equal(adminReverse.status, 200);
    const revJson = ((await adminReverse.json()) as {
      data: { paidCents: number; remainingCents: number; status: string };
    }).data;
    assert.equal(revJson.paidCents, 0);
    assert.equal(revJson.remainingCents, 200000);
    assert.equal(revJson.status, 'unpaid');
  });

  it('auto-suspends expired subscriptions via cron without deleting clinic records', async () => {
    // Move subscription end date into the past
    const past = new Date(Date.now() - 86400_000).toISOString();
    await db
      .prepare('UPDATE subscriptions SET ends_at = ? WHERE tenant_id = (SELECT tenant_id FROM clinics WHERE id = ?)')
      .bind(past, clinicId)
      .run();

    const summary = await runScheduledJobs(env);
    assert.equal(summary.expiredSubscriptions, 1);

    // Clinic mutations must now return 403 CLINIC_SUSPENDED, while data remains intact
    const blockedMutation = await handleApiRequest(
      new Request('http://localhost/api/clinic/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: clinicCookie, 'X-CSRF-Token': clinicCsrf },
        body: JSON.stringify({
          patientId,
          doctorId,
          appointmentDate: '2026-12-22',
          startTime: '11:00',
          endTime: '11:30',
        }),
      }),
      env,
    );
    assert.equal(blockedMutation.status, 403);
    const blockedBody = (await blockedMutation.json()) as { ok: false; error: { code: string } };
    assert.equal(blockedBody.error.code, 'CLINIC_SUSPENDED');

    const patCount = await db.prepare('SELECT COUNT(*) AS cnt FROM patients').first<{ cnt: number }>();
    assert.equal(patCount?.cnt, 1);
  });
});
