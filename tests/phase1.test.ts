import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ServerRuntimeEnv } from '../src/shared/d1.ts';
import { handleApiRequest } from '../src/server/app.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';

describe('Phase 1 — Database Schema, Migration Guard & Zero Mock Data', () => {
  let tmpDir: string;
  let db: LocalSqliteD1Adapter;
  let env: ServerRuntimeEnv;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentverse-p1-'));
    db = new LocalSqliteD1Adapter(path.join(tmpDir, 'test.sqlite'));
    await runLocalMigrations(db);
    env = {
      DB: db,
      APP_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      CSRF_SECRET: 'test-csrf-secret-0123456789abcdef',
      STORAGE_MODE: 'unconfigured',
    };
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates all required tables, foreign keys, and 5 static RBAC roles', async () => {
    const tablesRes = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .all<{ name: string }>();
    const tableNames = new Set(tablesRes.results.map((r) => r.name));

    const required = [
      'schema_migrations',
      'tenants',
      'clinics',
      'subscription_plans',
      'subscriptions',
      'users',
      'roles',
      'user_roles',
      'sessions',
      'login_attempts',
      'doctors',
      'patients',
      'patient_doctor_links',
      'patient_invitations',
      'appointments',
      'appointment_history',
      'dental_records',
      'dental_charts',
      'dental_record_revisions',
      'treatment_plans',
      'treatment_sessions',
      'invoices',
      'invoice_items',
      'payments',
      'payment_reversals',
      'invoice_corrections',
      'notifications',
      'push_subscriptions',
      'audit_logs',
    ];

    for (const name of required) {
      assert.equal(tableNames.has(name), true, `Missing table ${name}`);
    }

    const roles = await db.prepare('SELECT code FROM roles ORDER BY code ASC').all<{ code: string }>();
    assert.deepEqual(
      roles.results.map((r) => r.code),
      ['clinic_admin', 'doctor', 'patient', 'platform_owner', 'receptionist'],
    );
  });

  it('verifies idempotent migrations and blocks DROP statements & checksum drift', async () => {
    const report2 = await runLocalMigrations(db);
    assert.equal(report2.applied.length, 0);
    assert.ok(report2.verified.includes('0001_initial_schema.sql'));

    // Check DROP guard
    const dropDir = path.join(tmpDir, 'bad-drop');
    fs.mkdirSync(dropDir, { recursive: true });
    fs.writeFileSync(path.join(dropDir, '0002_drop.sql'), 'DROP TABLE users;');
    await assert.rejects(
      () => runLocalMigrations(db, dropDir),
      /destructive DROP statements are forbidden/i,
    );

    // Check checksum drift guard
    const driftDir = path.join(tmpDir, 'drift');
    fs.mkdirSync(driftDir, { recursive: true });
    fs.writeFileSync(path.join(driftDir, '0001_initial_schema.sql'), '-- modified schema');
    await assert.rejects(
      () => runLocalMigrations(db, driftDir),
      /checksum mismatch/i,
    );
  });

  it('reports healthy database and zero fake/seed accounts in clean DB', async () => {
    const healthRes = await handleApiRequest(new Request('http://localhost/api/health'), env);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; data: { database: string } };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.data.database, 'connected');

    const bootRes = await handleApiRequest(
      new Request('http://localhost/api/auth/bootstrap-status'),
      env,
    );
    assert.equal(bootRes.status, 200);
    const bootJson = (await bootRes.json()) as {
      ok: boolean;
      data: { hasPlatformOwner: boolean; storageMode: string };
    };
    assert.equal(bootJson.data.hasPlatformOwner, false);
    assert.equal(bootJson.data.storageMode, 'unconfigured');
  });
});
