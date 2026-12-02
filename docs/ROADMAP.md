# YieldRail Roadmap

## North star

Now: the back office for on-chain holdings — one ledger across every yield
provider. Sell reconciliation, positions, statements and audit trails to
institutions that already hold on-chain balances.

Later (funded + licensed partners): the neutral distribution API. Upshift,
Ground, Spiko, Ondo and Etherfuse become supply adapters behind the same ports.
The architecture does not change; routing is additive.

First customers: crypto-native treasuries, DAOs and payment firms with idle
stablecoin float. Licensed distributors next. Neobanks last.

## Phase 0 — Credibility gate (blocks everything else)

These are open findings from external review. Nothing ships to a client until closed.

| Item | Why |
|---|---|
| Never compensate on an unknown chain outcome | A timeout after acceptance can refund USDC and leave USTBL with the investor |
| Compare-and-set status claims | Concurrent runners can both advance one order |
| Idempotency compares request inputs, not derived values | Redeem priced from live NAV throws false conflicts on replay |
| 0007 ledger guards: block inserts into posted entries; enforce line asset == account asset | Both holes reproduced in SQLite |
| Replay of FAILED/REFUNDED returns the original result | Currently 409 |
| Memo match also verifies destination and amount | Cheap defence in depth |

## Phase 1 — Two weeks

**Week 1 — make it true, make it demo-able**

- Phase 0 money-safety fixes + 0007 ledger guards
- Postgres (DATABASE_URL, managed) — required before concurrent services
- Go reconciliation worker (services/recon): chain ↔ ledger matching, break records, read-only endpoint. Scope honestly: settled orders only
- Wire the dashboard reconciliation screen to real data

**Week 2 — make it sellable**

- Python reporting service (services/reporting): statement + tax-lot export
- Real KYC (Sumsub, async + webhook) and wallet screening (AMLBot)
- Public NAV feed adapter; label anything still simulated
- Docs/demo polish, then outreach: 20 targeted messages → 3 calls → 1 written LOI → 1 paid invoice

The only metric that matters at the end of Phase 1: did someone pay us anything.

## Polyglot seams

| Language | Component | Rule |
|---|---|---|
| TypeScript | core, stellar, persistence, api, web | never rewritten |
| Go | services/recon | new component only |
| Python | services/reporting | new component only |
| Rust | contracts/sweep-registry | new component only |
| Solidity | EVM adapter contracts | only when an EVM chain is added |

Services share one Postgres database and communicate via explicit contracts
(shared schema + HTTP/gRPC + event table). No service imports another's internals.

## Real data integrations

| Provider | Replaces | Env |
|---|---|---|
| Sumsub | simulated KYC | SUMSUB_APP_TOKEN, SUMSUB_SECRET, SUMSUB_LEVEL, SUMSUB_WEBHOOK_SECRET |
| AMLBot | (none today) wallet screening | AMLBOT_API_KEY |
| Public NAV feed | simulated accrual | NAV_FEED_URL / provider key |
| Circle testnet USDC | mock USDC | USDC_ISSUER (manual faucet) |
| Managed Postgres | SQLite | DATABASE_URL |

Cannot be bought with an API key: real fund shares require an
authorized-distributor agreement. Business development, not engineering.

## Explicitly cut (do not build now)

SDK / OpenAPI · multi-chain (Base, Arc, Solana) · SOC 2 · mainnet deployment ·
public marketing site. Cutting these is what makes the two weeks real.

## Backlog (documented, not scheduled)

- Position holds — available vs total balance; the ledger posts only at settlement, so in-flight redemptions don't reduce available balance
- Post-redeem sweep cooldown — a redeem returns USDC that the next tick re-invests, defeating the user's intent to spend
- Sweep failure backoff — a permanently failing rule creates one order per tick
- Order recovery worker — scan non-terminal orders; sweep keys are per-tick so a stuck sweep order is never resumed
- Per-leg ledger postings — in-transit and suspense accounts so non-settled states have a ledger footprint (prerequisite for any "zero breaks" claim)
- Memo-scan window — currently the last 50 source transactions
- Non-custodial sweep — Soroban smart account or client-side signing; the demo server currently signs the investor leg
- API authentication — API keys, per-client idempotency scoping, rate limiting
- SEP-41 token standard — DTCC's route to Stellar
- Equities / ETFs — corporate actions, dividends, voting (needs broker-dealer partners)

## Known limitations (honest, current)

- Compensation can fire on an ambiguous chain outcome (Phase 0)
- Stuck orders recover only on client replay (backlog)
- Ledger has no footprint for REFUNDED / SUSPENSE / in-flight states
- Two ledger guard triggers missing until 0007
- Demo signing holds one investor key; not non-custodial
- No API authentication; testnet only
- KYC, NAV, eligibility policy and the fund asset are simulated

## Milestones

| Milestone | Definition |
|---|---|
| M1 — Trustworthy | Phase 0 closed, ledger guards in place, CI green |
| M2 — Demo-able | Seed → dashboard → visible accrual → redeem → reconciliation |
| M3 — Sellable | Cross-provider reconciliation + statement export in a client's hands |
| M4 — Traction | 3 written LOIs, 1 issuer design partner, first paid invoice |
| M5 — Fundable | Paid pilot + metrics → pre-seed on milestones, grants optional |
