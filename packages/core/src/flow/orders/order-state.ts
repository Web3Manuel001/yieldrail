import { AppError } from '../../shared/errors';
import { err, ok, type Result } from '../../shared/result';
import type { OrderStatus } from './order';

/**
 * Pure order state machine. Subscriptions collect then mint; redemptions burn
 * then pay out. SETTLED, FAILED, REFUNDED, and SUSPENSE are terminal.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> =
  {
    PENDING: ['COLLECTING', 'BURNING', 'FAILED'],
    COLLECTING: ['MINTING', 'FAILED', 'REFUNDED', 'SUSPENSE'],
    MINTING: ['SETTLED', 'FAILED', 'REFUNDED', 'SUSPENSE'],
    BURNING: ['PAYING', 'FAILED', 'REFUNDED', 'SUSPENSE'],
    PAYING: ['SETTLED', 'REFUNDED', 'SUSPENSE'],
    SETTLED: [],
    FAILED: [],
    REFUNDED: [],
    SUSPENSE: [],
  };

/** Whether `to` is a legal next state from `from`. */
export function isTransitionAllowed(
  from: OrderStatus,
  to: OrderStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * Guard an order transition without side effects. Illegal transitions return
 * CONFLICT; nothing throws across the boundary.
 */
export function assertTransition(
  from: OrderStatus,
  to: OrderStatus,
): Result<OrderStatus, AppError> {
  if (!isTransitionAllowed(from, to)) {
    return err(
      new AppError('CONFLICT', `Illegal order transition: ${from} -> ${to}`),
    );
  }
  return ok(to);
}

/** Terminal statuses have no outgoing transitions. */
export function isTerminalStatus(status: OrderStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}
