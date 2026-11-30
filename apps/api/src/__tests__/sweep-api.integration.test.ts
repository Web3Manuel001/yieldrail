import { afterEach, describe, expect, it } from 'vitest';

import { runSweepTick } from '../jobs/sweep.job';
import { createHarness, NOW, type Harness } from './harness';
import { INVESTOR_ID, PRODUCT_ID, closeHarness, onboard } from './order.helpers';

const KEEP_IDLE_100 = '1000000000';

function postRule(h: Harness, payload: Record<string, unknown>) {
  return h.app.inject({ method: 'POST', url: '/v1/sweeps', payload });
}

function listRules(h: Harness, investorId: string) {
  return h.app.inject({
    method: 'GET',
    url: `/v1/sweeps?investorId=${encodeURIComponent(investorId)}`,
  });
}

describe('sweep rule routes', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  it('creates a rule with the default dust floor and lists it', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    const created = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      enabled: true,
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({
      rule: {
        id: expect.any(String),
        investorId: INVESTOR_ID,
        productId: PRODUCT_ID,
        keepIdleMinor: KEEP_IDLE_100,
        minSweepMinor: '10000000',
        enabled: true,
      },
    });

    const listed = await listRules(h, INVESTOR_ID);
    expect(listed.statusCode).toBe(200);
    const rules = (listed.json() as { rules: Array<{ id: string }> }).rules;
    expect(rules).toHaveLength(1);
    expect(rules[0]?.id).toBe(
      (created.json() as { rule: { id: string } }).rule.id,
    );
  });

  it('updates the rule in place for the same investor and product', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    const first = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      enabled: true,
    });
    const second = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: '500000000',
      minSweepMinor: '20000000',
      enabled: false,
    });
    expect(second.statusCode).toBe(200);

    const firstId = (first.json() as { rule: { id: string } }).rule.id;
    const updated = (second.json() as { rule: Record<string, unknown> }).rule;
    expect(updated).toMatchObject({
      id: firstId,
      keepIdleMinor: '500000000',
      minSweepMinor: '20000000',
      enabled: false,
    });

    const listed = await listRules(h, INVESTOR_ID);
    expect(
      (listed.json() as { rules: unknown[] }).rules,
    ).toHaveLength(1);
  });

  it('rejects an unknown investor and an unknown product', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    const unknownInvestor = await postRule(h, {
      investorId: 'inv-missing',
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      enabled: true,
    });
    expect(unknownInvestor.statusCode).toBe(404);
    expect(unknownInvestor.json()).toMatchObject({ error: 'NOT_FOUND' });

    const unknownProduct = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: 'NOPE',
      keepIdleMinor: KEEP_IDLE_100,
      enabled: true,
    });
    expect(unknownProduct.statusCode).toBe(404);
    expect(unknownProduct.json()).toMatchObject({ error: 'NOT_FOUND' });

    const missingQuery = await listRules(h, 'inv-missing');
    expect(missingQuery.statusCode).toBe(404);
  });

  it('rejects malformed amounts and unknown fields', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    const decimal = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: '10.5',
      enabled: true,
    });
    expect(decimal.statusCode).toBe(400);

    const negative = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: '-1',
      enabled: true,
    });
    expect(negative.statusCode).toBe(400);

    const zeroDust = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      minSweepMinor: '0',
      enabled: true,
    });
    expect(zeroDust.statusCode).toBe(400);

    const unknownField = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      enabled: true,
      thresholdMinor: '1',
    });
    expect(unknownField.statusCode).toBe(400);

    const missingQuery = await h.app.inject({ method: 'GET', url: '/v1/sweeps' });
    expect(missingQuery.statusCode).toBe(400);
  });

  it('reports the last tick, filtered to the investor', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    // No tick has run yet.
    const before = await listRules(h, INVESTOR_ID);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toMatchObject({ lastTick: null });

    // A disabled rule is a deterministic outcome with no chain calls.
    const created = await postRule(h, {
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      keepIdleMinor: KEEP_IDLE_100,
      enabled: false,
    });
    expect(created.statusCode).toBe(200);
    const ruleId = (created.json() as { rule: { id: string } }).rule.id;

    const ran = await runSweepTick(h.container, 'run-1');
    if (!ran.ok) throw ran.error;
    expect(ran.value).toBe(1);

    const after = await listRules(h, INVESTOR_ID);
    expect(after.statusCode).toBe(200);
    const body = after.json() as {
      lastTick: {
        runId: string;
        at: string;
        outcomes: Array<Record<string, unknown>>;
      } | null;
    };
    expect(body.lastTick).not.toBeNull();
    expect(body.lastTick?.runId).toBe('run-1');
    expect(body.lastTick?.at).toBe(NOW.toISOString());
    expect(body.lastTick?.outcomes).toEqual([
      { ruleId, status: 'skipped', reason: 'disabled' },
    ]);

    // Only the most recent tick survives.
    const second = await runSweepTick(h.container, 'run-2');
    if (!second.ok) throw second.error;
    const listed = await listRules(h, INVESTOR_ID);
    expect(
      (listed.json() as { lastTick: { runId: string } | null }).lastTick?.runId,
    ).toBe('run-2');
  });
});
