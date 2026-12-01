import { describe, expect, it } from 'vitest';

import { createSeedApi } from './seed-api';
import { INVESTOR, fakeApi, fakeChain, mockEnv } from './seed-fakes';
import { SEED_INVESTOR_ID, runSeed } from './seed-steps';

describe('runSeed', () => {
  it('seeds the demo loop once, logging every tx hash and the position', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const logs: Record<string, unknown>[] = [];

    const result = await runSeed({
      env: mockEnv(),
      chain: fakes.chain,
      api: api.api,
      log: (event) => void logs.push(event),
    });

    expect(result.usdcMode).toBe('mock');
    expect(result.investorId).toBe(SEED_INVESTOR_ID);
    expect(result.subscribedUsdc).toBe('500');
    expect(result.position?.productId).toBe('USTBL');
    expect(result.position?.valueMinor).toBe('5000000000');

    // Chain: fund all accounts, USDC line + authorization + 1000 minted, USTBL line.
    expect(fakes.actions).toEqual([
      'fund:issuer',
      'fund:distributor',
      'fund:investor',
      'trustline:investor:USDC',
      'authorize:investor:USDC',
      'pay:USDC:10000000000:demo-investor:10000000000',
      'trustline:investor:USTBL',
    ]);

    // API contracts: NG onboarding, disabled 100-USDC rule, keyed subscribe.
    const onboard = api.requests.find((r) => r.path === '/v1/investors');
    expect(onboard?.body).toEqual({
      investorId: SEED_INVESTOR_ID,
      wallet: INVESTOR,
      jurisdiction: 'NG',
      productId: 'USTBL',
    });
    const rule = api.requests.find((r) => r.path === '/v1/sweeps');
    expect(rule?.body).toEqual({
      investorId: SEED_INVESTOR_ID,
      productId: 'USTBL',
      keepIdleMinor: '1000000000',
      enabled: false,
    });
    const order = api.requests.find((r) => r.path === '/v1/orders');
    expect(order?.idempotencyKey).toBe('seed:subscribe:demo-investor:USTBL:v1');
    expect((order?.body as { usdcAmount: string }).usdcAmount).toBe('500');
    expect(api.requests.some((r) => r.path.startsWith('/v1/positions'))).toBe(true);

    // Step-by-step log carries the tx hashes.
    const steps = logs.map((entry) => entry.step);
    expect(steps).toEqual([
      'accounts.ensure',
      'trustline.usdc',
      'trustline.usdc.authorized',
      'usdc.issued',
      'trustline.ustbl',
      'investor.onboarded',
      'sweep.rule-registered',
      'order.subscribed',
      'positions',
      'seed-demo.complete',
    ]);
    expect(logs.find((entry) => entry.step === 'usdc.issued')?.hash).toBe('hash-pay-usdc');
    expect(logs.find((entry) => entry.step === 'order.subscribed')?.collectTxHash).toBe(
      'hash-collect',
    );
    const onboardLog = logs.find((entry) => entry.step === 'investor.onboarded');
    expect(onboardLog?.authorizationTxHash).toBe('hash-onboard');
  });

  it('second run reuses everything: no double funding, trustlines, payment or order', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const log = (): void => {};

    const first = await runSeed({ env: mockEnv(), chain: fakes.chain, api: api.api, log });
    const chainActionsAfterFirst = [...fakes.actions];

    const second = await runSeed({ env: mockEnv(), chain: fakes.chain, api: api.api, log });

    // No chain write happens twice (funding, trustlines, authorization, payment).
    expect(fakes.actions).toEqual(chainActionsAfterFirst);
    // One investor, one sweep rule, one order — replays, not duplicates.
    expect(api.state.rules.size).toBe(1);
    expect(api.state.orders.size).toBe(1);
    expect(second.usdcMode).toBe(first.usdcMode);
    expect(second.position?.valueMinor).toBe(first.position?.valueMinor);
    // The API steps still ran (replay/upsert), they just created nothing new.
    expect(api.requests.filter((r) => r.method === 'POST').length).toBeGreaterThan(4);
  });

  it('external (Circle) USDC: skips mint and allowTrust, fails clearly at zero balance', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const env = mockEnv({ USDC_ISSUER: 'CIRCLE-TESTNET-USDC-ISSUER' });

    await expect(
      runSeed({ env, chain: fakes.chain, api: api.api, log: () => {} }),
    ).rejects.toThrow(/faucet\.circle\.com/);

    // Both trustlines exist (the faucet requires them — the issuer is the
    // fund's USDC custody), but nothing is minted or authorized, and the API
    // is untouched.
    expect(fakes.actions).toContain('trustline:investor:USDC');
    expect(fakes.actions).toContain('trustline:issuer:USDC');
    expect(fakes.actions.some((a) => a.startsWith('pay:'))).toBe(false);
    expect(fakes.actions.some((a) => a.startsWith('authorize:'))).toBe(false);
    expect(api.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('external USDC with a faucet balance proceeds without minting', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const env = mockEnv({ USDC_ISSUER: 'CIRCLE-TESTNET-USDC-ISSUER' });
    fakes.balances.set('investor:USDC:CIRCLE-TESTNET-USDC-ISSUER', 700_0000000n);
    fakes.balances.set('issuer:USDC:CIRCLE-TESTNET-USDC-ISSUER', 100_0000000n);

    const result = await runSeed({ env, chain: fakes.chain, api: api.api, log: () => {} });

    expect(result.usdcMode).toBe('external');
    expect(fakes.actions).toContain('trustline:issuer:USDC');
    expect(fakes.actions.some((a) => a.startsWith('pay:'))).toBe(false);
    expect(fakes.actions.some((a) => a.startsWith('authorize:'))).toBe(false);
    expect(api.state.orders.size).toBe(1);
  });

  it('external USDC fails when the issuer custody account is unfunded', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const env = mockEnv({ USDC_ISSUER: 'CIRCLE-TESTNET-USDC-ISSUER' });
    // Investor is faucet-funded, but the issuer (custody) is not.
    fakes.balances.set('investor:USDC:CIRCLE-TESTNET-USDC-ISSUER', 700_0000000n);

    await expect(
      runSeed({ env, chain: fakes.chain, api: api.api, log: () => {} }),
    ).rejects.toThrow(/custody/);

    // The issuer trustline was created first, so one faucet round can fund
    // both accounts — and the API stays untouched for a clean retry.
    expect(fakes.actions).toContain('trustline:issuer:USDC');
    expect(api.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('fails clearly when the subscribe amount exceeds the balance', async () => {
    const fakes = fakeChain();
    const api = fakeApi();
    const env = mockEnv({ SEED_SUBSCRIBE_USDC: '2000' });

    await expect(
      runSeed({ env, chain: fakes.chain, api: api.api, log: () => {} }),
    ).rejects.toThrow(/SEED_SUBSCRIBE_USDC/);
    // Fails before any API write: the database stays clean for a retry.
    expect(api.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('points the operator at pnpm dev:api when the API is unreachable', async () => {
    // Loopback against a closed port: no external network involved.
    const api = createSeedApi('http://127.0.0.1:1');
    await expect(
      api.request({ method: 'GET', path: '/health' }),
    ).rejects.toThrow(/pnpm dev:api/);
  });
});
