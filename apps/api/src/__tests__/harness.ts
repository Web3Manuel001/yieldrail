import {
  formatUnits,
  stroops,
  type Eligibility,
} from '@yieldrail/core';
import {
  generateKeypair,
  memoValueForHorizon,
  type AccountBalance,
  type GeneratedKeypair,
  type HorizonGateway,
  type HorizonTransactionRecord,
  type HorizonOperationRecord,
} from '@yieldrail/stellar';
import type { FastifyInstance } from 'fastify';

import { buildApp } from '../app';
import {
  createContainer,
  type ApiContainer,
  type ContainerOptions,
} from '../container';
import { InMemoryEventBus } from '../in-memory-event-bus';
import {
  memoFields,
  notFound,
  operationFromTransaction,
  type SubmittedTx,
} from './harness.chain';

export const NOW = new Date('2026-11-22T09:00:00.000Z');

export type { SubmittedTx };

export interface SeedTransactionInput {
  readonly hash: string;
  readonly source: string;
  readonly memo?: string;
  readonly successful?: boolean;
  /** Seed a record with no outcome, which the status lookup reports as pending. */
  readonly pending?: boolean;
  /** Optional operation fields for destination/asset/amount verification. */
  readonly operation?: HorizonOperationRecord;
}

export interface HarnessOptions extends Partial<ContainerOptions> {
  /** Fail a submitted transaction at this 1-based index (Horizon rejection). */
  readonly failSubmit?: (transaction: SubmittedTx, index: number) => boolean;
  /** Make a balance read throw for this account (chain outage simulation). */
  readonly failLoadAccount?: (publicKey: string) => boolean;
  /**
   * Accept a transaction on chain but throw before returning its hash,
   * simulating a transport timeout after acceptance. The record is stored
   * without a result: the node holds the transaction but it is not applied
   * yet, so no outcome is observable to the caller.
   */
  readonly timeoutAfterAccept?: (transaction: SubmittedTx, index: number) => boolean;
}

export interface Harness {
  app: FastifyInstance;
  container: ApiContainer;
  eventBus: InMemoryEventBus;
  submitted: SubmittedTx[];
  gateway: HorizonGateway;
  issuer: GeneratedKeypair;
  investor: GeneratedKeypair;
  setBalance(account: string, asset: string, amount: bigint): void;
  /** Record a chain transaction without submitting it (crash simulation). */
  seedTransaction(input: SeedTransactionInput): void;
}

export interface OnboardBody {
  investorId: string;
  wallet: string;
  jurisdiction: string;
  productId: string;
}

export interface OnboardResponse {
  eligibility: Eligibility;
  authorizationTxHash: string;
}

interface ChainRecord extends HorizonTransactionRecord {
  readonly source_account: string;
}

export function keypair(): GeneratedKeypair {
  const generated = generateKeypair();
  if (!generated.ok) throw generated.error;
  return generated.value;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const { failSubmit, failLoadAccount, timeoutAfterAccept, ...containerOptions } = options;
  const issuer = keypair();
  const investor = keypair();
  const eventBus = new InMemoryEventBus();
  const submitted: SubmittedTx[] = [];
  const balances = new Map<string, Map<string, bigint>>();
  const chainRecords: ChainRecord[] = [];

  const gateway: HorizonGateway = {
    loadAccount: async (publicKey) => {
      if (failLoadAccount?.(publicKey) === true) {
        throw new Error(`horizon account unavailable: ${publicKey}`);
      }

      const held = balances.get(publicKey);
      const lines: AccountBalance[] =
        held === undefined
          ? []
          : [...held.entries()].map(([assetCode, amount]) => ({
              asset_type: 'credit_alphanum4',
              asset_code: assetCode,
              asset_issuer: issuer.publicKey,
              balance: formatUnits(stroops(amount)),
            }));

      return { sequenceNumber: () => '123456789', balances: lines };
    },
    submitTransaction: async (transaction) => {
      submitted.push(transaction);
      const index = submitted.length;
      if (failSubmit?.(transaction, index) === true) {
        throw new Error('horizon rejected the transaction');
      }

      const hash = `tx-${index}`;
      const timedOut = timeoutAfterAccept?.(transaction, index) === true;
      chainRecords.push({
        hash,
        ...(timedOut ? {} : { successful: true }),
        source_account: transaction.source,
        operations: operationFromTransaction(transaction),
        ...memoFields(transaction),
      });
      if (timedOut) {
        throw new Error('transport timeout after acceptance');
      }
      return { hash };
    },
    getTransaction: async (hash) => {
      const record = chainRecords.find((candidate) => candidate.hash === hash);
      if (record === undefined) throw notFound(hash);
      return record;
    },
    getAccountTransactions: async (account, query) => {
      const matching = chainRecords.filter(
        (record) => record.source_account === account,
      );
      const ordered =
        query?.order === 'asc' ? matching : [...matching].reverse();
      const limit = query?.limit;
      return limit === undefined ? ordered : ordered.slice(0, limit);
    },
    getTransactionOperations: async (hash) => {
      const record = chainRecords.find((candidate) => candidate.hash === hash);
      if (record === undefined) throw notFound(hash);
      return record.operations ?? [];
    },
  };

  const created = createContainer({
    databasePath: ':memory:',
    ...containerOptions,
    gateway,
    eventBus,
    clock: { now: () => NOW },
    env: {
      ISSUER_PUBLIC_KEY: issuer.publicKey,
      ISSUER_SECRET: issuer.secret,
      INVESTOR_PUBLIC_KEY: investor.publicKey,
      INVESTOR_SECRET: investor.secret,
      USDC_ISSUER: issuer.publicKey,
      HORIZON_URL: 'https://horizon-testnet.stellar.org',
      USTBL_ASSET_CODE: 'USTBL',
      ...containerOptions.env,
    },
  });
  if (!created.ok) throw created.error;

  return {
    app: buildApp(created.value, { logger: false }),
    container: created.value,
    eventBus,
    submitted,
    gateway,
    issuer,
    investor,
    setBalance(account, asset, amount) {
      const held = balances.get(account) ?? new Map<string, bigint>();
      held.set(asset, amount);
      balances.set(account, held);
    },
    seedTransaction(input) {
      const fields =
        input.memo === undefined
          ? { memo_type: 'none' }
          : memoValueForHorizon(input.memo);
      const outcome =
        input.pending === true ? {} : { successful: input.successful ?? true };
      chainRecords.push({
        hash: input.hash,
        source_account: input.source,
        ...outcome,
        ...(input.operation === undefined
          ? {}
          : { operations: [input.operation] }),
        ...fields,
      });
    },
  };
}

export function postOnboard(harness: Harness, body: OnboardBody) {
  return harness.app.inject({
    method: 'POST',
    url: '/v1/investors',
    payload: body,
  });
}
