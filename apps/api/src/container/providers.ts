import {
  type AppError,
  type ClockPort,
  type KycPort,
  type NavPort,
  type PolicyPort,
  type Result,
  err,
  ok,
} from '@yieldrail/core';
import { createMockKycAdapter } from '@yieldrail/kyc-mock';

import { createFixturePolicyPort } from '../fixture-policy.adapter';
import { resolveNavPort } from '../nav-config';
import type { ContainerOptions } from './index';

export interface Providers {
  readonly nav: NavPort;
  readonly policy: PolicyPort;
  readonly kyc: KycPort;
}

/**
 * The pluggable external providers: NAV feed, eligibility policy, and KYC.
 * The ProviderPort registry (task 3) lands here.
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
  return ok({ nav, policy, kyc });
}
