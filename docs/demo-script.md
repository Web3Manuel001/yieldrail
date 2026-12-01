# Demo Script (2 minutes)

## Setup (once, before the demo)

```bash
# prerequisites (once)
cp .env.example .env
pnpm install
```

Two `.env` values make the demo visible (both already in `.env.example`):

```dotenv
# 1 real second ≈ 1 simulated day, so NAV visibly climbs during the pitch
NAV_TIME_SCALE=86400
# sweep tick every 10 s, so the toggle shows up fast (default: every 15 min)
SWEEP_CRON=*/10 * * * * *
```

## Run order (fresh demo — repeatable, also after a testnet reset)

```bash
# 1. fresh DB (pre-0005 global accounts read as 0 otherwise)
rm -f yieldrail.sqlite*

# 2. ensure testnet accounts + secrets exist (idempotent)
pnpm fund:accounts

# 3. issue USTBL flags + investor trustline (idempotent)
pnpm issue:assets

# 4. terminal A — API on :3000 (loads the repo-root .env)
pnpm dev:api

# 5. terminal B — seed the demo loop through the running API
pnpm seed:demo

# 6. terminal B — web dashboard (Vite, proxies /v1 and /health to :3000)
pnpm dev:web
```

`pnpm seed:demo` prints a step-by-step log with every tx hash and the
resulting position. It: ensures the testnet accounts are funded → creates the
investor's USDC trustline (and authorizes it only when *our* issuer gates it)
→ mints 1000 mock USDC, or checks the Circle faucet balance when `USDC_ISSUER`
is an external issuer → ensures the USTBL trustline → onboards the demo
investor (mock KYC, NG) → registers the sweep rule (**keep-idle 100 USDC,
disabled**) → subscribes 500 USDC with a fixed idempotency key → prints the
position.

Re-running is safe: accounts, trustlines, the investor, the rule and the
order are all reused — nothing is funded or subscribed twice. The mock USDC
balance is topped back up to 1000 only when the demo has spent some (e.g.
the subscribe collected 500), never beyond the target.

Notes:

- The API must be running first (step 4): the seed is an HTTP client of the
  API and fails fast with a `pnpm dev:api` hint if it cannot reach it.
- **Circle-faucet mode** (`USDC_ISSUER` set to an external issuer,
  `docs/stellar-setup.md` §3): the seed never mints and never sends
  `allowTrust` — Circle's flags apply. It creates the USDC trustlines for
  the investor **and** the issuer (the fund's USDC custody), then checks
  balances: the investor needs ≥ 600 USDC (500 subscribe + 100 keep-idle)
  and the issuer needs faucet USDC too, or the seed stops with faucet
  instructions naming the short account; with zero USDC on either it fails
  immediately.

## The pitch

1. "This is YieldRail — one API for regulated USD yield on Stellar."
2. Onboard investor → mock KYC approves → show issuer authorizing the trustline (AUTH_REQUIRED).
3. "Idle USDC earns 0%. We auto-sweep it into a tokenized T-bill fund."
4. Enable the sweep rule (toggle) → within ~10 s idle USDC above 100 subscribes into USTBL → position appears.
5. "NAV accrues — here's the yield." With `NAV_TIME_SCALE=86400` the position
   value climbs on every refresh (1 real second ≈ 1 simulated day).
6. **Disable the sweep rule first**, then Redeem → USDC returns. (If the rule
   stays enabled, the next tick immediately re-sweeps the returned USDC — the
   post-redeem cooldown backlog — and the money vanishes back into the fund.)
7. "And the reconciliation panel proves on-chain state matches our double-entry ledger — zero breaks."
8. "Soroban stores the sweep rules on-chain. Next: real issuers (Spiko/BENJI) + SCF Integration track."
