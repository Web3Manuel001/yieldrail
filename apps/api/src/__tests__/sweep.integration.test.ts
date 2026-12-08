import { afterEach, describe, expect, it } from 'vitest';

import { createHarness, keypair, postOnboard, type Harness } from './harness';
import {
  INVESTOR_ID,
  PRODUCT_ID,
  closeHarness,
  eventTypes,
  onboard,
} from './order.helpers';

const RUN_ID = '2026-11-29T12:00:00.000Z';
const KEEP_IDLE_100 = 1_000_000_000n; // 100 USDC kept liquid
const BALANCE_150 = 1_500_000_000n; // 150 USDC observed on chain
const EXCESS_50 = 500_000_000n; // 50 USDC swept
const MIN_SWEEP_1 = 10_000_000n; // 1 USDC dust floor

interface RuleDto {
  id: string;
  investorId: string;
  productId: string;
  keepIdleMinor: string;
  minSweepMinor: string;
  enabled: boolean;
}

function postRule(h: Harness, payload: Record<string, unknown>) {
  return h.app.inject({ method: 'POST', url: '/v1/sweeps', payload });
}

function ruleOf(response: { json(): unknown }): RuleDto {
  return (response.json() as { rule: RuleDto }).rule;
}

async function createRule(
  h: Harness,
  payload: Record<string, unknown>,
): Promise<RuleDto> {
  const response = await postRule(h, payload);
  if (response.statusCode !== 200) {
    throw new Error(`rule creation failed: ${response.body}`);
  }
  return ruleOf(response);
}

function baseRule(h: Harness, investorId: string, keepIdle: bigint) {
  return {
    investorId,
    productId: PRODUCT_ID,
    keepIdleMinor: keepIdle.toString(),
    enabled: true,
  };
}

async function sweepTick(h: Harness, runId: string) {
  const result = await h.container.runSweep.execute({ runId });
  if (!result.ok) throw result.error;
  return result.value.outcomes;
}

async function orderForKey(h: Harness, key: string) {
  const found = await h.container.orderRepository.findByIdempotencyKey(key);
  if (!found.ok) throw found.error;
  return found.value;
}

async function positionOf(
  h: Harness,
  investorId: string,
  asset: string,
): Promise<bigint> {
  const position = await h.container.ledger.getPosition(investorId, asset);
  if (!position.ok) throw position.error;
  return position.value;
}

