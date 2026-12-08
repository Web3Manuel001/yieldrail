import { parseUnits } from '@yieldrail/core';
import { afterEach, describe, expect, it } from 'vitest';

import { createHarness, type Harness, type HarnessOptions } from './harness';
import {
  INVESTOR_ID,
  PRODUCT_ID,
  closeHarness,
  eventTypes,
  fund,
  onboard,
  orderOf,
  postOrder,
  postRedeem,
} from './order.helpers';

const SHARES = parseUnits('40');

describe('redeem order API', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  function start(options: HarnessOptions = {}): Harness {
    harness = createHarness(options);
    return harness;
  }

  async function subscribed(h: Harness): Promise<void> {
    await onboard(h);
    fund(h);
    const response = await postOrder(h, 'idem-subscribe');
    if (orderOf(response).status !== 'SETTLED') {
      throw new Error(`subscribe did not settle: ${response.body}`);
    }
  }

  it('burns USTBL, pays USDC, settles, and emits order.settled', async () => {
    const h = start();
    await subscribed(h);

    const response = await postRedeem(h, 'idem-redeem', '40');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order).toMatchObject({
      kind: 'redeem',
      status: 'SETTLED',
      usdcAmountMinor: '400000000',
      sharesMinor: '400000000',
      navScaled: '10000000',
      remainderMinor: '0',
      collectTxHash: null,
      mintTxHash: null,
      refundTxHash: null,
      burnTxHash: 'tx-4',
      payoutTxHash: 'tx-5',
    });

    // Onboarding, subscribe collect + mint, clawback, payout.
    expect(h.submitted).toHaveLength(5);
    expect(eventTypes(h)).toEqual([
      'investor.kyc.approved',
      'order.settled',
      'order.settled',
    ]);

    const fetched = await h.app.inject({
      method: 'GET',
      url: `/v1/orders/${order.id}`,
    });
    expect(fetched.statusCode).toBe(200);
    expect(orderOf(fetched)).toEqual(order);
  });

  it('replays an idempotency key without a second clawback or payout', async () => {
    const h = start();
    await subscribed(h);

    const first = await postRedeem(h, 'idem-redeem-replay', '40');
    const second = await postRedeem(h, 'idem-redeem-replay', '40');

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(orderOf(second)).toMatchObject({
      burnTxHash: 'tx-4',
      payoutTxHash: 'tx-5',
    });
    expect(h.submitted).toHaveLength(5);
  });

  it('leaves the redemption resumable when the payout outcome is unknown', async () => {
    const h = start({
      timeoutAfterAccept: (_transaction, index) => index === 5,
    });
    await subscribed(h);

    const response = await postRedeem(h, 'idem-payout-timeout', '40');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-payout-timeout',
    );
    if (!stored.ok) throw stored.error;
    if (stored.value === null) throw new Error('redeem order was not reserved');

    expect(stored.value.status).toBe('BURNING');
    expect(stored.value.burnTxHash).toBe('tx-4');
    expect(stored.value.payoutTxHash).toBeNull();
    expect(stored.value.refundTxHash).toBeNull();
    expect(h.submitted).toHaveLength(5);
    expect(eventTypes(h)).toEqual([
      'investor.kyc.approved',
      'order.settled',
    ]);
  });

  it('leaves the redemption resumable when the clawback outcome is unknown', async () => {
    // Onboarding + subscribe = 3 submissions, so the clawback is #4.
    const h = start({ timeoutAfterAccept: (_transaction, index) => index === 4 });
    await subscribed(h);

    const response = await postRedeem(h, 'idem-clawback-timeout', '40');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-clawback-timeout',
    );
    if (!stored.ok) throw stored.error;
    if (stored.value === null) throw new Error('redeem order was not reserved');

    // The clawback may have landed, so nothing may terminate the order:
    // not FAILED, no payout, no USTBL return.
    expect(stored.value.status).toBe('PENDING');
    expect(stored.value.burnTxHash).toBeNull();
    expect(stored.value.payoutTxHash).toBeNull();
    expect(stored.value.refundTxHash).toBeNull();
    // Onboarding, subscribe collect + mint, and the timed-out clawback only.
    expect(h.submitted).toHaveLength(4);
    expect(eventTypes(h)).toEqual([
      'investor.kyc.approved',
      'order.settled',
    ]);
  });

  it('fails the redemption when the clawback is confirmed failed', async () => {
    // Onboarding + subscribe = 3 submissions, so the clawback retry from
    // BURNING is #4.
    const h = start({ failSubmit: (_transaction, index) => index === 4 });
    await subscribed(h);

    const reserved = await h.container.orderRepository.reserve('idem-burn-fail', {
      kind: 'redeem',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: SHARES,
      sharesMinor: SHARES,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;
    const orderId = reserved.value.order.id;
    const burning = await h.container.orderRepository.updateStatus(
      orderId,
      'BURNING',
      { burnTxHash: 'burn-tx' },
    );
    if (!burning.ok) throw burning.error;
    h.seedTransaction({
      hash: 'burn-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:burn`,
      successful: false,
      operation: {
        type: 'clawback',
        from: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '40',
      },
    });

    const response = await postRedeem(h, 'idem-burn-fail', '40');
    expect(response.statusCode).toBe(502);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-burn-fail',
    );
    if (!stored.ok) throw stored.error;
    // Confirmed failed clawback moved no value: fail, never compensate.
    expect(stored.value?.status).toBe('FAILED');
    expect(stored.value?.refundTxHash).toBeNull();
    expect(stored.value?.payoutTxHash).toBeNull();
    expect(h.submitted).toHaveLength(4);
    expect(eventTypes(h)).toEqual([
      'investor.kyc.approved',
      'order.settled',
      'order.failed',
    ]);
  });

  it('returns USTBL and marks REFUNDED when the payout is confirmed failed', async () => {
    // Onboarding + subscribe = 3 submissions, so the payout retry from
    // PAYING is #4 and the USTBL return is #5.
    const h = start({ failSubmit: (_transaction, index) => index === 4 });
    await subscribed(h);

    const reserved = await h.container.orderRepository.reserve('idem-payout-fail', {
      kind: 'redeem',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: SHARES,
      sharesMinor: SHARES,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;
    const orderId = reserved.value.order.id;
    const burning = await h.container.orderRepository.updateStatus(
      orderId,
      'BURNING',
      { burnTxHash: 'burn-tx' },
    );
    if (!burning.ok) throw burning.error;
    const paying = await h.container.orderRepository.updateStatus(
      orderId,
      'PAYING',
      { payoutTxHash: 'payout-tx' },
    );
    if (!paying.ok) throw paying.error;
    h.seedTransaction({
      hash: 'burn-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:burn`,
      successful: true,
      operation: {
        type: 'clawback',
        from: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '40',
      },
    });
    h.seedTransaction({
      hash: 'payout-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:payout`,
      successful: false,
      operation: {
        type: 'payment',
        destination: h.investor.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '40',
      },
    });

    const response = await postRedeem(h, 'idem-payout-fail', '40');
    expect(response.statusCode).toBe(502);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-payout-fail',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('REFUNDED');
    expect(stored.value?.burnTxHash).toBe('burn-tx');
    expect(stored.value?.payoutTxHash).toBe('payout-tx');
    expect(stored.value?.refundTxHash).toBe('tx-5');
    expect(h.submitted).toHaveLength(5);
    expect(eventTypes(h)).toEqual([
      'investor.kyc.approved',
      'order.settled',
      'order.failed',
    ]);
  });

  it('marks FAILED with INSUFFICIENT_FUNDS when the investor holds too few shares', async () => {
    const h = start();
    await onboard(h);

    const response = await postRedeem(h, 'idem-no-shares', '40');
    expect(response.statusCode).toBe(422);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-no-shares',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('FAILED');
    expect(h.submitted).toHaveLength(1);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved', 'order.failed']);
    expect(h.eventBus.events[1]?.payload).toMatchObject({
      status: 'FAILED',
      code: 'INSUFFICIENT_FUNDS',
    });
  });

  it('reuses a clawback memo when a crash lost the tx hash', async () => {
    const h = start();
    await subscribed(h);

    const reserved = await h.container.orderRepository.reserve('idem-burn-crash', {
      kind: 'redeem',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: SHARES,
      sharesMinor: SHARES,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const orderId = reserved.value.order.id;
    h.seedTransaction({
      hash: 'crashed-burn',
      source: h.issuer.publicKey,
      memo: `${orderId}:burn`,
      successful: true,
      operation: {
        type: 'clawback',
        from: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '40',
      },
    });

    const response = await postRedeem(h, 'idem-burn-crash', '40');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.burnTxHash).toBe('crashed-burn');
    expect(order.payoutTxHash).toBe('tx-4');
    // Onboarding, subscribe collect + mint, payout only: no second clawback.
    expect(h.submitted).toHaveLength(4);
  });

  it('resumes a PENDING redeem whose clawback landed with a lost hash', async () => {
    const h = start();
    await subscribed(h);

    // The investor holds exactly the shares being redeemed.
    const position = await h.container.orderRepository.reserve(
      'idem-burn-pending',
      {
        kind: 'redeem',
        investorId: INVESTOR_ID,
        productId: PRODUCT_ID,
        usdcAmountMinor: parseUnits('100'),
        sharesMinor: parseUnits('100'),
        navScaled: 10_000_000n,
        remainderMinor: 0n,
      },
    );
    if (!position.ok) throw position.error;
    expect(position.value.created).toBe(true);
    expect(position.value.order.status).toBe('PENDING');

    // The clawback landed on chain but the crash lost its hash, so the order
    // is still PENDING when the request resumes.
    const orderId = position.value.order.id;
    h.seedTransaction({
      hash: 'pending-burn',
      source: h.issuer.publicKey,
      memo: `${orderId}:burn`,
      successful: true,
      operation: {
        type: 'clawback',
        from: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });

    const response = await postRedeem(h, 'idem-burn-pending', '100');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.burnTxHash).toBe('pending-burn');
    expect(order.payoutTxHash).toBe('tx-4');
    // Onboarding, subscribe collect + mint, payout only: the clawback memo was
    // reused rather than failing the position check or clawing back twice.
    expect(h.submitted).toHaveLength(4);
  });

  it('finalizes REFUNDED when a return already landed instead of paying out', async () => {
    const h = start();
    await subscribed(h);

    const reserved = await h.container.orderRepository.reserve('idem-return-guard', {
      kind: 'redeem',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: SHARES,
      sharesMinor: SHARES,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const orderId = reserved.value.order.id;
    const burning = await h.container.orderRepository.updateStatus(
      orderId,
      'BURNING',
      { burnTxHash: 'burn-tx' },
    );
    if (!burning.ok) throw burning.error;

    h.seedTransaction({
      hash: 'returned-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:return`,
      successful: true,
      operation: {
        type: 'payment',
        destination: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '40',
      },
    });

    const response = await postRedeem(h, 'idem-return-guard', '40');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-return-guard',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('REFUNDED');
    expect(stored.value?.refundTxHash).toBe('returned-tx');
    expect(stored.value?.payoutTxHash).toBeNull();
    // Onboarding and subscribe only: the payout never ran.
    expect(h.submitted).toHaveLength(3);

    // A terminal REFUNDED replay returns the original order instead of 409.
    const replay = await postRedeem(h, 'idem-return-guard', '40');
    expect(replay.statusCode).toBe(200);
    expect(orderOf(replay)).toMatchObject({
      id: orderId,
      status: 'REFUNDED',
      refundTxHash: 'returned-tx',
    });
    expect(h.submitted).toHaveLength(3);
  });
});
