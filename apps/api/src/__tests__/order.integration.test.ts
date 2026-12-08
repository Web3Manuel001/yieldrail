import { parseUnits } from '@yieldrail/core';
import { createMockNavAdapter } from '@yieldrail/nav-mock';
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

describe('subscribe order API', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  function start(options: HarnessOptions = {}): Harness {
    harness = createHarness(options);
    return harness;
  }

  it('collects USDC, mints USTBL, settles, and emits order.settled', async () => {
    const h = start();
    await onboard(h);
    fund(h);

    const response = await postOrder(h, 'idem-happy');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order).toMatchObject({
      status: 'SETTLED',
      usdcAmountMinor: '1000000000',
      sharesMinor: '1000000000',
      navScaled: '10000000',
      remainderMinor: '0',
      collectTxHash: 'tx-2',
      mintTxHash: 'tx-3',
      refundTxHash: null,
    });

    expect(h.submitted).toHaveLength(3);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved', 'order.settled']);

    const fetched = await h.app.inject({
      method: 'GET',
      url: `/v1/orders/${order.id}`,
    });
    expect(fetched.statusCode).toBe(200);
    expect(orderOf(fetched)).toEqual(order);
  });

  it('prices shares from NAV and stores the rounding remainder', async () => {
    const h = start({
      navPort: createMockNavAdapter({ navScaled: 10_500_000n }),
    });
    await onboard(h);
    fund(h);

    const response = await postOrder(h, 'idem-nav');
    expect(response.statusCode).toBe(200);

    expect(orderOf(response)).toMatchObject({
      status: 'SETTLED',
      sharesMinor: '952380952',
      navScaled: '10500000',
      remainderMinor: '4000000',
    });
  });

  it('replays an idempotency key without a second collect or mint', async () => {
    const h = start();
    await onboard(h);
    fund(h);

    const first = await postOrder(h, 'idem-replay');
    const second = await postOrder(h, 'idem-replay');

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect(h.submitted).toHaveLength(3);
    expect(
      eventTypes(h).filter((type) => type === 'order.settled'),
    ).toHaveLength(1);
  });

  it('resumes a COLLECTING order without paying the investor leg again', async () => {
    const h = start();
    await onboard(h);
    h.seedTransaction({
      hash: 'prior-collect',
      source: h.investor.publicKey,
      successful: true,
      operation: {
        type: 'payment',
        destination: h.issuer.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });

    const usdcAmountMinor = parseUnits('100');
    const reserved = await h.container.orderRepository.reserve('idem-resume', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor,
      sharesMinor: usdcAmountMinor,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const collecting = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'COLLECTING',
      { collectTxHash: 'prior-collect' },
    );
    if (!collecting.ok) throw collecting.error;

    const response = await postOrder(h, 'idem-resume');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.collectTxHash).toBe('prior-collect');
    expect(order.mintTxHash).toBe('tx-2');
    expect(h.submitted).toHaveLength(2);
  });

  it('reuses the collect memo when a crash lost the tx hash', async () => {
    const h = start();
    await onboard(h);
    // The lost collect already spent the investor's USDC.
    h.setBalance(h.investor.publicKey, 'USDC', 0n);

    const reserved = await h.container.orderRepository.reserve('idem-crash', {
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
    h.seedTransaction({
      hash: 'crashed-collect',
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

    const response = await postOrder(h, 'idem-crash');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.collectTxHash).toBe('crashed-collect');
    expect(order.mintTxHash).toBe('tx-2');
    // Onboarding + mint only: the collect was reused, never paid twice.
    expect(h.submitted).toHaveLength(2);
  });

  it('leaves a PENDING collect resumable when the submit times out after acceptance', async () => {
    const h = start({ timeoutAfterAccept: (_transaction, index) => index === 2 });
    await onboard(h);
    fund(h);

    const response = await postOrder(h, 'idem-collect-timeout');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-collect-timeout',
    );
    if (!stored.ok) throw stored.error;
    // The timeout left the outcome unknown, so nothing moved and no refund
    // was attempted: the order stays exactly where it was.
    expect(stored.value?.status).toBe('PENDING');
    expect(stored.value?.collectTxHash).toBeNull();
    expect(stored.value?.refundTxHash).toBeNull();
    expect(h.submitted).toHaveLength(2);
    expect(eventTypes(h)).toEqual(['investor.kyc.approved']);
  });
  it('leaves a COLLECTING order resumable while its collect tx is pending', async () => {
    const h = start();
    await onboard(h);
    h.seedTransaction({
      hash: 'pending-collect',
      source: h.investor.publicKey,
      pending: true,
    });

    const reserved = await h.container.orderRepository.reserve('idem-pending', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('100'),
      sharesMinor: parseUnits('100'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const collecting = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'COLLECTING',
      { collectTxHash: 'pending-collect' },
    );
    if (!collecting.ok) throw collecting.error;

    const response = await postOrder(h, 'idem-pending');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-pending',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('COLLECTING');
    expect(h.submitted).toHaveLength(1);
  });

  it('retries a collect whose recorded transaction failed', async () => {
    const h = start();
    await onboard(h);
    fund(h);
    h.seedTransaction({
      hash: 'failed-collect',
      source: h.investor.publicKey,
      successful: false,
      operation: {
        type: 'payment',
        destination: h.issuer.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });

    const reserved = await h.container.orderRepository.reserve('idem-retry-collect', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('100'),
      sharesMinor: parseUnits('100'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;

    const collecting = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'COLLECTING',
      { collectTxHash: 'failed-collect' },
    );
    if (!collecting.ok) throw collecting.error;

    const response = await postOrder(h, 'idem-retry-collect');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.collectTxHash).toBe('tx-2');
    expect(order.mintTxHash).toBe('tx-3');
    expect(h.submitted).toHaveLength(3);
  });

  it('finalizes REFUNDED instead of minting when a refund already landed', async () => {
    const h = start();
    await onboard(h);

    const reserved = await h.container.orderRepository.reserve('idem-refund-guard', {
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
      hash: 'refund-tx',
      source: h.issuer.publicKey,
      memo: `${orderId}:refund`,
      successful: true,
      operation: {
        type: 'payment',
        destination: h.investor.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });

    const response = await postOrder(h, 'idem-refund-guard');
    expect(response.statusCode).toBe(409);

    const stored = await h.container.orderRepository.findByIdempotencyKey(
      'idem-refund-guard',
    );
    if (!stored.ok) throw stored.error;
    expect(stored.value?.status).toBe('REFUNDED');
    expect(stored.value?.refundTxHash).toBe('refund-tx');
    expect(stored.value?.mintTxHash).toBeNull();
    // Onboarding only: the collect was seeded and no mint was submitted.
    expect(h.submitted).toHaveLength(1);
  });

  it('replays an idempotency key across a NAV change without conflict', async () => {
    const h = start();
    await onboard(h);
    fund(h);

    const reserved = await h.container.orderRepository.reserve('idem-nav-change', {
      kind: 'redeem',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('40'),
      sharesMinor: parseUnits('40'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;
    const burning = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'BURNING',
      { burnTxHash: 'burn-tx' },
    );
    if (!burning.ok) throw burning.error;
    const paying = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'PAYING',
      { payoutTxHash: 'payout-tx' },
    );
    if (!paying.ok) throw paying.error;
    const finished = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'SETTLED',
    );
    if (!finished.ok) throw finished.error;

    const replay = await postRedeem(h, 'idem-nav-change', '40');
    expect(replay.statusCode).toBe(200);
    expect(orderOf(replay).id).toBe(reserved.value.order.id);
    expect(h.submitted).toHaveLength(1);
  });

  it('returns the original order on a FAILED terminal replay instead of 409', async () => {
    const h = start();
    await onboard(h);

    const reserved = await h.container.orderRepository.reserve('idem-terminal', {
      kind: 'subscribe',
      investorId: INVESTOR_ID,
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('100'),
      sharesMinor: parseUnits('100'),
      navScaled: 10_000_000n,
      remainderMinor: 0n,
    });
    if (!reserved.ok) throw reserved.error;
    const failed = await h.container.orderRepository.updateStatus(
      reserved.value.order.id,
      'FAILED',
    );
    if (!failed.ok) throw failed.error;

    const replay = await postOrder(h, 'idem-terminal');
    expect(replay.statusCode).toBe(200);
    expect(orderOf(replay)).toMatchObject({
      id: reserved.value.order.id,
      status: 'FAILED',
    });
    // Terminal replay never touches the chain.
    expect(h.submitted).toHaveLength(1);
  });

  it('does not reuse a collect memo whose destination is wrong', async () => {
    const h = start();
    await onboard(h);
    fund(h);

    const reserved = await h.container.orderRepository.reserve('idem-wrong-dest', {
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
    // Same memo, but the payment went to a third party: not our collect.
    h.seedTransaction({
      hash: 'wrong-destination',
      source: h.investor.publicKey,
      memo: `${orderId}:collect`,
      successful: true,
      operation: {
        type: 'payment',
        destination: 'GNOTTHEISSUER00000000000000000000000000000000000000',
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '100',
      },
    });

    const response = await postOrder(h, 'idem-wrong-dest');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    // A fresh collect was submitted; the mismatched memo was not trusted.
    expect(order.collectTxHash).toBe('tx-2');
    expect(order.collectTxHash).not.toBe('wrong-destination');
    // Onboarding + fresh collect + mint.
    expect(h.submitted).toHaveLength(3);
  });

  it('does not reuse a collect memo whose amount is wrong', async () => {
    const h = start();
    await onboard(h);
    fund(h);

    const reserved = await h.container.orderRepository.reserve('idem-wrong-amount', {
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
    // Same memo and destination, but only 1 USDC moved: not our collect.
    h.seedTransaction({
      hash: 'wrong-amount',
      source: h.investor.publicKey,
      memo: `${orderId}:collect`,
      successful: true,
      operation: {
        type: 'payment',
        destination: h.issuer.publicKey,
        asset_code: 'USDC',
        asset_issuer: h.issuer.publicKey,
        amount: '1',
      },
    });

    const response = await postOrder(h, 'idem-wrong-amount');
    expect(response.statusCode).toBe(200);

    const order = orderOf(response);
    expect(order.status).toBe('SETTLED');
    expect(order.collectTxHash).toBe('tx-2');
    expect(order.collectTxHash).not.toBe('wrong-amount');
    expect(h.submitted).toHaveLength(3);
  });

  it('requires an existing, eligible investor', async () => {
    const h = start();

    const missing = await postOrder(h, 'idem-missing');
    expect(missing.statusCode).toBe(404);
    expect(h.submitted).toHaveLength(0);

    await onboard(h);
    const wrongProduct = await h.app.inject({
      method: 'POST',
      url: '/v1/orders',
      headers: { 'idempotency-key': 'idem-wrong-product' },
      payload: {
        kind: 'subscribe',
        investorId: INVESTOR_ID,
        productId: 'USTBL-GH',
        usdcAmount: '100',
      },
    });
    expect(wrongProduct.statusCode).toBe(403);
    expect(h.submitted).toHaveLength(1);
  });
});
