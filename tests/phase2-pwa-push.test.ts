import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ServerRuntimeEnv } from '../src/shared/d1.ts';
import { handleApiRequest } from '../src/server/app.ts';
import { createNotification } from '../src/server/core/auth.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';

function extractCookies(res: Response): string {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  return list.map((c) => c.split(';')[0]!.trim()).join('; ');
}

describe('Phase 2 — PWA Assets & Privacy-Safe Web Push', () => {
  let tmpDir: string;
  let db: LocalSqliteD1Adapter;
  let envNoVapid: ServerRuntimeEnv;
  let ownerCookie = '';
  let ownerCsrf = '';
  let ownerUserId = '';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentverse-pwa-'));
    db = new LocalSqliteD1Adapter(path.join(tmpDir, 'pwa.sqlite'));
    await runLocalMigrations(db);
    envNoVapid = {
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
          email: 'owner@pwa.test',
          password: 'OwnerPassword123!',
        }),
      }),
      envNoVapid,
    );
    ownerCookie = extractCookies(claim);
    const body = (await claim.json()) as {
      data: { csrfToken: string; user: { userId: string } };
    };
    ownerCsrf = body.data.csrfToken;
    ownerUserId = body.data.user.userId;
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('contains valid PWA icons and custom push service worker', () => {
    const requiredFiles = [
      'public/icon.svg',
      'public/push-sw.js',
      'public/pwa-192x192.png',
      'public/pwa-512x512.png',
      'public/pwa-maskable-512x512.png',
      'public/apple-touch-icon.png',
    ];
    for (const rel of requiredFiles) {
      const full = path.resolve(process.cwd(), rel);
      assert.equal(fs.existsSync(full), true, `Missing ${rel}`);
      assert.ok(fs.statSync(full).size > 100, `Empty asset ${rel}`);
    }

    const pushSw = fs.readFileSync(path.resolve(process.cwd(), 'public/push-sw.js'), 'utf8');
    assert.ok(pushSw.includes('DENTVERSE'));
    assert.ok(!pushSw.includes('diagnosis') && !pushSw.includes('invoice'));
  });

  it('surfaces unconfigured VAPID clearly without fabricating fake keys', async () => {
    const keyRes = await handleApiRequest(
      new Request('http://localhost/api/push/vapid-public-key'),
      envNoVapid,
    );
    assert.equal(keyRes.status, 200);
    const keyJson = (await keyRes.json()) as {
      data: { configured: boolean; publicKey: string | null };
    };
    assert.equal(keyJson.data.configured, false);
    assert.equal(keyJson.data.publicKey, null);

    const subRes = await handleApiRequest(
      new Request('http://localhost/api/push/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-CSRF-Token': ownerCsrf,
        },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/sample',
          keys: { p256dh: 'abc', auth: 'def' },
        }),
      }),
      envNoVapid,
    );
    assert.equal(subRes.status, 503);
  });

  it('stores internal notifications and supports read/read-all cleanly', async () => {
    const notifId = await createNotification(db, envNoVapid, {
      tenantId: null,
      userId: ownerUserId,
      type: 'system_alert',
      titleAr: 'تنبيه نظام',
      titleEn: 'System Alert',
      bodyAr: 'تفاصيل التنبيه الداخلي.',
      bodyEn: 'Internal alert details.',
      pushSafeTitleAr: 'تنبيه جديد',
      pushSafeTitleEn: 'New alert',
      pushSafeBodyAr: 'افتح التطبيق.',
      pushSafeBodyEn: 'Open app.',
    });
    assert.ok(notifId);

    const listRes = await handleApiRequest(
      new Request('http://localhost/api/notifications', {
        headers: { Cookie: ownerCookie },
      }),
      envNoVapid,
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      data: { notifications: Array<{ id: string }>; unreadCount: number };
    };
    assert.equal(listJson.data.unreadCount, 1);

    const readAll = await handleApiRequest(
      new Request('http://localhost/api/notifications/read-all', {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'X-CSRF-Token': ownerCsrf, 'Content-Type': 'application/json' },
        body: '{}',
      }),
      envNoVapid,
    );
    assert.equal(readAll.status, 200);
  });
});
