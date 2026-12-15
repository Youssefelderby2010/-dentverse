import { runScheduledJobs } from './server/cron/jobs.ts';
import type { ServerRuntimeEnv } from './shared/d1.ts';

export default {
  async scheduled(
    _controller: ScheduledController,
    env: ServerRuntimeEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runScheduledJobs(env).then((summary) => {
        console.log('[dentverse-cron]', JSON.stringify(summary));
      }),
    );
  },
};
