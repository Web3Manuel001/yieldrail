import { useEffect, useState, type FormEvent } from 'react';

import {
  ApiError,
  createOrder,
  fetchOrder,
  type CreateOrderInput,
} from '../api/client';
import type { OrderDto } from '../api/dto';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { OrderCard } from '../components/OrderCard';
import { isDecimalAmount, parseMinor } from '../lib/amount';
import { DEFAULT_PRODUCT } from '../lib/products';

const inputClass =
  'mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none';

const buttonClass =
  'mt-3 rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50';

function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

interface OrdersScreenProps {
  readonly investorId: string;
}

/**
 * Subscribe/redeem forms with an Idempotency-Key per order intent. The key
 * rotates whenever an amount changes (a new intent) but stays stable across
 * double-clicks (same intent), so retries replay instead of duplicating.
 * Amounts travel as decimal strings — the server parses them; no floats.
 */
export function OrdersScreen({ investorId }: OrdersScreenProps) {
  const [subscribeAmount, setSubscribeAmount] = useState('');
  const [redeemAmount, setRedeemAmount] = useState('');
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);

  useEffect(() => {
    setIdempotencyKey(newIdempotencyKey());
  }, [subscribeAmount, redeemAmount]);

  const submit = async (kind: 'subscribe' | 'redeem'): Promise<void> => {
    const amount = (
      kind === 'subscribe' ? subscribeAmount : redeemAmount
    ).trim();
    if (investorId.trim() === '') {
      setError(
        new ApiError('VALIDATION', 'Set an investor id in the header first', 0),
      );
      return;
    }
    if (!isDecimalAmount(amount) || parseMinor(amount) <= 0n) {
      setError(
        new ApiError(
          'VALIDATION',
          'Enter a positive amount with up to 7 decimals',
          0,
        ),
      );
      return;
    }
    setBusy(true);
    try {
      const input: CreateOrderInput =
        kind === 'subscribe'
          ? {
              kind,
              investorId: investorId.trim(),
              productId: DEFAULT_PRODUCT,
              usdcAmount: amount,
            }
          : {
              kind,
              investorId: investorId.trim(),
              productId: DEFAULT_PRODUCT,
              sharesAmount: amount,
            };
      const response = await createOrder(input, idempotencyKey);
      setOrder(response.order);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async (): Promise<void> => {
    if (order === null) return;
    try {
      const response = await fetchOrder(order.id);
      setOrder(response.order);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    }
  };

  if (investorId.trim() === '') {
    return (
      <EmptyState message="Set an investor id in the header (or onboard one) to place orders." />
    );
  }

  return (
    <div className="space-y-4">
      <ErrorBanner error={error} />

      <div className="grid gap-4 md:grid-cols-2">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit('subscribe');
          }}
          className="rounded-lg border border-slate-800 bg-slate-900 p-4"
        >
          <h2 className="text-sm font-semibold">Subscribe</h2>
          <p className="mt-1 text-xs text-slate-400">
            USDC in → fund shares at the current NAV.
          </p>
          <label className="mt-3 block text-xs text-slate-400">
            Amount (USDC)
            <input
              value={subscribeAmount}
              onChange={(event) => setSubscribeAmount(event.target.value)}
              inputMode="decimal"
              placeholder="250.50"
              className={inputClass}
            />
          </label>
          <button type="submit" disabled={busy} className={buttonClass}>
            {busy ? 'Placing…' : 'Subscribe'}
          </button>
        </form>

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit('redeem');
          }}
          className="rounded-lg border border-slate-800 bg-slate-900 p-4"
        >
          <h2 className="text-sm font-semibold">Redeem</h2>
          <p className="mt-1 text-xs text-slate-400">
            Shares out → USDC paid at the current NAV.
          </p>
          <label className="mt-3 block text-xs text-slate-400">
            Shares
            <input
              value={redeemAmount}
              onChange={(event) => setRedeemAmount(event.target.value)}
              inputMode="decimal"
              placeholder="10"
              className={inputClass}
            />
          </label>
          <button type="submit" disabled={busy} className={buttonClass}>
            {busy ? 'Placing…' : 'Redeem'}
          </button>
        </form>
      </div>

      {order !== null && (
        <OrderCard order={order} onRefresh={() => void refresh()} />
      )}
    </div>
  );
}
