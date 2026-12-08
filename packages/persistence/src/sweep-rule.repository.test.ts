import { stroops } from '@yieldrail/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from './db';
import { openMigratedDatabase } from './migrate';
import { SqliteSweepRuleRepository } from './sweep-rule.repository';

const openDbs: Db[] = [];

function repository() {
  const database = openMigratedDatabase({ filename: ':memory:' });
  if (!database.ok) throw database.error;

  const db = database.value;
  openDbs.push(db);
  db.prepare(
    `INSERT INTO investors (id, wallet_address, jurisdiction)
     VALUES ('inv-1', 'GONE', 'NG'), ('inv-2', 'GTWO', 'GH')`,
  ).run();

  let sequence = 0;
  const rules = new SqliteSweepRuleRepository(db, {
    generateId: () => `rule-${++sequence}`,
  });

  return { rules };
}

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close();
});

const base = {
  investorId: 'inv-1',
  productId: 'USTBL',
  keepIdleMinor: stroops(100_000_000n),
  minSweepMinor: stroops(10_000_000n),
  enabled: true,
} as const;

describe('SqliteSweepRuleRepository', () => {
  it('creates a rule and reads it back by investor', async () => {
    const { rules } = repository();

    const saved = await rules.save(base);
    if (!saved.ok) throw saved.error;
    expect(saved.value.id).toBe('rule-1');
    expect(saved.value.keepIdleMinor).toBe(100_000_000n);
    expect(saved.value.minSweepMinor).toBe(10_000_000n);
    expect(saved.value.enabled).toBe(true);

    const listed = await rules.listByInvestor('inv-1');
    if (!listed.ok) throw listed.error;
    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]?.id).toBe('rule-1');
  });

  it('updates in place, keeping the id stable', async () => {
    const { rules } = repository();

    const first = await rules.save(base);
    if (!first.ok) throw first.error;

    const second = await rules.save({
      ...base,
      keepIdleMinor: stroops(50_000_000n),
      enabled: false,
    });
    if (!second.ok) throw second.error;
    expect(second.value.id).toBe(first.value.id);
    expect(second.value.keepIdleMinor).toBe(50_000_000n);
    expect(second.value.enabled).toBe(false);

    const listed = await rules.list();
    if (!listed.ok) throw listed.error;
    expect(listed.value).toHaveLength(1);
  });

  it('keeps rules for different investors separate', async () => {
    const { rules } = repository();

    const first = await rules.save(base);
    if (!first.ok) throw first.error;
    const second = await rules.save({ ...base, investorId: 'inv-2' });
    if (!second.ok) throw second.error;
    expect(second.value.id).not.toBe(first.value.id);

    const listed = await rules.listByInvestor('inv-2');
    if (!listed.ok) throw listed.error;
    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]?.investorId).toBe('inv-2');
  });

  it('rejects a rule for an unknown investor (foreign key)', async () => {
    const { rules } = repository();

    const saved = await rules.save({ ...base, investorId: 'missing' });
    expect(saved.ok).toBe(false);
    if (saved.ok) throw new Error('expected a failure');
    expect(saved.error.code).toBe('VALIDATION');
  });
});
