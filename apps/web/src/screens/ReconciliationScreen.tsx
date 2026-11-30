import { useEffect, useState } from 'react';

import { ApiError, fetchReconciliation } from '../api/client';
import type { ReconciliationDto } from '../api/dto';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';

interface ReconciliationScreenProps {
  readonly investorId: string;
}

/**
 * Reconciliation placeholder: already wired to `fetchReconciliation` (a stub
 * until Task 7 ships GET /v1/reconcile), so the panel renders whatever that
 * call returns — today an "unavailable" note with the planned fields.
 */
export function ReconciliationScreen({
  investorId,
}: ReconciliationScreenProps) {
  const [report, setReport] = useState<ReconciliationDto | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const hasInvestor = investorId.trim() !== '';

  useEffect(() => {
    if (!hasInvestor) {
      setReport(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const response = await fetchReconciliation(investorId);
        if (cancelled) return;
        setReport(response);
        setError(null);
      } catch (caught) {
        if (!cancelled && caught instanceof ApiError) setError(caught);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [investorId, hasInvestor]);

  if (!hasInvestor) {
    return (
      <EmptyState message="Set an investor id in the header to view reconciliation." />
    );
  }

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Reconciliation</h2>
        <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-400">
          {report?.available === true ? 'available' : 'pending · Task 7'}
        </span>
      </div>

      <div className="mt-3">
        <ErrorBanner error={error} />
      </div>
      <p className="text-sm text-slate-400">
        {report?.note ?? 'Loading…'}
      </p>

      <dl className="mt-4 grid grid-cols-[1fr_auto] gap-y-2 text-sm">
        <PlaceholderRow label="On-chain USDC total" />
        <PlaceholderRow label="Ledger contributions total" />
        <PlaceholderRow label="Difference" />
        <PlaceholderRow label="Balanced" />
      </dl>

      <p className="mt-4 text-xs text-slate-500">
        Task 7 replaces the stub behind fetchReconciliation with
        GET /v1/reconcile; this panel already renders its result.
      </p>
    </section>
  );
}

function PlaceholderRow({ label }: { readonly label: string }) {
  return (
    <>
      <dt className="text-slate-400">{label}</dt>
      <dd className="text-right font-mono text-slate-600">—</dd>
    </>
  );
}
