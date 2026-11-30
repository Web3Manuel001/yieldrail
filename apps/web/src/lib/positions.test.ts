import { describe, expect, it } from 'vitest';

import type { PositionDto } from '../api/dto';
import { applyPollResult } from './positions';

function position(partial: Partial<PositionDto>): PositionDto {
  return {
    productId: 'USTBL',
    sharesMinor: '0',
    navScaled: '10000000',
    valueMinor: '0',
    remainderMinor: '0',
    ...partial,
  };
}

describe('applyPollResult', () => {
  it('sums valueMinor across products on the first poll, with no delta', () => {
    const view = applyPollResult(null, [
      position({ productId: 'USTBL', valueMinor: '250017100' }),
      position({ productId: 'OTHER', valueMinor: '5000000' }),
    ]);
    expect(view.totalMinor).toBe(255_017_100n);
    expect(view.deltaMinor).toBeNull();
  });

  it('reports a positive delta when the value ticks up', () => {
    const first = applyPollResult(null, [position({ valueMinor: '10000000' })]);
    const second = applyPollResult(first, [
      position({ valueMinor: '10000684' }),
    ]);
    expect(second.totalMinor).toBe(10_000_684n);
    expect(second.deltaMinor).toBe(684n);
  });

  it('keeps the delta null when the value does not change', () => {
    const first = applyPollResult(null, [position({ valueMinor: '10000000' })]);
    const second = applyPollResult(first, [
      position({ valueMinor: '10000000' }),
    ]);
    expect(second.totalMinor).toBe(10_000_000n);
    expect(second.deltaMinor).toBeNull();
  });

  it('never reports a decrease as a tick', () => {
    const first = applyPollResult(null, [position({ valueMinor: '10000000' })]);
    const second = applyPollResult(first, [
      position({ valueMinor: '9000000' }),
    ]);
    expect(second.totalMinor).toBe(9_000_000n);
    expect(second.deltaMinor).toBeNull();
  });

  it('treats an empty poll as zero', () => {
    const view = applyPollResult(null, []);
    expect(view.totalMinor).toBe(0n);
    expect(view.deltaMinor).toBeNull();
  });
});
