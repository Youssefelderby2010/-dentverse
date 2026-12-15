import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { handleApiRequest } from './src/server/app.ts';
import { assertProductionAuthSecrets } from './src/server/core/auth.ts';
import {
  resolveLocalAppEnv,
  resolveLocalDbPath,
  resolveLocalStorageMode,
} from './src/server/db/local-env.ts';
import { runLocalMigrations } from './src/server/db/migrate.ts';
import { LocalSqliteD1Adapter } from './src/server/db/sqlite-d1.ts';
import type { ServerRuntimeEnv } from './src/shared/d1.ts';

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const localDbPath = resolveLocalDbPath(process.env.LOCAL_DB_PATH);
  const appEnv = resolveLocalAppEnv(process.env.APP_ENV, process.env.NODE_ENV);
  const storageMode = resolveLocalStorageMode(process.env.STORAGE_MODE);
  const db = new LocalSqliteD1Adapter(localDbPath);

  await runLocalMigrations(db, path.resolve(process.cwd(), 'migrations'));

  const runtimeEnv: ServerRuntimeEnv = {
    DB: db,
    APP_URL: process.env.APP_URL || `http://localhost:${port}`,
    APP_ENV: appEnv,
    SESSION_SECRET: process.env.SESSION_SECRET,
    CSRF_SECRET: process.env.CSRF_SECRET,
    BOOTSTRAP_SETUP_TOKEN: process.env.BOOTSTRAP_SETUP_TOKEN,
    STORAGE_MODE: storageMode,
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: process.env.VAPID_SUBJECT,
    DEFAULT_LOCALE: process.env.DEFAULT_LOCALE || 'ar',
    DEFAULT_TIMEZONE: process.env.DEFAULT_TIMEZONE || 'Africa/Cairo',
  };

  assertProductionAuthSecrets(runtimeEnv);

  const app = express();
  app.set('trust proxy', true);

  // Bridge all /api/* routes to the shared Web-Standard Cloudflare Pages handler
  app.all('/api/*', async (req, res) => {
    try {
      const protocol = req.protocol || 'http';
      const host = req.get('host') || `localhost:${port}`;
      const url = `${protocol}://${host}${req.originalUrl}`;

      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (Array.isArray(val)) {
          for (const item of val) headers.append(key, item);
        } else if (typeof val === 'string') {
          headers.set(key, val);
        }
      }

      const chunks: Buffer[] = [];
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        await new Promise<void>((resolve, reject) => {
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => resolve());
          req.on('error', reject);
        });
      }

      const webRequest = new Request(url, {
        method: req.method,
        headers,
        body:
          req.method !== 'GET' && req.method !== 'HEAD' && chunks.length > 0
            ? (Buffer.concat(chunks) as unknown as BodyInit)
            : undefined,
      });

      const webResponse = await handleApiRequest(webRequest, runtimeEnv);

      res.status(webResponse.status);
      const setCookies =
        typeof (webResponse.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
          ? (webResponse.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : [];

      webResponse.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        res.setHeader(key, value);
      });
      if (setCookies.length > 0) {
        res.setHeader('Set-Cookie', setCookies);
      }

      const bodyBuffer = Buffer.from(await webResponse.arrayBuffer());
      res.send(bodyBuffer);
    } catch (err) {
      console.error('[server.ts API bridge error]', err);
      res.status(500).json({ ok: false, error: { code: 'BRIDGE_ERROR', messageEn: 'Server bridge failure.' } });
    }
  });

  const httpServer = http.createServer(app);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`DENTVERSE server listening on http://0.0.0.0:${port} (SQLite: ${localDbPath})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DENTVERSE server:', err);
  process.exit(1);
});