describe('run-sweep use-case', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  it('sweeps exactly the excess above the idle floor once', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', BALANCE_150);
    const rule = await createRule(h, baseRule(h, INVESTOR_ID, KEEP_IDLE_100));

    const outcomes = await sweepTick(h, RUN_ID);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({
      ruleId: rule.id,
      status: 'subscribed',
      replayed: false,
      balanceMinor: BALANCE_150,
      usdcAmountMinor: EXCESS_50,
    });

    const key = `sweep:${rule.id}:${RUN_ID}`;
    const order = await orderForKey(h, key);
    expect(order?.status).toBe('SETTLED');
    expect(order?.usdcAmountMinor).toBe(EXCESS_50);
    expect(await positionOf(h, INVESTOR_ID, 'USTBL')).toBe(EXCESS_50);
    expect(eventTypes(h)).toContain('sweep.executed');
    expect(h.eventBus.events.at(-1)?.payload).toMatchObject({
      ruleId: rule.id,
      orderId: order?.id,
      runId: RUN_ID,
      balanceMinor: BALANCE_150.toString(),
      usdcAmountMinor: EXCESS_50.toString(),
    });
  });

  it('does nothing when the balance equals the idle floor', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', KEEP_IDLE_100);
    const rule = await createRule(h, baseRule(h, INVESTOR_ID, KEEP_IDLE_100));
    const before = h.submitted.length;

    const outcomes = await sweepTick(h, RUN_ID);
    expect(outcomes).toEqual([
      { ruleId: rule.id, status: 'skipped', reason: 'below-threshold' },
    ]);
    expect(h.submitted).toHaveLength(before);
    expect(await orderForKey(h, `sweep:${rule.id}:${RUN_ID}`)).toBeNull();
  });

  it('skips a sub-minimum excess as dust without creating an order', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    // 100.9999999 USDC: the excess is 1 stroop short of the dust floor.
    h.setBalance(
      h.investor.publicKey,
      'USDC',
      KEEP_IDLE_100 + MIN_SWEEP_1 - 1n,
    );
    const rule = await createRule(h, baseRule(h, INVESTOR_ID, KEEP_IDLE_100));
    const before = h.submitted.length;

    const outcomes = await sweepTick(h, RUN_ID);
    expect(outcomes).toEqual([
      { ruleId: rule.id, status: 'skipped', reason: 'dust' },
    ]);
    expect(h.submitted).toHaveLength(before);
    expect(await orderForKey(h, `sweep:${rule.id}:${RUN_ID}`)).toBeNull();
  });

  it('skips a disabled rule', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', BALANCE_150);
    const rule = await createRule(h, {
      ...baseRule(h, INVESTOR_ID, KEEP_IDLE_100),
      enabled: false,
    });
    const before = h.submitted.length;

    const outcomes = await sweepTick(h, RUN_ID);
    expect(outcomes).toEqual([
      { ruleId: rule.id, status: 'skipped', reason: 'disabled' },
    ]);
    expect(h.submitted).toHaveLength(before);
    expect(await orderForKey(h, `sweep:${rule.id}:${RUN_ID}`)).toBeNull();
  });

  it('does not let one rule failure stop the other rules', async () => {
    const second = keypair();
    let failSecond = false;
    harness = createHarness({
      failLoadAccount: (publicKey) =>
        failSecond && publicKey === second.publicKey,
    });
    const h = harness;
    await onboard(h);

    const onboarded = await postOnboard(h, {
      investorId: 'inv-002',
      wallet: second.publicKey,
      jurisdiction: 'NG',
      productId: PRODUCT_ID,
    });
    expect(onboarded.statusCode).toBe(200);

    h.setBalance(h.investor.publicKey, 'USDC', BALANCE_150);
    const healthy = await createRule(h, baseRule(h, INVESTOR_ID, KEEP_IDLE_100));
    const broken = await createRule(h, baseRule(h, 'inv-002', KEEP_IDLE_100));
    failSecond = true;

    const outcomes = await sweepTick(h, RUN_ID);
    expect(outcomes).toHaveLength(2);
    expect(
      outcomes.find((outcome) => outcome.ruleId === healthy.id),
    ).toMatchObject({ status: 'subscribed', usdcAmountMinor: EXCESS_50 });
    expect(
      outcomes.find((outcome) => outcome.ruleId === broken.id),
    ).toMatchObject({ status: 'failed', code: 'CHAIN' });
    expect((await orderForKey(h, `sweep:${healthy.id}:${RUN_ID}`))?.status).toBe(
      'SETTLED',
    );
    expect(await orderForKey(h, `sweep:${broken.id}:${RUN_ID}`)).toBeNull();
  });

  it('replays the same tick without a second subscribe', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', BALANCE_150);
    const rule = await createRule(h, baseRule(h, INVESTOR_ID, KEEP_IDLE_100));

    const first = await sweepTick(h, RUN_ID);
    expect(first[0]).toMatchObject({ status: 'subscribed', replayed: false });
    const submittedAfterFirst = h.submitted.length;

    const replay = await sweepTick(h, RUN_ID);
    expect(replay[0]).toMatchObject({ status: 'subscribed', replayed: true });
    expect(h.submitted).toHaveLength(submittedAfterFirst);
    expect(
      eventTypes(h).filter((type) => type === 'sweep.executed'),
    ).toHaveLength(1);

    // A new tick is a new key: the balance check, not the key, stops a
    // redundant sweep once the wallet is back at the idle floor.
    const nextTick = await sweepTick(h, '2026-11-29T13:00:00.000Z');
    expect(nextTick[0]).toMatchObject({ status: 'subscribed', replayed: false });
    expect(h.submitted.length).toBe(submittedAfterFirst + 2);
  });
});
