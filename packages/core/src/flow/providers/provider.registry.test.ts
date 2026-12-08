import { describe, expect, it } from 'vitest';

import { createProviderRegistry } from './provider.registry';
import type { YieldProviderPort } from './provider.port';

function fakeProvider(id: string): YieldProviderPort {
  return {
    id,
    simulated: id === 'demo',
    fetchPositions: async () => ({ ok: true, value: [] }),
    fetchTransactions: async () => ({ ok: true, value: [] }),
    listProducts: async () => ({ ok: true, value: [] }),
    subscribe: async () => ({
      ok: true,
      value: {
        providerId: id,
        txId: 'tx',
        productId: 'p',
        sharesMinor: 0n,
        simulated: id === 'demo',
      },
    }),
    redeem: async () => ({
      ok: true,
      value: {
        providerId: id,
        txId: 'tx',
        productId: 'p',
        amountMinor: 0n,
        simulated: id === 'demo',
      },
    }),
  };
}

describe('createProviderRegistry', () => {
  it('resolves a registered provider by exact id', () => {
    const registry = createProviderRegistry();
    const provider = fakeProvider('demo');

    expect(registry.register(provider).ok).toBe(true);
    const resolved = registry.resolve('demo');
    if (!resolved.ok) throw resolved.error;
    expect(resolved.value).toBe(provider);
    expect(registry.ids()).toEqual(['demo']);
  });

  it('returns NOT_FOUND for an unknown id instead of throwing', () => {
    const registry = createProviderRegistry();
    const resolved = registry.resolve('missing');
    if (resolved.ok) throw new Error('expected a failure');
    expect(resolved.error.code).toBe('NOT_FOUND');
  });

  it('rejects a duplicate id and keeps the first registration', () => {
    const registry = createProviderRegistry();
    const first = fakeProvider('demo');
    const second = fakeProvider('demo');

    expect(registry.register(first).ok).toBe(true);
    const duplicate = registry.register(second);
    if (duplicate.ok) throw new Error('expected a failure');
    expect(duplicate.error.code).toBe('VALIDATION');

    const resolved = registry.resolve('demo');
    if (!resolved.ok) throw resolved.error;
    expect(resolved.value).toBe(first);
    expect(registry.ids()).toEqual(['demo']);
  });

  it('keeps registration order and resolves each id independently', () => {
    const registry = createProviderRegistry();
    const demo = fakeProvider('demo');
    const amm = fakeProvider('stellar-amm');

    registry.register(demo);
    registry.register(amm);
    expect(registry.ids()).toEqual(['demo', 'stellar-amm']);

    const first = registry.resolve('demo');
    const second = registry.resolve('stellar-amm');
    if (!first.ok || !second.ok) throw new Error('expected both to resolve');
    expect(first.value).toBe(demo);
    expect(second.value).toBe(amm);
  });
});
