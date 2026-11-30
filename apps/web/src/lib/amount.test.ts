import { describe, expect, it } from 'vitest';

import { formatMinor, isDecimalAmount, parseMinor } from './amount';

describe('parseMinor', () => {
  it('parses whole units into integer-minor bigint', () => {
    expect(parseMinor('0')).toBe(0n);
    expect(parseMinor('1')).toBe(10_000_000n);
    expect(parseMinor('250')).toBe(2_500_000_000n);
  });

  it('parses fractional amounts at full 7-digit precision', () => {
    expect(parseMinor('12.34')).toBe(123_400_000n);
    expect(parseMinor('10.5')).toBe(105_000_000n);
    expect(parseMinor('0.0000001')).toBe(1n);
    expect(parseMinor('1.0000001')).toBe(10_000_001n);
  });

  it('trims surrounding whitespace', () => {
    expect(parseMinor('  1.5  ')).toBe(15_000_000n);
  });

  it('rejects anything the server would reject as VALIDATION', () => {
    const invalid = [
      '',
      'abc',
      '-1',
      '1.',
      '.5',
      '1.12345678', // 8 fractional digits
      '1.2.3',
      '1e5',
      'NaN',
    ];
    for (const input of invalid) {
      expect(isDecimalAmount(input), input).toBe(false);
      expect(() => parseMinor(input), input).toThrow(RangeError);
    }
  });
});

describe('isDecimalAmount', () => {
  it('accepts non-negative decimals with up to 7 fractional digits', () => {
    for (const input of ['0', '1', '12.34', '0.0000001', '250.5000000']) {
      expect(isDecimalAmount(input), input).toBe(true);
    }
  });

  it('rejects negatives, empties and excess precision', () => {
    for (const input of ['', ' ', '-0.1', '1.12345678', 'one']) {
      expect(isDecimalAmount(input), input).toBe(false);
    }
  });
});

describe('formatMinor', () => {
  it('formats integer-minor bigint as a trimmed decimal', () => {
    expect(formatMinor(0n)).toBe('0');
    expect(formatMinor(10_000_000n)).toBe('1');
    expect(formatMinor(123_400_000n)).toBe('12.34');
    expect(formatMinor(10_500_000n)).toBe('1.05');
    expect(formatMinor(1n)).toBe('0.0000001');
    expect(formatMinor(10_000_001n)).toBe('1.0000001');
    expect(formatMinor(250_017_100n)).toBe('25.00171');
  });

  it('round-trips canonical decimal strings', () => {
    const samples = ['0', '1', '12.34', '0.0000001', '250.5', '1000000.9999999'];
    for (const text of samples) {
      expect(formatMinor(parseMinor(text)), text).toBe(text);
    }
  });
});
