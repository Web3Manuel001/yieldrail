import { formatUnits, parseUnits, stroops } from '@yieldrail/core';

import { requireEnv } from './env-file';
import { describeBody, expectOk, type SeedApi } from './seed-api';
import type { SeedAsset, SeedChain, SeedRole } from './seed-chain';

export const SEED_INVESTOR_ID = 'demo-investor';

const SEED_JURISDICTION = 'NG';
const SEED_PRODUCT_ID = 'USTBL';
const DEFAULT_SUBSCRIBE_USDC = '500';
const KEEP_IDLE_USDC = '100';
const MOCK_USDC_TARGET = '1000';
const FAUCET_URL = 'https://faucet.circle.com';
const SUBSCRIBE_KEY = `seed:subscribe:${SEED_INVESTOR_ID}:${SEED_PRODUCT_ID}:v1`;

export interface SeedDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly chain: SeedChain;
  readonly api: SeedApi;
  readonly log: (event: Record<string, unknown>) => void;
}

export interface SeedPosition {
  readonly productId: string;
  readonly sharesMinor: string;
  readonly navScaled: string;
  readonly valueMinor: string;
}

export interface SeedResult {
  readonly investorId: string;
  readonly usdcMode: 'mock' | 'external';
  readonly subscribedUsdc: string;
  readonly position: SeedPosition | null;
}

/**
 * Seed the demo loop end to end. Every step is idempotent: a second run
 * reuses funded accounts, existing trustlines, the onboarded investor, the
 * upserted sweep rule and the settled order — nothing is funded twice.
 *
 * Chain steps run first (trustlines, mock issuance), API steps second
 * (onboard, sweep rule, one subscribe, position read). The sweep rule is
 * registered disabled so the demo toggles it live and so no cron tick can
 * race the subscribe.
 */
