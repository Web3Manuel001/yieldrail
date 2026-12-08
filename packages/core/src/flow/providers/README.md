# providers

The provider seam: normalized provider model, read/write ports, and the id-keyed
registry Flow and Books resolve providers through.

- `provider.types.ts` — `ProviderPosition` / `ProviderTx` / `ProviderProduct`
  and the subscribe/redeem inputs & results (bigint minor units; every item
  carries `providerId` and a `simulated` label).
- `provider.port.ts` — `ProviderReaderPort` (`fetchPositions`,
  `fetchTransactions`) and `YieldProviderPort` (`listProducts`, `subscribe`,
  `redeem`).
- `provider.registry.ts` — `createProviderRegistry()`; registration happens once
  at composition time from config (`ENABLED_PROVIDERS`, see
  `apps/api/src/container/providers.ts`).

Adapters live in `packages/providers/`: `demo` (labelled simulated fund) and
`stellar-amm` (real liquidity-pool LP adapter).
