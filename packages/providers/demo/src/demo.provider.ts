import {
  AppError,
  STROOPS_PER_UNIT,
  err,
  mulDivRoundDown,
  ok,
  type ProviderFetchPositionsInput,
  type ProviderFetchTransactionsInput,
  type ProviderProduct,
  type ProviderRedeemInput,
  type ProviderRedeemResult,
  type ProviderSubscribeInput,
  type ProviderSubscribeResult,
  type ProviderTx,
  type YieldProviderPort,
} from '@yieldrail/core';

import { createDemoReplayGate, demoFingerprint } from './demo.replay';
import {
  readDemoPositions,
  readDemoTransactions,
  type DemoPositionRecord,
} from './demo.read';

export const DEMO_PROVIDER_ID = 'demo';

const DEFAULT_PRODUCTS: readonly { productId: string; name: string }[] = [
  { productId: 'USTBL', name: 'US Treasury Bill Fund (simulated)' },
];

export interface DemoProviderOptions {
  /** Products the simulated fund offers; defaults to the demo USTBL fund. */
  readonly products?: readonly { productId: string; name: string }[];
  /**
   * Current fund NAV scaled by 1e7 (minor units of cash per share unit).
   * Defaults to 1.0000000 — the demo fund's par NAV. A live deployment
   * passes the NAV current at construction.
   */
  readonly navScaled?: bigint;
  /** Injectable clock; defaults to the wall clock. */
  readonly now?: () => Date;
}

/**
 * The simulated fund (testnet USTBL demo) behind the provider ports.
 * Every response is labelled `simulated: true` with `providerId: 'demo'` —
 * positions and movements here are never real fund shares. State is
 * in-memory: a simulation has no books to keep.
 *
 * Idempotency compares REQUEST INPUTS (kind, investor, product, amount):
 * a replay of the same key returns the original result; the same key with
 * different inputs is a CONFLICT, never a second movement.
 */
export function createDemoProvider(
  options: DemoProviderOptions = {},
): YieldProviderPort {
  const products = options.products ?? DEFAULT_PRODUCTS;
  const navScaled = options.navScaled ?? STROOPS_PER_UNIT;
  if (navScaled <= 0n) {
    throw new RangeError('navScaled must be > 0');
  }
  const now = options.now ?? (() => new Date());

  const positions = new Map<string, DemoPositionRecord>();
  const txs: ProviderTx[] = [];
  const replays = createDemoReplayGate<
    ProviderSubscribeResult | ProviderRedeemResult
  >();

  const positionKey = (investorId: string, productId: string): string =>
    `${investorId}:${productId}`;

  const isOffered = (productId: string): boolean =>
    products.some((product) => product.productId === productId);

  const record = (
    input: { investorId: string; productId: string; idempotencyKey: string },
    kind: 'subscribe' | 'redeem',
    amountMinor: bigint,
    sharesMinor: bigint,
  ): void => {
    txs.push({
      providerId: DEMO_PROVIDER_ID,
      txId: `demo:${input.idempotencyKey}`,
      kind,
      investorId: input.investorId,
      productId: input.productId,
      amountMinor,
      sharesMinor,
      occurredAt: now().toISOString(),
      simulated: true,
    });
  };

  return {
    id: DEMO_PROVIDER_ID,
    simulated: true,

    async listProducts() {
      const items: ProviderProduct[] = products.map((product) => ({
        providerId: DEMO_PROVIDER_ID,
        productId: product.productId,
        name: product.name,
        simulated: true,
      }));
      return ok(items);
    },

    async subscribe(input: ProviderSubscribeInput) {
      if (input.amountMinor <= 0n) {
        return err(new AppError('VALIDATION', 'amountMinor must be positive'));
      }
      if (!isOffered(input.productId)) {
        return err(
          new AppError('NOT_FOUND', `Unknown product: ${input.productId}`),
        );
      }
      const fingerprint = demoFingerprint(
        'subscribe',
        input.investorId,
        input.productId,
        input.amountMinor,
      );
      const gate = replays.lookup(input.idempotencyKey, fingerprint);
      if (!gate.ok) return gate;
      if (gate.value !== null) return ok(gate.value as ProviderSubscribeResult);

      const shares = mulDivRoundDown(
        input.amountMinor,
        STROOPS_PER_UNIT,
        navScaled,
      ).result;
      if (shares <= 0n) {
        return err(
          new AppError('VALIDATION', 'amountMinor buys zero shares at this NAV'),
        );
      }

      const key = positionKey(input.investorId, input.productId);
      const held = positions.get(key);
      positions.set(key, {
        investorId: input.investorId,
        productId: input.productId,
        sharesMinor: (held?.sharesMinor ?? 0n) + shares,
      });
      record(input, 'subscribe', input.amountMinor, shares);

      const result: ProviderSubscribeResult = {
        providerId: DEMO_PROVIDER_ID,
        txId: `demo:${input.idempotencyKey}`,
        productId: input.productId,
        sharesMinor: shares,
        simulated: true,
      };
      replays.remember(input.idempotencyKey, fingerprint, result);
      return ok(result);
    },

    async redeem(input: ProviderRedeemInput) {
      if (input.sharesMinor <= 0n) {
        return err(new AppError('VALIDATION', 'sharesMinor must be positive'));
      }
      if (!isOffered(input.productId)) {
        return err(
          new AppError('NOT_FOUND', `Unknown product: ${input.productId}`),
        );
      }
      const fingerprint = demoFingerprint(
        'redeem',
        input.investorId,
        input.productId,
        input.sharesMinor,
      );
      const gate = replays.lookup(input.idempotencyKey, fingerprint);
      if (!gate.ok) return gate;
      if (gate.value !== null) return ok(gate.value as ProviderRedeemResult);

      const key = positionKey(input.investorId, input.productId);
      const held = positions.get(key)?.sharesMinor ?? 0n;
      if (input.sharesMinor > held) {
        return err(
          new AppError(
            'VALIDATION',
            `Insufficient shares: holds ${held}, requested ${input.sharesMinor}`,
          ),
        );
      }

      const amount = mulDivRoundDown(
        input.sharesMinor,
        navScaled,
        STROOPS_PER_UNIT,
      ).result;
      positions.set(key, {
        investorId: input.investorId,
        productId: input.productId,
        sharesMinor: held - input.sharesMinor,
      });
      record(input, 'redeem', amount, input.sharesMinor);

      const result: ProviderRedeemResult = {
        providerId: DEMO_PROVIDER_ID,
        txId: `demo:${input.idempotencyKey}`,
        productId: input.productId,
        amountMinor: amount,
        simulated: true,
      };
      replays.remember(input.idempotencyKey, fingerprint, result);
      return ok(result);
    },

    async fetchPositions(input: ProviderFetchPositionsInput = {}) {
      return readDemoPositions({
        positions: positions.values(),
        filter: input,
        navScaled,
        providerId: DEMO_PROVIDER_ID,
      });
    },

    async fetchTransactions(input: ProviderFetchTransactionsInput = {}) {
      return readDemoTransactions({ txs, filter: input });
    },
  };
}
