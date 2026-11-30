import type { OrderDto, OrderStatus } from '../api/dto';
import { formatMinor } from '../lib/amount';

const STATUS_STYLES: Record<OrderStatus, string> = {
  PENDING: 'bg-slate-800 text-slate-300',
  COLLECTING: 'bg-sky-950 text-sky-300',
  MINTING: 'bg-sky-950 text-sky-300',
  BURNING: 'bg-sky-950 text-sky-300',
  PAYING: 'bg-sky-950 text-sky-300',
  SETTLED: 'bg-emerald-950 text-emerald-300',
  FAILED: 'bg-red-950 text-red-300',
  REFUNDED: 'bg-amber-950 text-amber-300',
  SUSPENSE: 'bg-red-950 text-red-300',
};

interface OrderCardProps {
  readonly order: OrderDto;
  readonly onRefresh: () => void;
}

/** Order result card: status chip, amounts, on-chain tx hashes, key. */
export function OrderCard({ order, onRefresh }: OrderCardProps) {
  const txHashes = (
    [
      ['Collect', order.collectTxHash],
      ['Mint', order.mintTxHash],
      ['Refund', order.refundTxHash],
      ['Burn', order.burnTxHash],
      ['Payout', order.payoutTxHash],
    ] as ReadonlyArray<readonly [string, string | null]>
  ).filter((entry): entry is readonly [string, string] => entry[1] !== null);

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          Order{' '}
          <span className="font-mono text-xs font-normal text-slate-400">
            {order.id}
          </span>
        </h2>
        <span
          className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_STYLES[order.status]}`}
        >
          {order.status}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm md:grid-cols-4">
        <Stat label="Kind" value={order.kind} />
        <Stat label="USDC" value={formatMinor(BigInt(order.usdcAmountMinor))} />
        <Stat label="Shares" value={formatMinor(BigInt(order.sharesMinor))} />
        <Stat label="NAV" value={formatMinor(BigInt(order.navScaled))} />
      </dl>

      {txHashes.length > 0 && (
        <ul className="mt-3 space-y-1">
          {txHashes.map(([label, hash]) => (
            <li key={label} className="flex gap-2 text-xs">
              <span className="w-16 shrink-0 text-slate-500">{label}</span>
              <span className="truncate font-mono text-slate-300" title={hash}>
                {hash}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="break-all text-xs text-slate-500">
          Idempotency-Key{' '}
          <span className="font-mono">{order.idempotencyKey}</span>
        </p>
        <button
          type="button"
          onClick={onRefresh}
          className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
        >
          Refresh status
        </button>
      </div>
    </section>
  );
}

function Stat({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="font-mono text-slate-200">{value}</dd>
    </div>
  );
}
