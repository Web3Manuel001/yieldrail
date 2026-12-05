import type { ChainPort, MemoExpectation } from '../ports/chain.port';
import { AppError } from '../shared/errors';
import { err, type Result } from '../shared/result';

export type LegErrorOutcome =
  | 'found'
  | 'pre-submit'
  | 'confirmed-failed'
  | 'unknown';

interface LegErrorContext {
  readonly chain: Pick<ChainPort, 'findPaymentByMemo' | 'getTransactionStatus'>;
  readonly source: string;
  readonly memo: string;
  readonly expect: MemoExpectation;
  readonly recordedTxHash: string | null;
}

/**
 * Resolve a leg submission error without guessing whether money moved.
 *
 * The memo scan runs first because it is the authoritative read of chain
 * state. A VALIDATION error is pre-submit and safe to compensate. A CHAIN
 * error only authorises compensation when the recorded transaction is
 * independently confirmed failed; otherwise the outcome is unknown.
 *
 * Adapter contract: a `VALIDATION` error MUST mean the transaction was
 * rejected before submission reached the network. The whole `pre-submit`
 * branch — and every compensation keyed to it — rests on that guarantee;
 * an adapter that reports VALIDATION for an accepted-but-rejected tx would
 * authorise a refund against money that may have moved.
 */
export async function resolveLegErrorOutcome(
  context: LegErrorContext,
  error: AppError,
): Promise<Result<LegErrorOutcome, AppError>> {
  const found = await context.chain.findPaymentByMemo(
    context.source,
    context.memo,
    context.expect,
  );
  if (!found.ok) return err(found.error);
  if (found.value !== null) return { ok: true, value: 'found' };

  if (error.code === 'VALIDATION') {
    return { ok: true, value: 'pre-submit' };
  }
  if (error.code !== 'CHAIN' || context.recordedTxHash === null) {
    return { ok: true, value: 'unknown' };
  }

  const status = await context.chain.getTransactionStatus(context.recordedTxHash);
  if (!status.ok) return err(status.error);
  if (status.value === 'failed') return { ok: true, value: 'confirmed-failed' };
  if (status.value === 'success') return { ok: true, value: 'found' };
  return { ok: true, value: 'unknown' };
}
