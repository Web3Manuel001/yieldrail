import {
  AppError,
  STROOPS_PER_UNIT,
  err,
  mulDivRoundDown,
  ok,
  type ProviderFetchPositionsInput,
  type ProviderFetchTransactionsInput,
  type ProviderPosition,
  type ProviderTx,
  type Result,
} from '@yieldrail/core';

/** One in-memory holding of the simulated fund. */
export interface DemoPositionRecord {
  readonly investorId: string;
  readonly productId: string;
  readonly sharesMinor: bigint;
}

/** Read side of the simulated fund: filtered, normalized, labelled. */
export function readDemoPositions(input: {
  readonly positions: Iterable<DemoPositionRecord>;
  readonly filter: ProviderFetchPositionsInput;
  readonly navScaled: bigint;
  readonly providerId: string;
}): Result<ProviderPosition[], AppError> {
  const items: ProviderPosition[] = [];
  for (const position of input.positions) {
    if (
      input.filter.investorId !== undefined &&
      position.investorId !== input.filter.investorId
    ) {
      continue;
    }
    if (
      input.filter.productId !== undefined &&
      position.productId !== input.filter.productId
    ) {
      continue;
    }
    if (position.sharesMinor <= 0n) continue;
    items.push({
      providerId: input.providerId,
      investorId: position.investorId,
      productId: position.productId,
      sharesMinor: position.sharesMinor,
      valueMinor: mulDivRoundDown(
        position.sharesMinor,
        input.navScaled,
        STROOPS_PER_UNIT,
      ).result,
      simulated: true,
    });
  }
  return ok(items);
}

/** Filtered movement log of the simulated fund (inputs only, no derivation). */
export function readDemoTransactions(input: {
  readonly txs: readonly ProviderTx[];
  readonly filter: ProviderFetchTransactionsInput;
}): Result<ProviderTx[], AppError> {
  if (
    input.filter.since !== undefined &&
    Number.isNaN(Date.parse(input.filter.since))
  ) {
    return err(
      new AppError('VALIDATION', `Invalid since: ${input.filter.since}`),
    );
  }
  const sinceMs =
    input.filter.since === undefined ? 0 : Date.parse(input.filter.since);
  const items = input.txs.filter((tx) => {
    if (
      input.filter.investorId !== undefined &&
      tx.investorId !== input.filter.investorId
    ) {
      return false;
    }
    if (
      input.filter.productId !== undefined &&
      tx.productId !== input.filter.productId
    ) {
      return false;
    }
    return Date.parse(tx.occurredAt) >= sinceMs;
  });
  return ok(items);
}
