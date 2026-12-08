import { parseUnits } from '@yieldrail/core';
import { createAccrualNavAdapter } from '@yieldrail/nav-mock';
import { afterEach, describe, expect, it } from 'vitest';

import { createHarness, keypair, NOW, postOnboard, type Harness } from './harness';
import {
  INVESTOR_ID,
  PRODUCT_ID,
  closeHarness,
  fund,
  onboard,
  postOrder,
} from './order.helpers';

interface PositionDto {
  productId: string;
  sharesMinor: string;
  navScaled: string;
  valueMinor: string;
  remainderMinor: string;
}

function getNav(h: Harness, productId: string) {
  return h.app.inject({ method: 'GET', url: `/v1/nav/${productId}` });
}

function getPositions(h: Harness, investorId: string) {
  return h.app.inject({
    method: 'GET',
    url: `/v1/positions?investorId=${investorId}`,
  });
}

function positionsOf(response: { json(): unknown }): PositionDto[] {
  return (response.json() as { positions: PositionDto[] }).positions;
}

describe('NAV and positions API', () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await closeHarness(harness);
    harness = undefined;
  });

  it('quotes the current NAV with the instant it was evaluated', async () => {
    harness = createHarness();
    const h = harness;
    const submittedBefore = h.submitted.length;

    const response = await getNav(h, PRODUCT_ID);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      productId: 'USTBL',
      navScaled: '10000000',
      effectiveAt: NOW.toISOString(),
    });
    // Read-only: a quote moves no chain traffic and publishes no events.
    expect(h.submitted).toHaveLength(submittedBefore);
    expect(h.eventBus.events).toHaveLength(0);
  });

  it('accrues the NAV over elapsed time', async () => {
    harness = createHarness({
      navPort: createAccrualNavAdapter({
        // Exactly 365 days before the harness clock: 1.0000000 + 5%.
        startedAt: new Date('2025-11-22T09:00:00.000Z'),
        clock: { now: () => NOW },
      }),
    });

    const response = await getNav(harness, PRODUCT_ID);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      productId: 'USTBL',
      navScaled: '10500000',
      effectiveAt: NOW.toISOString(),
    });
  });

  it('rejects a blank product id', async () => {
    harness = createHarness();
    const response = await getNav(harness, '%20');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: 'VALIDATION' });
  });

  it('404s an unknown investor and 400s a missing investorId', async () => {
    harness = createHarness();
    const h = harness;

    const unknown = await getPositions(h, 'inv-ghost');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: 'NOT_FOUND' });

    const missing = await h.app.inject({ method: 'GET', url: '/v1/positions' });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: 'VALIDATION' });
  });

  it('returns zeros for an investor with no position, not a 404', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    const submittedBefore = h.submitted.length;
    const eventsBefore = h.eventBus.events.length;

    const response = await getPositions(h, INVESTOR_ID);
    expect(response.statusCode).toBe(200);

    const body = response.json() as {
      investorId: string;
      positions: PositionDto[];
    };
    expect(body.investorId).toBe(INVESTOR_ID);
    expect(body.positions).toEqual([
      {
        productId: 'USTBL',
        sharesMinor: '0',
        navScaled: '10000000',
        valueMinor: '0',
        remainderMinor: '0',
      },
    ]);
    // Shares and value only — no cash or contributions field, ever.
    expect(Object.keys(body.positions[0] ?? {})).toEqual([
      'productId',
      'sharesMinor',
      'navScaled',
      'valueMinor',
      'remainderMinor',
    ]);
    // Read-only: no chain traffic and no new events from a position read.
    expect(h.submitted).toHaveLength(submittedBefore);
    expect(h.eventBus.events).toHaveLength(eventsBefore);
  });

  it('values shares at the current NAV and tracks the rounding remainder', async () => {
    harness = createHarness({
      navPort: createAccrualNavAdapter({
        baseNavScaled: 3_000_000n, // 0.3000000 USDC per share
        startedAt: NOW,
        clock: { now: () => NOW },
      }),
    });
    const h = harness;
    await onboard(h);
    fund(h);

    const order = await postOrder(h, 'nav-value-1');
    expect(order.statusCode).toBe(200);

    const response = await getPositions(h, INVESTOR_ID);
    expect(response.statusCode).toBe(200);
    expect(positionsOf(response)).toEqual([
      {
        productId: 'USTBL',
        // 100 USDC / 0.30 = 333.3333333 shares, floored to the stroop.
        sharesMinor: '3333333333',
        navScaled: '3000000',
        // 3333333333 * 0.30 = 99.9999999 USDC, floored; 0.9 stroop remains.
        valueMinor: '999999999',
        remainderMinor: '9000000',
      },
    ]);
  });

  it('keeps two investors positions independent', async () => {
    harness = createHarness();
    const h = harness;
    await onboard(h);
    fund(h);

    const second = keypair();
    const onboarded = await postOnboard(h, {
      investorId: 'inv-002',
      wallet: second.publicKey,
      jurisdiction: 'NG',
      productId: PRODUCT_ID,
    });
    expect(onboarded.statusCode).toBe(200);

    const firstOrder = await postOrder(h, 'nav-inv-a'); // 100 USDC
    expect(firstOrder.statusCode).toBe(200);

    // The harness configures one investor signer, so a second wallet cannot
    // collect on chain; seed its position through the ledger port directly.
    const seeded = await h.container.ledger.postSubscribe({
      orderId: 'seed-inv-002',
      investorId: 'inv-002',
      productId: PRODUCT_ID,
      usdcAmountMinor: parseUnits('10'),
      sharesMinor: parseUnits('10'),
      effectiveDate: '2026-11-22',
    });
    if (!seeded.ok) throw seeded.error;

    const firstPositions = await getPositions(h, INVESTOR_ID);
    const secondPositions = await getPositions(h, 'inv-002');
    expect(positionsOf(firstPositions)).toEqual([
      {
        productId: 'USTBL',
        sharesMinor: '1000000000',
        navScaled: '10000000',
        valueMinor: '1000000000',
        remainderMinor: '0',
      },
    ]);
    expect(positionsOf(secondPositions)).toEqual([
      {
        productId: 'USTBL',
        sharesMinor: '100000000',
        navScaled: '10000000',
        valueMinor: '100000000',
        remainderMinor: '0',
      },
    ]);
  });
});
