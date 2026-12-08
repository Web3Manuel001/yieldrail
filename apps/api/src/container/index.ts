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
  type ProviderRegistry,
  type Result,
  type SweepRuleRepositoryPort,
} from '@yieldrail/core';
import type { HorizonGateway } from '@yieldrail/stellar';

import { DEMO_PRODUCT_IDS } from '../fixture-policy.adapter';
import { createSweepTickStore, type SweepTickStore } from '../sweep-tick-store';
import { buildChain, buildClock, buildEventBus, openDatabase } from './adapters';
import { buildProviders } from './providers';
import { buildRepositories } from './repositories';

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
  /** Yield providers enabled by config (ENABLED_PROVIDERS). */
  readonly providerRegistry: ProviderRegistry;
  readonly eventBus: EventBusPort;
  readonly clock: ClockPort;
  /** Latest sweep tick snapshot (in-memory, non-durable). */
  readonly sweepTicks: SweepTickStore;
  close(): void;
}

/**
 * The only composition root: wires persistence, Stellar, mock KYC, clock,
 * fixture policy, and event bus into the onboarding use-case. Adapters
 * (chain, persistence, clock, events), providers (NAV, policy, KYC), and
 * repositories are built by their own modules; this function only
 * composes them — construction order and failure handling are unchanged.
 */
export function createContainer(
  options: ContainerOptions = {},
): Result<ApiContainer, AppError> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...options.env,
  };

  const database = openDatabase(options, env);
  if (!database.ok) return database;
  const db = database.value;

  const fail = (error: AppError): Result<ApiContainer, AppError> => {
    db.close();
    return err(error);
  };

  const chainBundle = buildChain(options, env);
  if (!chainBundle.ok) return fail(chainBundle.error);
  const { issuer, chain } = chainBundle.value;

  const eventBus = buildEventBus(options);
  const clock = buildClock(options);
  const { investors, orders, sweepRules, ledger } = buildRepositories(
    db,
    options,
  );

  const providers = buildProviders(options, env, clock);
  if (!providers.ok) return fail(providers.error);
  const { nav, policy, kyc, providerRegistry } = providers.value;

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
      kyc,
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
    providerRegistry,
    eventBus,
    clock,
    sweepTicks: createSweepTickStore(),
    close: () => db.close(),
  });
}
