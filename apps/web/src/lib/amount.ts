/**
 * Decimal-string <-> integer-minor conversion at the UI edge. Money never
 * becomes a float: inputs are validated strings, arithmetic is bigint, and
 * the wire only ever carries integer-minor strings (or decimal strings the
 * server parses itself). Mirrors the server's `parseUnits`: 1 unit = 10^7.
 */
export const MINOR_SCALE = 10_000_000n;
const MINOR_DECIMALS = 7;
const DECIMAL_PATTERN = /^\d+(\.\d{1,7})?$/;

/** True for a non-negative decimal with at most 7 fractional digits. */
export function isDecimalAmount(input: string): boolean {
  return DECIMAL_PATTERN.test(input.trim());
}

/**
 * Decimal string ("12.34") -> integer-minor bigint (123400000n).
 * Throws RangeError on anything the server would reject as VALIDATION —
 * callers validate with `isDecimalAmount` first and surface the error.
 */
export function parseMinor(input: string): bigint {
  const trimmed = input.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) {
    throw new RangeError(`invalid decimal amount: ${input}`);
  }
  const dot = trimmed.indexOf('.');
  const whole = dot === -1 ? trimmed : trimmed.slice(0, dot);
  const fraction = (dot === -1 ? '' : trimmed.slice(dot + 1)).padEnd(
    MINOR_DECIMALS,
    '0',
  );
  return BigInt(whole) * MINOR_SCALE + BigInt(fraction);
}

/**
 * Integer-minor bigint -> trimmed decimal string ("12.3400000" -> "12.34").
 * Inputs are non-negative by construction (the API never returns negative
 * money); negative values are not representable in this UI.
 */
export function formatMinor(minor: bigint): string {
  const whole = minor / MINOR_SCALE;
  const fraction = (minor % MINOR_SCALE).toString()
    .padStart(MINOR_DECIMALS, '0')
    .replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
}
