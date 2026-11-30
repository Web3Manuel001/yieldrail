import { useEffect, useState } from 'react';

import { ApiError, fetchPositions } from '../api/client';
import type { PositionDto } from '../api/dto';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { formatMinor } from '../lib/amount';
import { applyPollResult, type PositionsView } from '../lib/positions';

const POLL_MS = 2_000;

interface PositionsPanelProps {
  readonly rows: readonly PositionDto[];
  readonly view: PositionsView | null;
}

/**
 * Presentational positions view: shares, NAV, value, and the live portfolio
 * total with a green tick when a poll increased it. Pure props — the test
 * renders it with fixtures (polling lives in PositionsScreen).
 */
export function PositionsPanel({ rows, view }: PositionsPanelProps) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-wide text-slate-400">
            Portfolio value
          </p>
          <p className="mt-1 text-3xl font-semibold tabular-nums">
            {view === null ? '—' : formatMinor(view.totalMinor)}
            <span className="ml-1.5 text-base font-normal text-slate-400">
              USDC
            </span>
          </p>
        </div>
        {view !== null && view.deltaMinor !== null && (
          <span className="rounded-full bg-emerald-950 px-2.5 py-1 text-xs font-medium text-emerald-300 tabular-nums">
            ▲ {formatMinor(view.deltaMinor)}
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-slate-400">
          No positions yet — subscribe on the Orders tab.
        </p>
      ) : (
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-slate-400">
              <th className="pb-2">Product</th>
              <th className="pb-2 text-right">Shares</th>
              <th className="pb-2 text-right">NAV</th>
              <th className="pb-2 text-right">Value (USDC)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.productId} className="border-t border-slate-800">
                <td className="py-2 font-mono">{row.productId}</td>
                <td className="py-2 text-right tabular-nums">
                  {formatMinor(BigInt(row.sharesMinor))}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatMinor(BigInt(row.navScaled))}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {formatMinor(BigInt(row.valueMinor))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

interface PositionsScreenProps {
  readonly investorId: string;
}

/**
 * Polls GET /v1/positions every 2s and folds each response into the running
 * view, so the total visibly ticks up as accrual advances.
 */
export function PositionsScreen({ investorId }: PositionsScreenProps) {
  const [rows, setRows] = useState<readonly PositionDto[]>([]);
  const [view, setView] = useState<PositionsView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const hasInvestor = investorId.trim() !== '';

  useEffect(() => {
    if (!hasInvestor) {
      setRows([]);
      setView(null);
      setError(null);
      return;
    }
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const response = await fetchPositions(investorId);
        if (cancelled) return;
        setRows(response.positions);
        setView((previous) => applyPollResult(previous, response.positions));
        setError(null);
      } catch (caught) {
        if (!cancelled && caught instanceof ApiError) setError(caught);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [investorId, hasInvestor]);

  if (!hasInvestor) {
    return (
      <EmptyState message="Set an investor id in the header (or onboard one) to see positions." />
    );
  }

  return (
    <div>
      <ErrorBanner error={error} />
      <PositionsPanel rows={rows} view={view} />
      <p className="mt-2 text-xs text-slate-500">
        Live value polls every 2s and ticks up as yield accrues.
      </p>
    </div>
  );
}
