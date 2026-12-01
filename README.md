# YieldRail
The distribution layer for tokenized yield on Stellar.
One API lets any fintech offer regulated USD yield from tokenized Treasury funds.

## Buildathon Demo (testnet)
Onboard investor → mock KYC → authorize trustline (AUTH_REQUIRED) →
auto-sweep USDC into tokenized T-bill asset → yield accrual → redeem → reconciliation.

## Run the demo

```bash
# prerequisites (once)
cp .env.example .env
pnpm install

# 1. fresh DB (pre-0005 global accounts read as 0 otherwise)
rm -f yieldrail.sqlite*

# 2. ensure testnet accounts + secrets exist
pnpm fund:accounts

# 3. issue USTBL + investor trustline
pnpm issue:assets

# 4. terminal A — API on :3000
pnpm dev:api

# 5. terminal B — seed the demo loop (idempotent; prints every tx hash,
#    a step-by-step log, and the resulting position)
pnpm seed:demo

# 6. terminal B — web (Vite, proxies /v1 and /health to :3000)
pnpm dev:web
```

The API loads the repo-root `.env` on boot (the path is resolved from the
module, so the working directory doesn't matter); shell-exported values win
over the file. The default SQLite file is `<repo-root>/yieldrail.sqlite`,
resolved from the repo root regardless of the working directory, so the API
and every script open the same database.

## Architecture
Fintech SDK/API → Compliance Passport → Order Orchestrator →
Double-Entry Ledger (Go) → Chain Adapter (Stellar) → Issuer Adapter
Soroban: sweep rules + eligibility registry · Horizon: reconciliation stream

## Stack
TypeScript (API/SDK/adapters) · Go (ledger/recon/watcher) ·
Soroban/Rust (contracts) · Stellar SDK · Postgres · Python (reporting)

## Status
Stellar Nigeria–Ghana Buildathon · testnet · building in public @web3manuel1
