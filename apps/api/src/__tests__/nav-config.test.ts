import { describe, expect, it } from 'vitest';

import { resolveNavPort } from '../nav-config';

const NOW = new Date('2026-11-22T09:00:00.000Z');
const clock = { now: () => NOW };

async function navOf(
  result: ReturnType<typeof resolveNavPort>,
): Promise<bigint> {
  if (!result.ok) throw result.error;
  const nav = await result.value.getNav('USTBL');
  if (!nav.ok) throw nav.error;
  return nav.value;
}

describe('resolveNavPort', () => {
  it('defaults to 1.0000000 at 5% from the container clock', async () => {
    expect(await navOf(resolveNavPort({}, clock))).toBe(10_000_000n);
    // Blank values are "use the default", like the other env vars.
    expect(
      await navOf(
        resolveNavPort(
          { NAV_BASE: '', NAV_ANNUAL_RATE_BPS: '', NAV_STARTED_AT: '' },
          clock,
        ),
      ),
    ).toBe(10_000_000n);
  });

  it('applies the configured base, rate and start instant', async () => {
    const result = resolveNavPort(
      {
        NAV_BASE: '2.0000000',
        NAV_ANNUAL_RATE_BPS: '10000', // 100% a year
        NAV_STARTED_AT: '2025-11-22T09:00:00.000Z', // exactly 365 days before NOW
      },
      clock,
    );
    expect(await navOf(result)).toBe(40_000_000n); // 2.0 + 100% of 2.0
  });

  it('applies NAV_TIME_SCALE as a simulated-time multiplier', async () => {
    // Started 10 s before NOW: at 86400x that is ~10 simulated days.
    const accelerated = resolveNavPort(
      {
        NAV_STARTED_AT: '2026-11-22T08:59:50.000Z',
        NAV_TIME_SCALE: '86400',
      },
      clock,
    );
    expect(await navOf(accelerated)).toBe(10_013_698n);

    // Real time (explicit 1 or blank = default): 10 s accrues nothing yet.
    for (const timeScale of ['1', '']) {
      const real = resolveNavPort(
        { NAV_STARTED_AT: '2026-11-22T08:59:50.000Z', NAV_TIME_SCALE: timeScale },
        clock,
      );
      expect(await navOf(real)).toBe(10_000_000n);
    }
  });

  it('fails the boot on malformed configuration', () => {
    const bad: Array<Record<string, string>> = [
      { NAV_BASE: 'not-a-number' },
      { NAV_BASE: '-1' },
      { NAV_BASE: '0' },
      { NAV_ANNUAL_RATE_BPS: '5.5' },
      { NAV_ANNUAL_RATE_BPS: '-100' },
      { NAV_STARTED_AT: 'yesterday' },
      { NAV_TIME_SCALE: '0' },
      { NAV_TIME_SCALE: '-1' },
      { NAV_TIME_SCALE: 'daily' },
    ];
    for (const env of bad) {
      const result = resolveNavPort(env, clock);
      if (result.ok) throw new Error(`expected ${JSON.stringify(env)} to fail`);
      expect(result.error.code).toBe('VALIDATION');
    }
  });
});
