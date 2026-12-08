import { STROOPS_PER_UNIT, parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { createDemoProvider, DEMO_PROVIDER_ID } from './demo.provider';

const INVESTOR = 'inv-1';
const PRODUCT = 'USTBL';

describe('demo provider (simulated fund)', () => {
  it('labels every response simulated, never real fund shares', async () => {
    const provider = createDemoProvider();
    expect(provider.id).toBe(DEMO_PROVIDER_ID);
    expect(provider.simulated).toBe(true);

    const products = await provider.listProducts();
    if (!products.ok) throw products.error;
    expect(products.value).toHaveLength(1);
    expect(products.value[0]).toEqual({
      providerId: DEMO_PROVIDER_ID,
      productId: 'USTBL',
      name: 'US Treasury Bill Fund (simulated)',
      simulated: true,
    });
    expect(products.value[0]?.name).toContain('simulated');

    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('100'),
      idempotencyKey: 'key-label',
    });
    if (!subscribed.ok) throw subscribed.error;
    expect(subscribed.value.simulated).toBe(true);
    expect(subscribed.value.providerId).toBe(DEMO_PROVIDER_ID);

    const positions = await provider.fetchPositions();
    if (!positions.ok) throw positions.error;
    expect(positions.value).toHaveLength(1);
    expect(positions.value[0]?.simulated).toBe(true);
    expect(positions.value[0]?.providerId).toBe(DEMO_PROVIDER_ID);

    const txs = await provider.fetchTransactions();
    if (!txs.ok) throw txs.error;
    expect(txs.value).toHaveLength(1);
    expect(txs.value[0]?.simulated).toBe(true);
    expect(txs.value[0]?.providerId).toBe(DEMO_PROVIDER_ID);
  });

  it('subscribes at par NAV: cash in = shares out, position valued at NAV', async () => {
    const provider = createDemoProvider();
    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('100'),
      idempotencyKey: 'key-par',
    });
    if (!subscribed.ok) throw subscribed.error;
    expect(subscribed.value.sharesMinor).toBe(parseUnits('100'));

    const positions = await provider.fetchPositions({
      investorId: INVESTOR,
      productId: PRODUCT,
    });
    if (!positions.ok) throw positions.error;
    expect(positions.value[0]?.sharesMinor).toBe(parseUnits('100'));
    expect(positions.value[0]?.valueMinor).toBe(parseUnits('100'));
  });

  it('prices shares at an injected NAV (cash 100 at NAV 2.0 buys 50 shares)', async () => {
    const provider = createDemoProvider({ navScaled: 20_000_000n });
    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('100'),
      idempotencyKey: 'key-nav2',
    });
    if (!subscribed.ok) throw subscribed.error;
    expect(subscribed.value.sharesMinor).toBe(parseUnits('50'));

    const redeemed = await provider.redeem({
      investorId: INVESTOR,
      productId: PRODUCT,
      sharesMinor: parseUnits('50'),
      idempotencyKey: 'key-nav2-redeem',
    });
    if (!redeemed.ok) throw redeemed.error;
    expect(redeemed.value.amountMinor).toBe(parseUnits('100'));
  });

  it('replays an idempotency key to the original result, never twice', async () => {
    const provider = createDemoProvider();
    const input = {
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('100'),
      idempotencyKey: 'key-replay',
    };
    const first = await provider.subscribe(input);
    const replay = await provider.subscribe(input);
    if (!first.ok || !replay.ok) throw new Error('expected success');
    expect(replay.value).toEqual(first.value);

    const positions = await provider.fetchPositions();
    if (!positions.ok) throw positions.error;
    expect(positions.value[0]?.sharesMinor).toBe(parseUnits('100'));

    const txs = await provider.fetchTransactions();
    if (!txs.ok) throw txs.error;
    expect(txs.value).toHaveLength(1);
  });

  it('rejects the same idempotency key with different inputs as CONFLICT', async () => {
    const provider = createDemoProvider();
    const first = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('100'),
      idempotencyKey: 'key-shared',
    });
    if (!first.ok) throw first.error;

    const conflicting = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('101'),
      idempotencyKey: 'key-shared',
    });
    if (conflicting.ok) throw new Error('expected a failure');
    expect(conflicting.error.code).toBe('CONFLICT');
  });

  it('rejects blank keys, unknown products, and overdrawing shares', async () => {
    const provider = createDemoProvider();

    const blankKey = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('1'),
      idempotencyKey: '  ',
    });
    if (blankKey.ok) throw new Error('expected a failure');
    expect(blankKey.error.code).toBe('VALIDATION');

    const unknown = await provider.subscribe({
      investorId: INVESTOR,
      productId: 'NOPE',
      amountMinor: parseUnits('1'),
      idempotencyKey: 'key-unknown',
    });
    if (unknown.ok) throw new Error('expected a failure');
    expect(unknown.error.code).toBe('NOT_FOUND');

    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'key-small',
    });
    if (!subscribed.ok) throw subscribed.error;

    const overdraw = await provider.redeem({
      investorId: INVESTOR,
      productId: PRODUCT,
      sharesMinor: parseUnits('11'),
      idempotencyKey: 'key-overdraw',
    });
    if (overdraw.ok) throw new Error('expected a failure');
    expect(overdraw.error.code).toBe('VALIDATION');
  });

  it('filters transactions by investor and since instant', async () => {
    let now = new Date('2026-01-01T00:00:00.000Z');
    const provider = createDemoProvider({ now: () => now });

    await provider.subscribe({
      investorId: 'inv-early',
      productId: PRODUCT,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'key-early',
    });
    now = new Date('2026-06-01T00:00:00.000Z');
    await provider.subscribe({
      investorId: 'inv-late',
      productId: PRODUCT,
      amountMinor: parseUnits('20'),
      idempotencyKey: 'key-late',
    });

    const early = await provider.fetchTransactions({
      since: '2026-01-15T00:00:00.000Z',
    });
    if (!early.ok) throw early.error;
    expect(early.value).toHaveLength(1);
    expect(early.value[0]?.investorId).toBe('inv-late');

    const oneInvestor = await provider.fetchTransactions({
      investorId: 'inv-early',
    });
    if (!oneInvestor.ok) throw oneInvestor.error;
    expect(oneInvestor.value).toHaveLength(1);
    expect(oneInvestor.value[0]?.investorId).toBe('inv-early');
  });

  it('rejects a non-positive NAV snapshot at construction', () => {
    expect(() => createDemoProvider({ navScaled: 0n })).toThrow(RangeError);
    expect(() => createDemoProvider({ navScaled: -1n })).toThrow(RangeError);
  });

  it('rounds share math down at a fractional NAV (never in the fund\'s favour)', async () => {
    // NAV 3.0: 10 USDC buys floor(10 / 3) = 3.333... -> 3.3333333 shares.
    const provider = createDemoProvider({ navScaled: 30_000_000n });
    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: PRODUCT,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'key-frac',
    });
    if (!subscribed.ok) throw subscribed.error;
    expect(subscribed.value.sharesMinor).toBe(
      (parseUnits('10') * STROOPS_PER_UNIT) / 30_000_000n,
    );
  });
});
