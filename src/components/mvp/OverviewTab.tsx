import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type {
  BaselineRecord,
  EstimateVersion,
  ProjectRecord,
  ScenarioRecord,
} from '../../shared/mvpContracts';
import { formatPct, formatRuDate, formatRub, formatTaxLabel } from '../../utils/formatters';

interface OverviewTabProps {
  project: ProjectRecord;
  activeEstimate: EstimateVersion | null;
  activeScenario: ScenarioRecord | null;
  activeBaseline: BaselineRecord | null;
  onNavigate: (tab: string) => void;
}

export function OverviewTab({
  project,
  activeEstimate,
  activeScenario,
  activeBaseline,
  onNavigate,
}: OverviewTabProps) {
  const snap = activeScenario?.latestSnapshot ?? null;
  const baseSnap = activeBaseline?.snapshot ?? null;

  const hasDataGap =
    !snap ||
    snap.status !== 'complete' ||
    snap.economics.costTotal === null ||
    snap.economics.marginPct === null ||
    snap.economics.isRevenueReconciled === false ||
    snap.allocationAudit.unbalancedCount > 0;

  const marginNum = snap?.economics.marginPct !== null && snap?.economics.marginPct !== undefined
    ? Number(snap.economics.marginPct)
    : null;
  const targetMarginNum = activeScenario ? Number(activeScenario.targetMarginPct) : 20;

  const takeDecision = !snap
    ? null
    : hasDataGap
      ? {
          tone: 'border-amber-200 bg-amber-50 text-amber-900',
          verdict: 'Решение не подтверждено — заполните пропуски',
          detail:
            snap.economics.isRevenueReconciled === false
              ? 'Выручка модели не сходится со сметой.'
              : snap.allocationAudit.unbalancedCount > 0
                ? `Нераспределённые или несбалансированные строки сметы (${snap.allocationAudit.unbalancedCount}).`
                : 'Отсутствуют нормы выработки, ставки или закупочные цены материалов.',
        }
      : marginNum !== null && marginNum >= targetMarginNum && snap.schedule.meetsDeadline !== false
        ? {
            tone: 'border-emerald-200 bg-emerald-50 text-emerald-900',
            verdict: 'Объект выгоден и выполним в срок',
            detail: `Маржа ${formatPct(snap.economics.marginPct)} ≥ цели ${activeScenario?.targetMarginPct}%, срок соблюдается.`,
          }
        : {
            tone: 'border-rose-200 bg-rose-50 text-rose-900',
            verdict: 'Требуется корректировка цены или состава бригад',
            detail:
              snap.schedule.meetsDeadline === false
                ? `Просрочка +${snap.schedule.calendarDelayDays} кал. дн. и/или маржа ${formatPct(snap.economics.marginPct)} ниже цели ${activeScenario?.targetMarginPct}%.`
                : `Маржа ${formatPct(snap.economics.marginPct)} ниже целевой (${activeScenario?.targetMarginPct}%).`,
          };

  const statusTone =
    snap?.status === 'complete'
      ? 'text-emerald-800 bg-emerald-50 border-emerald-200'
      : snap?.status === 'preliminary'
        ? 'text-amber-800 bg-amber-50 border-amber-200'
        : 'text-rose-800 bg-rose-50 border-rose-200';

  const StatusIcon =
    snap?.status === 'complete'
      ? CheckCircle2
      : snap?.status === 'preliminary'
        ? AlertTriangle
        : XCircle;

  const taxLabel = formatTaxLabel(
    activeScenario?.taxBasis ?? project.taxBasis,
    activeScenario?.vatRatePct ?? project.vatRatePct,
  );

  return (
    <div className="space-y-8">
      {/* Header summary */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{project.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>Шифр: {project.code || '—'}</span>
            <span aria-hidden="true">·</span>
            <span>
              Смета: {activeEstimate ? `v${activeEstimate.versionNumber} (${activeEstimate.status === 'confirmed' ? 'подтверждена' : 'черновик'})` : 'не загружена'}
            </span>
            <span aria-hidden="true">·</span>
            <span>Сценарий: {activeScenario?.name ?? '—'}</span>
            <span aria-hidden="true">·</span>
            <span>{taxLabel}</span>
          </div>
        </div>

        {snap && (
          <div
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold ${statusTone}`}
          >
            <StatusIcon className="h-4 w-4 shrink-0" />
            <span>{snap.statusLabel}</span>
          </div>
        )}
      </div>

      {!snap ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <p className="text-sm text-slate-600">
            У этого объекта ещё нет рассчитанного сценария. Загрузите смету Excel или добавьте производственные операции.
          </p>
          <div className="mt-4 flex justify-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('estimate')}
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Импортировать смету
            </button>
            <button
              type="button"
              onClick={() => onNavigate('operations')}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Перейти к работам
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Quick 4-question decision banner for the contractor */}
          {takeDecision && (
            <div className={`rounded-xl border p-4 ${takeDecision.tone}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold">{takeDecision.verdict}</div>
                  <div className="mt-0.5 text-xs opacity-90">{takeDecision.detail}</div>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  {snap.economics.priceDeltaToTarget !== null && (
                    <div>
                      <span className="opacity-75">Корректировка цены к цели:</span>{' '}
                      <strong className="font-mono tabular-nums">
                        {Number(snap.economics.priceDeltaToTarget) > 0 ? '+' : ''}
                        {formatRub(snap.economics.priceDeltaToTarget)}
                      </strong>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('economics')}
                    className="rounded-lg border border-current/25 bg-white/80 px-3 py-1.5 font-semibold text-slate-900 hover:bg-white"
                  >
                    Подобрать бригады и цену
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 4-column primary KPI strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Договорная выручка ({taxLabel})</div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatRub(snap.economics.revenueTotal)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                Работы: <span className="font-mono tabular-nums">{formatRub(snap.economics.revenueWork)}</span>
                {snap.economics.isRevenueReconciled === false && (
                  <span className="ml-1.5 font-semibold text-rose-700">· расхождение со сметой</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">
                {snap.economics.costTotal ? 'Расчётная себестоимость' : 'Известные затраты (неполный расчёт)'}
              </div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {snap.economics.costTotal
                  ? formatRub(snap.economics.costTotal)
                  : formatRub(snap.economics.knownCostSubtotal)}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                {snap.economics.profit !== null ? (
                  <>
                    Прибыль:{' '}
                    <span
                      className={`font-mono font-semibold tabular-nums ${
                        Number(snap.economics.profit) < 0 ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatRub(snap.economics.profit)} ({formatPct(snap.economics.marginPct)})
                    </span>
                  </>
                ) : (
                  <span className="font-medium text-amber-700">
                    Прибыль и маржа не определены до заполнения пропусков
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Прогнозный срок окончания</div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {formatRuDate(snap.schedule.workFinishDate)}
              </div>
              <div className="mt-2 text-xs">
                {snap.schedule.meetsDeadline === true && (
                  <span className="font-medium text-emerald-700">
                    В договорной срок ({formatRuDate(snap.schedule.contractualFinishDate)})
                  </span>
                )}
                {snap.schedule.meetsDeadline === false && (
                  <span className="font-medium text-rose-700">
                    Просрочка +{snap.schedule.calendarDelayDays} кал. дн. от{' '}
                    {formatRuDate(snap.schedule.contractualFinishDate)}
                  </span>
                )}
                {snap.schedule.meetsDeadline === null && (
                  <span className="text-slate-500">
                    Договорной срок: {formatRuDate(snap.schedule.contractualFinishDate)}
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="text-xs font-medium text-slate-500">Пиковая численность</div>
              <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-slate-900">
                {snap.schedule.peakHeadcount} чел.
              </div>
              <div className="mt-2 text-xs text-slate-500">
                {snap.schedule.maxDeficitHeadcount > 0 ? (
                  <span className="font-medium text-amber-700">
                    Пиковый дефицит пулов: {snap.schedule.maxDeficitHeadcount} чел.
                  </span>
                ) : (
                  <span>
                    Доступно в пулах: {snap.schedule.totalAvailableHeadcount} чел. · пик{' '}
                    {formatRuDate(snap.schedule.peakHeadcountDate)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Section breakdown + Baseline comparison */}
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <div className="rounded-xl border border-slate-200 bg-white">
                <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                  <h2 className="text-base font-bold text-slate-900">Сводка по разделам работ</h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('schedule')}
                    className="text-xs font-semibold text-blue-700 hover:underline"
                  >
                    Открыть Гант
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-100 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-5 py-2.5">Раздел</th>
                        <th className="px-4 py-2.5">Период</th>
                        <th className="px-4 py-2.5 text-right">Выручка</th>
                        <th className="px-5 py-2.5 text-right">Прямые затраты</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {snap.schedule.sectionRollups.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-5 py-6 text-center text-xs text-slate-500">
                            Операции ещё не сформированы.
                          </td>
                        </tr>
                      ) : (
                        snap.schedule.sectionRollups.map((sec) => (
                          <tr key={sec.key} className="hover:bg-slate-50">
                            <td className="px-5 py-3 font-medium text-slate-900">
                              {sec.label}
                              <span className="ml-2 text-xs font-normal text-slate-500">
                                ({sec.operationIds.length} оп.)
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular-nums text-slate-700">
                              {formatRuDate(sec.startDate)} – {formatRuDate(sec.finishDate)}
                            </td>
                            <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-900">
                              {formatRub(sec.contractRevenue)}
                            </td>
                            <td className="whitespace-nowrap px-5 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                              {sec.internalDirectCost ? formatRub(sec.internalDirectCost) : 'Неполные данные'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="space-y-6 lg:col-span-5">
              {/* Baseline comparison */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-slate-900">Базовый план</h2>
                  <button
                    type="button"
                    onClick={() => onNavigate('export')}
                    className="text-xs font-semibold text-blue-700 hover:underline"
                  >
                    Экспорт ГПР
                  </button>
                </div>
                {activeBaseline && baseSnap ? (
                  <div className="mt-3 space-y-2 text-xs text-slate-700">
                    <div className="font-semibold text-slate-900">{activeBaseline.title}</div>
                    <div className="flex justify-between border-t border-slate-100 pt-2">
                      <span className="text-slate-500">Окончание (база / текущий):</span>
                      <span className="font-mono tabular-nums">
                        {formatRuDate(baseSnap.schedule.workFinishDate)} /{' '}
                        {formatRuDate(snap.schedule.workFinishDate)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Прибыль (база / текущий):</span>
                      <span className="font-mono tabular-nums">
                        {formatRub(baseSnap.economics.profit)} / {formatRub(snap.economics.profit)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Пик людей (база / текущий):</span>
                      <span className="font-mono tabular-nums">
                        {baseSnap.schedule.peakHeadcount} / {snap.schedule.peakHeadcount} чел.
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-500">
                    Базовый план ещё не утверждён. Перейдите в «Экономика и сценарии», чтобы зафиксировать утверждённый снимок.
                  </p>
                )}
              </div>

              {/* Data quality & Diagnostics */}
              <div className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-base font-bold text-slate-900">Качество данных и диагностика</h2>
                {snap.missingFields.length > 0 && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <div className="font-semibold">
                      Незаполненные поля ({snap.missingFields.length}):
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {snap.missingFields.slice(0, 6).map((m) => (
                        <li key={m.field}>{m.label}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {snap.diagnostics.length === 0 ? (
                  <p className="mt-3 text-xs text-emerald-700">
                    Критических предупреждений нет. Все нормы, ставки и зависимости подтверждены.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-2 text-xs">
                    {snap.diagnostics.slice(0, 6).map((d, idx) => (
                      <li key={`${d.code}_${idx}`} className="flex items-start gap-2 text-slate-700">
                        {d.severity === 'error' ? (
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-600" />
                        ) : d.severity === 'warning' ? (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                        ) : (
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                        )}
                        <span>{d.message}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
                  Пояснения: маржа = прибыль / выручка · выработка = объём на бригаду за смену · пиковая численность = максимум уникальных работников в один день.
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
