import React from 'react';
import type { P0EconomicsResult, PaymentMode, SupplyMode } from '../shared/contracts';
import { formatPct, formatRub } from '../utils/formatters';

interface EconomicsTableProps {
  economics: P0EconomicsResult;
  paymentMode: PaymentMode;
  supplyMode: SupplyMode;
  reservePct: string;
  targetMarginPct: string;
}

interface RowItem {
  label: string;
  note?: string;
  value: string;
  emphasize?: boolean;
  muted?: boolean;
  tone?: 'default' | 'positive' | 'negative' | 'warning';
}

export const EconomicsTable: React.FC<EconomicsTableProps> = ({
  economics,
  paymentMode,
  supplyMode,
  reservePct,
  targetMarginPct,
}) => {
  const rows: RowItem[] = [
    {
      label: 'Выручка по работам (R_work)',
      note: 'Объём × договорная расценка за единицу',
      value: formatRub(economics.revenueWork),
    },
    {
      label: 'Выручка по материалам (R_material)',
      note:
        supplyMode === 'customer_supplied'
          ? `Давальческие материалы исключены из выручки (справочно: ${formatRub(economics.informationalCustomerMaterial)})`
          : supplyMode === 'works_only'
            ? 'Режим «Только работы»'
            : 'Поставка подрядчика по договору',
      value: formatRub(economics.revenueMaterial),
    },
    {
      label: 'Итого договорная выручка (R)',
      value: formatRub(economics.revenueTotal),
      emphasize: true,
    },
    {
      label:
        paymentMode === 'piecework'
          ? 'Сдельный труд (C_piece)'
          : 'Штатный ФОТ (C_salary)',
      note:
        paymentMode === 'piecework'
          ? 'Объём × внутренняя сдельная ставка; ФОТ не дублируется'
          : 'Пропорционально календарным дням закрепления в каждом месяце',
      value:
        paymentMode === 'piecework'
          ? formatRub(economics.costPiecework)
          : formatRub(economics.costSalary),
      tone:
        (paymentMode === 'piecework'
          ? economics.costPiecework
          : economics.costSalary) === null
          ? 'warning'
          : 'default',
    },
    {
      label: 'Закупка материалов подрядчиком (C_material)',
      note:
        supplyMode === 'customer_supplied'
          ? 'Давальческие материалы = 0,00 ₽ в закупке подрядчика'
          : supplyMode === 'works_only'
            ? 'Без материалов'
            : 'Внутренняя закупочная цена (не равна цене для заказчика)',
      value: formatRub(economics.costMaterial),
      tone: economics.costMaterial === null ? 'warning' : 'default',
    },
    {
      label: 'Накладные расходы (C_overhead)',
      note: `Фикс. ${formatRub(economics.costOverheadFixed)} + временные ${formatRub(economics.costOverheadTime)}`,
      value: formatRub(economics.costOverheadTotal),
      tone: economics.costOverheadTotal === null ? 'warning' : 'default',
    },
    {
      label: 'Прочие прямые расходы (C_other)',
      note: 'Мобилизация, проживание, инструмент (если указаны)',
      value: formatRub(economics.costOther),
      muted: economics.costOther === '0.00',
    },
    {
      label: `Резерв (${reservePct}% от базы затрат)`,
      note:
        economics.costBaseBeforeReserve !== null
          ? `База до резерва: ${formatRub(economics.costBaseBeforeReserve)}`
          : `Известные статьи сейчас: ${formatRub(economics.knownCostSubtotal)}`,
      value: formatRub(economics.costReserve),
    },
    {
      label: 'Итого внутренняя себестоимость (C)',
      note:
        economics.costTotal === null
          ? `Неполный расчёт — сумма известных статей: ${formatRub(economics.knownCostSubtotal)}`
          : undefined,
      value: formatRub(economics.costTotal),
      emphasize: true,
      tone: economics.costTotal === null ? 'warning' : 'default',
    },
    {
      label: 'Прибыль по операции (P = R − C)',
      value: formatRub(economics.profit),
      emphasize: true,
      tone:
        economics.profit === null
          ? 'warning'
          : economics.profit.startsWith('-')
            ? 'negative'
            : 'positive',
    },
    {
      label: 'Маржа (P / R) · Наценка (P / C)',
      note: 'Маржа считается к выручке; наценка к себестоимости показана отдельно',
      value: `${formatPct(economics.marginPct)} · ${formatPct(economics.markupPct)}`,
    },
    {
      label: `Требуемая цена договора при марже ${targetMarginPct}%`,
      note:
        economics.priceDeltaToTarget !== null
          ? `Отклонение от текущей цены (Δ): ${
              economics.priceDeltaToTarget.startsWith('-') ? '' : '+'
            }${formatRub(economics.priceDeltaToTarget)}`
          : 'Формула R_target = C / (1 − m)',
      value: formatRub(economics.requiredContractPrice),
    },
  ];

  const toneClass = (tone?: RowItem['tone']) => {
    switch (tone) {
      case 'positive':
        return 'text-emerald-700';
      case 'negative':
        return 'text-red-700';
      case 'warning':
        return 'text-amber-700';
      default:
        return 'text-slate-900';
    }
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
            <th className="py-2.5 pr-4 font-medium">Статья расчёта</th>
            <th className="py-2.5 pl-4 text-right font-medium whitespace-nowrap">
              Сумма / показатель
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => (
            <tr
              key={row.label}
              className={row.emphasize ? 'bg-slate-50/80' : 'hover:bg-slate-50/50'}
            >
              <td className="py-2.5 pr-4 align-top">
                <div
                  className={
                    row.emphasize
                      ? 'font-semibold text-slate-900'
                      : row.muted
                        ? 'text-slate-500'
                        : 'text-slate-800'
                  }
                >
                  {row.label}
                </div>
                {row.note && (
                  <div className="mt-0.5 text-xs text-slate-500">{row.note}</div>
                )}
              </td>
              <td
                className={`py-2.5 pl-4 text-right align-top font-mono tabular-nums whitespace-nowrap ${
                  row.emphasize ? 'font-semibold' : 'font-medium'
                } ${toneClass(row.tone)}`}
              >
                {row.value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-slate-500">
        Правило округления: {economics.roundingRule}. Налоговая база:{' '}
        {economics.taxBasis === 'without_vat' ? 'без НДС' : 'с НДС 20%'}.
      </p>
    </div>
  );
};
