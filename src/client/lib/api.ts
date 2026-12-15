import type { ApiErrorBody, ApiSuccessBody } from '../../shared/types.ts';

let memoryCsrfToken: string | null = null;

export function setClientCsrfToken(token: string | null): void {
  memoryCsrfToken = token;
}

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const parts = document.cookie.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly messageAr: string;
  readonly messageEn: string;
  readonly status: number;

  constructor(code: string, messageAr: string, messageEn: string, status: number) {
    super(messageEn);
    this.code = code;
    this.messageAr = messageAr;
    this.messageEn = messageEn;
    this.status = status;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');

  if (method !== 'GET' && method !== 'HEAD') {
    if (!headers.has('Content-Type') && options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    const csrf = memoryCsrfToken || readCookie('dentverse_csrf');
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let parsed: ApiSuccessBody<T> | ApiErrorBody | null = null;
  try {
    parsed = text ? (JSON.parse(text) as ApiSuccessBody<T> | ApiErrorBody) : null;
  } catch {
    throw new ApiClientError(
      'INVALID_SERVER_RESPONSE',
      'استجابة غير صالحة من الخادم.',
      'Invalid response received from server.',
      res.status,
    );
  }

  if (!res.ok || !parsed || !parsed.ok) {
    const err = parsed && !parsed.ok ? parsed.error : null;
    throw new ApiClientError(
      err?.code || 'REQUEST_FAILED',
      err?.messageAr || 'تعذر إتمام الطلب.',
      err?.messageEn || 'Request failed.',
      res.status,
    );
  }

  return parsed.data;
}

export function formatMoneyCents(cents: number, currency = 'EGP'): string {
  const amount = (cents / 100).toFixed(2);
  return `${amount} ${currency}`;
}
