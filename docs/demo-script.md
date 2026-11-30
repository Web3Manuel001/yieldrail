# Demo Script (2 minutes)

## Setup (run before the demo)

```bash
# prerequisites (once)
cp .env.example .env
pnpm install

# 1. fresh DB (pre-0005 global accounts read as 0 otherwise)
rm -f apps/api/yieldrail.sqlite*

# 2. ensure testnet accounts + secrets exist
pnpm fund:accounts

# 3. issue USTBL + investor trustline
pnpm issue:assets

# 4. terminal A — API on :3000
pnpm dev:api

# 5. terminal B — web (Vite, proxies /v1 and /health to :3000)
pnpm dev:web
```

## The pitch

1. "This is YieldRail — one API for regulated USD yield on Stellar."
2. Onboard investor → mock KYC approves → show issuer authorizing the trustline (AUTH_REQUIRED).
3. "Idle USDC earns 0%. We auto-sweep it into a tokenized T-bill fund."
4. Toggle sweep → USDC subscribes into USTBL → position appears.
5. "NAV accrues — here's the yield." Show position value grow.
6. Redeem → USDC returns.
7. "And the reconciliation panel proves on-chain state matches our double-entry ledger — zero breaks."
8. "Soroban stores the sweep rules on-chain. Next: real issuers (Spiko/BENJI) + SCF Integration track."
