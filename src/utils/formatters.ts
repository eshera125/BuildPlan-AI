/**
 * Pure display formatting helpers for Russian contractor UI.
 * Does NOT perform any business calculations — formats canonical server strings only.
 */

const RU_MONTHS_SHORT = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

const RU_WEEKDAYS_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

export function formatDecimalString(
  raw: string | null | undefined,
  options?: { minDecimals?: number; maxDecimals?: number },
): string {
  if (raw === null || raw === undefined || raw === '') {
    return '—';
  }
  const trimmed = raw.trim();
  const isNegative = trimmed.startsWith('-');
  const unsigned = isNegative ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracPartRaw = ''] = unsigned.split('.');

  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');

  let frac = fracPartRaw;
  if (options?.maxDecimals !== undefined && frac.length > options.maxDecimals) {
    frac = frac.slice(0, options.maxDecimals);
  }
  if (options?.minDecimals !== undefined && frac.length < options.minDecimals) {
    frac = frac.padEnd(options.minDecimals, '0');
  }
  if (options?.minDecimals === undefined && frac === '') {
    return `${isNegative ? '−' : ''}${groupedInt}`;
  }
  return `${isNegative ? '−' : ''}${groupedInt}${frac ? `,${frac}` : ''}`;
}

export function formatRub(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return 'Не определено';
  }
  return `${formatDecimalString(raw, { minDecimals: 2, maxDecimals: 2 })}\u00A0₽`;
}

export function formatPct(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return 'Не определена';
  }
  return `${formatDecimalString(raw, { minDecimals: 2, maxDecimals: 2 })}\u00A0%`;
}

export function formatRuDate(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const parts = iso.split('-');
  if (parts.length !== 3) {
    return iso;
  }
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
}

export function formatShortCalendarLabel(iso: string): {
  day: string;
  weekday: string;
  month: string;
} {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return {
    day: String(d).padStart(2, '0'),
    weekday: RU_WEEKDAYS_SHORT[dt.getUTCDay()],
    month: RU_MONTHS_SHORT[m - 1] ?? '',
  };
}

export function formatRuTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return iso;
  }
  return dt.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatTaxLabel(
  taxBasis: 'without_vat' | 'with_vat' | 'with_vat_20' | undefined,
  vatRatePct?: string | null,
): string {
  if (!taxBasis || taxBasis === 'without_vat') {
    return 'Без НДС';
  }
  const rate = vatRatePct?.trim() || '20';
  return `С НДС ${rate}%`;
}

