import { stroops } from '@yieldrail/core';

import type { SeedApi } from './seed-api';
import type { SeedAsset, SeedChain, SeedRole, SeedTrustline } from './seed-chain';
import { SEED_INVESTOR_ID } from './seed-steps';

export const ISSUER = 'ISSUER-PUBLIC-KEY';
export const DISTRIBUTOR = 'DISTRIBUTOR-PUBLIC-KEY';
export const INVESTOR = 'INVESTOR-PUBLIC-KEY';

export function mockEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    ISSUER_PUBLIC_KEY: ISSUER,
    DISTRIBUTOR_PUBLIC_KEY: DISTRIBUTOR,
    INVESTOR_PUBLIC_KEY: INVESTOR,
    USDC_ASSET_CODE: 'USDC',
    USTBL_ASSET_CODE: 'USTBL',
    ...overrides,
  };
}

export interface FakeChain {
  readonly chain: SeedChain;
  readonly actions: string[];
  readonly balances: Map<string, bigint>;
}

/** In-memory chain: records every write so tests can assert idempotence. */
export function fakeChain(): FakeChain {
  const actions: string[] = [];
  const funded = new Set<SeedRole>();
  const lines = new Map<string, { authorized: boolean }>();
  const balances = new Map<string, bigint>();
  const lineKey = (role: SeedRole, asset: SeedAsset): string =>
    `${role}:${asset.code}:${asset.issuer}`;

  const chain: SeedChain = {
    async ensureAccounts() {
      const ensured = [];
      for (const role of ['issuer', 'distributor', 'investor'] as const) {
        const already = funded.has(role);
        if (!already) {
          funded.add(role);
          actions.push(`fund:${role}`);
        }
        ensured.push({
          role,
          publicKey: `${role}-public`,
          funding: already ? ('already-funded' as const) : ('funded' as const),
        });
      }
      return ensured;
    },
    async ensureTrustline(role, asset): Promise<SeedTrustline> {
      const existing = lines.get(lineKey(role, asset));
      if (existing !== undefined) return { hash: null, authorized: existing.authorized };
      lines.set(lineKey(role, asset), { authorized: false });
      actions.push(`trustline:${role}:${asset.code}`);
      return { hash: `hash-trust-${asset.code.toLowerCase()}`, authorized: false };
    },
    async authorizeLine(holder, asset) {
      const line = lines.get(lineKey(holder, asset));
      if (line !== undefined) line.authorized = true;
      actions.push(`authorize:${holder}:${asset.code}`);
      return `hash-auth-${asset.code.toLowerCase()}`;
    },
    async balance(role, asset) {
      return stroops(balances.get(lineKey(role, asset)) ?? 0n);
    },
    async sendAsset(from, to, asset, amount, memo) {
      actions.push(`pay:${asset.code}:${amount.toString()}:${memo}`);
      balances.set(
        lineKey(to, asset),
        (balances.get(lineKey(to, asset)) ?? 0n) + amount,
      );
      return `hash-pay-${asset.code.toLowerCase()}`;
    },
  };

  return { chain, actions, balances };
}

export interface FakeApi {
  readonly api: SeedApi;
  readonly requests: Array<{
    method: string;
    path: string;
    body?: unknown;
    idempotencyKey?: string;
  }>;
  readonly state: {
    onboarded: { investorId: string; wallet: string; jurisdiction: string } | null;
    rules: Map<string, Record<string, unknown>>;
    orders: Map<string, Record<string, unknown>>;
  };
}

/** Emulates the documented API contracts: onboard replay, rule upsert, order idempotency. */
export function fakeApi(): FakeApi {
  const state: FakeApi['state'] = {
    onboarded: null,
    rules: new Map(),
    orders: new Map(),
  };
  const requests: FakeApi['requests'] = [];

  const api: SeedApi = {
    async request(input) {
      requests.push({
        method: input.method,
        path: input.path,
        ...(input.body === undefined ? {} : { body: input.body }),
        ...(input.headers?.['idempotency-key'] === undefined
          ? {}
          : { idempotencyKey: input.headers['idempotency-key'] }),
      });

      if (input.method === 'GET' && input.path === '/health') {
        return { status: 200, body: { ok: true } };
      }

      if (input.method === 'POST' && input.path === '/v1/investors') {
        const body = input.body as {
          investorId: string;
          wallet: string;
          jurisdiction: string;
        };
        if (state.onboarded !== null) {
          const same =
            state.onboarded.investorId === body.investorId &&
            state.onboarded.wallet === body.wallet &&
            state.onboarded.jurisdiction === body.jurisdiction;
          if (!same) {
            return {
              status: 409,
              body: {
                error: 'CONFLICT',
                message: 'Investor is already onboarded with different details',
              },
            };
          }
          return {
            status: 200,
            body: { eligibility: body, authorizationTxHash: 'hash-onboard-replay' },
          };
        }
        state.onboarded = { ...body };
        return {
          status: 200,
          body: { eligibility: body, authorizationTxHash: 'hash-onboard' },
        };
      }

      if (input.method === 'POST' && input.path === '/v1/sweeps') {
        const body = input.body as {
          investorId: string;
          productId: string;
          keepIdleMinor: string;
          enabled: boolean;
        };
        const key = `${body.investorId}:${body.productId}`;
        const rule = { id: `rule-${state.rules.size + 1}`, ...body };
        state.rules.set(key, rule);
        return { status: 200, body: { rule } };
      }

      if (input.method === 'POST' && input.path === '/v1/orders') {
        const key = input.headers?.['idempotency-key'] ?? '';
        const existing = state.orders.get(key);
        if (existing !== undefined) return { status: 200, body: { order: existing } };
        const body = input.body as { usdcAmount: string; productId: string };
        const order = {
          id: `order-${state.orders.size + 1}`,
          idempotencyKey: key,
          investorId: SEED_INVESTOR_ID,
          productId: body.productId,
          status: 'SETTLED',
          usdcAmount: body.usdcAmount,
          sharesMinor: '5000000000',
          collectTxHash: 'hash-collect',
          mintTxHash: 'hash-mint',
        };
        state.orders.set(key, order);
        return { status: 200, body: { order } };
      }

      if (input.method === 'GET' && input.path.startsWith('/v1/positions')) {
        const investorId = new URL(input.path, 'http://seed').searchParams.get(
          'investorId',
        );
        const subscribed = state.orders.size > 0;
        return {
          status: 200,
          body: {
            investorId,
            positions: [
              {
                productId: 'USTBL',
                sharesMinor: subscribed ? '5000000000' : '0',
                navScaled: '10000000',
                valueMinor: subscribed ? '5000000000' : '0',
                remainderMinor: '0',
              },
            ],
          },
        };
      }

      return {
        status: 404,
        body: { error: 'NOT_FOUND', message: `No fake route: ${input.method} ${input.path}` },
      };
    },
  };

  return { api, requests, state };
}
