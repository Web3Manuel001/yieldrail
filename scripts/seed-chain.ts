import { type Stroops } from '@yieldrail/core';
import {
  TESTNET_FRIENDBOT_URL,
  HorizonServerGateway,
  authorizeTrustline,
  changeTrust,
  ensureFunded,
  getBalance,
  keypairFromSecret,
  submitPayment,
  type FundingStatus,
  type HorizonGateway,
  type TestnetClient,
} from '@yieldrail/stellar';

export type SeedRole = 'issuer' | 'distributor' | 'investor';

export interface SeedAsset {
  readonly code: string;
  readonly issuer: string;
}

export interface EnsuredAccount {
  readonly role: SeedRole;
  readonly publicKey: string;
  readonly funding: FundingStatus;
}

export interface SeedTrustline {
  /** Transaction hash when this run created the line; null when it existed. */
  readonly hash: string | null;
  /** False when unknown (fresh line) — the caller decides whether to authorize. */
  readonly authorized: boolean;
}

/**
 * Chain steps the seed performs directly against testnet. Every method is
 * safe to re-run: funding skips existing accounts, trustlines skip existing
 * lines, and payments carry an idempotency memo.
 */
export interface SeedChain {
  ensureAccounts(): Promise<readonly EnsuredAccount[]>;
  ensureTrustline(role: SeedRole, asset: SeedAsset): Promise<SeedTrustline>;
  /** Sign allowTrust as the USTBL issuer (only it has AUTH_REQUIRED set). */
  authorizeLine(holder: SeedRole, asset: SeedAsset): Promise<string>;
  balance(role: SeedRole, asset: SeedAsset): Promise<Stroops>;
  sendAsset(
    from: SeedRole,
    to: SeedRole,
    asset: SeedAsset,
    amount: Stroops,
    memo: string,
  ): Promise<string>;
}

const ROLE_PREFIX: Record<SeedRole, string> = {
  issuer: 'ISSUER',
  distributor: 'DISTRIBUTOR',
  investor: 'INVESTOR',
};

export interface CreateSeedChainOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly client: TestnetClient;
}

/**
 * Real testnet implementation backed by the shared Horizon gateway. Keys are
 * resolved per call so a missing `fund:accounts` run fails with an
 * operator-readable message instead of a stack trace from deep in the SDK.
 */
export function createSeedChain(options: CreateSeedChainOptions): SeedChain {
  const { env, client } = options;
  const gateway: HorizonGateway = new HorizonServerGateway(client.server);
  const passphrase = client.networkPassphrase;

  const publicOf = (role: SeedRole): string => {
    const key = `${ROLE_PREFIX[role]}_PUBLIC_KEY`;
    const value = env[key];
    if (value === undefined || value === '') {
      throw new Error(`Missing ${key} — run "pnpm fund:accounts" first.`);
    }
    return value;
  };

  const signerOf = (role: SeedRole) => {
    const prefix = ROLE_PREFIX[role];
    const secret = env[`${prefix}_SECRET`];
    if (secret === undefined || secret === '') {
      throw new Error(`Missing ${prefix}_SECRET — run "pnpm fund:accounts" first.`);
    }
    const restored = keypairFromSecret(secret);
    if (!restored.ok) throw restored.error;
    if (restored.value.publicKey() !== publicOf(role)) {
      throw new Error(`${prefix}_SECRET does not match ${prefix}_PUBLIC_KEY`);
    }
    return restored.value;
  };

  return {
    async ensureAccounts() {
      const roles: SeedRole[] = ['issuer', 'investor'];
      const distributor = env.DISTRIBUTOR_PUBLIC_KEY;
      if (distributor !== undefined && distributor !== '') roles.push('distributor');

      const ensured: EnsuredAccount[] = [];
      for (const role of roles) {
        const publicKey = publicOf(role);
        const funded = await ensureFunded(
          client,
          publicKey,
          env.FRIENDBOT_URL ?? TESTNET_FRIENDBOT_URL,
        );
        if (!funded.ok) throw funded.error;
        ensured.push({ role, publicKey, funding: funded.value });
      }
      return ensured;
    },

    async ensureTrustline(role, asset) {
      const holder = publicOf(role);
      const snapshot = await gateway.loadAccount(holder);
      const line = (snapshot.balances ?? []).find(
        (candidate) =>
          candidate.asset_code === asset.code &&
          candidate.asset_issuer === asset.issuer,
      );
      if (line !== undefined) {
        return { hash: null, authorized: line.is_authorized ?? false };
      }

      const created = await changeTrust(gateway, passphrase, {
        holder,
        signer: signerOf(role),
        assetCode: asset.code,
        issuer: asset.issuer,
      });
      if (!created.ok) throw created.error;
      return { hash: created.value.hash, authorized: false };
    },

    async authorizeLine(holder, asset) {
      const result = await authorizeTrustline(gateway, passphrase, {
        issuer: asset.issuer,
        signer: signerOf('issuer'),
        investor: publicOf(holder),
        assetCode: asset.code,
      });
      if (!result.ok) throw result.error;
      return result.value.hash;
    },

    async balance(role, asset) {
      const result = await getBalance(gateway, {
        account: publicOf(role),
        assetCode: asset.code,
        assetIssuer: asset.issuer,
      });
      if (!result.ok) throw result.error;
      return result.value;
    },

    async sendAsset(from, to, asset, amount, memo) {
      const result = await submitPayment(gateway, passphrase, {
        source: publicOf(from),
        signer: signerOf(from),
        destination: publicOf(to),
        assetCode: asset.code,
        assetIssuer: asset.issuer,
        amount,
        memo,
      });
      if (!result.ok) throw result.error;
      return result.value.hash;
    },
  };
}
