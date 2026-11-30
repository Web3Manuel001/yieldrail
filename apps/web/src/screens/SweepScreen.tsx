import { useEffect, useState, type FormEvent } from 'react';

import { ApiError, fetchSweeps, upsertSweepRule } from '../api/client';
import type { SweepRuleDto, SweepTickDto } from '../api/dto';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { LastTickPanel } from '../components/LastTickPanel';
import { formatMinor, isDecimalAmount, parseMinor } from '../lib/amount';
import { DEFAULT_PRODUCT } from '../lib/products';

const POLL_MS = 5_000;
const DEFAULT_KEEP_IDLE = '100';

interface SweepScreenProps {
  readonly investorId: string;
}

/**
 * Sweep rules: create/upsert a rule (decimal idle floor converted to
 * integer-minor at the edge), toggle enabled, and show the scheduler's
 * last tick. GET /v1/sweeps (rules + lastTick) polls every 5s.
 */
export function SweepScreen({ investorId }: SweepScreenProps) {
  const [rules, setRules] = useState<readonly SweepRuleDto[]>([]);
  const [lastTick, setLastTick] = useState<SweepTickDto | null>(null);
  const [keepIdle, setKeepIdle] = useState(DEFAULT_KEEP_IDLE);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const hasInvestor = investorId.trim() !== '';

  const load = async (): Promise<void> => {
    try {
      const response = await fetchSweeps(investorId);
      setRules(response.rules);
      setLastTick(response.lastTick);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    }
  };

  useEffect(() => {
    if (!hasInvestor) {
      setRules([]);
      setLastTick(null);
      setError(null);
      return;
    }
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
    // The effect's deps are the inputs `load` reads; re-creating `load` per
    // render would restart the interval on every render.
  }, [investorId, hasInvestor]);

  const saveRule = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!isDecimalAmount(keepIdle)) {
      setError(
        new ApiError(
          'VALIDATION',
          'Idle floor must be a non-negative amount with up to 7 decimals',
          0,
        ),
      );
      return;
    }
    try {
      await upsertSweepRule({
        investorId,
        productId: DEFAULT_PRODUCT,
        keepIdleMinor: parseMinor(keepIdle).toString(),
        enabled,
      });
      await load();
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    }
  };

  const toggleRule = async (rule: SweepRuleDto): Promise<void> => {
    try {
      await upsertSweepRule({
        investorId,
        productId: rule.productId,
        keepIdleMinor: rule.keepIdleMinor,
        enabled: !rule.enabled,
      });
      await load();
    } catch (caught) {
      if (caught instanceof ApiError) setError(caught);
    }
  };

  if (!hasInvestor) {
    return (
      <EmptyState message="Set an investor id in the header (or onboard one) to manage sweep rules." />
    );
  }

  return (
    <div className="space-y-4">
      <ErrorBanner error={error} />

      <div className="grid gap-4 md:grid-cols-2">
        <form
          onSubmit={(event) => void saveRule(event)}
          className="rounded-lg border border-slate-800 bg-slate-900 p-4"
        >
          <h2 className="text-sm font-semibold">Sweep rule</h2>
          <p className="mt-1 text-xs text-slate-400">
            Idle USDC above the floor auto-sweeps into {DEFAULT_PRODUCT}.
          </p>
          <label className="mt-3 block text-xs text-slate-400">
            Keep idle (USDC)
            <input
              value={keepIdle}
              onChange={(event) => setKeepIdle(event.target.value)}
              inputMode="decimal"
              placeholder="100"
              className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>
          <label className="mt-3 flex items-center gap-2 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="accent-sky-600"
            />
            Enabled
          </label>
          <button
            type="submit"
            className="mt-4 rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500"
          >
            Save rule
          </button>
        </form>

        <section className="rounded-lg border border-slate-800 bg-slate-900 p-4">
          <h2 className="text-sm font-semibold">Active rules</h2>
          {rules.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">No rules yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-800">
              {rules.map((rule) => (
                <li
                  key={rule.id}
                  className="flex items-center justify-between gap-2 py-2 text-sm"
                >
                  <div>
                    <p className="font-mono text-slate-200">
                      {rule.productId} · keep{' '}
                      {formatMinor(BigInt(rule.keepIdleMinor))} USDC
                    </p>
                    <p className="text-xs text-slate-500">
                      min sweep {formatMinor(BigInt(rule.minSweepMinor))} USDC
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleRule(rule)}
                    className={
                      rule.enabled
                        ? 'rounded-md bg-emerald-950 px-2 py-1 text-xs text-emerald-300 hover:bg-emerald-900'
                        : 'rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-400 hover:bg-slate-700'
                    }
                  >
                    {rule.enabled ? 'Enabled · disable' : 'Disabled · enable'}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <LastTickPanel lastTick={lastTick} />
    </div>
  );
}
