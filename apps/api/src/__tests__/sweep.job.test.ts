import { afterEach, describe, expect, it } from 'vitest';

import { startSweepJob, type SweepJobLogger } from '../jobs/sweep.job';
import { createHarness, type Harness } from './harness';
import { INVESTOR_ID, PRODUCT_ID, closeHarness, onboard } from './order.helpers';

const RUN_ID = '2026-11-29T12:00:00.000Z';
/** Far-future schedule so a test can never be hit by a real tick. */
const ONCE_A_YEAR = '0 0 1 1 *';
const KEEP_IDLE_100 = '1000000000';
const BALANCE_150 = 1_500_000_000n;

function collectingLogger() {
  const records: Array<{ level: 'info' | 'warn'; record: Record<string, unknown> }> =
    [];
  const logger: SweepJobLogger = {
    info: (record) => records.push({ level: 'info', record }),
    warn: (record) => records.push({ level: 'warn', record }),
  };
  return { logger, records };
}

describe('sweep job', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  it('refuses to start on an invalid cron expression', () => {
    harness = createHarness();
    const job = startSweepJob(harness.container, { expression: 'every-soon' });

    expect(job.ok).toBe(false);
    if (job.ok) throw new Error('expected a failure');
    expect(job.error.code).toBe('VALIDATION');
  });

  it('runs one tick on demand and logs money as integer-minor strings', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', BALANCE_150);

    const created = await h.app.inject({
      method: 'POST',
      url: '/v1/sweeps',
      payload: {
        investorId: INVESTOR_ID,
        productId: PRODUCT_ID,
        keepIdleMinor: KEEP_IDLE_100,
        enabled: true,
      },
    });
    expect(created.statusCode).toBe(200);

    const { logger, records } = collectingLogger();
    const job = startSweepJob(h.container, {
      expression: ONCE_A_YEAR,
      logger,
    });
    if (!job.ok) throw job.error;

    const ran = await job.value.runOnce(RUN_ID);
    if (!ran.ok) throw ran.error;
    expect(ran.value).toBe(1);

    expect(records).toHaveLength(1);
    expect(records[0]?.level).toBe('info');
    expect(records[0]?.record).toMatchObject({
      event: 'sweep.outcome',
      runId: RUN_ID,
      status: 'subscribed',
      usdcAmountMinor: '500000000',
      balanceMinor: '1500000000',
    });
    for (const value of Object.values(records[0]?.record ?? {})) {
      expect(typeof value).not.toBe('bigint');
    }

    job.value.stop();
  });
});
