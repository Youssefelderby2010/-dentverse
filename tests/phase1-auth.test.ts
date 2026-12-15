import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ServerRuntimeEnv } from '../src/shared/d1.ts';
import { handleApiRequest } from '../src/server/app.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';

function extractCookies(res: Response): string {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (list.length === 0) {
    const raw = res.headers.get('set-cookie');
    if (raw) list.push(raw);
  }
  return list.map((c) => c.split(';')[0]!.trim()).join('; ');
}

describe('Phase 1 Auth — Bootstrap, Sessions, CSRF & Tenant Isolation', () => {
  let tmpDir: string;
  let db: LocalSqliteD1Adapter;
  let env: ServerRuntimeEnv;

  let ownerCookie = '';
  let ownerCsrf = '';

  let clinicACookie = '';
  let clinicACsrf = '';
  let clinicBCookie = '';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentverse-auth-'));
    db = new LocalSqliteD1Adapter(path.join(tmpDir, 'auth.sqlite'));
    await runLocalMigrations(db);
    env = {
      DB: db,
      APP_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      CSRF_SECRET: 'test-csrf-secret-0123456789abcdef',
      BOOTSTRAP_SETUP_TOKEN: 'setup-secret-xyz',
      STORAGE_MODE: 'unconfigured',
    };
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('requires setup token if configured, allows one-time platform owner claim, and blocks second claim', async () => {
    const badTokenRes = await handleApiRequest(
      new Request('http://localhost/api/auth/setup-platform-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Owner',
          email: 'owner@dentverse.app',
          password: 'StrongPassword123!',
          setupToken: 'wrong-token',
        }),
      }),
      env,
    );
    assert.equal(badTokenRes.status, 403);

    const claimRes = await handleApiRequest(
      new Request('http://localhost/api/auth/setup-platform-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Platform Owner',
          email: 'owner@dentverse.app',
          password: 'StrongPassword123!',
          setupToken: 'setup-secret-xyz',
        }),
      }),
      env,
    );
    assert.equal(claimRes.status, 201);
    ownerCookie = extractCookies(claimRes);
    const claimBody = (await claimRes.json()) as {
      ok: boolean;
      data: { csrfToken: string; user: { role: string } };
    };
    ownerCsrf = claimBody.data.csrfToken;
    assert.equal(claimBody.data.user.role, 'platform_owner');

    const secondClaim = await handleApiRequest(
      new Request('http://localhost/api/auth/setup-platform-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Attacker',
          email: 'attacker@dentverse.app',
          password: 'StrongPassword123!',
          setupToken: 'setup-secret-xyz',
        }),
      }),
      env,
    );
    assert.equal(secondClaim.status, 409);
  });

  it('creates two isolated clinics and verifies CSRF and cross-tenant isolation', async () => {
    // Reject mutation without CSRF token
    const noCsrf = await handleApiRequest(
      new Request('http://localhost/api/platform/clinics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
        body: JSON.stringify({ name: 'Unauth Clinic', slug: 'unauth' }),
      }),
      env,
    );
    assert.equal(noCsrf.status, 403);

    // Create Clinic A
    const resA = await handleApiRequest(
      new Request('http://localhost/api/platform/clinics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({
          name: 'Al Noor Dental',
          slug: 'al-noor',
          adminFullName: 'Admin A',
          adminEmail: 'admin.a@alnoor.com',
          adminPassword: 'PasswordA123!',
          mode: 'active',
          durationDays: 30,
        }),
      }),
      env,
    );
    assert.equal(resA.status, 201);

    // Create Clinic B
    const resB = await handleApiRequest(
      new Request('http://localhost/api/platform/clinics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({
          name: 'Al Amal Dental',
          slug: 'al-amal',
          adminFullName: 'Admin B',
          adminEmail: 'admin.b@alamal.com',
          adminPassword: 'PasswordB123!',
          mode: 'active',
          durationDays: 30,
        }),
      }),
      env,
    );
    assert.equal(resB.status, 201);

    // Login Admin A & Admin B
    const loginA = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin.a@alnoor.com', password: 'PasswordA123!' }),
      }),
      env,
    );
    assert.equal(loginA.status, 200);
    clinicACookie = extractCookies(loginA);
    clinicACsrf = ((await loginA.json()) as { data: { csrfToken: string } }).data.csrfToken;

    const loginB = await handleApiRequest(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin.b@alamal.com', password: 'PasswordB123!' }),
      }),
      env,
    );
    assert.equal(loginB.status, 200);
    clinicBCookie = extractCookies(loginB);

    // Clinic A creates a doctor
    const docA = await handleApiRequest(
      new Request('http://localhost/api/clinic/doctors', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: clinicACookie,
          'X-CSRF-Token': clinicACsrf,
        },
        body: JSON.stringify({
          fullName: 'Dr. Clinic A',
          email: 'doc.a@alnoor.com',
          password: 'DoctorPassword123!',
          specialtyAr: 'تجميل الأسنان',
        }),
      }),
      env,
    );
    assert.equal(docA.status, 201);

    // Clinic B must see 0 doctors and cannot access platform routes
    const docsInB = await handleApiRequest(
      new Request('http://localhost/api/clinic/doctors', {
        headers: { Cookie: clinicBCookie },
      }),
      env,
    );
    assert.equal(docsInB.status, 200);
    const docsBJson = (await docsInB.json()) as { data: { doctors: unknown[] } };
    assert.equal(docsBJson.data.doctors.length, 0);

    const platformForbidden = await handleApiRequest(
      new Request('http://localhost/api/platform/clinics', {
        headers: { Cookie: clinicACookie },
      }),
      env,
    );
    assert.equal(platformForbidden.status, 403);
  });

  it('revokes session cleanly on logout', async () => {
    const logoutRes = await handleApiRequest(
      new Request('http://localhost/api/auth/logout', {
        method: 'POST',
        headers: {
          Cookie: clinicACookie,
          'X-CSRF-Token': clinicACsrf,
        },
      }),
      env,
    );
    assert.equal(logoutRes.status, 200);

    const meAfter = await handleApiRequest(
      new Request('http://localhost/api/auth/me', {
        headers: { Cookie: clinicACookie },
      }),
      env,
    );
    assert.equal(meAfter.status, 401);
  });
});
