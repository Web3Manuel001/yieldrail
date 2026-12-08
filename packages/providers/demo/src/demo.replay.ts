import { AppError, err, ok, type Result } from '@yieldrail/core';

/**
 * In-memory idempotency gate for the simulated fund, keyed by the caller's
 * key. The fingerprint is built from REQUEST INPUTS only (kind, investor,
 * product, units) — never from derived values — so a replay of the same
 * request returns the original result and the same key with different
 * inputs is a CONFLICT (rules 5/6).
 */
export interface DemoReplayGate<T> {
  /** null result = fresh request; err = blank key or conflicting reuse. */
  lookup(key: string, fingerprint: string): Result<T | null, AppError>;
  remember(key: string, fingerprint: string, result: T): void;
}

export function createDemoReplayGate<T>(): DemoReplayGate<T> {
  const seen = new Map<string, { fingerprint: string; result: T }>();

  return {
    lookup(key, fingerprint) {
      if (key.trim() === '') {
        return err(new AppError('VALIDATION', 'idempotencyKey is required'));
      }
      const prior = seen.get(key);
      if (prior === undefined) return ok(null);
      if (prior.fingerprint !== fingerprint) {
        return err(
          new AppError(
            'CONFLICT',
            'idempotencyKey was already used with different inputs',
          ),
        );
      }
      return ok(prior.result);
    },

    remember(key, fingerprint, result) {
      seen.set(key, { fingerprint, result });
    },
  };
}

/** Fingerprint of a subscribe/redeem request: inputs only, never derived. */
export function demoFingerprint(
  kind: 'subscribe' | 'redeem',
  investorId: string,
  productId: string,
  units: bigint,
): string {
  return [kind, investorId, productId, String(units)].join('|');
}
