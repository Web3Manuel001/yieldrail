import {
  AppError,
  type ClockPort,
  type EventBusPort,
  type Result,
  err,
  ok,
} from '@yieldrail/core';
import {
  openMigratedDatabase,
  resolveDatabasePath,
  type Db,
} from '@yieldrail/persistence';
import {
  HorizonServerGateway,
  StellarChainAdapter,
  TESTNET_HORIZON_URL,
  createTestnetClient,
  keypairFromSecret,
  type HorizonGateway,
} from '@yieldrail/stellar';

import { InMemoryEventBus } from '../in-memory-event-bus';
import { systemClock } from '../system-clock';
import type { ContainerOptions } from './index';

/** Open (and migrate) the database at the resolved absolute path. */
export function openDatabase(
  options: ContainerOptions,
  env: Record<string, string | undefined>,
): Result<Db, AppError> {
  return openMigratedDatabase({
    // Same absolute path for every opener, whatever the cwd: the API runs
    // from apps/api/, scripts from scripts/ (seed included).
    filename: options.databasePath ?? resolveDatabasePath(env),
  });
}

export interface ChainBundle {
  readonly issuer: string;
  readonly chain: StellarChainAdapter;
}

/**
 * Validate the issuer/investor key material, reach Horizon, and build the
 * Stellar chain adapter. Every failure is returned for the composition
 * root to surface; the database is closed there.
 */
export function buildChain(
  options: ContainerOptions,
  env: Record<string, string | undefined>,
): Result<ChainBundle, AppError> {
  const issuer = env.ISSUER_PUBLIC_KEY;
  const issuerSecret = env.ISSUER_SECRET;
  if (issuer === undefined || issuer === '' || issuerSecret === undefined || issuerSecret === '') {
    return err(
      new AppError(
        'VALIDATION',
        'ISSUER_PUBLIC_KEY and ISSUER_SECRET are required',
      ),
    );
  }

  const signer = keypairFromSecret(issuerSecret);
  if (!signer.ok) return err(signer.error);
  if (signer.value.publicKey() !== issuer) {
    return err(
      new AppError('VALIDATION', 'ISSUER_SECRET does not match ISSUER_PUBLIC_KEY'),
    );
  }

  const investorPublic = env.INVESTOR_PUBLIC_KEY;
  const investorSecret = env.INVESTOR_SECRET;
  let investorSigner: ReturnType<typeof keypairFromSecret> | undefined;
  if (
    (investorPublic === undefined || investorPublic === '') !==
    (investorSecret === undefined || investorSecret === '')
  ) {
    return err(
      new AppError(
        'VALIDATION',
        'INVESTOR_PUBLIC_KEY and INVESTOR_SECRET must be provided together',
      ),
    );
  }
  if (investorSecret !== undefined && investorSecret !== '') {
    investorSigner = keypairFromSecret(investorSecret);
    if (!investorSigner.ok) return err(investorSigner.error);
    if (investorSigner.value.publicKey() !== investorPublic) {
      return err(
        new AppError('VALIDATION', 'INVESTOR_SECRET does not match INVESTOR_PUBLIC_KEY'),
      );
    }
  }

  const client = createTestnetClient(env.HORIZON_URL ?? TESTNET_HORIZON_URL);
  if (!client.ok) return err(client.error);

  const usdcIssuer =
    env.USDC_ISSUER === undefined || env.USDC_ISSUER === ''
      ? issuer
      : env.USDC_ISSUER;

  const signers =
    investorSigner !== undefined && investorSigner.ok
      ? { [investorSigner.value.publicKey()]: investorSigner.value }
      : undefined;

  const chain = new StellarChainAdapter({
    gateway: options.gateway ?? new HorizonServerGateway(client.value.server),
    networkPassphrase: client.value.networkPassphrase,
    issuer,
    signer: signer.value,
    assetIssuers: { USDC: usdcIssuer },
    ...(signers === undefined ? {} : { signers }),
  });

  return ok({ issuer, chain });
}

export function buildClock(options: ContainerOptions): ClockPort {
  return options.clock ?? systemClock;
}

export function buildEventBus(options: ContainerOptions): EventBusPort {
  return options.eventBus ?? new InMemoryEventBus();
}
