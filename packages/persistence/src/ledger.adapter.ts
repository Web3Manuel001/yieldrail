import {
  AppError,
  err,
  ok,
  stroops,
  type LedgerPort,
  type PostRedeemLedgerInput,
  type PostSubscribeLedgerInput,
  type Result,
  type Stroops,
} from '@yieldrail/core';

import {
  mapSqliteError,
  postEntry,
  type AccountSeed,
  type Db,
  type JournalLineInput,
} from './db';

const USDC = 'USDC';
const USTBL = 'USTBL';

const ISSUER_ACCOUNTS: readonly AccountSeed[] = [
  {
    id: 'issuer_clearing.USDC',
    type: 'LIABILITY',
    owner: 'issuer',
    asset: USDC,
  },
  {
    id: 'issuer_clearing.USTBL',
    type: 'LIABILITY',
    owner: 'issuer',
    asset: USTBL,
  },
];

/**
 * Net contributions into the fund: DEBITed on subscribe, CREDITed on
 * redeem, so the balance is what the investor put in — a memo, NOT
 * spendable wallet cash (wallet balances live on chain). The account is
 * named for what it tracks so nothing can mistake it for cash.
 */
function contributionsAccount(investorId: string): string {
  return `investor_contributions.${investorId}.${USDC}`;
}

function positionAccount(investorId: string, asset: string): string {
  return `investor_position.${investorId}.${asset}`;
}

function investorAccounts(investorId: string): readonly AccountSeed[] {
  return [
    {
      id: contributionsAccount(investorId),
      type: 'ASSET',
      owner: 'investor',
      asset: USDC,
    },
    {
      id: positionAccount(investorId, USTBL),
      type: 'ASSET',
      owner: 'investor',
      asset: USTBL,
    },
    ...ISSUER_ACCOUNTS,
  ];
}

function subscribeLines(
  investorId: string,
  usdcAmountMinor: Stroops,
  sharesMinor: Stroops,
): readonly JournalLineInput[] {
  return [
    {
      accountId: contributionsAccount(investorId),
      asset: USDC,
      direction: 'DEBIT',
      amountMinor: usdcAmountMinor,
    },
    {
      accountId: 'issuer_clearing.USDC',
      asset: USDC,
      direction: 'CREDIT',
      amountMinor: usdcAmountMinor,
    },
    {
      accountId: positionAccount(investorId, USTBL),
      asset: USTBL,
      direction: 'DEBIT',
      amountMinor: sharesMinor,
    },
    {
      accountId: 'issuer_clearing.USTBL',
      asset: USTBL,
      direction: 'CREDIT',
      amountMinor: sharesMinor,
    },
  ];
}

function redeemLines(
  investorId: string,
  usdcAmountMinor: Stroops,
  sharesMinor: Stroops,
): readonly JournalLineInput[] {
  return [
    {
      accountId: 'issuer_clearing.USTBL',
      asset: USTBL,
      direction: 'DEBIT',
      amountMinor: sharesMinor,
    },
    {
      accountId: positionAccount(investorId, USTBL),
      asset: USTBL,
      direction: 'CREDIT',
      amountMinor: sharesMinor,
    },
    {
      accountId: 'issuer_clearing.USDC',
      asset: USDC,
      direction: 'DEBIT',
      amountMinor: usdcAmountMinor,
    },
    {
      accountId: contributionsAccount(investorId),
      asset: USDC,
      direction: 'CREDIT',
      amountMinor: usdcAmountMinor,
    },
  ];
}

/** SQLite ledger adapter for order settlement. Idempotent per order. */
export class SqliteLedgerAdapter implements LedgerPort {
  constructor(private readonly db: Db) {}

  async postSubscribe(
    input: PostSubscribeLedgerInput,
  ): Promise<Result<void, AppError>> {
    return this.post({
      entryId: `subscribe:${input.orderId}`,
      eventId: `order.settled:${input.orderId}`,
      effectiveDate: input.effectiveDate,
      ref: input.orderId,
      lines: subscribeLines(
        input.investorId,
        input.usdcAmountMinor,
        input.sharesMinor,
      ),
      accounts: investorAccounts(input.investorId),
    });
  }

  async postRedeem(input: PostRedeemLedgerInput): Promise<Result<void, AppError>> {
    return this.post({
      entryId: `redeem:${input.orderId}`,
      eventId: `order.redeemed:${input.orderId}`,
      effectiveDate: input.effectiveDate,
      ref: input.orderId,
      lines: redeemLines(
        input.investorId,
        input.usdcAmountMinor,
        input.sharesMinor,
      ),
      accounts: investorAccounts(input.investorId),
    });
  }

  async getPosition(
    investorId: string,
    asset: string,
  ): Promise<Result<Stroops, AppError>> {
    const id = investorId.trim();
    if (id === '') {
      return err(new AppError('VALIDATION', 'Investor id is required'));
    }

    try {
      const row = this.db
        .prepare(
          `SELECT COALESCE(SUM(
                    CASE WHEN l.direction = 'DEBIT'
                         THEN l.amount_minor
                         ELSE -l.amount_minor END
                  ), 0) AS balance
             FROM journal_lines l
             JOIN journal_entries e ON e.id = l.entry_id
            WHERE e.posted = 1
              AND l.account_id = ?
              AND l.asset = ?`,
        )
        .get(positionAccount(id, asset), asset) as
        | { balance: bigint }
        | undefined;

      return ok(stroops(row?.balance ?? 0n));
    } catch (error) {
      return err(mapSqliteError(error));
    }
  }

  private post(input: {
    entryId: string;
    eventId: string;
    effectiveDate: string;
    ref: string;
    lines: readonly JournalLineInput[];
    accounts: readonly AccountSeed[];
  }): Result<void, AppError> {
    try {
      const result = postEntry(this.db, input);
      if (result.ok) return ok(undefined);

      if (result.error.code === 'CONFLICT') {
        const existing = this.db
          .prepare('SELECT posted FROM journal_entries WHERE id = ?')
          .get(input.entryId) as { posted: bigint } | undefined;
        if (existing?.posted === 1n) return ok(undefined);
      }

      return result;
    } catch (error) {
      return err(mapSqliteError(error));
    }
  }
}
