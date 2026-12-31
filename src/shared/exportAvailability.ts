import type { ExportMode, ExportScale, MvpScheduleSnapshot } from './mvpContracts.js';

/** Never extrapolate missing intervals or present unknown workforce as zero.
 * The monthly Gantt uses its own axis; workforce summaries depend on day data. */
export function scheduleExportIssue(
  schedule: MvpScheduleSnapshot,
  mode: ExportMode,
  scale: ExportScale,
): { code: string; message: string } | null {
  if (mode !== 'contract' && mode !== 'production') return null;
  const lastDay = schedule.dailyLoad.at(-1)?.date;
  // An empty preliminary/invalid calculation can still be exported as a draft.
  // When the engine did calculate an axis, it must reach its declared end.
  const end = [schedule.workFinishDate, schedule.contractualFinishDate]
    .reduce<string>((latest, date) => date && date > latest ? date : latest, schedule.plannedStartDate);
  const calculated = !!lastDay || !!schedule.workFinishDate || schedule.dailyLoadTruncated;
  const monthlyIncomplete = calculated && (schedule.monthsAxis.at(-1) ?? '') < end.slice(0, 7);
  const missingDays = schedule.dailyLoadTruncated || (calculated && (!lastDay || lastDay < end));
  const shorten = 'Проверьте даты в редактируемой копии и пересчитайте график в пределах поддерживаемого периода.';
  if (scale === 'months') {
    if (monthlyIncomplete) return {
      code: 'MONTH_SCALE_TRUNCATED',
      message: 'В этом снимке месячная шкала заканчивается раньше конца графика. ' + shorten,
    };
    if (mode === 'production' && missingDays) return {
      code: 'PRODUCTION_LOAD_TRUNCATED',
      message: 'Снимок не содержит данных о численности за весь период. Доступен договорной график в масштабе «Месяцы». ' + shorten,
    };
  } else if (missingDays) {
    const alternative = monthlyIncomplete ? shorten : mode === 'contract'
      ? 'Выберите масштаб «Месяцы».' : 'Можно выгрузить договорной график в масштабе «Месяцы». ' + shorten;
    return {
      code: 'DAY_SCALE_TRUNCATED',
      message: 'В этом снимке нет полного календаря для масштаба «Дни» или «Недели». ' + alternative,
    };
  }
  return null;
}
