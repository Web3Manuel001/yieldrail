import {
  AppError,
  CreateSweepRule,
  OnboardInvestor,
  RedeemOrder,
  RunSweep,
  SubscribeOrder,
  err,
  ok,
  type ClockPort,
  type EventBusPort,
  type InvestorLookupPort,
  type InvestorRepositoryPort,
  type KycPort,
  type LedgerPort,
  type NavPort,
  type OrderRepositoryPort,
  type PolicyPort,
  type Result,
  type SweepRuleRepositoryPort,
} from '@yieldrail/core';
import { createMockKycAdapter } from '@yieldrail/kyc-mock';
import {
  SqliteInvestorRepository,
  SqliteLedgerAdapter,
  SqliteOrderRepository,
  SqliteSweepRuleRepository,
  openMigratedDatabase,
  resolveDatabasePath,
} from '@yieldrail/persistence';
import {
  HorizonServerGateway,
  StellarChainAdapter,
  TESTNET_HORIZON_URL,
  createTestnetClient,
  keypairFromSecret,
  type HorizonGateway,
} from '@yieldrail/stellar';

import {
  createFixturePolicyPort,
  DEMO_PRODUCT_IDS,
} from './fixture-policy.adapter';
import { resolveNavPort } from './nav-config';
import { createSweepTickStore, type SweepTickStore } from './sweep-tick-store';
import { systemClock } from './system-clock';
import { createConfiguredEventBus } from './webhook-event-bus';

export interface ContainerOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly databasePath?: string;
  readonly gateway?: HorizonGateway;
  readonly clock?: ClockPort;
  readonly policyPort?: PolicyPort;
  readonly kycPort?: KycPort;
  readonly eventBus?: EventBusPort;
  readonly investorRepository?: InvestorRepositoryPort & InvestorLookupPort;
  readonly orderRepository?: OrderRepositoryPort;
  readonly sweepRuleRepository?: SweepRuleRepositoryPort;
  readonly navPort?: NavPort;
  readonly products?: readonly string[];
  readonly ledgerPort?: LedgerPort;
}

export interface ApiContainer {
  readonly onboardInvestor: OnboardInvestor;
  readonly subscribeOrder: SubscribeOrder;
  readonly redeemOrder: RedeemOrder;
  readonly createSweepRule: CreateSweepRule;
  readonly runSweep: RunSweep;
  readonly investors: InvestorRepositoryPort & InvestorLookupPort;
  readonly orderRepository: OrderRepositoryPort;
  readonly sweepRules: SweepRuleRepositoryPort;
  readonly ledger: LedgerPort;
  readonly nav: NavPort;
  readonly products: readonly string[];
  readonly eventBus: EventBusPort;
  readonly clock: ClockPort;
  /** Latest sweep tick snapshot (in-memory, non-durable). */
  readonly sweepTicks: SweepTickStore;
  close(): void;
}

/**
 * The only composition root: wires persistence, Stellar, mock KYC, clock,
 * fixture policy, and event bus into the onboarding use-case.
 */
export function createContainer(
  options: ContainerOptions = {},
): Result<ApiContainer, AppError> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...options.env,
  };

  const database = openMigratedDatabase({
    // Same absolute path for every opener, whatever the cwd: the API runs
    // from apps/api/, scripts from scripts/ (seed included).
    filename: options.databasePath ?? resolveDatabasePath(env),
  });
  if (!database.ok) return database;
  const db = database.value;

  const fail = (error: AppError): Result<ApiContainer, AppError> => {
    db.close();
    return err(error);
  };

  const issuer = env.ISSUER_PUBLIC_KEY;
  const issuerSecret = env.ISSUER_SECRET;
  if (issuer === undefined || issuer === '' || issuerSecret === undefined || issuerSecret === '') {
    return fail(
      new AppError(
        'VALIDATION',
        'ISSUER_PUBLIC_KEY and ISSUER_SECRET are required',
      ),
    );
  }

  const signer = keypairFromSecret(issuerSecret);
  if (!signer.ok) return fail(signer.error);
  if (signer.value.publicKey() !== issuer) {
    return fail(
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
    return fail(
      new AppError(
        'VALIDATION',
        'INVESTOR_PUBLIC_KEY and INVESTOR_SECRET must be provided together',
      ),
    );
  }
  if (investorSecret !== undefined && investorSecret !== '') {
    investorSigner = keypairFromSecret(investorSecret);
    if (!investorSigner.ok) return fail(investorSigner.error);
    if (investorSigner.value.publicKey() !== investorPublic) {
      return fail(
        new AppError(
          'VALIDATION',
          'INVESTOR_SECRET does not match INVESTOR_PUBLIC_KEY',
        ),
      );
    }
  }

  const client = createTestnetClient(env.HORIZON_URL ?? TESTNET_HORIZON_URL);
  if (!client.ok) return fail(client.error);

  const usdcIssuer =
    env.USDC_ISSUER === undefined || env.USDC_ISSUER === ''
      ? issuer
      : env.USDC_ISSUER;

  const signers =
    investorSigner !== undefined && investorSigner.ok
      ? { [investorSigner.value.publicKey()]: investorSigner.value }
      : undefined;

  const investors =
    options.investorRepository ?? new SqliteInvestorRepository(db);
  const orders = options.orderRepository ?? new SqliteOrderRepository(db);
  const sweepRules =
    options.sweepRuleRepository ?? new SqliteSweepRuleRepository(db);
  const eventBus = options.eventBus ?? createConfiguredEventBus(env);
  const clock = options.clock ?? systemClock;
  const policy = options.policyPort ?? createFixturePolicyPort();
  let nav: NavPort | undefined = options.navPort;
  if (nav === undefined) {
    const resolved = resolveNavPort(env, clock);
    if (!resolved.ok) return fail(resolved.error);
    nav = resolved.value;
  }
  const ledger = options.ledgerPort ?? new SqliteLedgerAdapter(db);
  const chain = new StellarChainAdapter({
    gateway: options.gateway ?? new HorizonServerGateway(client.value.server),
    networkPassphrase: client.value.networkPassphrase,
    issuer,
    signer: signer.value,
    assetIssuers: { USDC: usdcIssuer },
    ...(signers === undefined ? {} : { signers }),
  });

  const subscribeOrder = new SubscribeOrder({
    orders,
    investors,
    investorLookup: investors,
    nav,
    chain,
    ledger,
    events: eventBus,
    clock,
    issuerAddress: issuer,
  });

  return ok({
    onboardInvestor: new OnboardInvestor({
      policy,
      kyc: options.kycPort ?? createMockKycAdapter(),
      chain,
      investors,
      events: eventBus,
      clock,
    }),
    subscribeOrder,
    redeemOrder: new RedeemOrder({
      orders,
      investors,
      investorLookup: investors,
      nav,
      chain,
      ledger,
      events: eventBus,
      clock,
      issuerAddress: issuer,
    }),
    createSweepRule: new CreateSweepRule({
      rules: sweepRules,
      investorLookup: investors,
      policy,
    }),
    runSweep: new RunSweep({
      rules: sweepRules,
      investorLookup: investors,
      orders,
      subscribe: subscribeOrder,
      chain,
      events: eventBus,
      clock,
    }),
    investors,
    orderRepository: orders,
    sweepRules,
    ledger,
    nav,
    products: options.products ?? DEMO_PRODUCT_IDS,
    eventBus,
    clock,
    sweepTicks: createSweepTickStore(),
    close: () => db.close(),
  });
}
