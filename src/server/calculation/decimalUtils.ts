import { Decimal as DecimalLib } from 'decimal.js';

/**
 * Dedicated deterministic Decimal configuration:
 * - 28 significant digits for intermediate exactness
 * - ROUND_HALF_UP per docs/CALCULATIONS.md §4
 */
export const ExactDecimal = DecimalLib.clone({
  precision: 28,
  rounding: DecimalLib.ROUND_HALF_UP,
});

export type ExactDecimalValue = InstanceType<typeof ExactDecimal>;

const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;

export function parseStrictDecimal(raw: string | null | undefined): ExactDecimalValue | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (normalized === '') {
    return null;
  }
  if (!DECIMAL_PATTERN.test(normalized)) {
    return null;
  }
  return new ExactDecimal(normalized);
}

export function isValidDecimalString(raw: string): boolean {
  const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
  return DECIMAL_PATTERN.test(normalized);
}

export function roundMoney(val: ExactDecimalValue): ExactDecimalValue {
  return val.toDecimalPlaces(2, ExactDecimal.ROUND_HALF_UP);
}

export function formatMoneyString(val: ExactDecimalValue): string {
  return roundMoney(val).toFixed(2);
}

export function formatFixedString(val: ExactDecimalValue, places: number): string {
  return val.toDecimalPlaces(places, ExactDecimal.ROUND_HALF_UP).toFixed(places);
}

export function formatTrimmedDecimal(val: ExactDecimalValue, maxPlaces = 4): string {
  const rounded = val.toDecimalPlaces(maxPlaces, ExactDecimal.ROUND_HALF_UP);
  return rounded.toFixed(maxPlaces).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
}
