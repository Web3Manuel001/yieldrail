import { parseUnits, type Stroops } from '@yieldrail/core';

import { requireEnv } from './env-file';
import type { SeedAsset, SeedRole } from './seed-chain';

export const SEED_JURISDICTION = 'NG';
export const SEED_PRODUCT_ID = 'USTBL';
export const KEEP_IDLE_USDC = '100';
export const FAUCET_URL = 'https://faucet.circle.com';

const DEFAULT_SUBSCRIBE_USDC = '500';
const MOCK_USDC_TARGET = '1000';

export interface SeedConfig {
  readonly issuer: string;
  readonly investor: string;
  readonly usdc: SeedAsset;
  readonly ustbl: SeedAsset;
  /** Account that issues USDC: 'issuer'/'distributor' = ours, null = external. */
  readonly controlledBy: SeedRole | null;
  readonly usdcMode: 'mock' | 'external';
  readonly keepIdleMinor: Stroops;
  readonly mockTargetMinor: Stroops;
  readonly subscribeUsdc: string;
  readonly subscribeMinor: Stroops;
}

/**
 * Resolve every seed setting from the env map. `USDC_ISSUER` is read from
 * env with no hardcoded default: empty/ours → mock mode we can mint;
 * any other value (Circle) → external mode where their flags and faucet apply.
 */
export function resolveSeedConfig(
  env: Readonly<Record<string, string | undefined>>,
): SeedConfig {
  const issuer = requireEnv(env, 'ISSUER_PUBLIC_KEY');
  const investor = requireEnv(env, 'INVESTOR_PUBLIC_KEY');
  const usdc: SeedAsset = {
    code: env.USDC_ASSET_CODE ?? 'USDC',
    issuer:
      env.USDC_ISSUER !== undefined && env.USDC_ISSUER !== ''
        ? env.USDC_ISSUER
        : issuer,
  };
  const ustbl: SeedAsset = { code: env.USTBL_ASSET_CODE ?? 'USTBL', issuer };

  const controlledBy: SeedRole | null =
    usdc.issuer === issuer
      ? 'issuer'
      : usdc.issuer === env.DISTRIBUTOR_PUBLIC_KEY
        ? 'distributor'
        : null;

  const subscribeUsdc = env.SEED_SUBSCRIBE_USDC ?? DEFAULT_SUBSCRIBE_USDC;
  return {
    issuer,
    investor,
    usdc,
    ustbl,
    controlledBy,
    usdcMode: controlledBy === null ? 'external' : 'mock',
    keepIdleMinor: parseUnits(KEEP_IDLE_USDC),
    mockTargetMinor: parseUnits(MOCK_USDC_TARGET),
    subscribeUsdc,
    subscribeMinor: parseUnits(subscribeUsdc),
  };
}
