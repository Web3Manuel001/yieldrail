import { useState } from 'react';

import { OnboardScreen } from './screens/OnboardScreen';
import { OrdersScreen } from './screens/OrdersScreen';
import { PositionsScreen } from './screens/PositionsScreen';
import { ReconciliationScreen } from './screens/ReconciliationScreen';
import { SweepScreen } from './screens/SweepScreen';

const TABS = [
  'Onboard',
  'Positions',
  'Sweep',
  'Orders',
  'Reconciliation',
] as const;

type Tab = (typeof TABS)[number];

/**
 * Single-page shell: the investor id lives here (header input + onboarding
 * callback) and every screen reads it as a prop — no router dependency.
 */
export function App() {
  const [tab, setTab] = useState<Tab>('Onboard');
  const [investorId, setInvestorId] = useState('');

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/70 px-6 py-4">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">YieldRail</h1>
            <p className="text-xs text-slate-400">
              Regulated USD yield on Stellar · testnet demo
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-400">
            Investor id
            <input
              value={investorId}
              onChange={(event) => setInvestorId(event.target.value)}
              placeholder="e.g. inv-alice"
              className="w-56 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 font-mono text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>
        </div>
      </header>

      <nav className="mx-auto flex max-w-5xl gap-1 px-6 pt-4">
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className={
              tab === name
                ? 'rounded-md bg-sky-600 px-3 py-1.5 text-sm font-medium text-white'
                : 'rounded-md px-3 py-1.5 text-sm text-slate-300 hover:bg-slate-800'
            }
          >
            {name}
          </button>
        ))}
      </nav>

      <main className="mx-auto max-w-5xl px-6 py-6">
        {tab === 'Onboard' && <OnboardScreen onInvestorId={setInvestorId} />}
        {tab === 'Positions' && <PositionsScreen investorId={investorId} />}
        {tab === 'Sweep' && <SweepScreen investorId={investorId} />}
        {tab === 'Orders' && <OrdersScreen investorId={investorId} />}
        {tab === 'Reconciliation' && (
          <ReconciliationScreen investorId={investorId} />
        )}
      </main>
    </div>
  );
}
