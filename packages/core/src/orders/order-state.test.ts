import { describe, expect, it } from 'vitest';

import { ORDER_STATUSES, type OrderStatus } from './order';
import {
  assertTransition,
  isTerminalStatus,
  isTransitionAllowed,
} from './order-state';

const LEGAL: ReadonlyArray<readonly [OrderStatus, OrderStatus]> = [
  ['PENDING', 'COLLECTING'],
  ['PENDING', 'BURNING'],
  ['PENDING', 'FAILED'],
  ['COLLECTING', 'MINTING'],
  ['COLLECTING', 'FAILED'],
  ['COLLECTING', 'REFUNDED'],
  ['COLLECTING', 'SUSPENSE'],
  ['MINTING', 'SETTLED'],
  ['MINTING', 'FAILED'],
  ['MINTING', 'REFUNDED'],
  ['MINTING', 'SUSPENSE'],
  ['BURNING', 'PAYING'],
  ['BURNING', 'FAILED'],
  ['BURNING', 'REFUNDED'],
  ['BURNING', 'SUSPENSE'],
  ['PAYING', 'SETTLED'],
  ['PAYING', 'REFUNDED'],
  ['PAYING', 'SUSPENSE'],
];

const ILLEGAL: ReadonlyArray<readonly [OrderStatus, OrderStatus]> = [
  ['PENDING', 'MINTING'],
  ['PENDING', 'PAYING'],
  ['PENDING', 'SETTLED'],
  ['PENDING', 'REFUNDED'],
  ['COLLECTING', 'PENDING'],
  ['COLLECTING', 'SETTLED'],
  ['COLLECTING', 'BURNING'],
  ['MINTING', 'COLLECTING'],
  ['MINTING', 'PENDING'],
  ['MINTING', 'PAYING'],
  ['BURNING', 'COLLECTING'],
  ['BURNING', 'MINTING'],
  ['BURNING', 'SETTLED'],
  ['PAYING', 'BURNING'],
  ['PAYING', 'MINTING'],
  ['PAYING', 'FAILED'],
  ['SETTLED', 'FAILED'],
  ['SETTLED', 'REFUNDED'],
  ['FAILED', 'COLLECTING'],
  ['FAILED', 'SETTLED'],
  ['REFUNDED', 'MINTING'],
  ['REFUNDED', 'SETTLED'],
  ['SUSPENSE', 'MINTING'],
  ['SUSPENSE', 'SETTLED'],
  ['SUSPENSE', 'REFUNDED'],
];

describe('order state machine', () => {
  it('allows the collect -> mint -> settle path and terminal outcomes', () => {
    for (const [from, to] of LEGAL) {
      expect(isTransitionAllowed(from, to)).toBe(true);
      expect(assertTransition(from, to)).toEqual({ ok: true, value: to });
    }
  });

  it('rejects every illegal transition with CONFLICT', () => {
    for (const [from, to] of ILLEGAL) {
      expect(isTransitionAllowed(from, to)).toBe(false);
      const result = assertTransition(from, to);
      if (result.ok) throw new Error(`expected ${from} -> ${to} to fail`);
      expect(result.error.code).toBe('CONFLICT');
    }
  });

  it('treats every outcome status as terminal', () => {
    const terminal = ['SETTLED', 'FAILED', 'REFUNDED', 'SUSPENSE'];
    for (const status of ORDER_STATUSES) {
      expect(isTerminalStatus(status)).toBe(terminal.includes(status));
    }
  });
});
