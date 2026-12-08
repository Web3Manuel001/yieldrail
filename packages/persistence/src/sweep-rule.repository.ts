import { randomUUID } from 'node:crypto';

import {
  AppError,
  createSweepRule,
  err,
  ok,
  type Result,
  type SaveSweepRuleInput,
  type SweepRule,
  type SweepRuleRepositoryPort,
} from '@yieldrail/core';

import { mapSqliteError, type Db } from './db';

/** Row shape with better-sqlite3 `defaultSafeIntegers` enabled. */
interface SweepRuleRow {
  id: string;
  investor_id: string;
  product_id: string;
  keep_idle_minor: bigint;
  min_sweep_minor: bigint;
  enabled: bigint;
}

const RULE_COLUMNS =
  'id, investor_id, product_id, keep_idle_minor, min_sweep_minor, enabled';

function toRule(row: SweepRuleRow): Result<SweepRule, AppError> {
  return createSweepRule({
    id: row.id,
    investorId: row.investor_id,
    productId: row.product_id,
    keepIdleMinor: row.keep_idle_minor,
    minSweepMinor: row.min_sweep_minor,
    enabled: row.enabled === 1n,
  });
}

function toRules(rows: readonly SweepRuleRow[]): Result<SweepRule[], AppError> {
  const rules: SweepRule[] = [];
  for (const row of rows) {
    const rule = toRule(row);
    if (!rule.ok) return rule;
    rules.push(rule.value);
  }
  return ok(rules);
}

export interface SqliteSweepRuleRepositoryOptions {
  readonly generateId?: () => string;
}

/** SQLite implementation of the sweep rule persistence port. */
export class SqliteSweepRuleRepository implements SweepRuleRepositoryPort {
  private readonly generateId: () => string;

  constructor(
    private readonly db: Db,
    options: SqliteSweepRuleRepositoryOptions = {},
  ) {
    this.generateId = options.generateId ?? randomUUID;
  }

  async save(
    input: SaveSweepRuleInput,
  ): Promise<Result<SweepRule, AppError>> {
    try {
      const save = this.db.transaction((): Result<SweepRule, AppError> => {
        const existing = this.db
          .prepare(
            `SELECT id FROM sweep_rules
              WHERE investor_id = ? AND product_id = ?`,
          )
          .get(input.investorId, input.productId) as { id: string } | undefined;

        const rule = createSweepRule({
          id: existing?.id ?? this.generateId(),
          ...input,
        });
        if (!rule.ok) return rule;

        this.db
          .prepare(
            `INSERT INTO sweep_rules (${RULE_COLUMNS})
                  VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(investor_id, product_id) DO UPDATE SET
               keep_idle_minor = excluded.keep_idle_minor,
               min_sweep_minor = excluded.min_sweep_minor,
               enabled = excluded.enabled,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
          )
          .run(
            rule.value.id,
            rule.value.investorId,
            rule.value.productId,
            rule.value.keepIdleMinor,
            rule.value.minSweepMinor,
            rule.value.enabled ? 1n : 0n,
          );

        return rule;
      });

      return save();
    } catch (error) {
      return err(mapSqliteError(error));
    }
  }

  async listByInvestor(
    investorId: string,
  ): Promise<Result<SweepRule[], AppError>> {
    try {
      const rows = this.db
        .prepare(
          `SELECT ${RULE_COLUMNS} FROM sweep_rules
            WHERE investor_id = ?
            ORDER BY product_id`,
        )
        .all(investorId) as SweepRuleRow[];
      return toRules(rows);
    } catch (error) {
      return err(mapSqliteError(error));
    }
  }

  async list(): Promise<Result<SweepRule[], AppError>> {
    try {
      const rows = this.db
        .prepare(
          `SELECT ${RULE_COLUMNS} FROM sweep_rules
            ORDER BY investor_id, product_id`,
        )
        .all() as SweepRuleRow[];
      return toRules(rows);
    } catch (error) {
      return err(mapSqliteError(error));
    }
  }
}
