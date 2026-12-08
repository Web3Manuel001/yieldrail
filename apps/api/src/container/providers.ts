import {
  AppError,
  type ClockPort,
  type KycPort,
  type NavPort,
  type PolicyPort,
  type ProviderRegistry,
  type Result,
  createProviderRegistry,
  err,
  ok,
} from '@yieldrail/core';
import { createMockKycAdapter } from '@yieldrail/kyc-mock';
import { createDemoProvider } from '@yieldrail/provider-demo';
import {
  USD_STABLE_PAR_NUMERAIRE,
  createStellarAmmProvider,
  type NumeraireRule,
  type StellarAmmProviderOptions,
} from '@yieldrail/provider-stellar-amm';
import {
  HorizonServerGateway,
  TESTNET_HORIZON_URL,
  TESTNET_NETWORK_PASSPHRASE,
  createTestnetClient,
  keypairFromSecret,
  type HorizonGateway,
} from '@yieldrail/stellar';

import { createFixturePolicyPort } from '../fixture-policy.adapter';
import { resolveNavPort } from '../nav-config';
import type { ContainerOptions } from './index';

export interface Providers {
  readonly nav: NavPort;
  readonly policy: PolicyPort;
  readonly kyc: KycPort;
  /** Enabled yield providers, keyed by id (config: ENABLED_PROVIDERS). */
  readonly providerRegistry: ProviderRegistry;
}

/** Read one required provider config value. */
function requireEnv(
  env: Record<string, string | undefined>,
  name: string,
): Result<string, AppError> {
  const value = env[name];
  if (value === undefined || value.trim() === '') {
    return err(
      new AppError(
        'VALIDATION',
        `ENABLED_PROVIDERS includes stellar-amm but ${name} is not configured`,
      ),
    );
  }
  return ok(value.trim());
}

/** The gateway and passphrase the AMM provider submits through. */
function buildAmmGateway(
  options: ContainerOptions,
  env: Record<string, string | undefined>,
): Result<{ gateway: HorizonGateway; networkPassphrase: string }, AppError> {
  if (options.gateway !== undefined) {
    return ok({
      gateway: options.gateway,
      networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    });
  }
  const client = createTestnetClient(env.HORIZON_URL ?? TESTNET_HORIZON_URL);
  if (!client.ok) return err(client.error);
  return ok({
    gateway: new HorizonServerGateway(client.value.server),
    networkPassphrase: client.value.networkPassphrase,
  });
}

/** Build one enabled provider by id; unknown ids fail at boot. */
function buildProvider(
  id: string,
  options: ContainerOptions,
  env: Record<string, string | undefined>,
): Result<Parameters<ProviderRegistry['register']>[0], AppError> {
  if (id === 'demo') return ok(createDemoProvider());
  if (id !== 'stellar-amm') {
    return err(
      new AppError('VALIDATION', `Unknown provider in ENABLED_PROVIDERS: ${id}`),
    );
  }

  const poolId = requireEnv(env, 'AMM_POOL_ID');
  if (!poolId.ok) return poolId;
  const investorId = requireEnv(env, 'AMM_INVESTOR_ID');
  if (!investorId.ok) return investorId;
  const secret = requireEnv(env, 'AMM_SIGNER_SECRET');
  if (!secret.ok) return secret;

  const signer = keypairFromSecret(secret.value);
  if (!signer.ok) return err(signer.error);

  const gateway = buildAmmGateway(options, env);
  if (!gateway.ok) return gateway;

  const numeraire = parseNumeraire(env);
  if (!numeraire.ok) return numeraire;

  const ammOptions: StellarAmmProviderOptions = {
    gateway: gateway.value.gateway,
    networkPassphrase: gateway.value.networkPassphrase,
    signer: signer.value,
    poolId: poolId.value,
    investorId: investorId.value,
    numeraire: numeraire.value,
  };
  return ok(createStellarAmmProvider(ammOptions));
}

/**
 * The USD-stable allowlist (numeraire rule) from AMM_USD_STABLES — a
 * comma-separated list of asset codes assumed at par, e.g. "USDC,USTBL".
 * Unset falls back to the USD-stable par default; an entry that parses to
 * no codes fails the boot as VALIDATION.
 */
function parseNumeraire(
  env: Record<string, string | undefined>,
): Result<NumeraireRule, AppError> {
  const raw = env.AMM_USD_STABLES;
  if (raw === undefined || raw.trim() === '') {
    return ok(USD_STABLE_PAR_NUMERAIRE);
  }
  const codes = raw
    .split(',')
    .map((code) => code.trim())
    .filter((code) => code !== '');
  if (codes.length === 0) {
    return err(
      new AppError('VALIDATION', 'AMM_USD_STABLES must list an asset code'),
    );
  }
  return ok({ usdStableCodes: codes });
}

/** Enabled provider ids from config; defaults to the simulated demo fund. */
function enabledProviderIds(
  env: Record<string, string | undefined>,
): Result<string[], AppError> {
  const raw = env.ENABLED_PROVIDERS ?? 'demo';
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (ids.length === 0) {
    return err(
      new AppError('VALIDATION', 'ENABLED_PROVIDERS must list a provider id'),
    );
  }
  return ok(ids);
}

/**
 * The pluggable external providers: NAV feed, eligibility policy, KYC, and
 * the yield-provider registry. The registry is config-driven: ENABLED_PROVIDERS
 * (comma-separated ids, default `demo`) is parsed here, every enabled id is
 * built and registered once at composition time, and a misconfigured or
 * unknown id fails the boot as VALIDATION.
 */
export function buildProviders(
  options: ContainerOptions,
  env: Record<string, string | undefined>,
  clock: ClockPort,
): Result<Providers, AppError> {
  const policy = options.policyPort ?? createFixturePolicyPort();

  let nav: NavPort | undefined = options.navPort;
  if (nav === undefined) {
    const resolved = resolveNavPort(env, clock);
    if (!resolved.ok) return err(resolved.error);
    nav = resolved.value;
  }

  const kyc = options.kycPort ?? createMockKycAdapter();

  const ids = enabledProviderIds(env);
  if (!ids.ok) return ids;
  const registry = createProviderRegistry();
  for (const id of ids.value) {
    const provider = buildProvider(id, options, env);
    if (!provider.ok) return err(provider.error);
    const registered = registry.register(provider.value);
    if (!registered.ok) return registered;
  }

  return ok({ nav, policy, kyc, providerRegistry: registry });
}
