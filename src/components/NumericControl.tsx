import React from 'react';
import { Minus, Plus } from 'lucide-react';

interface NumericControlProps {
  id: string;
  label: string;
  unit?: string;
  helper?: string;
  value: string | null;
  step?: number;
  min?: number;
  max?: number;
  integer?: boolean;
  nullable?: boolean;
  fallbackValueWhenEnabled?: string;
  onChange: (next: string | null) => void;
  errorText?: string;
}

function stepStringNumber(
  raw: string,
  delta: number,
  options: { min?: number; max?: number; integer?: boolean },
): string {
  const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
  const parsed = Number(normalized);
  const base = Number.isFinite(parsed) ? parsed : 0;
  let next = base + delta;
  if (options.min !== undefined && next < options.min) {
    next = options.min;
  }
  if (options.max !== undefined && next > options.max) {
    next = options.max;
  }
  if (options.integer) {
    return String(Math.round(next));
  }
  // Keep clean decimal formatting without IEEE noise
  const fixed = Number(next.toFixed(4));
  return String(fixed);
}

export const NumericControl: React.FC<NumericControlProps> = ({
  id,
  label,
  unit,
  helper,
  value,
  step = 1,
  min = 0,
  max,
  integer = false,
  nullable = false,
  fallbackValueWhenEnabled = '0',
  onChange,
  errorText,
}) => {
  const isUnknown = value === null;

  const handleStep = (direction: -1 | 1) => {
    const base = isUnknown ? fallbackValueWhenEnabled : value;
    onChange(stepStringNumber(base, direction * step, { min, max, integer }));
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextRaw = e.target.value;
    if (nextRaw.trim() === '' && nullable) {
      onChange(null);
      return;
    }
    onChange(nextRaw);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-slate-800">
          {label}
        </label>
        {nullable && (
          <button
            type="button"
            onClick={() => onChange(isUnknown ? fallbackValueWhenEnabled : null)}
            className="text-xs font-medium text-slate-500 hover:text-blue-700 underline decoration-slate-300 underline-offset-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isUnknown ? 'Задать значение' : 'Отметить как «неизвестно»'}
          </button>
        )}
      </div>

      <div className="flex items-stretch gap-1.5">
        <button
          type="button"
          aria-label={`Уменьшить: ${label}`}
          onClick={() => handleStep(-1)}
          disabled={isUnknown}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Minus className="h-4 w-4" />
        </button>

        <div className="relative flex-1 min-w-0">
          <input
            id={id}
            type="text"
            inputMode={integer ? 'numeric' : 'decimal'}
            value={isUnknown ? '' : value}
            placeholder={isUnknown ? 'Неизвестно (не равно 0)' : '0'}
            onChange={handleInputChange}
            className={`h-10 w-full rounded-md border bg-white px-3 font-mono text-sm tabular-nums text-slate-900 placeholder:font-sans placeholder:text-amber-700/80 focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700 transition-colors ${
              errorText
                ? 'border-red-400 bg-red-50/30'
                : isUnknown
                  ? 'border-amber-300 bg-amber-50/30'
                  : 'border-slate-200'
            } ${unit ? 'pr-16' : ''}`}
          />
          {unit && (
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-500">
              {unit}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-label={`Увеличить: ${label}`}
          onClick={() => handleStep(1)}
          disabled={isUnknown}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Plus className="h-4 w-4" />
        </button>
      </div>

      {errorText ? (
        <p className="text-xs text-red-700">{errorText}</p>
      ) : helper ? (
        <p className="text-xs text-slate-500">{helper}</p>
      ) : null}
    </div>
  );
};
