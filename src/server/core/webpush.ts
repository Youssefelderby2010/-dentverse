import type { D1DatabaseLike, ServerRuntimeEnv } from '../../shared/d1.ts';
import { fromBase64Url, toBase64Url } from './crypto.ts';

export interface PushDispatchResult {
  configured: boolean;
  attempted: number;
  sent: number;
  failed: number;
  reason?: string;
}

export function isWebPushConfigured(env: ServerRuntimeEnv): boolean {
  const pub = env.VAPID_PUBLIC_KEY?.trim();
  const priv = env.VAPID_PRIVATE_KEY?.trim();
  const sub = env.VAPID_SUBJECT?.trim();
  if (!pub || !priv || !sub) return false;
  if (!sub.startsWith('mailto:') && !sub.startsWith('https://')) return false;
  try {
    const pubBytes = fromBase64Url(pub);
    const privBytes = fromBase64Url(priv);
    return pubBytes.length === 65 && pubBytes[0] === 0x04 && privBytes.length === 32;
  } catch {
    return false;
  }
}

async function createVapidJwt(
  audience: string,
  subject: string,
  publicKeyBase64Url: string,
  privateKeyBase64Url: string,
): Promise<string> {
  const enc = new TextEncoder();
  const header = toBase64Url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payload = toBase64Url(
    enc.encode(JSON.stringify({ aud: audience, exp, sub: subject })),
  );
  const unsigned = `${header}.${payload}`;

  const pubBytes = fromBase64Url(publicKeyBase64Url);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('Invalid VAPID public key format (expected 65-byte uncompressed P-256 point).');
  }
  const x = toBase64Url(pubBytes.slice(1, 33));
  const y = toBase64Url(pubBytes.slice(33, 65));

  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x,
    y,
    d: privateKeyBase64Url,
    ext: true,
  };

  const key = await globalThis.crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const signature = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    enc.encode(unsigned),
  );

  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * Dispatches privacy-safe push pings (no medical/financial payload on lock screen).
 * If VAPID keys are not configured, reports `configured: false` without inventing fake keys.
 */
export async function dispatchUserWebPush(
  db: D1DatabaseLike,
  env: ServerRuntimeEnv,
  userId: string,
  _notificationId: string,
): Promise<PushDispatchResult> {
  if (!isWebPushConfigured(env)) {
    return {
      configured: false,
      attempted: 0,
      sent: 0,
      failed: 0,
      reason: 'VAPID keys are not configured in server environment.',
    };
  }

  const subs = await db
    .prepare(
      'SELECT id, endpoint FROM push_subscriptions WHERE user_id = ? AND is_active = 1',
    )
    .bind(userId)
    .all<{ id: string; endpoint: string }>();

  if (subs.results.length === 0) {
    return { configured: true, attempted: 0, sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;

  for (const sub of subs.results) {
    try {
      const endpointUrl = new URL(sub.endpoint);
      if (endpointUrl.protocol !== 'https:') {
        failed += 1;
        continue;
      }
      const audience = `${endpointUrl.protocol}//${endpointUrl.host}`;
      const jwt = await createVapidJwt(
        audience,
        env.VAPID_SUBJECT!.trim(),
        env.VAPID_PUBLIC_KEY!.trim(),
        env.VAPID_PRIVATE_KEY!.trim(),
      );

      // Signal push wakeup without putting sensitive clinical/financial data in push wire payload.
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          TTL: '86400',
          Urgency: 'normal',
          Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY!.trim()}`,
        },
      });

      if (res.ok || res.status === 201) {
        sent += 1;
      } else {
        failed += 1;
        if (res.status === 404 || res.status === 410) {
          await db
            .prepare("UPDATE push_subscriptions SET is_active = 0, updated_at = datetime('now') WHERE id = ?")
            .bind(sub.id)
            .run();
        }
      }
    } catch {
      failed += 1;
    }
  }

  return {
    configured: true,
    attempted: subs.results.length,
    sent,
    failed,
  };
}
