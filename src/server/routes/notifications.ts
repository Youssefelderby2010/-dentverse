import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import { authenticateRequest, verifyCsrfForMutation } from '../core/auth.ts';
import { randomId } from '../core/crypto.ts';
import {
  errorResponse,
  jsonResponse,
  parseJsonBody,
  sanitizeString,
} from '../core/http.ts';
import { isWebPushConfigured } from '../core/webpush.ts';

export async function handleNotificationRoutes(
  request: Request,
  env: ServerRuntimeEnv,
  path: string,
): Promise<Response | null> {
  const method = request.method.toUpperCase();

  if (path === '/api/push/vapid-public-key' && method === 'GET') {
    const configured = isWebPushConfigured(env);
    return jsonResponse({
      configured,
      publicKey: configured ? env.VAPID_PUBLIC_KEY!.trim() : null,
    });
  }

  if (path === '/api/notifications' && method === 'GET') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;

    const list = await env.DB.prepare(
      `SELECT id, tenant_id, user_id, type, title_ar, title_en, body_ar, body_en,
              related_entity_type, related_entity_id, is_read, read_at, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 60`,
    )
      .bind(auth.user.userId)
      .all();

    const unreadRow = await env.DB.prepare(
      'SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND is_read = 0',
    )
      .bind(auth.user.userId)
      .first<{ cnt: number }>();

    return jsonResponse({
      notifications: list.results,
      unreadCount: unreadRow?.cnt ?? 0,
    });
  }

  const markReadMatch = path.match(/^\/api\/notifications\/([A-Za-z0-9-]+)\/read$/);
  if (markReadMatch && method === 'POST') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;

    const id = markReadMatch[1]!;
    await env.DB.prepare(
      'UPDATE notifications SET is_read = 1, read_at = ? WHERE id = ? AND user_id = ?',
    )
      .bind(new Date().toISOString(), id, auth.user.userId)
      .run();

    return jsonResponse({ updated: true });
  }

  if (path === '/api/notifications/read-all' && method === 'POST') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;

    await env.DB.prepare(
      'UPDATE notifications SET is_read = 1, read_at = ? WHERE user_id = ? AND is_read = 0',
    )
      .bind(new Date().toISOString(), auth.user.userId)
      .run();

    return jsonResponse({ updated: true });
  }

  if (path === '/api/push/subscribe' && method === 'POST') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;

    if (!isWebPushConfigured(env)) {
      return errorResponse(
        'VAPID_NOT_CONFIGURED',
        'مفاتيح VAPID غير مهيأة في الخادم بعد. يرجى إعداد VAPID_PUBLIC_KEY وVAPID_PRIVATE_KEY.',
        'VAPID keys are not configured on the server yet.',
        503,
      );
    }

    const parsed = await parseJsonBody<{
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    }>(request);
    if (!parsed.ok) return parsed.response;

    const endpoint = sanitizeString(parsed.body.endpoint, 500);
    const p256dh = sanitizeString(parsed.body.keys?.p256dh, 300);
    const authKey = sanitizeString(parsed.body.keys?.auth, 300);

    try {
      const url = new URL(endpoint);
      if (url.protocol !== 'https:') {
        throw new Error('HTTPS required');
      }
    } catch {
      return errorResponse('INVALID_PUSH_ENDPOINT', 'رابط الاشتراك غير صالح.', 'Valid HTTPS push endpoint is required.', 400);
    }

    if (!p256dh || !authKey) {
      return errorResponse('INVALID_PUSH_KEYS', 'مفاتيح الاشتراك غير مكتملة.', 'Push encryption keys are required.', 400);
    }

    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO push_subscriptions (id, tenant_id, user_id, endpoint, p256dh, auth, user_agent, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         tenant_id = excluded.tenant_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         is_active = 1,
         updated_at = excluded.updated_at`,
    )
      .bind(
        randomId(),
        auth.user.tenantId,
        auth.user.userId,
        endpoint,
        p256dh,
        authKey,
        sanitizeString(request.headers.get('user-agent') || '', 250),
        now,
        now,
      )
      .run();

    return jsonResponse({ subscribed: true }, 201);
  }

  if (path === '/api/push/unsubscribe' && method === 'POST') {
    const auth = await authenticateRequest(request, env);
    if (!auth.ok) return auth.response;
    const csrfErr = await verifyCsrfForMutation(request, env, auth.sessionId);
    if (csrfErr) return csrfErr;

    const parsed = await parseJsonBody<{ endpoint?: string }>(request);
    if (!parsed.ok) return parsed.response;
    const endpoint = sanitizeString(parsed.body.endpoint, 500);

    await env.DB.prepare(
      'UPDATE push_subscriptions SET is_active = 0, updated_at = ? WHERE endpoint = ? AND user_id = ?',
    )
      .bind(new Date().toISOString(), endpoint, auth.user.userId)
      .run();

    return jsonResponse({ unsubscribed: true });
  }

  return null;
}
