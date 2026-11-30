import { AppError, err, ok, type Result } from '@yieldrail/core';
import cron from 'node-cron';

import type { ApiContainer } from '../container';
import { toTickOutcomeDto, type SweepTickSnapshot } from '../sweep-tick-store';

/** Demo cadence: every 15 minutes. Override per environment, not in code. */
export const DEFAULT_SWEEP_CRON = '*/15 * * * *';

/** Structured-log sink; the API passes Fastify's pino logger. */
export interface SweepJobLogger {
  info(record: Record<string, unknown>): void;
  warn(record: Record<string, unknown>): void;
}

export interface SweepJobOptions {
  readonly expression?: string | undefined;
  readonly logger?: SweepJobLogger | undefined;
}

export interface SweepJob {
  /** Run one tick now (defaults to the container clock's tick id). */
  runOnce(runId?: string): Promise<Result<number, AppError>>;
  stop(): void;
}

/**
 * Run a single sweep tick: execute the use-case, snapshot the outcome for
 * GET /v1/sweeps, and log one record per rule. A tick failure is logged and
 * returned; it never crashes the scheduler (and leaves no snapshot).
 */
export async function runSweepTick(
  container: ApiContainer,
  runId: string,
  logger?: SweepJobLogger,
): Promise<Result<number, AppError>> {
  const result = await container.runSweep.execute({ runId });
  if (!result.ok) {
    logger?.warn({
      event: 'sweep.tick.failed',
      runId,
      code: result.error.code,
      message: result.error.message,
    });
    return err(result.error);
  }

  const snapshot: SweepTickSnapshot = {
    runId,
    at: container.clock.now().toISOString(),
    outcomes: result.value.outcomes.map(toTickOutcomeDto),
  };
  container.sweepTicks.record(snapshot);

  // bigint is not JSON-safe; the DTO already renders money as strings.
  for (const outcome of snapshot.outcomes) {
    const record = { event: 'sweep.outcome', runId, ...outcome };
    if (outcome.status === 'failed') logger?.warn(record);
    else logger?.info(record);
  }

  return ok(snapshot.outcomes.length);
}

/**
 * Start the node-cron sweep job. The expression is validated before the
 * scheduler starts so a bad environment value fails loudly at boot.
 */
export function startSweepJob(
  container: ApiContainer,
  options: SweepJobOptions = {},
): Result<SweepJob, AppError> {
  const expression = options.expression ?? DEFAULT_SWEEP_CRON;
  if (!cron.validate(expression)) {
    return err(
      new AppError('VALIDATION', `Invalid sweep cron expression: ${expression}`),
    );
  }

  const task = cron.schedule(
    expression,
    () => {
      void runSweepTick(
        container,
        container.clock.now().toISOString(),
        options.logger,
      );
    },
    { noOverlap: true },
  );

  return ok({
    runOnce: (runId?: string) =>
      runSweepTick(
        container,
        runId ?? container.clock.now().toISOString(),
        options.logger,
      ),
    stop: () => task.stop(),
  });
}
