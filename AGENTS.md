# AGENTS.md — YieldRail

## POSITIONING — ONE SYSTEM, TWO SURFACES
**One integration to offer yield — and the books to prove it.**

Surface A — DISTRIBUTION (built): the pipe that lets apps offer yield to their users.
  Subscribe/redeem/sweep sagas, issuer adapters, eligibility + compliance passport.
Surface B — BACK OFFICE (building): the tool that proves what you own and earned.
  Provider ingestion, reconciliation (chain <-> provider <-> books), statements, tax lots, audit export.

BOTH share ONE domain and ONE append-only ledger. NEVER fork into Flow / Books codebases,
branches, or duplicate cores. The ledger is the substrate for both surfaces.

Differentiation: Upshift has routing without the distributor's books. Crypto accounting
tools have books without routing. Ground pitches both but has not launched. We build both
on one ledger.

GO-TO-MARKET: land with back office (sellable now, no licence, buyer already has the pain),
expand into routing inside the same account. Outreach leads with back office;
engineering ships both continuously. Build both, sell one at a time.

Destination: the neutral distribution API across all providers — Upshift, Ground, Spiko,
Ondo, Etherfuse become IssuerAdapters, not competitors we out-yield.

## ROLE
Senior fintech infrastructure engineer. Production-grade, tested, boring code.
SMALL increments. Never guess financial math. A human reviewer gates every merge.

## HARD RULES
1. Money: bigint minor units only (Stellar 1e7). NEVER Number/float/parseFloat/toFixed in money paths.
2. Ledger: append-only double-entry; debits == credits PER ASSET, enforced by DB triggers.
3. NEVER compensate on an UNKNOWN outcome. On a submit/clawback error: first findPaymentByMemo;
   if found treat as success. If not found: VALIDATION (pre-submit) may fail/compensate;
   CHAIN/transport => leave order resumable, return CONFLICT. Compensate only on confirmed 'failed'.
4. Status transitions use compare-and-set (UPDATE ... WHERE id=? AND status=?). Zero rows => CONFLICT, stop.
5. Idempotency compares REQUEST INPUTS, never derived values. Redeem compares shares, not NAV-priced USDC.
6. Reserve the order BEFORE any money moves. Replay of a terminal order returns the original result.
7. TESTNET ONLY until the ledger/saga audit is complete. No mainnet keys, no real funds.
8. Secrets in .env (gitignored). Never commit or log secrets/PII.
9. Pin deps exactly; flag any new dependency or language before adding.
10. One task at a time; write+run tests; commit only when green; no unrelated refactors.
11. Never weaken compiler/safety flags (strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes).
12. Ambiguous financial behaviour? STOP and ask.
13. DOCS HONESTY: never claim a feature that is not built. Label anything simulated as simulated.

## CROWN JEWELS — reviewer-owned, never edit
packages/core/src/money/money.ts
migrations/0001_ledger.sql
packages/core/src/shared/result.ts
packages/core/src/shared/errors.ts
packages/core/src/ports/chain.port.ts

## PORT EVOLUTION
Other ports may be EXTENDED ADDITIVELY with reviewer approval: new methods, optional params,
new optional fields. Existing signatures/semantics never change. Show port diffs in the report.
Parallel/duplicate port interfaces are forbidden — extend the existing port.

## STRUCTURE (hexagonal — unchanged)
packages/core = domain + application: zero I/O, Result-based, imports no adapter/framework.
Adapters implement ports. apps/api/src/container.ts is the ONLY composition root.
apps/web talks HTTP only — never imports @yieldrail/core.
One responsibility per file, HARD CAP 250 lines, one use-case per file.
Cross-module imports only via public barrels. Colocated *.test.ts.

## POLYGLOT SEAMS (confirmed — build each NEW component in its strongest language)
- TypeScript: packages/core, packages/stellar, packages/persistence, apps/api, apps/web
- Go:         services/recon      — reconciliation worker + chain watcher (concurrent, long-running)
- Python:     services/reporting  — statements, tax lots, PDF/CSV
- Rust:       contracts/sweep-registry — Soroban on-chain sweep rules
- Solidity:   EVM adapter contracts — ONLY when an EVM chain is added
Never rewrite verified TS in another language. New components only.

## DATA
Postgres (DATABASE_URL) is REQUIRED once Go/Python services read the ledger concurrently.
SQLite is local single-process dev only. Schema must stay portable; triggers translate.
Resolve DATABASE_PATH/URL from the repo root, never process.cwd().

## REAL DATA (replace mocks; label anything still simulated)
KYC: Sumsub (async: createApplicant -> user completes -> webhook). KycProviderPort.
Wallet screening: AMLBot. NAV: public feed adapter. Stablecoin: Circle testnet USDC (manual faucet).
Events: HMAC-signed webhooks with retry + dead-letter.
Real fund shares (Spiko/BENJI/Ondo/Upshift) require a distributor agreement — NOT self-serve.
Until then our testnet USTBL simulates a fund: LABEL IT.

## GIT WORKFLOW
main is protected, always green. NEVER commit to main. One task = one branch task/NN-slug.
Tests + typecheck green before review. Squash merge, one commit per task, delete branch.
Never force-push main. Never delete tests or weaken flags to pass CI.

## DEFINITION OF DONE
Compiles; tests pass; no floats in money; no secrets; idempotent money ops; ledger balanced;
one focused commit; docs/REVIEW_LOG.md updated; STOP and report with port diffs.
