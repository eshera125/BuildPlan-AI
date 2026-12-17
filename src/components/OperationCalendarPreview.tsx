import React from 'react';
import type { P0ScheduleResult } from '../shared/contracts';
import { formatRuDate, formatShortCalendarLabel } from '../utils/formatters';

interface OperationCalendarPreviewProps {
  schedule: P0ScheduleResult;
  unit: string;
  materialDeliveryDate: string | null;
}

export const OperationCalendarPreview: React.FC<OperationCalendarPreviewProps> = ({
  schedule,
  unit,
  materialDeliveryDate,
}) => {
  const {
    dailyLoad,
    contractualFinishDate,
    workStartDate,
    workFinishDate,
    dailyLoadTruncated,
  } = schedule;

  if (dailyLoad.length === 0) {
    return (
      <div className="rounded-md border border-slate-200 bg-slate-50/70 px-4 py-6 text-sm text-slate-600">
        Календарная сетка не построена: укажите положительный объём и подтверждённую норму выработки.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-slate-500">
        <span>
          Рабочий интервал:{' '}
          <strong className="font-mono font-medium text-slate-800">
            {formatRuDate(workStartDate)} — {formatRuDate(workFinishDate)}
          </strong>
          {contractualFinishDate ? (
            <>
              {' · '}Договорной срок:{' '}
              <strong className="font-mono font-medium text-slate-800">
                {formatRuDate(contractualFinishDate)}
              </strong>
            </>
          ) : null}
        </span>
        <span>
          Синий — рабочая смена · Серый — выходной/ожидание · Красная рамка — договорной дедлайн
        </span>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="inline-flex min-w-full gap-1">
          {dailyLoad.map((day) => {
            const label = formatShortCalendarLabel(day.date);
            const isActive = day.activeCrews > 0;
            const isDeadline = contractualFinishDate === day.date;
            const isOverdueDay =
              isActive &&
              contractualFinishDate !== null &&
              day.date > contractualFinishDate;
            const isDeliveryMilestone = materialDeliveryDate === day.date;

            let cellStyle = 'bg-slate-100 text-slate-400 border-slate-200/80';
            if (isActive && isOverdueDay) {
              cellStyle = 'bg-red-50 text-red-900 border-red-300';
            } else if (isActive) {
              cellStyle = 'bg-blue-50 text-blue-950 border-blue-200';
            } else if (day.isMilestoneWait) {
              cellStyle = 'bg-amber-50/60 text-amber-800 border-amber-200/80';
            }

            return (
              <div
                key={day.date}
                title={`${formatRuDate(day.date)} (${label.weekday}): ${
                  isActive
                    ? `${day.headcount} чел. (${day.activeCrews} бриг.), объём ${day.plannedVolume} ${unit}, ${day.productiveHours} чел.-ч`
                    : day.isMilestoneWait
                      ? 'Ожидание вехи поставки / фронта'
                      : day.isWorkday
                        ? 'Рабочий день без назначения'
                        : 'Выходной / праздник'
                }`}
                className={`flex w-12 shrink-0 flex-col items-center justify-between rounded border px-1 py-1.5 text-center ${cellStyle} ${
                  isDeadline ? 'ring-2 ring-red-600 ring-offset-1' : ''
                }`}
              >
                <span className="text-[10px] leading-none opacity-75">
                  {label.weekday}
                </span>
                <span className="mt-1 font-mono text-xs font-semibold tabular-nums leading-none">
                  {label.day}
                </span>
                <span className="text-[10px] leading-none opacity-70">{label.month}</span>
                <span className="mt-1.5 font-mono text-[11px] font-medium tabular-nums leading-none">
                  {isActive ? `${day.headcount}ч` : isDeliveryMilestone ? 'Веха' : '—'}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {dailyLoadTruncated && (
        <p className="text-xs text-slate-500">
          В предварительной ленте P0 показаны первые 180 календарных дней; расчёт срока и затрат выполнен по полному периоду.
        </p>
      )}
    </div>
  );
};
