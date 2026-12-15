import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { onRequest as pagesOnRequest } from '../functions/api/[[route]].ts';
import type { D1DatabaseLike, ServerRuntimeEnv } from '../src/shared/d1.ts';
import { handleApiRequest } from '../src/server/app.ts';
import {
  AuthConfigurationError,
  assertProductionAuthSecrets,
  authenticateRequest,
  generateCsrfToken,
  getCsrfSecret,
  getSessionSecret,
  verifyCsrfForMutation,
} from '../src/server/core/auth.ts';
import {
  DEFAULT_LOCAL_APP_ENV,
  DEFAULT_LOCAL_DB_PATH,
  DEFAULT_LOCAL_STORAGE_MODE,
  resolveLocalAppEnv,
  resolveLocalDbPath,
  resolveLocalStorageMode,
} from '../src/server/db/local-env.ts';
import { runLocalMigrations } from '../src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from '../src/server/db/sqlite-d1.ts';
import cronWorker from '../src/worker-cron.ts';

function extractCookies(res: Response): string {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  if (list.length === 0) {
    const raw = res.headers.get('set-cookie');
    if (raw) list.push(raw);
  }
  return list.map((c) => c.split(';')[0]!.trim()).join('; ');
}

function extractRawSetCookies(res: Response): string[] {
  const headers = res.headers as unknown as { getSetCookie?: () => string[] };
  return typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
}

