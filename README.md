# YieldRail

**One ledger, every yield provider.** The back office for on-chain holdings:
reconcile chain against your books, track per-investor positions, and produce
statements and audit trails — across every yield provider you use.

> **Status:** pre-revenue · **Stellar testnet only** · not audited · do not use with real funds.

---

## What it does today

| Capability | Status |
|---|---|
| Onboard an investor, KYC-gated eligibility per fund | ✅ built (KYC simulated) |
| Permissioned Stellar asset issuance + trustline authorization | ✅ built (real testnet) |
| Subscribe / redeem with crash-safe, memo-idempotent sagas | ✅ built |
| Auto-sweep idle USDC above a kept-liquid floor | ✅ built |
| Double-entry ledger, append-only, DB-enforced invariants | ✅ built |
| Per-investor positions + NAV + accrued value | ✅ built (NAV simulated) |
| HMAC-signed outbound webhooks | ✅ built |
| Operator dashboard (onboard, positions, sweep, orders) | ✅ built |
| **Cross-provider reconciliation** | 🚧 in progress |
| **Statements / tax lots / audit export** | 🚧 in progress |
| On-chain sweep rules (Soroban) | ⬜ not built |
| Real KYC / wallet screening / issuer NAV feeds | ⬜ not built |

**Non-goals (permanent at this stage):** custody · broker-dealer or investment
advice · acting as principal · issuing a token · serving retail directly.
YieldRail is software sold to institutions that hold the licence and the customer.

---

## Architecture

Hexagonal. The domain is pure and knows nothing about chains, databases, or HTTP.

```text
apps/web (React) ──HTTP only──┐
                              ▼
                    apps/api  (composition root)
                              │  depends on
                    packages/core  (domain + application, zero I/O)
                              │  defines ports
        ┌─────────────────────┴─────────────────────┐
   packages/stellar   packages/persistence   kyc / nav / event adapters
```

### Polyglot seams

Each new component is built in its strongest language. Verified TypeScript is
never rewritten.

| Language | Component | Status |
|---|---|---|
| TypeScript | packages/core, stellar, persistence, apps/api, apps/web | ✅ |
| Go | services/recon — reconciliation worker + chain watcher | ⬜ |
| Python | services/reporting — statements, tax lots, PDF/CSV | ⬜ |
| Rust | contracts/sweep-registry — Soroban on-chain rules | ⬜ |
| Solidity | EVM adapter contracts | ⬜ only when an EVM chain is added |

### Repo layout

```text
packages/core/        money · ledger · identity · orders · sweeps · ports
packages/stellar/     Horizon adapter, operations, memo idempotency
packages/persistence/ SQLite/Postgres adapters, migrations runner
packages/kyc-mock/    simulated KYC (labelled)
packages/nav-mock/    simulated accrual NAV (labelled)
apps/api/             Fastify REST, container, jobs, webhooks
apps/web/             Vite + React + Tailwind dashboard
services/             Go recon · Python reporting (planned)
contracts/            Soroban sweep-registry (planned)
migrations/           0001…0006
scripts/              fund-accounts · issue-assets · seed-demo
docs/                 ROADMAP · REVIEW_LOG · demo-script · stellar-setup
```

## Quickstart

Requires Node (see `.nvmrc`) and pnpm.

```bash
pnpm install --frozen-lockfile
cp .env.example .env          # if you don't have one yet

pnpm fund:accounts            # testnet keypairs + Friendbot funding
pnpm issue:assets             # issue USTBL, establish investor trustline

pnpm dev:api                  # terminal A → http://localhost:3000

pnpm seed:demo                # terminal B — USDC trustline + funding, onboard, sweep rule, one subscribe
pnpm dev:web                  # terminal B → http://localhost:5173
```

Fresh database: `rm -f yieldrail.sqlite*` (resolved from the repo root).

**See yield climb in the demo:** set `NAV_TIME_SCALE=86400` in `.env`
(1 real second ≈ 1 simulated day). Production uses `1`. This accelerates
simulated time only — it is not a real yield feed.

**Using real Circle testnet USDC:** set `USDC_ISSUER` to Circle's Stellar testnet
issuer and fund both accounts from the Circle faucet. The faucet is web-only with
a captcha and cannot be scripted. See `docs/stellar-setup.md`.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | liveness |
| POST | `/v1/investors` | onboard; KYC → eligibility → trustline authorization |
| GET | `/v1/investors/:id/eligibility?productId=` | per-product eligibility |
| GET | `/v1/nav/:productId` | scaled NAV + effective time |
| GET | `/v1/positions?investorId=` | shares, NAV, value, rounding remainder |
| POST | `/v1/sweeps` | create/update a sweep rule |
| GET | `/v1/sweeps?investorId=` | rules + last tick |
| POST | `/v1/orders` | `Idempotency-Key` required; kind: subscribe \| redeem |
| GET | `/v1/orders/:id` | status + transaction hashes |

Amounts cross the wire as integer-minor strings (Stellar 1e7) or decimal strings
parsed at the edge. Errors return `{ error: code, message }` with appropriate
HTTP status.

## Real vs simulated

| Component | Today |
|---|---|
| Stellar chain operations | Real testnet |
| Ledger, money math, sagas, sweeps | Real logic, tested |
| KYC | Simulated (deterministic marker-based) |
| NAV / yield accrual | Simulated accrual, not an issuer feed |
| Eligibility policy | Demo fixture |
| Fund asset (USTBL) | Our own testnet asset simulating a tokenized fund |
| USDC | Mock issuer by default; real Circle testnet USDC supported via env |
| Outbound webhooks | Real HMAC delivery |

Real subscriptions/redemptions in third-party fund shares (Spiko, BENJI, Ondo,
Upshift vaults) require an authorized-distributor agreement. Those are integration
targets, not current capabilities.

## Engineering standards

- **Money:** bigint minor units only. No floats anywhere in a money path.
- **Ledger:** append-only; debits equal credits per asset, enforced by database triggers.
- **Sagas:** reserve before money moves; memo-idempotent legs; transaction-status resume; compensating refunds; suspense on failed compensation.
- **Types:** strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes — always on.
- **Tests:** unit + integration, colocated. Ledger invariants are asserted against the schema.
- **Process:** protected main, one short-lived branch per task, CI must be green, every change reviewed before merge. See `AGENTS.md` and `docs/REVIEW_LOG.md`.

## Known limitations

Tracked openly in `docs/ROADMAP.md`: compensation on ambiguous chain outcomes,
order recovery for stuck orders, ledger postings for non-settled states,
memo-scan window, and single-investor demo signing. Not audited. Testnet only.

## Roadmap

See `docs/ROADMAP.md`.

## Contact

Emmanuel Charles · charlesemmanuel1166@gmail.com · @web3manuel1

Licence: proprietary — contact for licensing.
