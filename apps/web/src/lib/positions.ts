import type { PositionDto } from '../api/dto';

export interface PositionsView {
  /** Portfolio value: sum of `valueMinor` across products, in minor units. */
  readonly totalMinor: bigint;
  /** Increase versus the previous poll; null on the first poll or no gain. */
  readonly deltaMinor: bigint | null;
}

/**
 * Fold one poll's positions into the running view. Pure bigint math — no
 * floats — so the displayed total is exactly what the API valued. The NAV
 * is monotonic (round-down accrual), so a gain appears as a positive delta
 * the panel renders as a live tick.
 */
export function applyPollResult(
  previous: PositionsView | null,
  positions: readonly PositionDto[],
): PositionsView {
  let totalMinor = 0n;
  for (const position of positions) {
    totalMinor += BigInt(position.valueMinor);
  }
  const deltaMinor =
    previous !== null && totalMinor > previous.totalMinor
      ? totalMinor - previous.totalMinor
      : null;
  return { totalMinor, deltaMinor };
}
