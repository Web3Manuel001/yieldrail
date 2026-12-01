import { buildApp } from './app';
import { createContainer } from './container';
import { loadRootEnv } from './env';
import { startSweepJob } from './jobs/sweep.job';

// Repo-root .env first: everything below (PORT, container config) reads it.
const env = loadRootEnv();
if (!env.ok) {
  console.error(
    JSON.stringify({
      level: 'error',
      message: env.error.message,
      code: env.error.code,
    }),
  );
  process.exit(1);
}

const port = Number.parseInt(process.env.PORT ?? '3000', 10);
const container = createContainer();

if (!container.ok) {
  console.error(
    JSON.stringify({
      level: 'error',
      message: container.error.message,
      code: container.error.code,
    }),
  );
  process.exit(1);
}

const app = buildApp(container.value);

const sweepJob = startSweepJob(container.value, {
  expression: process.env.SWEEP_CRON,
  logger: {
    info: (record) => app.log.info(record),
    warn: (record) => app.log.warn(record),
  },
});

if (!sweepJob.ok) {
  app.log.error(
    { code: sweepJob.error.code },
    sweepJob.error.message,
  );
  container.value.close();
  process.exit(1);
}

app.addHook('onClose', async () => {
  sweepJob.value.stop();
});

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  container.value.close();
  process.exit(1);
}
