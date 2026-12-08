import { STROOPS_PER_UNIT } from '@yieldrail/core';
import { describe, expect, it, vi } from 'vitest';

import { createAccrualNavAdapter } from './accrual-nav.adapter';

const START = new Date('2026-01-01T00:00:00.000Z');
const DAY_MS = 86_400_000;

interface FakeClock {
  now(): Date;
  advanceDays(days: number): void;
  advanceMs(ms: number): void;
}

function fakeClock(startMs: number = START.getTime()): FakeClock {
  let current = startMs;
  return {
    now: () => new Date(current),
    advanceDays: (days) => {
      current += days * DAY_MS;
    },
    advanceMs: (ms) => {
      current += ms;
    },
  };
}

async function navAt(
  adapter: ReturnType<typeof createAccrualNavAdapter>,
): Promise<bigint> {
  const result = await adapter.getNav('USTBL');
  if (!result.ok) throw result.error;
  return result.value;
}

describe('accrual NAV adapter', () => {
  it('starts at the base when the clock is at startedAt', async () => {
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock: fakeClock(),
    });
    expect(await navAt(nav)).toBe(STROOPS_PER_UNIT);
  });

  it('accrues the configured annual rate over whole days', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
    });

    clock.advanceDays(365);
    expect(await navAt(nav)).toBe(10_500_000n); // 1.0000000 + 5%
    clock.advanceDays(365);
    expect(await navAt(nav)).toBe(11_000_000n); // two years at 5%
  });

  it('accrues from a configured base', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      baseNavScaled: 20_000_000n,
      annualRateBps: 500n,
    });

    clock.advanceDays(365);
    expect(await navAt(nav)).toBe(21_000_000n);
  });

  it('rounds growth down to the last stroop', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 1n, // 1 bp/day = floor(1e7 / 3_650_000) = 2 stroops
    });

    clock.advanceDays(1);
    expect(await navAt(nav)).toBe(10_000_002n);
  });

  it('accrues continuously below the day boundary', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
    });

    // Sub-day precision: growth accumulates per millisecond, floored to
    // whole stroops, so the value visibly ticks up between polls.
    const samples: Array<[number, bigint]> = [
      [60_000, 10_000_000n], // 1 min: floor(0.95) = 0
      [120_000, 10_000_001n], // 2 min: floor(1.90) = 1
      [3_600_000, 10_000_057n], // 1 h: floor(57.07) = 57
      [43_200_000, 10_000_684n], // 12 h: floor(684.93) = 684
    ];
    let elapsed = 0;
    for (const [at, expected] of samples) {
      clock.advanceMs(at - elapsed);
      elapsed = at;
      expect(await navAt(nav)).toBe(expected);
    }
  });

  it('accelerates elapsed time with a configured scale', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
      timeScale: 86_400n,
    });

    // 10 real seconds ≈ 10 simulated days at 86400x (1 s ≈ 1 day).
    clock.advanceMs(10_000);
    const accelerated = await navAt(nav);
    expect(accelerated).toBeGreaterThan(STROOPS_PER_UNIT); // strictly climbs
    expect(accelerated).toBe(10_013_698n); // +10 days at 5% = floor(13698.63)
  });

  it('leaves real-time accrual unchanged when the scale is 1', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
      timeScale: 1n,
    });

    // 10 s at 5% accrues floor(0.158) stroops — not yet one stroop.
    clock.advanceMs(10_000);
    expect(await navAt(nav)).toBe(STROOPS_PER_UNIT);
  });

  it('increases monotonically with elapsed time', async () => {
    const clock = fakeClock();
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
    });

    let previous = 0n;
    let previousDays = 0;
    for (const days of [0, 1, 2, 30, 180, 365, 730]) {
      clock.advanceDays(days - previousDays);
      previousDays = days;
      const current = await navAt(nav);
      expect(current).toBeGreaterThan(previous);
      previous = current;
    }
  });

  it('produces the same NAV for the same inputs', async () => {
    const clockA = fakeClock();
    const clockB = fakeClock();
    const one = createAccrualNavAdapter({ startedAt: START, clock: clockA });
    const two = createAccrualNavAdapter({ startedAt: START, clock: clockB });

    clockA.advanceDays(100);
    clockB.advanceDays(100);
    expect(await navAt(one)).toBe(await navAt(two));
    expect(await navAt(one)).toBe(await navAt(one));

    // A third adapter built later with the same inputs agrees exactly.
    const three = createAccrualNavAdapter({ startedAt: START, clock: clockA });
    expect(await navAt(three)).toBe(await navAt(one));
  });

  it('stays at the base when the clock precedes startedAt', async () => {
    const clock = fakeClock(START.getTime() - 30 * DAY_MS);
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock,
      annualRateBps: 500n,
    });
    expect(await navAt(nav)).toBe(STROOPS_PER_UNIT);
  });

  it('rejects a blank product id', async () => {
    const nav = createAccrualNavAdapter({
      startedAt: START,
      clock: fakeClock(),
    });
    const blank = await nav.getNav(' ');
    if (blank.ok) throw new Error('expected a blank product id to fail');
    expect(blank.error.code).toBe('VALIDATION');
  });

  it('rejects invalid configuration at construction', () => {
    const clock = fakeClock();
    expect(() =>
      createAccrualNavAdapter({
        startedAt: START,
        clock,
        baseNavScaled: 0n,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createAccrualNavAdapter({
        startedAt: START,
        clock,
        annualRateBps: -1n,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createAccrualNavAdapter({
        startedAt: START,
        clock,
        timeScale: 0n,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createAccrualNavAdapter({
        startedAt: START,
        clock,
        timeScale: -1n,
      }),
    ).toThrow(RangeError);
    expect(() =>
      createAccrualNavAdapter({
        startedAt: new Date('not-a-date'),
        clock,
      }),
    ).toThrow(RangeError);
  });

  it('reads only the injected clock', async () => {
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('Date.now() must not be read');
    });

    const clock = fakeClock();
    clock.advanceDays(365);
    const nav = createAccrualNavAdapter({ startedAt: START, clock });
    let value: bigint;
    try {
      value = await navAt(nav);
    } finally {
      spy.mockRestore();
    }
    expect(value).toBe(10_500_000n);
  });
});
