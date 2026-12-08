import { parseUnits, type ReserveOrderInput } from '@yieldrail/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from './db';
import { openMigratedDatabase } from './migrate';
import { SqliteOrderRepository } from './order.repository';

const NOW = new Date('2026-11-22T10:00:00.000Z');
const KEY = 'idem-001';

const ORDER: ReserveOrderInput = {
  investorId: 'inv-001',
  productId: 'USTBL',
  kind: 'subscribe',
  usdcAmountMinor: parseUnits('100'),
  sharesMinor: parseUnits('99.5'),
  navScaled: 10_000_000n,
  remainderMinor: 0n,
};

const openDbs: Db[] = [];

function setup(): {
  db: Db;
  repo: SqliteOrderRepository;
} {
  const opened = openMigratedDatabase({ filename: ':memory:' });
  if (!opened.ok) throw opened.error;

  const db = opened.value;
  openDbs.push(db);
  db.prepare(
    'INSERT INTO investors (id, wallet_address, jurisdiction) VALUES (?, ?, ?)',
  ).run('inv-001', 'GWALLET', 'NG');

  let sequence = 0;
  const repo = new SqliteOrderRepository(db, {
    now: () => NOW,
    generateId: () => `ord-${++sequence}`,
  });
  return { db, repo };
}

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
});

