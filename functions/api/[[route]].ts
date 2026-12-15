import { handleApiRequest } from '../../src/server/app.ts';
import type { ServerRuntimeEnv } from '../../src/shared/d1.ts';

export const onRequest: PagesFunction<ServerRuntimeEnv> = async (context) => {
  return handleApiRequest(context.request, context.env);
};
