import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { PositionDto } from '../api/dto';
import { applyPollResult } from '../lib/positions';
import { PositionsPanel } from './PositionsScreen';

/** 25 shares at NAV 1.0000684 → value 25.00171 (all integer-minor). */
const ROW: PositionDto = {
  productId: 'USTBL',
  sharesMinor: '250000000',
  navScaled: '10000684',
  valueMinor: '250017100',
  remainderMinor: '0',
};

describe('PositionsPanel', () => {
  it('renders shares, NAV and value formatted from integer-minor strings', () => {
    const view = applyPollResult(null, [ROW]);
    const html = renderToString(<PositionsPanel rows={[ROW]} view={view} />);

    expect(html).toContain('USTBL');
    expect(html).toContain('>25</td>'); // shares
    expect(html).toContain('1.0000684'); // NAV
    expect(html).toContain('25.00171'); // value + total
    expect(html).toContain('Portfolio value');
  });

  it('shows the live tick badge when a poll increased the value', () => {
    const bumped: PositionDto = { ...ROW, valueMinor: '250017117' };
    const first = applyPollResult(null, [ROW]);
    const second = applyPollResult(first, [bumped]);

    const html = renderToString(
      <PositionsPanel rows={[bumped]} view={second} />,
    );

    expect(second.deltaMinor).toBe(17n);
    expect(html).toContain('▲');
    expect(html).toContain('0.0000017');
  });

  it('omits the tick badge when there is no increase', () => {
    const html = renderToString(
      <PositionsPanel rows={[ROW]} view={applyPollResult(null, [ROW])} />,
    );
    expect(html).not.toContain('▲');
  });

  it('shows the empty state when there are no positions', () => {
    const html = renderToString(<PositionsPanel rows={[]} view={null} />);
    expect(html).toContain('No positions yet');
    expect(html).toContain('—');
  });
});
