import type { ApiErrorBody, ApiSuccessBody } from '../../shared/types.ts';

export const SESSION_COOKIE_NAME = 'dentverse_session';
export const CSRF_COOKIE_NAME = 'dentverse_csrf';

export function jsonResponse<T>(
  data: T,
  status = 200,
  extraHeaders?: Record<string, string | string[]>,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (extraHeaders) {
    for (const [key, val] of Object.entries(extraHeaders)) {
      if (Array.isArray(val)) {
        for (const item of val) headers.append(key, item);
      } else {
        headers.set(key, val);
      }
    }
  }
  const body: ApiSuccessBody<T> = { ok: true, data };
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorResponse(
  code: string,
  messageAr: string,
  messageEn: string,
  status = 400,
  details?: unknown,
): Response {
  const body: ApiErrorBody = {
    ok: false,
    error: {
      code,
      messageAr,
      messageEn,
      ...(details !== undefined ? { details } : {}),
    },
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function parseJsonBody<T extends Record<string, unknown>>(
  request: Request,
  maxBytes = 256 * 1024,
): Promise<{ ok: true; body: T } | { ok: false; response: Response }> {
  const contentLength = request.headers.get('content-length');
  if (contentLength && Number(contentLength) > maxBytes) {
    return {
      ok: false,
      response: errorResponse(
        'PAYLOAD_TOO_LARGE',
        'حجم الطلب يتجاوز الحد المسموح.',
        'Request payload exceeds maximum allowed size.',
        413,
      ),
    };
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: errorResponse(
        'INVALID_BODY',
        'تعذر قراءة جسم الطلب.',
        'Could not read request body.',
        400,
      ),
    };
  }

  if (rawText.length > maxBytes) {
    return {
      ok: false,
      response: errorResponse(
        'PAYLOAD_TOO_LARGE',
        'حجم الطلب يتجاوز الحد المسموح.',
        'Request payload exceeds maximum allowed size.',
        413,
      ),
    };
  }

  if (!rawText.trim()) {
    return { ok: true, body: {} as T };
  }

  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: errorResponse(
          'INVALID_JSON_OBJECT',
          'يجب أن يكون جسم الطلب كائن JSON صالحًا.',
          'Request body must be a valid JSON object.',
          400,
        ),
      };
    }
    return { ok: true, body: parsed as T };
  } catch {
    return {
      ok: false,
      response: errorResponse(
        'INVALID_JSON',
        'تنسيق JSON غير صالح.',
        'Malformed JSON payload.',
        400,
      ),
    };
  }
}

export function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get('cookie');
  if (!header) return {};
  const result: Record<string, string> = {};
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function isHttpsRequest(request: Request, appEnv?: string): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  try {
    const url = new URL(request.url);
    if (url.protocol === 'https:') return true;
  } catch {
    // ignore
  }
  const normalized = appEnv?.trim().toLowerCase();
  return normalized === 'production' || normalized === 'preview';
}

export function buildCookieHeader(
  name: string,
  value: string,
  options: {
    maxAgeSeconds: number;
    httpOnly: boolean;
    https: boolean;
  },
): string {
  const segments = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.httpOnly) {
    segments.push('HttpOnly');
  }
  if (options.https) {
    segments.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    segments.push('SameSite=Lax');
  }
  return segments.join('; ');
}

export function getClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0]?.trim() || 'unknown';
  return '127.0.0.1';
}

export function sanitizeString(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function isValidSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length >= 2 && value.length <= 64;
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 180;
}

export function isValidIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isValidTime24(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
