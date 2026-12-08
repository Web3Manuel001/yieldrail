import { parseUnits } from '@yieldrail/core';
import { afterEach, describe, expect, it } from 'vitest';

import { createHarness, type Harness } from './harness';
import {
  INVESTOR_ID,
  PRODUCT_ID,
  closeHarness,
  eventTypes,
  fund,
  onboard,
  postOrder,
} from './order.helpers';

describe('subscribe order failure paths', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  it('compensates with a refund when the mint is confirmed failed', async () => {
    harness = createHarness({
      // Onboarding is #1, so the mint retry from MINTING is #2.
      failSubmit: (_transaction, index) => index === 2,
    });
    const h = harness;
    await onboard(h);
    fund(h);

    const reserved = await h.container.orderRepository.reserve('idem-mint-fail', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('100'),
      sharesMinor: parseUnits('100'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;
    const orderId = reserved.value.order.id;
    const collecting = await h.container.orderRepository.updateStatus(
      orderId,
      'COLLECTING',
      { collectTxHash: 'collect-tx' },
    );
    if (!collecting.ok) throw collecting.error;
    h.seedTransaction({
      hash: 'collect-tx',
      source: h.investor.publicKey,
      memo: `${orderId}:collect`,
      successful: true,
      operation: {
        type: 'payment',
        destination: h.issuer.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });
    h.seedTransaction({
      hash: 'mint-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:mint`,
      successful: false,
      operation: {
        type: 'payment',
        destination: h.investor.publicKey,
        asset_code: 'USTBL',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });
    const minting = await h.container.orderRepository.updateStatus(
      orderId,
      'MINTING',
      { mintTxHash: 'mint-tx' },
    );
    if (!minting.ok) throw minting.error;

    const response = await postOrder(h, 'idem-mint-fail');
    expect(response.statusCode).toBe(502);
    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-mint-fail',
    );
    if (!stored.ok) throw stored.error;
    if (stored.value === null) throw new Error('order was not reserved');

    // The recorded mint is confirmed failed, so the refund is authorised.
    expect(stored.value.status).toBe('REFUNDED');
    expect(stored.value.mintTxHash).toBe('mint-tx');
    expect(stored.value.refundTxHash).toBe('tx-3');
    // Onboarding, the failed mint retry, the refund.
    expect(h.submitted).toHaveLength(3);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved', 'order.failed']);
    expect(h.eventBus.events[1]?.payload).toMatchObject({
      status: 'REFUNDED',
      code: 'CHAIN',
    });
  });
  it('leaves a resumable short-balance collect in PENDING when the submit times out', async () => {
    // resuming = true: this replays an already-reserved PENDING order, so the
    // pre-submit short-balance guard is skipped and the submit actually runs.
    harness = createHarness({
      timeoutAfterAccept: (_transaction, index) => index === 2,
    });
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', parseUnits('99'));

    const reserved = await h.container.orderRepository.reserve('idem-short-resume', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('100'),
      sharesMinor: parseUnits('100'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const response = await postOrder(h, 'idem-short-resume');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-short-resume',
    );
    if (!stored.ok) throw stored.error;
    if (stored.value === null) throw new Error('order was not reserved');
    // The outcome is unknown, so nothing may terminate: not FAILED, no
    // refund, no compensation of any kind.
    expect(stored.value.status).toBe('PENDING');
    expect(stored.value.collectTxHash).toBeNull();
    expect(stored.value.refundTxHash).toBeNull();
    // Onboarding + the timed-out collect only.
    expect(h.submitted).toHaveLength(2);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved']);
  });

  it('leaves the order resumable when a mint timeout has an unknown outcome', async () => {
    harness = createHarness({
      timeoutAfterAccept: (_transaction, index) => index === 3,
    });
    const h = harness;
    await onboard(h);
    fund(h);

    const response = await postOrder(h, 'idem-mint-timeout');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-mint-timeout',
    );
    if (!stored.ok) throw stored.error;
    if (stored.value === null) throw new Error('order was not reserved');
    expect(stored.value.status).toBe('COLLECTING');
    expect(stored.value.refundTxHash).toBeNull();
    expect(h.submitted).toHaveLength(3);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved']);
  });

  it('leaves the order resumable when the refund outcome is unknown', async () => {
    harness = createHarness({
      failSubmit: (_transaction, index) => index === 3,
    });
    const h = harness;
    await onboard(h);
    fund(h);

    const response = await postOrder(h, 'idem-suspense');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-suspense',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('COLLECTING');
    expect(h.submitted).toHaveLength(3);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved']);
  });

  it('marks FAILED with INSUFFICIENT_FUNDS without submitting a payment', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    h.setBalance(h.investor.publicKey, 'USDC', parseUnits('99'));

    const response = await postOrder(h, 'idem-insufficient');
    expect(response.statusCode).toBe(422);
    expect(h.submitted).toHaveLength(1);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-insufficient',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('FAILED');
    expect(eventTypes(h)).toEqual(['investor.kyc.approved', 'order.failed']);
    expect(h.eventBus.events[1]?.payload).toMatchObject({
      status: 'FAILED',
      code: 'INSUFFICIENT_FUNDS',
    });
  });

  it('rejects a missing idempotency key and unsupported order kinds', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);

    const noKey = await h.app.inject({
      method: 'POST',
      url: '/v1/orders',
      payload: {
        kind: 'subscribe',
        investorId: INVESTOR_ID,
        productId: PRODUCT_ID,
        usdcAmount: '100',
      },
    });
    expect(noKey.statusCode).toBe(400);

    const unsupported = await h.app.inject({
      method: 'POST',
      url: '/v1/orders',
      headers: { 'idempotency-key': 'idem-unsupported' },
      payload: {
        kind: 'transfer',
        investorId: INVESTOR_ID,
        productId: PRODUCT_ID,
        usdcAmount: '100',
      },
    });
    expect(unsupported.statusCode).toBe(400);
    expect(h.submitted).toHaveLength(1);
  });
});
