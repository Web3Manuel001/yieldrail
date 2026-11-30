import type { SweepOutcome } from '@yieldrail/core';

/**
 * JSON-safe view of one rule's result inside a sweep tick. bigint money is
 * rendered as integer-minor strings, exactly like the order routes.
 */
export type SweepTickOutcomeDto =
  | {
      readonly ruleId: string;
      readonly status: 'subscribed';
      readonly orderId: string;
      readonly replayed: boolean;
      readonly balanceMinor: string;
      readonly usdcAmountMinor: string;
    }
  | {
      readonly ruleId: string;
      readonly status: 'skipped';
      readonly reason: 'disabled' | 'below-threshold' | 'dust';
    }
  | {
      readonly ruleId: string;
      readonly status: 'failed';
      readonly code: string;
      readonly message: string;
    };

export interface SweepTickSnapshot {
  readonly runId: string;
  /** ISO-8601 instant the tick finished (container clock). */
  readonly at: string;
  readonly outcomes: readonly SweepTickOutcomeDto[];
}

export interface SweepTickStore {
  /** Keep only the most recent tick — demo visibility, not an audit trail. */
  record(snapshot: SweepTickSnapshot): void;
  last(): SweepTickSnapshot | null;
}

/** Convert a use-case outcome to its JSON-safe DTO (money as strings). */
export function toTickOutcomeDto(outcome: SweepOutcome): SweepTickOutcomeDto {
  if (outcome.status === 'subscribed') {
    return {
      ruleId: outcome.ruleId,
      status: outcome.status,
      orderId: outcome.orderId,
      replayed: outcome.replayed,
      balanceMinor: outcome.balanceMinor.toString(),
      usdcAmountMinor: outcome.usdcAmountMinor.toString(),
    };
  }
  if (outcome.status === 'skipped') {
    return {
      ruleId: outcome.ruleId,
      status: outcome.status,
      reason: outcome.reason,
    };
  }
  return {
    ruleId: outcome.ruleId,
    status: outcome.status,
    code: outcome.code,
    message: outcome.message,
  };
}

/**
 * In-memory snapshot of the latest sweep tick so GET /v1/sweeps can show
 * what the scheduler last did. Non-durable by design: it resets on restart
 * and is never an accounting record — the ledger and order rows are.
 */
export function createSweepTickStore(): SweepTickStore {
  let latest: SweepTickSnapshot | null = null;
  return {
    record: (snapshot) => {
      latest = snapshot;
    },
    last: () => latest,
  };
}
