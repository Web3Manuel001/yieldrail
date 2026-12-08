import { generateKeypair } from '@yieldrail/stellar';
import { describe, expect, it } from 'vitest';

import { systemClock } from '../system-clock';
import { buildProviders } from './providers';

const POOL_ID = 'ab'.repeat(32);

describe('buildProviders yield-provider registry (config-driven)', () => {
  it('enables the simulated demo fund by default', () => {
    const result = buildProviders({}, {}, systemClock);
    if (!result.ok) throw result.error;

    expect(result.value.providerRegistry.ids()).toEqual(['demo']);
    const resolved = result.value.providerRegistry.resolve('demo');
    if (!resolved.ok) throw resolved.error;
    expect(resolved.value.simulated).toBe(true);
  });

  it('enables exactly the ids listed in ENABLED_PROVIDERS', () => {
    const result = buildProviders(
      {},
      { ENABLED_PROVIDERS: 'demo' },
      systemClock,
    );
    if (!result.ok) throw result.error;
    expect(result.value.providerRegistry.ids()).toEqual(['demo']);
  });

  it('fails the boot on an unknown provider id', () => {
    const result = buildProviders(
      {},
      { ENABLED_PROVIDERS: 'nope' },
      systemClock,
    );
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
    expect(result.error.message).toContain('nope');
  });

  it('fails the boot when stellar-amm is enabled but unconfigured', () => {
    const result = buildProviders(
      {},
      { ENABLED_PROVIDERS: 'stellar-amm' },
      systemClock,
    );
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
    expect(result.error.message).toContain('AMM_POOL_ID');
  });

  it('fails the boot when ENABLED_PROVIDERS lists no provider', () => {
    const result = buildProviders({}, { ENABLED_PROVIDERS: ' , ' }, systemClock);
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
  });

  it('registers stellar-amm when fully configured', () => {
    const signer = generateKeypair();
    if (!signer.ok) throw signer.error;

    const result = buildProviders(
      {},
      {
        ENABLED_PROVIDERS: 'stellar-amm',
        AMM_POOL_ID: POOL_ID,
        AMM_INVESTOR_ID: 'inv-1',
        AMM_SIGNER_SECRET: signer.value.secret,
      },
      systemClock,
    );
    if (!result.ok) throw result.error;

    const registry = result.value.providerRegistry;
    expect(registry.ids()).toEqual(['stellar-amm']);
    const resolved = registry.resolve('stellar-amm');
    if (!resolved.ok) throw resolved.error;
    expect(resolved.value.id).toBe('stellar-amm');
    expect(resolved.value.simulated).toBe(false);
  });

  it('rejects a duplicate id in ENABLED_PROVIDERS', () => {
    const result = buildProviders(
      {},
      { ENABLED_PROVIDERS: 'demo,demo' },
      systemClock,
    );
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
  });

  it('fails the boot when AMM_USD_STABLES lists no asset code', () => {
    const signer = generateKeypair();
    if (!signer.ok) throw signer.error;

    const result = buildProviders(
      {},
      {
        ENABLED_PROVIDERS: 'stellar-amm',
        AMM_POOL_ID: POOL_ID,
        AMM_INVESTOR_ID: 'inv-1',
        AMM_SIGNER_SECRET: signer.value.secret,
        AMM_USD_STABLES: ' , ',
      },
      systemClock,
    );
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
    expect(result.error.message).toContain('AMM_USD_STABLES');
  });
});
