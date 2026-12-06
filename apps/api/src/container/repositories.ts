import type {
  InvestorLookupPort,
  InvestorRepositoryPort,
  LedgerPort,
  OrderRepositoryPort,
  SweepRuleRepositoryPort,
} from '@yieldrail/core';
import {
  SqliteInvestorRepository,
  SqliteLedgerAdapter,
  SqliteOrderRepository,
  SqliteSweepRuleRepository,
  type Db,
} from '@yieldrail/persistence';

import type { ContainerOptions } from './index';

export interface Repositories {
  readonly investors: InvestorRepositoryPort & InvestorLookupPort;
  readonly orders: OrderRepositoryPort;
  readonly sweepRules: SweepRuleRepositoryPort;
  readonly ledger: LedgerPort;
}

/** SQLite-backed repositories, each overridable through the options. */
export function buildRepositories(
  db: Db,
  options: ContainerOptions,
): Repositories {
  return {
    investors: options.investorRepository ?? new SqliteInvestorRepository(db),
    orders: options.orderRepository ?? new SqliteOrderRepository(db),
    sweepRules: options.sweepRuleRepository ?? new SqliteSweepRuleRepository(db),
    ledger: options.ledgerPort ?? new SqliteLedgerAdapter(db),
  };
}
