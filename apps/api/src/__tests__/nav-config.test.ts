import { describe, expect, it } from 'vitest';

import { resolveNavPort } from '../nav-config';

const NOW = new Date('2026-11-22T09:00:00.000Z');
const clock = { now: () => NOW };

function navOf(result: ReturnType<typeof resolveNavPort>): bigint {
  if (!result.ok) throw result.error;
  const nav = result.value.getNav('USTBL');
  if (!nav.ok) throw nav.error;
  return nav.value;
}

describe('resolveNavPort', () => {
  it('defaults to 1.0000000 at 5% from the container clock', () => {
    expect(navOf(resolveNavPort({}, clock))).toBe(10_000_000n);
    // Blank values are "use the default", like the other env vars.
    expect(
      navOf(
        resolveNavPort(
          { NAV_BASE: '', NAV_ANNUAL_RATE_BPS: '', NAV_STARTED_AT: '' },
          clock,
        ),
      ),
    ).toBe(10_000_000n);
  });

  it('applies the configured base, rate and start instant', () => {
    const result = resolveNavPort(
      {
        NAV_BASE: '2.0000000',
        NAV_ANNUAL_RATE_BPS: '10000', // 100% a year
        NAV_STARTED_AT: '2025-11-22T09:00:00.000Z', // exactly 365 days before NOW
      },
      clock,
    );
    expect(navOf(result)).toBe(40_000_000n); // 2.0 + 100% of 2.0
  });

  it('fails the boot on malformed configuration', () => {
    const bad: Array<Record<string, string>> = [
      { NAV_BASE: 'not-a-number' },
      { NAV_BASE: '-1' },
      { NAV_BASE: '0' },
      { NAV_ANNUAL_RATE_BPS: '5.5' },
      { NAV_ANNUAL_RATE_BPS: '-100' },
      { NAV_STARTED_AT: 'yesterday' },
    ];
    for (const env of bad) {
      const result = resolveNavPort(env, clock);
      if (result.ok) throw new Error(`expected ${JSON.stringify(env)} to fail`);
      expect(result.error.code).toBe('VALIDATION');
    }
  });
});
