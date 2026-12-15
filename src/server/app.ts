import type { ServerRuntimeEnv } from '../shared/d1.ts';
import {
  AuthConfigurationError,
  assertProductionAuthSecrets,
  isProductionOrPreview,
} from './core/auth.ts';
import { errorResponse, jsonResponse } from './core/http.ts';
import { handleAuthRoutes } from './routes/auth.ts';
import { handleClinicRoutes } from './routes/clinic.ts';
import { handleNotificationRoutes } from './routes/notifications.ts';
import { handlePatientRoutes } from './routes/patient.ts';
import { handlePlatformRoutes } from './routes/platform.ts';
import { handlePublicRoutes } from './routes/public.ts';

export async function handleApiRequest(
  request: Request,
  env: ServerRuntimeEnv,
): Promise<Response> {
  try {
    if (isProductionOrPreview(env)) {
      assertProductionAuthSecrets(env);
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/health' && request.method.toUpperCase() === 'GET') {
      await env.DB.prepare('SELECT 1 AS ok').first();
      return jsonResponse({
        status: 'healthy',
        database: 'connected',
        storageMode: env.STORAGE_MODE || 'unconfigured',
        timestamp: new Date().toISOString(),
      });
    }

    const handlers = [
      handleAuthRoutes,
      handlePublicRoutes,
      handlePlatformRoutes,
      handleClinicRoutes,
      handlePatientRoutes,
      handleNotificationRoutes,
    ];

    for (const handler of handlers) {
      const response = await handler(request, env, path);
      if (response) return response;
    }

    return errorResponse(
      'NOT_FOUND',
      'نقطة النهاية المطلوبة غير موجودة.',
      `API endpoint ${path} not found.`,
      404,
    );
  } catch (err) {
    if (err instanceof AuthConfigurationError) {
      console.error('[DENTVERSE Auth Configuration Error]', err.message);
      return errorResponse(
        'AUTH_CONFIGURATION_ERROR',
        'إعدادات الأمان للخادم غير مكتملة.',
        err.message,
        500,
      );
    }
    console.error('[DENTVERSE API Error]', err);
    return errorResponse(
      'INTERNAL_ERROR',
      'حدث خطأ داخلي في الخادم.',
      err instanceof Error ? err.message : 'Internal server error.',
      500,
    );
  }
}