describe('Phase 3 — Secret Independence, Fail-Closed Prod/Preview, Local Env & Worker Audit', () => {
  let tmpDir: string;
  let db: LocalSqliteD1Adapter;

  const validSessionSecret = 'prod-session-secret-0123456789abcdef-alpha';
  const validCsrfSecret = 'prod-csrf-secret-0123456789abcdef-bravo';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dentverse-sec-'));
    db = new LocalSqliteD1Adapter(path.join(tmpDir, 'sec.sqlite'));
    await runLocalMigrations(db);
  });

  after(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('sanitizes local dev settings and rejects placeholder values like 2255', () => {
    assert.equal(resolveLocalDbPath(undefined), DEFAULT_LOCAL_DB_PATH);
    assert.equal(resolveLocalDbPath(''), DEFAULT_LOCAL_DB_PATH);
    assert.equal(resolveLocalDbPath('2255'), DEFAULT_LOCAL_DB_PATH);
    assert.equal(resolveLocalDbPath('999999'), DEFAULT_LOCAL_DB_PATH);
    assert.equal(resolveLocalDbPath('./.data/dentverse.sqlite'), './.data/dentverse.sqlite');
    assert.equal(resolveLocalDbPath(':memory:'), ':memory:');

    assert.equal(resolveLocalStorageMode(undefined), DEFAULT_LOCAL_STORAGE_MODE);
    assert.equal(resolveLocalStorageMode('2255'), DEFAULT_LOCAL_STORAGE_MODE);
    assert.equal(resolveLocalStorageMode('r2'), DEFAULT_LOCAL_STORAGE_MODE);
    assert.equal(resolveLocalStorageMode('unconfigured'), 'unconfigured');

    assert.equal(resolveLocalAppEnv(undefined, undefined), DEFAULT_LOCAL_APP_ENV);
    assert.equal(resolveLocalAppEnv('2255', 'development'), 'development');
    assert.equal(resolveLocalAppEnv('2255', 'production'), 'production');
    assert.equal(resolveLocalAppEnv('development', 'production'), 'development');
    assert.equal(resolveLocalAppEnv('preview', 'development'), 'preview');
  });

  it('fails closed in production and preview when secrets are missing, short (<32), or identical', async () => {
    for (const appEnv of ['production', 'preview'] as const) {
      const missingBoth: ServerRuntimeEnv = { DB: db, APP_ENV: appEnv };
      assert.throws(() => assertProductionAuthSecrets(missingBoth), AuthConfigurationError);
      assert.throws(() => getSessionSecret(missingBoth), AuthConfigurationError);
      assert.throws(() => getCsrfSecret(missingBoth), AuthConfigurationError);

      const missingCsrf: ServerRuntimeEnv = {
        DB: db,
        APP_ENV: appEnv,
        SESSION_SECRET: validSessionSecret,
      };
      assert.throws(() => assertProductionAuthSecrets(missingCsrf), AuthConfigurationError);

      const missingSession: ServerRuntimeEnv = {
        DB: db,
        APP_ENV: appEnv,
        CSRF_SECRET: validCsrfSecret,
      };
      assert.throws(() => assertProductionAuthSecrets(missingSession), AuthConfigurationError);

      const shortSecret: ServerRuntimeEnv = {
        DB: db,
        APP_ENV: appEnv,
        SESSION_SECRET: 'too-short-31-chars-0123456789ab',
        CSRF_SECRET: validCsrfSecret,
      };
      assert.throws(() => assertProductionAuthSecrets(shortSecret), AuthConfigurationError);

      const placeholderSecret: ServerRuntimeEnv = {
        DB: db,
        APP_ENV: appEnv,
        SESSION_SECRET: '2255',
        CSRF_SECRET: '2255',
      };
      assert.throws(() => assertProductionAuthSecrets(placeholderSecret), AuthConfigurationError);

      const identicalSecrets: ServerRuntimeEnv = {
        DB: db,
        APP_ENV: appEnv,
        SESSION_SECRET: validSessionSecret,
        CSRF_SECRET: validSessionSecret,
      };
      assert.throws(() => assertProductionAuthSecrets(identicalSecrets), AuthConfigurationError);

      // HTTP API entry must fail closed (500 AUTH_CONFIGURATION_ERROR) without leaking secrets
      const apiRes = await handleApiRequest(
        new Request('https://dentverse.pages.dev/api/auth/bootstrap-status'),
        missingCsrf,
      );
      assert.equal(apiRes.status, 500);
      const apiJson = (await apiRes.json()) as {
        ok: boolean;
        error: { code: string; messageEn: string };
      };
      assert.equal(apiJson.ok, false);
      assert.equal(apiJson.error.code, 'AUTH_CONFIGURATION_ERROR');
      assert.equal(apiJson.error.messageEn.includes(validSessionSecret), false);

      // Direct auth & CSRF checks must also fail closed
      await assert.rejects(
        () => authenticateRequest(new Request('https://dentverse.pages.dev/api/auth/me'), missingSession),
        AuthConfigurationError,
      );
      await assert.rejects(
        () =>
          verifyCsrfForMutation(
            new Request('https://dentverse.pages.dev/api/auth/logout', { method: 'POST' }),
            missingCsrf,
            'sess-123',
          ),
        AuthConfigurationError,
      );
    }
  });

  it('keeps SESSION_SECRET and CSRF_SECRET independent in dev and production while preserving login, sessions, and CSRF', async () => {
    // Even in dev without env secrets, session and CSRF ephemeral secrets must never be equal
    const devUnsetEnv: ServerRuntimeEnv = { DB: db, APP_ENV: 'development' };
    assert.notEqual(getSessionSecret(devUnsetEnv), getCsrfSecret(devUnsetEnv));

    const prodEnv: ServerRuntimeEnv = {
      DB: db,
      APP_ENV: 'production',
      APP_URL: 'https://dentverse.pages.dev',
      SESSION_SECRET: validSessionSecret,
      CSRF_SECRET: validCsrfSecret,
      STORAGE_MODE: 'unconfigured',
    };

    // Claim platform owner in production mode via Pages Function handler (pure D1 binding)
    const claimRes = await pagesOnRequest({
      request: new Request('https://dentverse.pages.dev/api/auth/setup-platform-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: 'Prod Owner',
          email: 'owner@dentverse-prod.test',
          password: 'StrongProdPassword123!',
        }),
      }),
      env: prodEnv,
    } as unknown as Parameters<typeof pagesOnRequest>[0]);
    assert.equal(claimRes.status, 201);

    const setCookies = extractRawSetCookies(claimRes);
    assert.ok(setCookies.some((c) => c.includes('HttpOnly') && c.includes('Secure')));

    const cookieHeader = extractCookies(claimRes);
    const claimJson = (await claimRes.json()) as { data: { csrfToken: string } };
    const csrfToken = claimJson.data.csrfToken;

    // Session persistence works in preview mode too when preview has valid secrets
    const previewEnv: ServerRuntimeEnv = {
      ...prodEnv,
      APP_ENV: 'preview',
    };

    const meRes = await handleApiRequest(
      new Request('https://preview.dentverse.pages.dev/api/auth/me', {
        headers: { Cookie: cookieHeader },
      }),
      previewEnv,
    );
    assert.equal(meRes.status, 200);

    // Valid CSRF double-submit succeeds
    const prefOk = await handleApiRequest(
      new Request('https://dentverse.pages.dev/api/auth/preferences', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ locale: 'en' }),
      }),
      prodEnv,
    );
    assert.equal(prefOk.status, 200);

    // Rotating ONLY CSRF_SECRET rejects old CSRF token while session stays valid
    const rotatedCsrfEnv: ServerRuntimeEnv = {
      ...prodEnv,
      CSRF_SECRET: 'rotated-csrf-secret-9876543210fedcba-charlie',
    };
    const oldCsrfRejected = await handleApiRequest(
      new Request('https://dentverse.pages.dev/api/auth/preferences', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader,
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ locale: 'ar' }),
      }),
      rotatedCsrfEnv,
    );
    assert.equal(oldCsrfRejected.status, 403);

    // Fetching /api/auth/me under rotated CSRF_SECRET works and issues updated CSRF token
    const meRotatedCsrf = await handleApiRequest(
      new Request('https://dentverse.pages.dev/api/auth/me', {
        headers: { Cookie: cookieHeader },
      }),
      rotatedCsrfEnv,
    );
    assert.equal(meRotatedCsrf.status, 200);
    const newCsrf = ((await meRotatedCsrf.json()) as { data: { csrfToken: string } }).data.csrfToken;
    assert.notEqual(newCsrf, csrfToken);

    // Verify CSRF token only depends on CSRF_SECRET, not SESSION_SECRET
    const altSessionSameCsrf: ServerRuntimeEnv = {
      ...prodEnv,
      SESSION_SECRET: 'rotated-session-secret-9876543210fedcba-delta',
    };
    assert.equal(
      await generateCsrfToken('session-xyz', prodEnv),
      await generateCsrfToken('session-xyz', altSessionSameCsrf),
    );

    // Rotating SESSION_SECRET invalidates existing stored session tokens immediately
    const meAfterSessionRotate = await handleApiRequest(
      new Request('https://dentverse.pages.dev/api/auth/me', {
        headers: { Cookie: cookieHeader },
      }),
      altSessionSameCsrf,
    );
    assert.equal(meAfterSessionRotate.status, 401);
  });

  it('validates Cron Worker scheduled handler and confirms zero LocalSqliteD1Adapter imports in production paths', async () => {
    let waitedPromise: Promise<unknown> | null = null;
    const fakeCtx = {
      waitUntil(promise: Promise<unknown>) {
        waitedPromise = promise;
      },
      passThroughOnException() {},
    } as unknown as ExecutionContext;

    const cronEnv: ServerRuntimeEnv = {
      DB: db as D1DatabaseLike,
      APP_ENV: 'production',
      STORAGE_MODE: 'unconfigured',
    };

    await cronWorker.scheduled({ cron: '*/15 * * * *', scheduledTime: Date.now(), noRetry() {} }, cronEnv, fakeCtx);
    assert.ok(waitedPromise);
    await waitedPromise;

    // Audit production entrypoints and non-db server modules for forbidden SQLite adapter imports
    const productionFiles = [
      'functions/api/[[route]].ts',
      'src/worker-cron.ts',
      'src/server/app.ts',
      'src/server/core/auth.ts',
      'src/server/core/crypto.ts',
      'src/server/core/http.ts',
      'src/server/core/webpush.ts',
      'src/server/cron/jobs.ts',
      'src/server/routes/auth.ts',
      'src/server/routes/clinic.ts',
      'src/server/routes/notifications.ts',
      'src/server/routes/patient.ts',
      'src/server/routes/platform.ts',
      'src/server/routes/public.ts',
    ];
    for (const rel of productionFiles) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.equal(
        content.includes('LocalSqliteD1Adapter'),
        false,
        `Production file ${rel} must not import LocalSqliteD1Adapter`,
      );
      assert.equal(
        content.includes('local-env'),
        false,
        `Production file ${rel} must not import local-env`,
      );
    }
  });
});
