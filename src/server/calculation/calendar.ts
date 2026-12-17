import type { ScheduledDayLoad, WorkWeekMode } from '../../shared/contracts.js';
import { ExactDecimal, type ExactDecimalValue, formatTrimmedDecimal } from './decimalUtils.js';

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_HORIZON_DAYS = 1825; // 5 years safety cap against runaway schedules
const MAX_DAILY_LOAD_EXPORT_DAYS = 180; // UI preview cap for very long operations

export function isValidIsoDate(iso: string): boolean {
  if (!ISO_DATE_PATTERN.test(iso)) {
    return false;
  }
  const [yStr, mStr, dStr] = iso.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseUtcDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatUtcDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addCalendarDays(iso: string, days: number): string {
  const dt = parseUtcDate(iso);
  dt.setUTCDate(dt.getUTCDate() + days);
  return formatUtcDate(dt);
}

/**
 * Signed difference in calendar days: endIso - startIso.
 * Returns 0 when dates are equal, positive when endIso is after startIso.
 */
export function diffCalendarDays(startIso: string, endIso: string): number {
  const startMs = parseUtcDate(startIso).getTime();
  const endMs = parseUtcDate(endIso).getTime();
  return Math.round((endMs - startMs) / 86_400_000);
}

/**
 * Inclusive calendar day count between startIso and endIso.
 */
export function inclusiveCalendarDays(startIso: string, endIso: string): number {
  return diffCalendarDays(startIso, endIso) + 1;
}

export function daysInCalendarMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

/**
 * Returns true if the ISO date is a working day under the specified work week and holiday set.
 * Monday = 1 ... Sunday = 7.
 */
export function isWorkingDay(
  iso: string,
  workWeekDays: WorkWeekMode,
  holidaysSet: ReadonlySet<string>,
): boolean {
  if (holidaysSet.has(iso)) {
    return false;
  }
  const dt = parseUtcDate(iso);
  const jsDay = dt.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
  const isoWeekday = jsDay === 0 ? 7 : jsDay;
  return isoWeekday <= workWeekDays;
}

/**
 * Exact pro-rata month fraction over [startIso, endIso] inclusive per docs/CALCULATIONS.md §4:
 * Σ (assigned_calendar_days_in_month / calendar_days_in_month).
 */
export function computeProRataMonthFraction(
  startIso: string,
  endIso: string,
): ExactDecimalValue {
  if (diffCalendarDays(startIso, endIso) < 0) {
    return new ExactDecimal(0);
  }
  const start = parseUtcDate(startIso);
  const end = parseUtcDate(endIso);

  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1; // 1..12
  const endYear = end.getUTCFullYear();
  const endMonth = end.getUTCMonth() + 1;

  let totalFraction = new ExactDecimal(0);

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const dim = daysInCalendarMonth(year, month);
    const firstDayOfMonth = new Date(Date.UTC(year, month - 1, 1));
    const lastDayOfMonth = new Date(Date.UTC(year, month - 1, dim));

    const segStart = start > firstDayOfMonth ? start : firstDayOfMonth;
    const segEnd = end < lastDayOfMonth ? end : lastDayOfMonth;

    const segDays = Math.round((segEnd.getTime() - segStart.getTime()) / 86_400_000) + 1;
    if (segDays > 0) {
      totalFraction = totalFraction.plus(new ExactDecimal(segDays).div(dim));
    }

    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return totalFraction;
}

export interface SingleOperationScheduleInput {
  plannedStartDate: string;
  materialDeliveryDate: string | null;
  contractualFinishDate: string | null;
  workWeekDays: WorkWeekMode;
  holidays: string[];
  volume: ExactDecimalValue;
  effectiveCrews: number;
  crewSize: number;
  effectiveOutputPerShiftPerCrew: ExactDecimalValue;
  personHoursPerUnit: ExactDecimalValue;
}

export interface SingleOperationScheduleOutput {
  workShifts: number;
  workStartDate: string | null;
  workFinishDate: string | null;
  calendarDurationDays: number | null;
  dailyLoad: ScheduledDayLoad[];
  dailyLoadTruncated: boolean;
  shiftedByNonWorkday: boolean;
  shiftedByMilestone: boolean;
  horizonExceeded: boolean;
}

export function scheduleSingleOperation(
  params: SingleOperationScheduleInput,
): SingleOperationScheduleOutput {
  const {
    plannedStartDate,
    materialDeliveryDate,
    contractualFinishDate,
    workWeekDays,
    holidays,
    volume,
    effectiveCrews,
    crewSize,
    effectiveOutputPerShiftPerCrew,
    personHoursPerUnit,
  } = params;

  const holidaysSet = new Set(holidays);
  const dailyCapacity = effectiveOutputPerShiftPerCrew.mul(effectiveCrews);
  const headcount = effectiveCrews * crewSize;

  if (volume.eq(0)) {
    return {
      workShifts: 0,
      workStartDate: null,
      workFinishDate: null,
      calendarDurationDays: 0,
      dailyLoad: [],
      dailyLoadTruncated: false,
      shiftedByNonWorkday: false,
      shiftedByMilestone: false,
      horizonExceeded: false,
    };
  }

  const earliestAllowedStart =
    materialDeliveryDate && diffCalendarDays(plannedStartDate, materialDeliveryDate) > 0
      ? materialDeliveryDate
      : plannedStartDate;

  const shiftedByMilestone = earliestAllowedStart !== plannedStartDate;

  let remainingVolume = volume;
  let cursor = earliestAllowedStart;
  let scannedDays = 0;
  let workShifts = 0;
  let workStartDate: string | null = null;
  let workFinishDate: string | null = null;

  const workDayMap = new Map<
    string,
    { activeCrews: number; headcount: number; plannedVolume: string; productiveHours: string }
  >();

  while (remainingVolume.gt(0)) {
    if (scannedDays >= MAX_HORIZON_DAYS) {
      return {
        workShifts,
        workStartDate,
        workFinishDate,
        calendarDurationDays: null,
        dailyLoad: [],
        dailyLoadTruncated: false,
        shiftedByNonWorkday: false,
        shiftedByMilestone,
        horizonExceeded: true,
      };
    }

    if (isWorkingDay(cursor, workWeekDays, holidaysSet)) {
      const doneToday = remainingVolume.gt(dailyCapacity) ? dailyCapacity : remainingVolume;
      const hoursToday = doneToday.mul(personHoursPerUnit);

      if (workStartDate === null) {
        workStartDate = cursor;
      }
      workFinishDate = cursor;
      workShifts += 1;
      remainingVolume = remainingVolume.minus(doneToday);

      workDayMap.set(cursor, {
        activeCrews: effectiveCrews,
        headcount,
        plannedVolume: formatTrimmedDecimal(doneToday, 3),
        productiveHours: formatTrimmedDecimal(hoursToday, 2),
      });
    }

    cursor = addCalendarDays(cursor, 1);
    scannedDays += 1;
  }

  const shiftedByNonWorkday =
    workStartDate !== null && diffCalendarDays(earliestAllowedStart, workStartDate) > 0;

  const calendarDurationDays =
    workStartDate && workFinishDate ? inclusiveCalendarDays(workStartDate, workFinishDate) : 0;

  // Build daily timeline from plannedStartDate to max(workFinishDate, contractualFinishDate)
  let visualEnd = workFinishDate ?? plannedStartDate;
  if (contractualFinishDate && diffCalendarDays(visualEnd, contractualFinishDate) > 0) {
    visualEnd = contractualFinishDate;
  }

  const totalSpanDays = inclusiveCalendarDays(plannedStartDate, visualEnd);
  const dailyLoadTruncated = totalSpanDays > MAX_DAILY_LOAD_EXPORT_DAYS;
  const daysToRender = Math.min(totalSpanDays, MAX_DAILY_LOAD_EXPORT_DAYS);

  const dailyLoad: ScheduledDayLoad[] = [];
  for (let i = 0; i < daysToRender; i += 1) {
    const iso = addCalendarDays(plannedStartDate, i);
    const workEntry = workDayMap.get(iso);
    const isWait =
      materialDeliveryDate !== null && diffCalendarDays(iso, materialDeliveryDate) > 0;
    dailyLoad.push({
      date: iso,
      isWorkday: isWorkingDay(iso, workWeekDays, holidaysSet),
      isMilestoneWait: isWait,
      activeCrews: workEntry ? workEntry.activeCrews : 0,
      headcount: workEntry ? workEntry.headcount : 0,
      plannedVolume: workEntry ? workEntry.plannedVolume : '0',
      productiveHours: workEntry ? workEntry.productiveHours : '0',
    });
  }

  return {
    workShifts,
    workStartDate,
    workFinishDate,
    calendarDurationDays,
    dailyLoad,
    dailyLoadTruncated,
    shiftedByNonWorkday,
    shiftedByMilestone,
    horizonExceeded: false,
  };
}
