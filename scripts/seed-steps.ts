import { formatUnits, stroops } from '@yieldrail/core';

import { describeBody, expectOk, type SeedApi } from './seed-api';
import type { SeedChain } from './seed-chain';
import {
  FAUCET_URL,
  KEEP_IDLE_USDC,
  SEED_JURISDICTION,
  SEED_PRODUCT_ID,
  resolveSeedConfig,
} from './seed-config';

export const SEED_INVESTOR_ID = 'demo-investor';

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
 * Seed the demo loop end to end; every step is idempotent (a second run
 * reuses accounts, trustlines, investor, rule and order). Chain steps run
 * first, API steps second; the sweep rule is registered disabled so no
 * cron tick can race the subscribe.
 */
export async function runSeed(deps: SeedDeps): Promise<SeedResult> {
  const { env, chain, api, log } = deps;
  const cfg = resolveSeedConfig(env);
  const { issuer, investor, usdc, ustbl, controlledBy, usdcMode } = cfg;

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

  // The issuer is the fund's USDC custody (collect destination, redeem
  // source). When we don't issue USDC ourselves it is a plain holder and
  // needs its own line — never allowTrust: only the real issuer can
  // authorize. In mock-via-issuer mode the line is implicit, so skip.
  if (controlledBy !== 'issuer') {
    const issuerLine = await chain.ensureTrustline('issuer', usdc);
    log({
      step: 'trustline.usdc.issuer',
      holder: issuer,
      hash: issuerLine.hash ?? 'already-present',
    });
  }

  const target = cfg.mockTargetMinor;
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

  if (available < cfg.subscribeMinor + cfg.keepIdleMinor) {
    throw new Error(
      `Investor ${investor} holds ${formatUnits(available)} ${usdc.code} but the demo needs ${cfg.subscribeUsdc} to subscribe plus ${KEEP_IDLE_USDC} kept idle. Use the Circle faucet (${FAUCET_URL}), set SEED_SUBSCRIBE_USDC lower, or switch to a mock USDC issuer (docs/stellar-setup.md §4).`,
    );
  }

  // External mode: the issuer must hold faucet USDC too — it receives the
  // collected subscriptions and pays redemptions out of that balance.
  if (controlledBy === null) {
    const issuerBalance = await chain.balance('issuer', usdc);
    if (issuerBalance === 0n) {
      throw new Error(
        `Issuer ${issuer} holds 0 ${usdc.code} — the fund's USDC custody account must be faucet-funded as well (it receives subscriptions and pays redemptions). Open ${FAUCET_URL}, pick Stellar Testnet, paste the issuer public key (its trustline now exists), complete the captcha, then re-run "pnpm seed:demo".`,
      );
    }
    log({
      step: 'usdc.issuer-faucet-balance',
      balance: formatUnits(issuerBalance),
    });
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
        keepIdleMinor: cfg.keepIdleMinor.toString(),
        enabled: false,
      },
    }),
    'Sweep rule upsert',
  );
  log({
    step: 'sweep.rule-registered',
    keepIdleMinor: cfg.keepIdleMinor.toString(),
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
      usdcAmount: cfg.subscribeUsdc,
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
    usdcAmount: cfg.subscribeUsdc,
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
    subscribedUsdc: cfg.subscribeUsdc,
    position,
  });

  return { investorId: SEED_INVESTOR_ID, usdcMode, subscribedUsdc: cfg.subscribeUsdc, position };
}
