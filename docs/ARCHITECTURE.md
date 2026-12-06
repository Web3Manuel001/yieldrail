# ARCHITECTURE — Flow and Books

One integration to offer yield — and the books to prove it. **One domain, one
append-only ledger, two surfaces** — never two codebases:

- **Flow** (distribution): the pipe that lets apps offer yield — orders,
  sweeps, sagas, use-cases, provider adapters.
- **Books** (back office): the tool that proves what you own and earned —
  positions, ingestion, reconciliation, statements.

(AGENTS.md's "v1 / v2 codebases" phrasing refers to these same two
surfaces — this document calls them **Flow** and **Books**.)

## Tree

```
packages/core/src/            domain + application — zero I/O, Result-based
├── index.ts                  public barrel: the ONLY import surface for consumers
├── money/                    crown-jewel money math (bigint minor units, 1e7)
├── shared/                   Result, AppError (crown jewels)
├── ports/                    chain, clock, ledger, nav, event-bus, kyc,
│                             investor/order/sweep-rule/policy repositories
├── identity/                 investor, eligibility, policy, KYC passport,
│                             onboard-investor use-case
├── flow/
│   ├── orders/               Order entity + state machine (pure)
│   ├── sweeps/               SweepRule + pure decideSweep
│   ├── use-cases/            subscribe.order, redeem.order, run-sweep,
│   │                         create-sweep-rule
│   ├── sagas/                subscribe.saga (orchestrator), subscribe.collect,
│   │                         subscribe.mint, *.saga.leg(s), *.saga.compensation,
│   │                         leg-outcome classification
│   ├── events/               order/sweep event shapes + publishers
│   └── providers/            (reserved) issuer/provider adapters
└── books/
    ├── positions/            read-positions: ledger shares priced at NAV
    ├── ingestion/            (reserved) provider data ingestion
    ├── reconciliation/       (reserved) chain ↔ provider ↔ books
    └── statements/           (reserved) statements, tax lots, audit exports

apps/api/                     Fastify HTTP; src/container/ is the only
                              composition root: index.ts composes, adapters.ts /
                              providers.ts / repositories.ts wire their pieces
apps/web/                     React UI — talks HTTP only, never imports core
packages/                     stellar, persistence, nav-mock, kyc-mock adapters
migrations/                   0001_ledger.sql (append-only double-entry + triggers)
```

Consumers import `@yieldrail/core` via the barrel only — never deep paths.
Core-internal files use relative imports; cross-package imports go through
public barrels.

## Debugging map

| Symptom | Look here |
|---|---|
| Order failed with **502 CHAIN** | A **pre-flight** read failed (e.g. `collect()`'s `getBalance`) or a resolved outcome surfaced its original cause. Nothing at stake / chain unreachable — retriable. |
| Order failed with **409 CONFLICT** | A **lookup** failed or the outcome is unknown: the order is untouched and resumable — resume the saga, never force a terminal state. |
| Refund / SUSPENSE happened? | `flow/sagas/*.saga.compensation.ts` — SUSPENSE is reached only after a *resolved* outcome (`pre-submit` or `confirmed-failed`); `unknown` returns 409 first. |
| Leg submitted then errored | `flow/sagas/leg-outcome.ts` classifies it (`found / pre-submit / confirmed-failed / unknown`); see the pre-flight-vs-lookup boundary note in its doc comment. |
| Sweep fired (or didn't) | `flow/sweeps/sweep-rule.ts` (pure `decideSweep`), `flow/use-cases/run-sweep.ts`. |
| Position value wrong | `books/positions/read-positions.ts` → `money/valueAtNav` (crown jewel). |
| KYC / eligibility / passport | `identity/*`, port `ports/kyc.port.ts`. |
| Ledger imbalance | `migrations/0001_ledger.sql` triggers; postings live in the persistence adapter. |
| Event missing | `flow/events/order.events.ts`, `flow/events/sweep.events.ts`. |
| Adapter won't satisfy a need | `ports/*` — extend additively only; never fork a parallel port. |

## Invariants

1. **Money is bigint minor units** (Stellar 1e7) — never `Number`/float in
   money paths (`money/` is a crown jewel).
2. **Append-only double-entry ledger**; debits == credits per asset, enforced
   by DB triggers (`migrations/0001_ledger.sql`, crown jewel).
3. **Never compensate on an unknown outcome.** A failed chain *lookup* returns
   `CONFLICT` 409 with the order left exactly as it was — resumable, never
   terminal, never a raw `CHAIN` 502. Status transitions are compare-and-set;
   the order is reserved before any money moves; idempotency compares request
   inputs, never derived values.
4. **Pre-flight vs lookup boundary** (documented in `flow/sagas/leg-outcome.ts`):
   pre-flight reads happen *before* submission — they fail fast as `CHAIN`
   502 with nothing at stake; memo/status *lookups* happen during or after a
   submission attempt — they fail as `CONFLICT` 409, outcome unknown.
5. **SUSPENSE only after a resolved outcome** (`pre-submit` or
   `confirmed-failed`); an unknown outcome can never suspend an order.
6. **Hexagonal:** `packages/core` has zero I/O and imports no framework;
   adapters implement ports; `apps/api/src/container/` is the only
   composition root; `apps/web` talks HTTP only. One responsibility per file,
   hard cap 250 lines, one use-case per file.
7. **Crown jewels are reviewer-owned** — `money/money.ts`, `0001_ledger.sql`,
   `shared/result.ts`, `shared/errors.ts`, `ports/chain.port.ts`.
8. **TESTNET ONLY** until the ledger/saga audit is complete.
9. **One ledger, two surfaces.** Flow and Books share the same domain and the
   same append-only ledger — never fork codebases, branches, or duplicate
   cores; never label a simulation as real.
