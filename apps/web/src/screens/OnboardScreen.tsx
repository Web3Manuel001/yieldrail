import { useState, type FormEvent, type ReactNode } from 'react';

import { ApiError, fetchEligibility, onboardInvestor } from '../api/client';
import type { OnboardResponse } from '../api/dto';
import { ErrorBanner } from '../components/ErrorBanner';
import {
  DEMO_JURISDICTIONS,
  DEMO_PRODUCTS,
  DEFAULT_PRODUCT,
} from '../lib/products';

interface OnboardScreenProps {
  /** Publishes the onboarded investor id to the shared header state. */
  readonly onInvestorId: (investorId: string) => void;
}

/**
 * Onboarding: POST /v1/investors (replay-safe), then show the KYC tier and
 * trustline authorization. "Re-check" uses the GET eligibility lookup with
 * the same result — it never re-runs KYC.
 */
export function OnboardScreen({ onInvestorId }: OnboardScreenProps) {
  const [investorId, setInvestorId] = useState('');
  const [wallet, setWallet] = useState('');
  const [jurisdiction, setJurisdiction] = useState<string>('NG');
  const [productId, setProductId] = useState<string>(DEFAULT_PRODUCT);
  const [status, setStatus] = useState<OnboardResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const validate = (): ApiError | null => {
    if (investorId.trim() === '') {
      return new ApiError('VALIDATION', 'Investor id is required', 0);
    }
    if (wallet.trim() === '') {
      return new ApiError('VALIDATION', 'Wallet address is required', 0);
    }
    return null;
  };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const invalid = validate();
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(true);
    try {
      const response = await onboardInvestor({
        investorId: investorId.trim(),
        wallet: wallet.trim(),
        jurisdiction,
        productId,
      });
      setStatus(response);
      setError(null);
      onInvestorId(response.eligibility.investorId);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const recheck = async (): Promise<void> => {
    const invalid = validate();
    if (invalid !== null) {
      setError(invalid);
      return;
    }
    setBusy(true);
    try {
      const response = await fetchEligibility(
        investorId.trim(),
        productId.trim(),
      );
      setStatus(response);
      setError(null);
      onInvestorId(response.eligibility.investorId);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <form
        onSubmit={(event) => void submit(event)}
        className="rounded-lg border border-slate-800 bg-slate-900 p-4"
      >
        <h2 className="text-sm font-semibold">Onboard investor</h2>
        <p className="mt-1 text-xs text-slate-400">
          Mock KYC + trustline authorization (testnet).
        </p>
        <div className="mt-4 space-y-3">
          <Field label="Investor id">
            <input
              value={investorId}
              onChange={(event) => setInvestorId(event.target.value)}
              placeholder="inv-alice"
              className={inputClass}
            />
          </Field>
          <Field label="Wallet address">
            <input
              value={wallet}
              onChange={(event) => setWallet(event.target.value)}
              placeholder="G..."
              className={inputClass}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Jurisdiction">
              <select
                value={jurisdiction}
                onChange={(event) => setJurisdiction(event.target.value)}
                className={inputClass}
              >
                {DEMO_JURISDICTIONS.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Product">
              <select
                value={productId}
                onChange={(event) => setProductId(event.target.value)}
                className={inputClass}
              >
                {DEMO_PRODUCTS.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <button type="submit" disabled={busy} className={primaryButtonClass}>
            {busy ? 'Working…' : 'Onboard'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void recheck()}
            className={secondaryButtonClass}
          >
            Re-check status
          </button>
        </div>
      </form>

      <div className="rounded-lg border border-slate-800 bg-slate-900 p-4">
        <h2 className="text-sm font-semibold">KYC &amp; trustline status</h2>
        <div className="mt-3">
          <ErrorBanner error={error} />
        </div>
        {status === null ? (
          <p className="text-sm text-slate-400">
            No eligibility yet — onboard an investor to see the passport.
          </p>
        ) : (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <StatusRow label="KYC tier" value={status.eligibility.tier} />
            <StatusRow
              label="Eligible at"
              value={new Date(status.eligibility.eligibleAt).toLocaleString()}
            />
            <StatusRow
              label="Jurisdiction"
              value={status.eligibility.jurisdiction}
            />
            <StatusRow
              label="Product"
              value={status.eligibility.productId}
            />
            <StatusRow label="Wallet" value={status.eligibility.walletAddress} />
            <StatusRow
              label="Trustline"
              value={`authorized · ${status.authorizationTxHash}`}
            />
          </dl>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <label className="block text-xs text-slate-400">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  );
}

function StatusRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className="break-all font-mono text-xs text-slate-200">{value}</dd>
    </>
  );
}

const inputClass =
  'w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none';

const primaryButtonClass =
  'rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50';

const secondaryButtonClass =
  'rounded-md border border-slate-700 px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50';
