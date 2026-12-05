import type {
  HorizonGateway,
  HorizonMemoFields,
  HorizonOperationRecord,
} from '@yieldrail/stellar';

export type SubmittedTx = Parameters<HorizonGateway['submitTransaction']>[0];

export function memoFields(
  transaction: SubmittedTx,
): HorizonMemoFields | { memo_type: 'none' } {
  const memo = transaction.memo;
  if (memo.type === 'none') return { memo_type: 'none' };
  if (memo.type === 'hash' || memo.type === 'return') {
    return {
      memo_type: memo.type,
      memo: Buffer.from(memo.value as Buffer).toString('base64'),
    };
  }
  return { memo_type: memo.type, memo: String(memo.value) };
}

export function operationFromTransaction(transaction: SubmittedTx): HorizonOperationRecord[] {
  const operation = transaction.operations[0] as
    | {
        type?: string;
        from?: string;
        destination?: string;
        amount?: string;
        asset?: {
          isNative(): boolean;
          getCode(): string;
          getIssuer(): string;
        };
      }
    | undefined;
  if (operation === undefined || (operation.type !== 'payment' && operation.type !== 'clawback')) {
    return [];
  }
  const asset = operation.asset;
  if (asset === undefined) return [];
  const native = asset.isNative();
  const record: HorizonOperationRecord = {
    type: operation.type,
    asset_type: native ? 'native' : 'credit_alphanum4',
    asset_code: native ? 'XLM' : asset.getCode(),
    ...(native ? {} : { asset_issuer: asset.getIssuer() }),
    ...(operation.from === undefined ? {} : { from: operation.from }),
    ...(operation.destination === undefined ? {} : { destination: operation.destination }),
    ...(operation.amount === undefined ? {} : { amount: operation.amount }),
  };
  return [record];
}

export function notFound(hash: string): Error {
  const error = new Error(`transaction not found: ${hash}`) as Error & {
    response: { status: number };
  };
  error.response = { status: 404 };
  return error;
}
