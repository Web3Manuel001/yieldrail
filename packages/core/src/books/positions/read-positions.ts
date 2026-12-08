import { valueAtNav } from '../../money/money';
import type { LedgerPort } from '../../ports/ledger.port';
import type { NavPort } from '../../ports/nav.port';
import type { AppError } from '../../shared/errors';
import { ok, type Result } from '../../shared/result';

export interface PositionDto {
  productId: string;
  sharesMinor: string;
  navScaled: string;
  valueMinor: string;
  remainderMinor: string;
}

/**
 * Read-only position valuation: shares from the ledger, priced at the
 * current NAV (`valueMinor = floor(shares * nav / 1e7)`, remainder kept).
 * It reports shares and value only — the investor's net-contributions
 * account is never presented as spendable cash.
 */
export async function readPositions(
  deps: {
    readonly ledger: Pick<LedgerPort, 'getPosition'>;
    readonly nav: Pick<NavPort, 'getNav'>;
    readonly products: readonly string[];
  },
  investorId: string,
): Promise<Result<PositionDto[], AppError>> {
  const positions: PositionDto[] = [];
  for (const productId of deps.products) {
    const shares = await deps.ledger.getPosition(investorId, productId);
    if (!shares.ok) return shares;

    const nav = await deps.nav.getNav(productId);
    if (!nav.ok) return nav;

    const { value, remainder } = valueAtNav(shares.value, nav.value);
    positions.push({
      productId,
      sharesMinor: shares.value.toString(),
      navScaled: nav.value.toString(),
      valueMinor: value.toString(),
      remainderMinor: remainder.toString(),
    });
  }
  return ok(positions);
}
