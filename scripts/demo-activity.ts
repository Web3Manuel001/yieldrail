/**
 * demo-activity — LABELLED DEMO ACTIVITY on Stellar TESTNET.
 *
 * Swaps against a liquidity pool to generate REAL pool fees for its LPs.
 * Stellar has no swap operation: a path payment (strict send) is the
 * CAP-38 interface to pools, and the network routes each step to the pool
 * when it prices best. Every swap here is a real testnet transaction,
 * labelled on-chain with a `yieldrail:demo-activity` memo and in every log
 * line. Nothing is simulated.
 *
 * Env:
 *   ACTIVITY_TRADER_SECRET  required — secret of the account submitting swaps
 *   ACTIVITY_POOL_ID        required — 64-hex liquidity pool id
 *   ACTIVITY_AMOUNT         optional — asset A to sell per swap (default "1")
 *   ACTIVITY_COUNT          optional — number of swaps (default "3")
 *   ACTIVITY_SLIPPAGE_BPS   optional — min-receive tolerance in bps (default "50")
 *   HORIZON_URL             optional — testnet Horizon URL
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  formatUnits,
  parseUnits,
  stroops,
} from '@yieldrail/core';
import {
  applyBps,
  poolSwapOut,
} from '@yieldrail/provider-stellar-amm';
import {
  HorizonServerGateway,
  TESTNET_HORIZON_URL,
  createTestnetClient,
  keypairFromSecret,
  memoFor,
} from '@yieldrail/stellar';
import {
  Account,
  Asset,
  BASE_FEE,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

import { parseEnv, readText } from './env-file';

const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const MEMO_PREFIX = 'yieldrail:demo-activity';
const DEFAULT_FEE_BPS = 30n;

function log(correlationId: string, event: Record<string, unknown>): void {
  console.log(JSON.stringify({ correlationId, ...event }));
}

function logError(correlationId: string, error: unknown): void {
  console.error(
    JSON.stringify({
      correlationId,
      level: 'error',
      message: error instanceof Error ? error.message : String(error),
    }),
  );
}

function requireEnv(
  env: Record<string, string | undefined>,
  key: string,
): string {
  const value = env[key];
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

/** Horizon reserve strings are "XLM" or "CODE:ISSUER". */
function parseReserveAsset(value: string): Asset {
  if (value === 'XLM') return Asset.native();
  const [code, issuer] = value.split(':');
  if (code === undefined || issuer === undefined || code === '' || issuer === '') {
    throw new Error(`Invalid reserve asset: ${value}`);
  }
  return new Asset(code, issuer);
}

function positiveInt(value: string | undefined, fallback: number, name: string): number {
  const raw = value ?? String(fallback);
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer: ${raw}`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const correlationId = randomUUID();

  try {
    const fileEnv = parseEnv(readText(envPath));
    const env: Record<string, string | undefined> = {
      ...fileEnv,
      ...process.env,
    };

    const traderSecret = requireEnv(env, 'ACTIVITY_TRADER_SECRET');
    const poolId = requireEnv(env, 'ACTIVITY_POOL_ID');
    const amountIn = parseUnits(env.ACTIVITY_AMOUNT ?? '1');
    const count = positiveInt(env.ACTIVITY_COUNT, 3, 'ACTIVITY_COUNT');
    const slippageBps = BigInt(env.ACTIVITY_SLIPPAGE_BPS ?? '50');
    if (slippageBps < 0n || slippageBps >= 10_000n) {
      throw new Error('ACTIVITY_SLIPPAGE_BPS must be in [0, 10000)');
    }

    const signer = keypairFromSecret(traderSecret);
    if (!signer.ok) throw signer.error;
    const client = createTestnetClient(env.HORIZON_URL ?? TESTNET_HORIZON_URL);
    if (!client.ok) throw client.error;
    const gateway = new HorizonServerGateway(client.value.server);

    for (let swap = 1; swap <= count; swap += 1) {
      const pool = await gateway.getLiquidityPool(poolId);
      const reserveA = pool.reserves[0];
      const reserveB = pool.reserves[1];
      if (reserveA === undefined || reserveB === undefined) {
        throw new Error('Pool must have two reserves');
      }
      const feeBps = pool.fee_bp === undefined
        ? DEFAULT_FEE_BPS
        : BigInt(pool.fee_bp);

      const reserveIn = parseUnits(reserveA.amount);
      const reserveOut = parseUnits(reserveB.amount);
      const quoted = poolSwapOut(reserveIn, reserveOut, amountIn, feeBps);
      if (quoted <= 0n) {
        throw new Error('Swap quote is zero; lower ACTIVITY_AMOUNT');
      }
      const minReceive = applyBps(quoted, slippageBps, 'down');

      const source = signer.value.publicKey();
      const account = await gateway.loadAccount(source);
      const memoLabel = `${MEMO_PREFIX}:${correlationId}:${swap}`;
      const transaction = new TransactionBuilder(
        new Account(source, account.sequenceNumber()),
        { fee: BASE_FEE, networkPassphrase: client.value.networkPassphrase },
      )
        .addOperation(
          Operation.pathPaymentStrictSend({
            sendAsset: parseReserveAsset(reserveA.asset),
            sendAmount: formatUnits(stroops(amountIn)),
            destination: source,
            destAsset: parseReserveAsset(reserveB.asset),
            destMin: formatUnits(stroops(minReceive)),
          }),
        )
        .addMemo(memoFor(memoLabel))
        .setTimeout(30)
        .build();
      transaction.sign(signer.value);
      const response = await gateway.submitTransaction(transaction);

      log(correlationId, {
        label: 'DEMO ACTIVITY (Stellar testnet): real swap, real pool fee',
        swap,
        hash: response.hash,
        poolId,
        sold: `${formatUnits(stroops(amountIn))} ${reserveA.asset}`,
        quotedOut: `${formatUnits(stroops(quoted))} ${reserveB.asset}`,
        minReceived: `${formatUnits(stroops(minReceive))} ${reserveB.asset}`,
        feeBps: feeBps.toString(),
        reservesBefore: [reserveA.amount, reserveB.amount],
        memo: memoLabel,
      });
    }
  } catch (error) {
    logError(correlationId, error);
    process.exitCode = 1;
  }
}

void main();