export async function runSeed(deps: SeedDeps): Promise<SeedResult> {
  const { env, chain, api, log } = deps;

  const issuer = requireEnv(env, 'ISSUER_PUBLIC_KEY');
  const investor = requireEnv(env, 'INVESTOR_PUBLIC_KEY');
  const usdc: SeedAsset = {
    code: env.USDC_ASSET_CODE ?? 'USDC',
    issuer:
      env.USDC_ISSUER !== undefined && env.USDC_ISSUER !== ''
        ? env.USDC_ISSUER
        : issuer,
  };
  const ustbl: SeedAsset = { code: env.USTBL_ASSET_CODE ?? 'USTBL', issuer };

  // We control the issuer -> mock USDC we can mint. Anyone else (Circle)
  // is external: their flags apply and only their faucet can fund the demo.
  const controlledBy: SeedRole | null =
    usdc.issuer === issuer
      ? 'issuer'
      : usdc.issuer === env.DISTRIBUTOR_PUBLIC_KEY
        ? 'distributor'
        : null;
  const usdcMode: 'mock' | 'external' = controlledBy === null ? 'external' : 'mock';

  const keepIdleMinor = parseUnits(KEEP_IDLE_USDC);
  const subscribeUsdc = env.SEED_SUBSCRIBE_USDC ?? DEFAULT_SUBSCRIBE_USDC;
  const subscribeMinor = parseUnits(subscribeUsdc);

  // Fail fast — before touching the chain — when the API is not up yet.
  const health = await api.request({ method: 'GET', path: '/health' });
  if (health.status !== 200) {
    throw new Error(
      `API health check failed (HTTP ${health.status}) — is "pnpm dev:api" running on the expected port?`,
    );
  }

  const accounts = await chain.ensureAccounts();
  log({ step: 'accounts.ensure', accounts });

  const usdcLine = await chain.ensureTrustline('investor', usdc);
  log({
    step: 'trustline.usdc',
    holder: investor,
    issuer: usdc.issuer,
    hash: usdcLine.hash ?? 'already-present',
  });

  if (controlledBy === 'issuer' && !usdcLine.authorized) {
    const hash = await chain.authorizeLine('investor', usdc);
    log({ step: 'trustline.usdc.authorized', hash });
  } else if (controlledBy === 'issuer') {
    log({ step: 'trustline.usdc.already-authorized' });
  } else {
    log({
      step: 'trustline.usdc.authorization-skipped',
      reason:
        controlledBy === null
          ? 'external-issuer-flags-apply'
          : 'mock-issuer-has-no-auth-required',
    });
  }

  const target = parseUnits(MOCK_USDC_TARGET);
  let available = await chain.balance('investor', usdc);
  if (controlledBy !== null) {
    if (available < target) {
      const amount = stroops(target - available);
      // Memo = investor + amount: a top-up of the same size stays idempotent
      // at the chain level, while refilling after the demo spent USDC is a
      // genuinely new payment (a fixed memo would silently no-op the refill).
      const hash = await chain.sendAsset(
        controlledBy,
        'investor',
        usdc,
        amount,
        `${SEED_INVESTOR_ID}:${amount}`,
      );
      log({
        step: 'usdc.issued',
        hash,
        amount: formatUnits(amount),
        amountMinor: amount.toString(),
      });
      available = target;
    } else {
      log({ step: 'usdc.already-funded', balance: formatUnits(available) });
    }
  } else if (available === 0n) {
    throw new Error(
      `Investor ${investor} holds 0 ${usdc.code}. Circle's testnet faucet is a web app with a captcha, so the seed cannot top it up: open ${FAUCET_URL}, pick Stellar Testnet, paste the investor public key (its trustline now exists) and complete the captcha — or point USDC_ISSUER at a mock issuer (docs/stellar-setup.md §4).`,
    );
  } else {
    log({ step: 'usdc.faucet-balance', balance: formatUnits(available) });
  }

  if (available < subscribeMinor + keepIdleMinor) {
    throw new Error(
      `Investor ${investor} holds ${formatUnits(available)} ${usdc.code} but the demo needs ${subscribeUsdc} to subscribe plus ${KEEP_IDLE_USDC} kept idle. Use the Circle faucet (${FAUCET_URL}), set SEED_SUBSCRIBE_USDC lower, or switch to a mock USDC issuer (docs/stellar-setup.md §4).`,
    );
  }

  const ustblLine = await chain.ensureTrustline('investor', ustbl);
  log({
    step: 'trustline.ustbl',
    holder: investor,
    hash: ustblLine.hash ?? 'already-present',
  });

  // Onboard through the API: the use-case replays stored eligibility when
  // the demo investor already exists (no repeated KYC or chain calls).
  const onboarded = expectOk(
    await api.request({
      method: 'POST',
      path: '/v1/investors',
      body: {
        investorId: SEED_INVESTOR_ID,
        wallet: investor,
        jurisdiction: SEED_JURISDICTION,
        productId: SEED_PRODUCT_ID,
      },
    }),
    'Onboarding',
  );
  log({
    step: 'investor.onboarded',
    investorId: SEED_INVESTOR_ID,
    authorizationTxHash: onboarded.authorizationTxHash,
  });

  expectOk(
    await api.request({
      method: 'POST',
      path: '/v1/sweeps',
      body: {
        investorId: SEED_INVESTOR_ID,
        productId: SEED_PRODUCT_ID,
        keepIdleMinor: keepIdleMinor.toString(),
        enabled: false,
      },
    }),
    'Sweep rule upsert',
  );
  log({
    step: 'sweep.rule-registered',
    keepIdleMinor: keepIdleMinor.toString(),
    enabled: false,
  });

  const orderResponse = await api.request({
    method: 'POST',
    path: '/v1/orders',
    headers: { 'idempotency-key': SUBSCRIBE_KEY },
    body: {
      kind: 'subscribe',
      investorId: SEED_INVESTOR_ID,
      productId: SEED_PRODUCT_ID,
      usdcAmount: subscribeUsdc,
    },
  });
  if (orderResponse.status !== 200) {
    throw new Error(
      `Subscribe failed (HTTP ${orderResponse.status}): ${describeBody(orderResponse.body)} — a previous run may have left order "${SUBSCRIBE_KEY}" in a failed state; inspect the API logs or reset the DB (rm -f yieldrail.sqlite*).`,
    );
  }
  const order = (orderResponse.body as { order: Record<string, unknown> }).order;
  log({
    step: 'order.subscribed',
    id: order.id,
    status: order.status,
    usdcAmount: subscribeUsdc,
    collectTxHash: order.collectTxHash,
    mintTxHash: order.mintTxHash,
    sharesMinor: order.sharesMinor,
  });

  const positioned = expectOk(
    await api.request({
      method: 'GET',
      path: `/v1/positions?investorId=${SEED_INVESTOR_ID}`,
    }),
    'Position read',
  );
  const positions = (positioned.positions as SeedPosition[] | undefined) ?? [];
  const position =
    positions.find((entry) => entry.productId === SEED_PRODUCT_ID) ?? null;
  log({ step: 'positions', investorId: SEED_INVESTOR_ID, positions });

  log({
    step: 'seed-demo.complete',
    investorId: SEED_INVESTOR_ID,
    usdcMode,
    subscribedUsdc: subscribeUsdc,
    position,
  });

  return { investorId: SEED_INVESTOR_ID, usdcMode, subscribedUsdc: subscribeUsdc, position };
}
