import type { ReactNode } from 'react';

import type { SweepOutcomeDto, SweepTickDto } from '../api/dto';
import { formatMinor } from '../lib/amount';

interface LastTickPanelProps {
  readonly lastTick: SweepTickDto | null;
}

/**
 * The scheduler's most recent tick: run id, instant, and one row per rule
 * outcome (subscribed/skipped/failed). `null` until the first tick runs.
 */
export function LastTickPanel({ lastTick }: LastTickPanelProps) {
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-4">
      <h2 className="text-sm font-semibold">Last sweep tick</h2>
      {lastTick === null ? (
        <p className="mt-2 text-sm text-slate-400">
          No tick has run yet — the scheduler runs every 15 minutes.
        </p>
      ) : (
        <>
          <p className="mt-1 break-all text-xs text-slate-500">
            Run <span className="font-mono">{lastTick.runId}</span> ·{' '}
            {new Date(lastTick.at).toLocaleString()}
          </p>
          {lastTick.outcomes.length === 0 ? (
            <p className="mt-2 text-sm text-slate-400">
              No rules for this investor were involved in that tick.
            </p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {lastTick.outcomes.map((outcome) => (
                <OutcomeRow key={outcome.ruleId} outcome={outcome} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function OutcomeRow({ outcome }: { readonly outcome: SweepOutcomeDto }) {
  if (outcome.status === 'subscribed') {
    return (
      <li className="flex flex-wrap items-center gap-2 text-sm">
        <Chip className="bg-emerald-950 text-emerald-300">subscribed</Chip>
        <span className="text-slate-300">
          swept {formatMinor(BigInt(outcome.usdcAmountMinor))} USDC
        </span>
        <span className="font-mono text-xs text-slate-500">
          {outcome.orderId}
        </span>
      </li>
    );
  }
  if (outcome.status === 'skipped') {
    return (
      <li className="flex flex-wrap items-center gap-2 text-sm">
        <Chip className="bg-amber-950 text-amber-300">skipped</Chip>
        <span className="text-slate-400">{outcome.reason}</span>
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <Chip className="bg-red-950 text-red-300">failed</Chip>
      <span className="font-mono text-xs text-red-200">{outcome.code}</span>
      <span className="text-slate-400">{outcome.message}</span>
    </li>
  );
}

function Chip({
  className,
  children,
}: {
  readonly className: string;
  readonly children: ReactNode;
}) {
  return (
    <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${className}`}>
      {children}
    </span>
  );
}