describe('SqliteOrderRepository', () => {
  it('reserves an order in PENDING with bigint amounts', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;

    expect(reserved.value.created).toBe(true);
    expect(reserved.value.order).toMatchObject({
      id: 'ord-1',
      idempotencyKey: KEY,
      investorId: 'inv-001',
      productId: 'USTBL',
      kind: 'subscribe',
      status: 'PENDING',
      usdcAmountMinor: 1_000_000_000n,
      sharesMinor: 995_000_000n,
      navScaled: 10_000_000n,
      remainderMinor: 0n,
      collectTxHash: null,
      mintTxHash: null,
      refundTxHash: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });

    const found = await repo.findByIdempotencyKey(KEY);
    if (!found.ok) throw found.error;
    expect(found.value).toEqual(reserved.value.order);
  });

  it('returns the original order when the idempotency key is replayed', async () => {
    const { repo } = setup();

    const first = await repo.reserve(KEY, ORDER);
    const second = await repo.reserve(KEY, ORDER);
    if (!first.ok) throw first.error;
    if (!second.ok) throw second.error;

    expect(second.value.created).toBe(false);
    expect(second.value.order).toEqual(first.value.order);

    const count = await repo.findByIdempotencyKey(KEY);
    if (!count.ok) throw count.error;
    expect(count.value?.id).toBe(first.value.order.id);
  });

  it('rejects an idempotency key reused for different order details', async () => {
    const { repo } = setup();

    const first = await repo.reserve(KEY, ORDER);
    if (!first.ok) throw first.error;

    const conflicting = await repo.reserve(KEY, {
      ...ORDER,
      usdcAmountMinor: parseUnits('101'),
    });
    if (conflicting.ok) throw new Error('expected idempotency conflict');
    expect(conflicting.error.code).toBe('CONFLICT');
  });

  it('rejects an idempotency key reused for different redeem share amounts', async () => {
    const { repo } = setup();

    const first = await repo.reserve(KEY, { ...ORDER, kind: 'redeem' });
    if (!first.ok) throw first.error;

    const conflicting = await repo.reserve(KEY, {
      ...ORDER,
      kind: 'redeem',
      sharesMinor: parseUnits('2'),
    });
    if (conflicting.ok) throw new Error('expected redeem idempotency conflict');
    expect(conflicting.error.code).toBe('CONFLICT');
  });

  it('advances status through the state machine and records tx hashes', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;
    const id = reserved.value.order.id;

    const collecting = await repo.updateStatus(id, 'COLLECTING', {
      collectTxHash: 'collect-hash',
    });
    if (!collecting.ok) throw collecting.error;
    expect(collecting.value.status).toBe('COLLECTING');
    expect(collecting.value.collectTxHash).toBe('collect-hash');

    const minting = await repo.updateStatus(id, 'MINTING', {
      mintTxHash: 'mint-hash',
    });
    if (!minting.ok) throw minting.error;
    expect(minting.value.status).toBe('MINTING');
    expect(minting.value.collectTxHash).toBe('collect-hash');
    expect(minting.value.mintTxHash).toBe('mint-hash');

    const settled = await repo.updateStatus(id, 'SETTLED');
    if (!settled.ok) throw settled.error;
    expect(settled.value.status).toBe('SETTLED');
  });

  it('only allows the runner holding the expected status to advance', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;
    const id = reserved.value.order.id;

    const first = await repo.updateStatus(id, 'COLLECTING', {
      collectTxHash: 'collect-hash',
    }, 'PENDING');
    if (!first.ok) throw first.error;

    // A second runner still holding PENDING repeats the same transition: the
    // compare-and-set must reject it even though the transition is legal.
    const duplicate = await repo.updateStatus(id, 'COLLECTING', {
      collectTxHash: 'other-hash',
    }, 'PENDING');
    if (duplicate.ok) throw new Error('stale runner unexpectedly advanced the order');
    expect(duplicate.error.code).toBe('CONFLICT');

    // A stale runner may not jump ahead either, however legal the jump looks.
    const stale = await repo.updateStatus(id, 'MINTING', {
      collectTxHash: 'collect-hash',
      mintTxHash: 'mint-hash',
    }, 'PENDING');
    if (stale.ok) throw new Error('stale runner unexpectedly advanced the order');
    expect(stale.error.code).toBe('CONFLICT');

    const unchanged = await repo.findById(id);
    if (!unchanged.ok) throw unchanged.error;
    expect(unchanged.value?.status).toBe('COLLECTING');
    expect(unchanged.value?.mintTxHash).toBeNull();
  });

  it('records a refund hash when compensation completes', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;
    const id = reserved.value.order.id;

    const collecting = await repo.updateStatus(id, 'COLLECTING', {
      collectTxHash: 'collect-hash',
    });
    if (!collecting.ok) throw collecting.error;

    const refunded = await repo.updateStatus(id, 'REFUNDED', {
      refundTxHash: 'refund-hash',
    });
    if (!refunded.ok) throw refunded.error;
    expect(refunded.value.status).toBe('REFUNDED');
    expect(refunded.value.refundTxHash).toBe('refund-hash');
  });

  it('records burn and payout hashes through the redeem statuses', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, { ...ORDER, kind: 'redeem' });
    if (!reserved.ok) throw reserved.error;
    const id = reserved.value.order.id;

    const burning = await repo.updateStatus(id, 'BURNING', {
      burnTxHash: 'burn-hash',
    });
    if (!burning.ok) throw burning.error;
    expect(burning.value.status).toBe('BURNING');
    expect(burning.value.burnTxHash).toBe('burn-hash');

    const paying = await repo.updateStatus(id, 'PAYING', {
      payoutTxHash: 'payout-hash',
    });
    if (!paying.ok) throw paying.error;
    expect(paying.value.status).toBe('PAYING');
    expect(paying.value.burnTxHash).toBe('burn-hash');
    expect(paying.value.payoutTxHash).toBe('payout-hash');

    const settled = await repo.updateStatus(id, 'SETTLED');
    if (!settled.ok) throw settled.error;
    expect(settled.value.status).toBe('SETTLED');
    expect(settled.value.payoutTxHash).toBe('payout-hash');
  });

  it('rejects illegal transitions and unknown order ids', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;

    const illegal = await repo.updateStatus(reserved.value.order.id, 'SETTLED');
    if (illegal.ok) throw new Error('expected illegal transition to fail');
    expect(illegal.error.code).toBe('CONFLICT');

    const missing = await repo.updateStatus('ord-missing', 'COLLECTING');
    if (missing.ok) throw new Error('expected missing order to fail');
    expect(missing.error.code).toBe('NOT_FOUND');
  });

  it('rejects a blank transaction hash', async () => {
    const { repo } = setup();

    const reserved = await repo.reserve(KEY, ORDER);
    if (!reserved.ok) throw reserved.error;

    const result = await repo.updateStatus(reserved.value.order.id, 'COLLECTING', {
      collectTxHash: ' ',
    });
    if (result.ok) throw new Error('expected blank hash to fail');
    expect(result.error.code).toBe('VALIDATION');
  });
});
