import type { Order } from '@yieldrail/core';

/**
 * Idempotency compares the REQUEST INPUTS only: kind, investor, product, and
 * the amount the caller asked for — USDC for subscribe, shares for redeem.
 * Never a NAV-derived value, which changes between requests.
 */
export function sameReservation(existing: Order, incoming: Order): boolean {
  if (
    existing.investorId !== incoming.investorId ||
    existing.productId !== incoming.productId ||
    existing.kind !== incoming.kind
  ) {
    return false;
  }
  if (existing.kind === 'redeem') {
    return existing.sharesMinor === incoming.sharesMinor;
  }
  return existing.usdcAmountMinor === incoming.usdcAmountMinor;
}
