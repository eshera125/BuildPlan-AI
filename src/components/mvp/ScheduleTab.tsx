import { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Users } from 'lucide-react';
import type { MvpCalculationSnapshot } from '../../shared/mvpContracts';
import { formatRuDate } from '../../utils/formatters';

interface ScheduleTabProps {
  snapshot: MvpCalculationSnapshot | null;
}

const RU_MONTHS = [
  'Янв',
  'Фев',
  'Мар',
  'Апр',
  'Май',
  'Июн',
  'Июл',
  'Авг',
  'Сен',
  'Окт',
  'Ноя',
  'Дек',
];

function fmtMonth(ym: string): string {
  const [y, m] = ym.split('-');
  return `${RU_MONTHS[Number(m) - 1] ?? m} ${y}`;
}

const DAY_WINDOW_SIZE = 60;

export function ScheduleTab({ snapshot }: ScheduleTabProps) {
  const [viewMode, setViewMode] = useState<'production' | 'contract'>('production');
  const [scale, setScale] = useState<'days' | 'weeks' | 'months'>('days');
  const [dayOffset, setDayOffset] = useState(0);
  const [headcountMode, setHeadcountMode] = useState<'daily' | 'monthly'>('daily');

  const schedule = snapshot?.schedule ?? null;
  const totalDays = schedule?.dailyLoad.length ?? 0;
  const safeOffset = Math.max(0, Math.min(dayOffset, Math.max(0, totalDays - DAY_WINDOW_SIZE)));
  const pagedDays = useMemo(() => {
    if (!schedule) return [];
    return schedule.dailyLoad.slice(safeOffset, safeOffset + DAY_WINDOW_SIZE);
  }, [schedule, safeOffset]);

  const trades = useMemo(() => {
    if (!schedule) return [];
    return Array.from(new Set(schedule.scheduledOperations.map((o) => o.trade)));
  }, [schedule]);

  const timelineCols = useMemo(() => {
    if (!schedule) return [];
    if (scale === 'months') {
      return schedule.monthsAxis.map((ym) => ({
        key: ym,
        label: fmtMonth(ym),
        sub: '',
        isWeekend: false,
        isDeadline: Boolean(schedule.contractualFinishDate?.startsWith(ym)),
        dates: new Set(
          schedule.dailyLoad.filter((d) => d.date.startsWith(ym)).map((d) => d.date),
        ),
      }));
    }
    if (scale === 'weeks') {
      const cols: Array<{
        key: string;
        label: string;
        sub: string;
        isWeekend: boolean;
        isDeadline: boolean;
        dates: Set<string>;
      }> = [];
      for (let i = 0; i < schedule.dailyLoad.length; i += 7) {
        const chunk = schedule.dailyLoad.slice(i, i + 7);
        if (chunk.length === 0) continue;
        const dates = new Set(chunk.map((d) => d.date));
        cols.push({
          key: `w_${i}`,
          label: `Нед ${Math.floor(i / 7) + 1}`,
          sub: `${chunk[0].date.slice(8, 10)}.${chunk[0].date.slice(5, 7)}`,
          isWeekend: false,
          isDeadline: Boolean(
            schedule.contractualFinishDate && dates.has(schedule.contractualFinishDate),
          ),
          dates,
        });
      }
      return cols;
    }
    return pagedDays.map((d) => ({
      key: d.date,
      label: d.date.slice(8, 10),
      sub: d.date.slice(5, 7),
      isWeekend: !d.isWorkday,
      isDeadline: schedule.contractualFinishDate === d.date,
      dates: new Set([d.date]),
    }));
  }, [schedule, scale, pagedDays]);

  if (!snapshot || !schedule) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        Сначала сформируйте операции и выполните расчёт сценария.
      </div>
    );
  }

  const maxLoadScale = Math.max(schedule.peakHeadcount, schedule.totalAvailableHeadcount, 1);
  const monthlySummary = schedule.monthlyLoadSummary ?? [];
  const hasMultipleDayWindows = totalDays > DAY_WINDOW_SIZE;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Календарный график и потребность в людях</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>
              Период: <span className="font-mono text-slate-800">{formatRuDate(schedule.workStartDate)} – {formatRuDate(schedule.workFinishDate)}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Договорной срок: <span className="font-mono text-slate-800">{formatRuDate(schedule.contractualFinishDate)}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>Горизонт: {totalDays} дн. ({schedule.monthsAxis.length} мес.) · снимок {snapshot.id.slice(0, 12)}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setViewMode('production')}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                viewMode === 'production' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Рабочий вид (операции)
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode('contract');
                setScale('months');
              }}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium ${
                viewMode === 'contract' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Договорной вид (разделы)
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(['days', 'weeks', 'months'] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setScale(sc)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium ${
                  scale === sc ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {sc === 'days' ? 'Дни' : sc === 'weeks' ? 'Недели' : 'Месяцы'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Period Window Navigation for >60 day projects */}
      {hasMultipleDayWindows && (scale === 'days' || headcountMode === 'daily') && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs">
          <span className="text-slate-600">
            Окно по дням:{' '}
            <strong className="font-mono text-slate-900">
              {formatRuDate(pagedDays[0]?.date)} – {formatRuDate(pagedDays[pagedDays.length - 1]?.date)}
            </strong>{' '}
            (дни {safeOffset + 1}–{Math.min(totalDays, safeOffset + DAY_WINDOW_SIZE)} из {totalDays})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safeOffset === 0}
              onClick={() => setDayOffset(Math.max(0, safeOffset - DAY_WINDOW_SIZE))}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> −60 дн.
            </button>
            <button
              type="button"
              disabled={safeOffset + DAY_WINDOW_SIZE >= totalDays}
              onClick={() => setDayOffset(Math.min(Math.max(0, totalDays - DAY_WINDOW_SIZE), safeOffset + DAY_WINDOW_SIZE))}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              +60 дн. <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* GANTT CHART */}
      <div className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <CalendarDays className="h-4 w-4 text-blue-700" />
            {viewMode === 'production'
              ? 'Производственный Гант (рабочие интервалы, фронты, бригады)'
              : 'Договорной укрупнённый Гант (из того же расчётного снимка, без внутренних затрат)'}
          </div>
          <div className="flex items-center gap-4 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-4 rounded-sm bg-blue-700" /> Работа
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-4 rounded-sm bg-blue-300" /> Частичный период
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2.5 w-4 rounded-sm border border-rose-500 bg-rose-50" /> Договорной срок
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="sticky left-0 z-10 min-w-[260px] border-r border-slate-200 bg-slate-50 px-4 py-2.5">
                  {viewMode === 'production' ? 'Операция / Фронт' : 'Раздел / Этап работ'}
                </th>
                <th className="whitespace-nowrap border-r border-slate-200 px-3 py-2.5">Даты</th>
                {viewMode === 'production' && (
                  <th className="whitespace-nowrap border-r border-slate-200 px-3 py-2.5 text-center">
                    Смен / Чел.
                  </th>
                )}
                {timelineCols.map((col) => (
                  <th
                    key={col.key}
                    className={`min-w-[28px] border-r border-slate-100 px-1 py-2 text-center font-mono text-[10px] ${
                      col.isDeadline
                        ? 'bg-rose-50 text-rose-800'
                        : col.isWeekend
                          ? 'bg-slate-100 text-slate-400'
                          : 'text-slate-600'
                    }`}
                  >
                    <div>{col.label}</div>
                    {col.sub && <div className="text-[9px] text-slate-400">{col.sub}</div>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {viewMode === 'production'
                ? schedule.scheduledOperations.map((op) => {
                    const workDateSet = new Set(op.workDates);
                    return (
                      <tr key={op.operationId} className="hover:bg-slate-50/70">
                        <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{op.label}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {op.section} · {op.frontName} · {op.resourcePoolName}
                          </div>
                        </td>
                        <td className="whitespace-nowrap border-r border-slate-200 px-3 py-2.5 font-mono text-[11px] tabular-nums text-slate-700">
                          {formatRuDate(op.startDate)} – {formatRuDate(op.finishDate)}
                        </td>
                        <td className="whitespace-nowrap border-r border-slate-200 px-3 py-2.5 text-center font-mono text-[11px] tabular-nums text-slate-700">
                          {op.workShifts ?? '—'} / {op.headcount}
                        </td>
                        {timelineCols.map((col) => {
                          let active = false;
                          if (scale === 'months') {
                            active = op.activeMonths.includes(col.key);
                          } else {
                            for (const d of col.dates) {
                              if (workDateSet.has(d)) {
                                active = true;
                                break;
                              }
                            }
                          }
                          return (
                            <td
                              key={col.key}
                              className={`border-r border-slate-100 p-0.5 ${
                                col.isDeadline
                                  ? 'bg-rose-50/60'
                                  : col.isWeekend
                                    ? 'bg-slate-100/70'
                                    : ''
                              }`}
                            >
                              {active && (
                                <div
                                  title={`${op.label}: ${op.effectiveCrews} бриг. (${op.headcount} чел.)`}
                                  className="h-5 rounded-sm bg-blue-700 text-center font-mono text-[9px] leading-5 text-white"
                                >
                                  {scale === 'days' ? op.headcount : ''}
                                </div>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                : schedule.sectionRollups.map((sec) => (
                    <tr key={sec.key} className="hover:bg-slate-50/70">
                      <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-4 py-3">
                        <div className="font-semibold text-slate-900">{sec.label}</div>
                        <div className="text-[11px] text-slate-500">
                          Этапов: {sec.operationIds.length}
                          {sec.unit && sec.totalVolume ? ` · ${sec.totalVolume} ${sec.unit}` : ''}
                        </div>
                      </td>
                      <td className="whitespace-nowrap border-r border-slate-200 px-3 py-3 font-mono text-[11px] tabular-nums text-slate-700">
                        {formatRuDate(sec.startDate)} – {formatRuDate(sec.finishDate)}
                      </td>
                      {timelineCols.map((col) => {
                        let active = false;
                        let partial = false;
                        if (scale === 'months') {
                          const occ = sec.occupiedMonthIntervals.find((o) => o.month === col.key);
                          active = Boolean(occ);
                          partial = Boolean(occ?.isPartial);
                        } else {
                          const ops = schedule.scheduledOperations.filter((o) =>
                            sec.operationIds.includes(o.operationId),
                          );
                          active = ops.some((o) => o.workDates.some((wd) => col.dates.has(wd)));
                        }
                        return (
                          <td
                            key={col.key}
                            className={`border-r border-slate-100 p-1 ${
                              col.isDeadline ? 'bg-rose-50/60' : ''
                            }`}
                          >
                            {active && (
                              <div
                                className={`h-5 rounded-sm ${
                                  partial ? 'bg-blue-300' : 'bg-blue-700'
                                }`}
                              />
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>

        {/* Milestones strip */}
        {schedule.milestones.length > 0 && (
          <div className="flex flex-wrap items-center gap-4 border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">Контрольные вехи:</span>
            {schedule.milestones.map((m) => (
              <span key={m.id}>
                ◆ {m.name} — <span className="font-mono font-semibold">{formatRuDate(m.date)}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* PLANNED HEADCOUNT & DEFICIT CHART (Daily windowed or Full Multi-Year Monthly) */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-blue-700" />
            <h2 className="text-base font-bold text-slate-900">
              Плановая численность и дефицит пулов
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setHeadcountMode('daily')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                  headcountMode === 'daily' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                По дням (окно)
              </button>
              <button
                type="button"
                onClick={() => setHeadcountMode('monthly')}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium ${
                  headcountMode === 'monthly' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                По месяцам ({monthlySummary.length})
              </button>
            </div>
            <span>
              Пик: <strong className="font-mono text-slate-900">{schedule.peakHeadcount} чел.</strong> (
              {formatRuDate(schedule.peakHeadcountDate)})
            </span>
            <span>
              Доступно по пулам:{' '}
              <strong className="font-mono text-slate-900">{schedule.totalAvailableHeadcount} чел.</strong>
            </span>
            {schedule.maxDeficitHeadcount > 0 && (
              <span className="font-semibold text-amber-700">
                Макс. дефицит: {schedule.maxDeficitHeadcount} чел.
              </span>
            )}
          </div>
        </div>

        <p className="mt-1 text-xs text-slate-500">
          Плановая потребность по уникальным бригадам (без двойного бронирования) на весь горизонт объекта ({totalDays} дн.).
        </p>

        {headcountMode === 'monthly' && monthlySummary.length > 0 ? (
          <div className="mt-4 overflow-x-auto pb-2">
            <div className="flex min-w-[600px] items-end gap-2 border-b border-slate-200 pt-6" style={{ height: 180 }}>
              {monthlySummary.map((m) => {
                const barPct = Math.round((m.peakHeadcount / maxLoadScale) * 100);
                return (
                  <div
                    key={m.month}
                    title={`${fmtMonth(m.month)}: пик ${m.peakHeadcount} чел., ср. ${m.avgHeadcount} чел., раб. дней ${m.workDays}, макс. дефицит ${m.maxDeficit} чел.`}
                    className="flex min-w-[44px] flex-1 flex-col items-center justify-end"
                    style={{ height: '100%' }}
                  >
                    <div className="mb-1 font-mono text-[10px] font-semibold text-slate-700">
                      {m.peakHeadcount}
                    </div>
                    <div
                      className={`w-full rounded-t-sm ${m.maxDeficit > 0 ? 'bg-amber-500' : 'bg-slate-800'}`}
                      style={{ height: `${m.peakHeadcount > 0 ? Math.max(6, barPct) : 2}%` }}
                    />
                    <div className="mt-1 whitespace-nowrap font-mono text-[10px] text-slate-500">
                      {fmtMonth(m.month)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto pb-2">
            <div className="flex min-w-[720px] items-end gap-1 border-b border-slate-200 pt-6" style={{ height: 180 }}>
              {pagedDays.map((d) => {
                const barPct = Math.round((d.totalHeadcount / maxLoadScale) * 100);
                const defPct = Math.round((d.deficitHeadcount / maxLoadScale) * 100);
                return (
                  <div
                    key={d.date}
                    title={`${formatRuDate(d.date)}: план ${d.totalHeadcount} чел., доступно ${d.availableHeadcount} чел., дефицит ${d.deficitHeadcount} чел.`}
                    className="flex flex-1 flex-col items-center justify-end"
                    style={{ height: '100%' }}
                  >
                    {d.deficitHeadcount > 0 && (
                      <div
                        className="w-full rounded-t-sm bg-amber-400"
                        style={{ height: `${Math.max(4, defPct)}%` }}
                      />
                    )}
                    <div
                      className={`w-full ${d.deficitHeadcount > 0 ? '' : 'rounded-t-sm'} ${
                        d.totalHeadcount > 0 ? 'bg-slate-800' : d.isWorkday ? 'bg-slate-100' : 'bg-slate-50'
                      }`}
                      style={{ height: `${d.totalHeadcount > 0 ? Math.max(6, barPct) : 2}%` }}
                    />
                    <div className="mt-1 font-mono text-[9px] text-slate-400">
                      {d.date.slice(8, 10)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Peak by trade summary */}
        {trades.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-6 text-xs text-slate-600">
            {trades.map((trade) => {
              const maxTrade = schedule.dailyLoad.reduce(
                (acc, d) => Math.max(acc, d.byTrade[trade] ?? 0),
                0,
              );
              return (
                <div key={trade}>
                  <span className="text-slate-500">{trade}:</span>{' '}
                  <span className="font-mono font-semibold text-slate-900">до {maxTrade} чел.</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
