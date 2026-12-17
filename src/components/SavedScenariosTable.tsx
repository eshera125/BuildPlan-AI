import React from 'react';
import { Trash2 } from 'lucide-react';
import type { SavedP0Scenario } from '../shared/contracts';
import {
  formatPct,
  formatRuDate,
  formatRuTimestamp,
  formatRub,
} from '../utils/formatters';

interface SavedScenariosTableProps {
  scenarios: SavedP0Scenario[];
  onLoadScenario: (scenario: SavedP0Scenario) => void;
  onDeleteScenario: (id: string) => void;
  onOpenSaveModal: () => void;
}

export const SavedScenariosTable: React.FC<SavedScenariosTableProps> = ({
  scenarios,
  onLoadScenario,
  onDeleteScenario,
  onOpenSaveModal,
}) => {
  if (scenarios.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white px-6 py-8 text-center">
        <p className="text-sm font-medium text-slate-800">
          Сохранённых снимков сценариев пока нет
        </p>
        <p className="mx-auto mt-1 max-w-xl text-sm text-slate-500">
          Измените количество бригад, режим оплаты или расценки и сохраните неизменяемый снимок — здесь появится сравнение срока, численности, себестоимости и маржи.
        </p>
        <button
          type="button"
          onClick={onOpenSaveModal}
          className="mt-4 inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
        >
          Сохранить текущий расчёт
        </button>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-xs font-medium text-slate-500">
            <th className="px-4 py-3 font-medium">Сценарий и снимок</th>
            <th className="px-3 py-3 text-right font-medium whitespace-nowrap">Бригады / люди</th>
            <th className="px-3 py-3 text-right font-medium whitespace-nowrap">Смены / окончание</th>
            <th className="px-3 py-3 text-right font-medium whitespace-nowrap">Себестоимость</th>
            <th className="px-3 py-3 text-right font-medium whitespace-nowrap">Выручка</th>
            <th className="px-3 py-3 text-right font-medium whitespace-nowrap">Маржа</th>
            <th className="px-3 py-3 font-medium whitespace-nowrap">Статус</th>
            <th className="px-4 py-3 text-right font-medium whitespace-nowrap">Действия</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {scenarios.map((scn) => {
            const statusColor =
              scn.snapshot.status === 'complete'
                ? 'text-emerald-700'
                : scn.snapshot.status === 'preliminary'
                  ? 'text-amber-700'
                  : 'text-red-700';

            return (
              <tr key={scn.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-3 align-top">
                  <div className="font-medium text-slate-900">{scn.name}</div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    {scn.input.operationName} · {formatRuTimestamp(scn.savedAt)} · хэш{' '}
                    <span className="font-mono">{scn.snapshot.inputHash.slice(0, 8)}</span>
                  </div>
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums whitespace-nowrap text-slate-800">
                  {scn.snapshot.schedule.effectiveCrews} бриг. / {scn.snapshot.schedule.peakHeadcount} чел.
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums whitespace-nowrap text-slate-800">
                  {scn.snapshot.schedule.workShifts !== null
                    ? `${scn.snapshot.schedule.workShifts} см. · ${formatRuDate(scn.snapshot.schedule.workFinishDate)}`
                    : '—'}
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums whitespace-nowrap text-slate-800">
                  {formatRub(scn.snapshot.economics.costTotal)}
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums whitespace-nowrap text-slate-800">
                  {formatRub(scn.snapshot.economics.revenueTotal)}
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums whitespace-nowrap text-slate-900">
                  {formatPct(scn.snapshot.economics.marginPct)}
                </td>
                <td className={`px-3 py-3 align-top text-xs font-medium ${statusColor}`}>
                  {scn.snapshot.statusLabel}
                </td>
                <td className="px-4 py-3 text-right align-top whitespace-nowrap">
                  <div className="inline-flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onLoadScenario(scn)}
                      className="text-xs font-medium text-blue-700 hover:text-blue-900 underline underline-offset-2 cursor-pointer"
                    >
                      Загрузить
                    </button>
                    <button
                      type="button"
                      aria-label={`Удалить сценарий ${scn.name}`}
                      onClick={() => onDeleteScenario(scn.id)}
                      className="text-slate-400 hover:text-red-700 transition-colors cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
