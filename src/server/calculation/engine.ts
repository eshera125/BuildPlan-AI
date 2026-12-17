import crypto from 'node:crypto';
import type {
  CalculationStatus,
  DiagnosticMessage,
  MissingFieldInfo,
  P0CalculationInput,
  P0CalculationSnapshot,
} from '../../shared/contracts.js';
import {
  computeProRataMonthFraction,
  daysInCalendarMonth,
  diffCalendarDays,
  isValidIsoDate,
  parseUtcDate,
  scheduleSingleOperation,
} from './calendar.js';
import {
  ExactDecimal,
  type ExactDecimalValue,
  formatFixedString,
  formatMoneyString,
  formatTrimmedDecimal,
  parseStrictDecimal,
  roundMoney,
} from './decimalUtils.js';

export const ENGINE_VERSION = '0.1.0-p0';
export const ROUNDING_RULE_LABEL = 'Decimal (ROUND_HALF_UP до 0,01 ₽; итог = сумма округлённых строк)';

const STATUS_LABELS: Record<CalculationStatus, string> = {
  complete: 'Расчёт полный',
  preliminary: 'Предварительная оценка (неполные данные)',
  infeasible: 'Нарушение ограничений (срок не выполняется)',
  invalid: 'Ошибка входных параметров',
};

function computeDeterministicInputHash(input: P0CalculationInput): string {
  const sortedKeys = Object.keys(input)
    .filter((key) => key !== 'requestSeq')
    .sort();
  const normalized: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    normalized[key] = input[key as keyof P0CalculationInput];
  }
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function buildInvalidSnapshot(
  input: P0CalculationInput,
  inputHash: string,
  calculatedAt: string,
  diagnostics: DiagnosticMessage[],
  missingFields: MissingFieldInfo[],
): P0CalculationSnapshot {
  return {
    engineVersion: ENGINE_VERSION,
    inputHash,
    calculatedAt,
    requestSeq: input.requestSeq ?? null,
    status: 'invalid',
    statusLabel: STATUS_LABELS.invalid,
    isComplete: false,
    missingFields,
    diagnostics,
    assumptions: [],
    schedule: {
      effectiveCrews: 0,
      frontLimited: false,
      peakHeadcount: 0,
      effectiveOutputPerShift: null,
      personHoursPerUnit: null,
      totalProductivePersonHours: null,
      workShifts: null,
      workStartDate: null,
      workFinishDate: null,
      calendarDurationDays: null,
      contractualFinishDate: input.contractualFinishDate,
      calendarDelayDays: null,
      meetsDeadline: null,
      dailyLoad: [],
      dailyLoadTruncated: false,
    },
    economics: {
      currency: input.currency,
      taxBasis: input.taxBasis,
      revenueWork: null,
      revenueMaterial: null,
      revenueTotal: null,
      informationalCustomerMaterial: null,
      costPiecework: null,
      costSalary: null,
      costMaterial: null,
      costOverheadFixed: '0.00',
      costOverheadTime: null,
      costOverheadTotal: null,
      costOther: '0.00',
      costBaseBeforeReserve: null,
      costReserve: null,
      costTotal: null,
      knownCostSubtotal: '0.00',
      grossContributionBeforeOverhead: null,
      profit: null,
      marginPct: null,
      markupPct: null,
      requiredContractPrice: null,
      priceDeltaToTarget: null,
      roundingRule: ROUNDING_RULE_LABEL,
    },
  };
}

/**
 * Pure deterministic P0 calculation engine.
 * Single source of truth for schedule, headcount, cost breakdown, revenue, profit, margin, and target contract price.
 * No side effects, no HTTP/UI/LLM/DB dependencies.
 */
export function calculateP0Operation(
  input: P0CalculationInput,
  options?: { calculatedAt?: string },
): P0CalculationSnapshot {
  const calculatedAt = options?.calculatedAt ?? new Date().toISOString();
  const inputHash = computeDeterministicInputHash(input);

  const diagnostics: DiagnosticMessage[] = [];
  const missingFields: MissingFieldInfo[] = [];
  const assumptions: string[] = [
    'Демонстрация фазы P0: расчёт одной производственной операции без зависимостей между несколькими работами и без импорта Excel.',
    input.taxBasis === 'without_vat'
      ? 'Налоговая база расчёта: все суммы сопоставлены без НДС.'
      : 'Налоговая база расчёта: все суммы сопоставлены с НДС 20% (единая база доходов и расходов).',
    'Точная десятичная арифметика (Decimal, округление ROUND_HALF_UP до 0,01 ₽); итог себестоимости равен сумме округлённых статей.',
  ];

  // 1. Parse and validate core structural parameters
  const volume = parseStrictDecimal(input.volume);
  if (volume === null || volume.lt(0)) {
    diagnostics.push({
      code: 'INVALID_VOLUME',
      severity: 'error',
      field: 'volume',
      message: 'Объём работ должен быть корректным числом ≥ 0.',
    });
  }

  const shiftHours = parseStrictDecimal(input.shiftHours);
  if (shiftHours === null || shiftHours.lte(0) || shiftHours.gt(24)) {
    diagnostics.push({
      code: 'INVALID_SHIFT_HOURS',
      severity: 'error',
      field: 'shiftHours',
      message: 'Длительность смены должна быть больше 0 и не превышать 24 часов.',
    });
  }

  const efficiencyFactor = parseStrictDecimal(input.efficiencyFactor);
  if (efficiencyFactor === null || efficiencyFactor.lte(0)) {
    diagnostics.push({
      code: 'INVALID_EFFICIENCY',
      severity: 'error',
      field: 'efficiencyFactor',
      message: 'Коэффициент производительности должен быть строго больше 0.',
    });
  }

  if (!Number.isInteger(input.crewSize) || input.crewSize < 1) {
    diagnostics.push({
      code: 'INVALID_CREW_SIZE',
      severity: 'error',
      field: 'crewSize',
      message: 'Состав бригады должен быть целым числом ≥ 1 чел.',
    });
  }

  if (!Number.isInteger(input.assignedCrews) || input.assignedCrews < 1) {
    diagnostics.push({
      code: 'INVALID_ASSIGNED_CREWS',
      severity: 'error',
      field: 'assignedCrews',
      message: 'Количество бригад должно быть целым числом ≥ 1.',
    });
  }

  if (
    input.maxCrewsByFront !== null &&
    (!Number.isInteger(input.maxCrewsByFront) || input.maxCrewsByFront < 1)
  ) {
    diagnostics.push({
      code: 'INVALID_FRONT_LIMIT',
      severity: 'error',
      field: 'maxCrewsByFront',
      message: 'Лимит бригад по фронту должен быть целым числом ≥ 1 либо не задан.',
    });
  }

  if (!isValidIsoDate(input.plannedStartDate)) {
    diagnostics.push({
      code: 'INVALID_START_DATE',
      severity: 'error',
      field: 'plannedStartDate',
      message: 'Дата планового начала должна быть корректной датой ГГГГ-ММ-ДД.',
    });
  }

  if (input.contractualFinishDate !== null && !isValidIsoDate(input.contractualFinishDate)) {
    diagnostics.push({
      code: 'INVALID_CONTRACT_FINISH',
      severity: 'error',
      field: 'contractualFinishDate',
      message: 'Дата договорного окончания должна быть корректной датой ГГГГ-ММ-ДД.',
    });
  }

  if (input.materialDeliveryDate !== null && !isValidIsoDate(input.materialDeliveryDate)) {
    diagnostics.push({
      code: 'INVALID_DELIVERY_DATE',
      severity: 'error',
      field: 'materialDeliveryDate',
      message: 'Дата вехи поставки должна быть корректной датой ГГГГ-ММ-ДД.',
    });
  }

  const invalidHoliday = input.holidays.find((h) => !isValidIsoDate(h));
  if (invalidHoliday) {
    diagnostics.push({
      code: 'INVALID_HOLIDAY',
      severity: 'error',
      field: 'holidays',
      message: `Некорректная дата праздника: ${invalidHoliday}.`,
    });
  }

  const fixedOverhead = parseStrictDecimal(input.fixedOverhead);
  if (fixedOverhead === null || fixedOverhead.lt(0)) {
    diagnostics.push({
      code: 'INVALID_FIXED_OVERHEAD',
      severity: 'error',
      field: 'fixedOverhead',
      message: 'Фиксированные накладные должны быть числом ≥ 0.',
    });
  }

  const monthlyOverhead = parseStrictDecimal(input.monthlyOverhead);
  if (monthlyOverhead === null || monthlyOverhead.lt(0)) {
    diagnostics.push({
      code: 'INVALID_MONTHLY_OVERHEAD',
      severity: 'error',
      field: 'monthlyOverhead',
      message: 'Временные накладные (в месяц) должны быть числом ≥ 0.',
    });
  }

  const otherDirectCost = parseStrictDecimal(input.otherDirectCost);
  if (otherDirectCost === null || otherDirectCost.lt(0)) {
    diagnostics.push({
      code: 'INVALID_OTHER_COST',
      severity: 'error',
      field: 'otherDirectCost',
      message: 'Прочие прямые расходы должны быть числом ≥ 0.',
    });
  }

  const reservePct = parseStrictDecimal(input.reservePct);
  if (reservePct === null || reservePct.lt(0) || reservePct.gt(100)) {
    diagnostics.push({
      code: 'INVALID_RESERVE_PCT',
      severity: 'error',
      field: 'reservePct',
      message: 'Резерв должен быть в диапазоне от 0% до 100%.',
    });
  }

  // Acceptance C11: target margin >= 100% is a validation error (prevents division by zero)
  const targetMarginPct = parseStrictDecimal(input.targetMarginPct);
  if (targetMarginPct === null || targetMarginPct.lt(0) || targetMarginPct.gte(100)) {
    diagnostics.push({
      code: 'INVALID_TARGET_MARGIN',
      severity: 'error',
      field: 'targetMarginPct',
      message: 'Целевая маржа должна быть ≥ 0% и строго меньше 100% (иначе деление на ноль).',
    });
  }

  // Parse nullable norm (distinguish null unknown vs explicit <= 0 error per C09 & S05)
  let normPerShift: ExactDecimalValue | null = null;
  if (input.normPerShift !== null) {
    const parsedNorm = parseStrictDecimal(input.normPerShift);
    if (parsedNorm === null || parsedNorm.lte(0)) {
      diagnostics.push({
        code: 'INVALID_NORM',
        severity: 'error',
        field: 'normPerShift',
        message: 'Норма выработки должна быть строго больше 0 (или отмечена как «Неизвестно»).',
      });
    } else {
      normPerShift = parsedNorm;
    }
  }

  // Parse nullable monetary inputs (never coerce null to 0!)
  let internalPieceRate: ExactDecimalValue | null = null;
  if (input.internalPieceRate !== null) {
    const parsed = parseStrictDecimal(input.internalPieceRate);
    if (parsed === null || parsed.lt(0)) {
      diagnostics.push({
        code: 'INVALID_PIECE_RATE',
        severity: 'error',
        field: 'internalPieceRate',
        message: 'Сдельная ставка должна быть числом ≥ 0.',
      });
    } else {
      internalPieceRate = parsed;
    }
  }

  let monthlySalaryPerWorker: ExactDecimalValue | null = null;
  if (input.monthlySalaryPerWorker !== null) {
    const parsed = parseStrictDecimal(input.monthlySalaryPerWorker);
    if (parsed === null || parsed.lt(0)) {
      diagnostics.push({
        code: 'INVALID_SALARY',
        severity: 'error',
        field: 'monthlySalaryPerWorker',
        message: 'Полная стоимость штатного работника в месяц должна быть числом ≥ 0.',
      });
    } else {
      monthlySalaryPerWorker = parsed;
    }
  }

  if (
    input.salaryAssignmentDaysOverride !== null &&
    (!Number.isInteger(input.salaryAssignmentDaysOverride) ||
      input.salaryAssignmentDaysOverride < 1 ||
      input.salaryAssignmentDaysOverride > 366)
  ) {
    diagnostics.push({
      code: 'INVALID_SALARY_DAYS',
      severity: 'error',
      field: 'salaryAssignmentDaysOverride',
      message: 'Ручной период закрепления штата должен быть от 1 до 366 календарных дней.',
    });
  }

  let contractWorkUnitRate: ExactDecimalValue | null = null;
  if (input.contractWorkUnitRate !== null) {
    const parsed = parseStrictDecimal(input.contractWorkUnitRate);
    if (parsed === null || parsed.lt(0)) {
      diagnostics.push({
        code: 'INVALID_CONTRACT_RATE',
        severity: 'error',
        field: 'contractWorkUnitRate',
        message: 'Договорная расценка за единицу работ должна быть числом ≥ 0.',
      });
    } else {
      contractWorkUnitRate = parsed;
    }
  }

  let contractMaterialTotal: ExactDecimalValue | null = null;
  if (input.contractMaterialTotal !== null) {
    const parsed = parseStrictDecimal(input.contractMaterialTotal);
    if (parsed === null || parsed.lt(0)) {
      diagnostics.push({
        code: 'INVALID_CONTRACT_MATERIAL',
        severity: 'error',
        field: 'contractMaterialTotal',
        message: 'Стоимость материалов по смете должна быть числом ≥ 0.',
      });
    } else {
      contractMaterialTotal = parsed;
    }
  }

  let internalMaterialPurchaseCost: ExactDecimalValue | null = null;
  if (input.internalMaterialPurchaseCost !== null) {
    const parsed = parseStrictDecimal(input.internalMaterialPurchaseCost);
    if (parsed === null || parsed.lt(0)) {
      diagnostics.push({
        code: 'INVALID_MATERIAL_PURCHASE',
        severity: 'error',
        field: 'internalMaterialPurchaseCost',
        message: 'Закупочная себестоимость материалов должна быть числом ≥ 0.',
      });
    } else {
      internalMaterialPurchaseCost = parsed;
    }
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    return buildInvalidSnapshot(input, inputHash, calculatedAt, diagnostics, missingFields);
  }

  // Safe non-null assertions after validation guard
  const vol = volume!;
  const sHours = shiftHours!;
  const eff = efficiencyFactor!;
  const fixOv = fixedOverhead!;
  const monOv = monthlyOverhead!;
  const otherCost = otherDirectCost!;
  const resPct = reservePct!;
  const tgtMarginPct = targetMarginPct!;

  // 2. Resource & Front capacity resolution (S04)
  const frontLimited =
    input.maxCrewsByFront !== null && input.assignedCrews > input.maxCrewsByFront;
  const effectiveCrews = frontLimited
    ? input.maxCrewsByFront!
    : input.assignedCrews;
  const peakHeadcount = vol.eq(0) ? 0 : effectiveCrews * input.crewSize;

  if (frontLimited) {
    diagnostics.push({
      code: 'FRONT_CAPACITY_LIMITED',
      severity: 'warning',
      field: 'maxCrewsByFront',
      message: `Фронт работ допускает не более ${input.maxCrewsByFront} бриг.; назначено ${input.assignedCrews}, в расчёт взято ${effectiveCrews} бриг.`,
    });
  }

  if (vol.eq(0)) {
    diagnostics.push({
      code: 'ZERO_VOLUME',
      severity: 'info',
      field: 'volume',
      message: 'Объём работ равен 0: длительность 0 смен, переменные затраты по объёму не начисляются.',
    });
  }

  // 3. Schedule & Productivity (C01, S01, S05, S06)
  let effectiveOutputPerShift: ExactDecimalValue | null = null;
  let personHoursPerUnit: ExactDecimalValue | null = null;
  let totalProductivePersonHours: ExactDecimalValue | null = null;
  let workShifts: number | null = null;
  let workStartDate: string | null = null;
  let workFinishDate: string | null = null;
  let calendarDurationDays: number | null = null;
  let calendarDelayDays: number | null = null;
  let meetsDeadline: boolean | null = null;
  let dailyLoad: P0CalculationSnapshot['schedule']['dailyLoad'] = [];
  let dailyLoadTruncated = false;

  if (normPerShift === null) {
    missingFields.push({
      field: 'normPerShift',
      label: 'Норма выработки на бригаду за смену',
    });
    diagnostics.push({
      code: 'MISSING_NORM',
      severity: 'warning',
      field: 'normPerShift',
      message: 'Норма выработки не задана (неизвестно): срок и календарные даты не рассчитаны.',
    });
  } else {
    // Per CALCULATIONS.md §2:
    // h_unit = n * H / (q_shift * eff)
    // effective_q = q_shift * eff (norm is specified for shiftHours)
    effectiveOutputPerShift = normPerShift.mul(eff);
    personHoursPerUnit = new ExactDecimal(input.crewSize)
      .mul(sHours)
      .div(effectiveOutputPerShift);
    totalProductivePersonHours = vol.mul(personHoursPerUnit);

    const scheduled = scheduleSingleOperation({
      plannedStartDate: input.plannedStartDate,
      materialDeliveryDate: input.materialDeliveryDate,
      contractualFinishDate: input.contractualFinishDate,
      workWeekDays: input.workWeekDays,
      holidays: input.holidays,
      volume: vol,
      effectiveCrews,
      crewSize: input.crewSize,
      effectiveOutputPerShiftPerCrew: effectiveOutputPerShift,
      personHoursPerUnit,
    });

    if (scheduled.horizonExceeded) {
      diagnostics.push({
        code: 'HORIZON_EXCEEDED',
        severity: 'error',
        field: 'normPerShift',
        message: 'Горизонт планирования превысил 5 лет: проверьте норму выработки, объём или календарь.',
      });
      return buildInvalidSnapshot(input, inputHash, calculatedAt, diagnostics, missingFields);
    }

    workShifts = scheduled.workShifts;
    workStartDate = scheduled.workStartDate;
    workFinishDate = scheduled.workFinishDate;
    calendarDurationDays = scheduled.calendarDurationDays;
    dailyLoad = scheduled.dailyLoad;
    dailyLoadTruncated = scheduled.dailyLoadTruncated;

    if (scheduled.shiftedByMilestone && input.materialDeliveryDate) {
      diagnostics.push({
        code: 'MILESTONE_START_SHIFT',
        severity: 'info',
        field: 'materialDeliveryDate',
        message: `Старт операции ограничен вехой поставки/готовности фронта: доступно с ${input.materialDeliveryDate}.`,
      });
    }

    if (scheduled.shiftedByNonWorkday && workStartDate) {
      diagnostics.push({
        code: 'START_SHIFTED_NON_WORKDAY',
        severity: 'info',
        field: 'plannedStartDate',
        message: `Дата старта приходится на выходной/праздник — фактическое начало работ перенесено на ближайший рабочий день ${workStartDate}.`,
      });
    }

    if (input.contractualFinishDate && workFinishDate) {
      calendarDelayDays = diffCalendarDays(input.contractualFinishDate, workFinishDate);
      meetsDeadline = calendarDelayDays <= 0;
      if (!meetsDeadline) {
        diagnostics.push({
          code: 'DEADLINE_EXCEEDED',
          severity: 'warning',
          field: 'contractualFinishDate',
          message: `Прогнозное окончание (${workFinishDate}) позже договорного срока (${input.contractualFinishDate}) на ${calendarDelayDays} кал. дн.`,
        });
      }
    } else if (input.contractualFinishDate && vol.eq(0)) {
      calendarDelayDays = 0;
      meetsDeadline = true;
    }
  }

  // 4. Economics — Revenue (C05, C07, C08, C09, C11)
  let revenueWork: ExactDecimalValue | null = null;
  if (vol.eq(0)) {
    revenueWork = new ExactDecimal(0);
  } else if (contractWorkUnitRate === null) {
    missingFields.push({
      field: 'contractWorkUnitRate',
      label: 'Договорная расценка за единицу работ',
    });
    diagnostics.push({
      code: 'MISSING_CONTRACT_RATE',
      severity: 'warning',
      field: 'contractWorkUnitRate',
      message: 'Не указана договорная расценка работ: итоговая выручка, прибыль и маржа не рассчитаны.',
    });
  } else {
    revenueWork = roundMoney(vol.mul(contractWorkUnitRate));
  }

  let revenueMaterial: ExactDecimalValue | null = new ExactDecimal(0);
  let informationalCustomerMaterial: ExactDecimalValue | null = null;

  if (input.supplyMode === 'customer_supplied') {
    revenueMaterial = new ExactDecimal(0);
    informationalCustomerMaterial =
      contractMaterialTotal !== null ? roundMoney(contractMaterialTotal) : null;
    assumptions.push(
      'Давальческие материалы: исключены из договорной выручки и закупочной себестоимости подрядчика; веха поставки сохраняется в графике.',
    );
  } else if (input.supplyMode === 'works_only') {
    revenueMaterial = new ExactDecimal(0);
  } else {
    // contractor_supplied
    if (contractMaterialTotal === null) {
      revenueMaterial = null;
      missingFields.push({
        field: 'contractMaterialTotal',
        label: 'Договорная стоимость материалов подрядчика',
      });
      diagnostics.push({
        code: 'MISSING_CONTRACT_MATERIAL',
        severity: 'warning',
        field: 'contractMaterialTotal',
        message: 'В режиме поставки подрядчика не указана договорная стоимость материалов.',
      });
    } else {
      revenueMaterial = roundMoney(contractMaterialTotal);
    }
  }

  const revenueTotal =
    revenueWork !== null && revenueMaterial !== null
      ? roundMoney(revenueWork.plus(revenueMaterial))
      : null;

  // 5. Economics — Costs (C02, C03, C06, C08, C09)
  let costPiecework: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalary: ExactDecimalValue | null = new ExactDecimal(0);

  if (input.paymentMode === 'piecework') {
    costSalary = new ExactDecimal(0);
    if (vol.eq(0)) {
      costPiecework = new ExactDecimal(0);
    } else if (internalPieceRate === null) {
      costPiecework = null;
      missingFields.push({
        field: 'internalPieceRate',
        label: 'Внутренняя сдельная ставка',
      });
      diagnostics.push({
        code: 'MISSING_PIECE_RATE',
        severity: 'warning',
        field: 'internalPieceRate',
        message: 'Не указана внутренняя сдельная ставка: себестоимость труда неизвестна (не приравнена к 0).',
      });
    } else {
      costPiecework = roundMoney(vol.mul(internalPieceRate));
    }
    assumptions.push(
      'Оплата труда: сдельная (объём × внутренняя сдельная ставка). ФОТ штатных сотрудников не дублируется.',
    );
  } else {
    // paymentMode === 'salary'
    costPiecework = new ExactDecimal(0);
    if (vol.eq(0)) {
      costSalary = new ExactDecimal(0);
    } else if (monthlySalaryPerWorker === null) {
      costSalary = null;
      missingFields.push({
        field: 'monthlySalaryPerWorker',
        label: 'Полная месячная стоимость штатного работника',
      });
      diagnostics.push({
        code: 'MISSING_SALARY',
        severity: 'warning',
        field: 'monthlySalaryPerWorker',
        message: 'Не указана полная месячная стоимость штатного работника: ФОТ неизвестен.',
      });
    } else if (input.salaryAssignmentDaysOverride !== null) {
      const startDt = parseUtcDate(workStartDate ?? input.plannedStartDate);
      const dim = daysInCalendarMonth(startDt.getUTCFullYear(), startDt.getUTCMonth() + 1);
      const fraction = new ExactDecimal(input.salaryAssignmentDaysOverride).div(dim);
      costSalary = roundMoney(monthlySalaryPerWorker.mul(peakHeadcount).mul(fraction));
      assumptions.push(
        `Оплата труда: штат (${peakHeadcount} чел.) по ручному периоду закрепления ${input.salaryAssignmentDaysOverride} из ${dim} кал. дн. месяца.`,
      );
    } else if (workStartDate && workFinishDate) {
      const monthFraction = computeProRataMonthFraction(workStartDate, workFinishDate);
      costSalary = roundMoney(monthlySalaryPerWorker.mul(peakHeadcount).mul(monthFraction));
      assumptions.push(
        `Оплата труда: штат (${peakHeadcount} чел.) с полным закреплением за объектом с ${workStartDate} по ${workFinishDate} пропорционально календарным дням каждого месяца (включая выходные внутри периода).`,
      );
    } else {
      // Norm missing, so scheduled calendar period unknown -> salary cost cannot be calculated
      costSalary = null;
      diagnostics.push({
        code: 'SALARY_REQUIRES_SCHEDULE',
        severity: 'warning',
        field: 'normPerShift',
        message: 'Для расчёта штатного ФОТ нужен календарный период операции (задайте норму выработки или ручной период закрепления).',
      });
    }
  }

  // Materials purchase cost
  let costMaterial: ExactDecimalValue | null = new ExactDecimal(0);
  if (input.supplyMode === 'customer_supplied' || input.supplyMode === 'works_only') {
    costMaterial = new ExactDecimal(0);
  } else if (internalMaterialPurchaseCost === null) {
    costMaterial = null;
    missingFields.push({
      field: 'internalMaterialPurchaseCost',
      label: 'Закупочная себестоимость материалов подрядчика',
    });
    diagnostics.push({
      code: 'MISSING_MATERIAL_PURCHASE',
      severity: 'warning',
      field: 'internalMaterialPurchaseCost',
      message: 'Не указана закупочная себестоимость материалов подрядчика (договорная цена заказчика не подставляется автоматически).',
    });
  } else {
    costMaterial = roundMoney(internalMaterialPurchaseCost);
  }

  // Overhead (fixed + time-based pro-rata)
  const costOverheadFixed = roundMoney(fixOv);
  let costOverheadTime: ExactDecimalValue | null = null;
  if (monOv.eq(0) || vol.eq(0)) {
    costOverheadTime = new ExactDecimal(0);
  } else if (workStartDate && workFinishDate) {
    const monthFraction = computeProRataMonthFraction(workStartDate, workFinishDate);
    costOverheadTime = roundMoney(monOv.mul(monthFraction));
  } else {
    costOverheadTime = null;
    diagnostics.push({
      code: 'TIME_OVERHEAD_REQUIRES_SCHEDULE',
      severity: 'warning',
      field: 'monthlyOverhead',
      message: 'Временные накладные зависят от календарного срока операции и будут рассчитаны после задания нормы выработки.',
    });
  }

  const costOverheadTotal =
    costOverheadTime !== null ? roundMoney(costOverheadFixed.plus(costOverheadTime)) : null;
  const costOther = roundMoney(otherCost);

  // Known cost subtotal (always shown cleanly even when incomplete)
  let knownCostSubtotal = costOverheadFixed.plus(costOther);
  if (costPiecework !== null) knownCostSubtotal = knownCostSubtotal.plus(costPiecework);
  if (costSalary !== null) knownCostSubtotal = knownCostSubtotal.plus(costSalary);
  if (costMaterial !== null) knownCostSubtotal = knownCostSubtotal.plus(costMaterial);
  if (costOverheadTime !== null) knownCostSubtotal = knownCostSubtotal.plus(costOverheadTime);
  knownCostSubtotal = roundMoney(knownCostSubtotal);

  const allCostsKnown =
    costPiecework !== null &&
    costSalary !== null &&
    costMaterial !== null &&
    costOverheadTotal !== null;

  const costBaseBeforeReserve = allCostsKnown ? knownCostSubtotal : null;
  const costReserve =
    costBaseBeforeReserve !== null
      ? roundMoney(costBaseBeforeReserve.mul(resPct).div(100))
      : null;
  const costTotal =
    costBaseBeforeReserve !== null && costReserve !== null
      ? roundMoney(costBaseBeforeReserve.plus(costReserve))
      : null;

  // Gross direct contribution before overhead (useful for C07 verification)
  const directLaborAndMaterialKnown =
    costPiecework !== null && costSalary !== null && costMaterial !== null;
  const grossContributionBeforeOverhead =
    revenueTotal !== null && directLaborAndMaterialKnown
      ? roundMoney(
          revenueTotal
            .minus(costPiecework!)
            .minus(costSalary!)
            .minus(costMaterial!),
        )
      : null;

  // Profit, Margin, Markup, Required Contract Price (C05, C06, C11)
  const profit =
    revenueTotal !== null && costTotal !== null
      ? roundMoney(revenueTotal.minus(costTotal))
      : null;

  let marginPct: ExactDecimalValue | null = null;
  if (profit !== null && revenueTotal !== null) {
    if (revenueTotal.gt(0)) {
      marginPct = profit.div(revenueTotal).mul(100);
    } else {
      diagnostics.push({
        code: 'MARGIN_UNDEFINED_ZERO_REVENUE',
        severity: 'warning',
        field: 'contractWorkUnitRate',
        message: 'Выручка равна 0 ₽ — маржа не определена (деление на ноль исключено).',
      });
    }
  }

  let markupPct: ExactDecimalValue | null = null;
  if (profit !== null && costTotal !== null && costTotal.gt(0)) {
    markupPct = profit.div(costTotal).mul(100);
  }

  let requiredContractPrice: ExactDecimalValue | null = null;
  let priceDeltaToTarget: ExactDecimalValue | null = null;
  if (costTotal !== null) {
    const denom = new ExactDecimal(1).minus(tgtMarginPct.div(100));
    requiredContractPrice = roundMoney(costTotal.div(denom));
    if (revenueTotal !== null) {
      priceDeltaToTarget = roundMoney(requiredContractPrice.minus(revenueTotal));
    }
  }

  if (profit !== null && profit.lt(0)) {
    diagnostics.push({
      code: 'NEGATIVE_PROFIT',
      severity: 'warning',
      message: `Операция убыточна: расчётная прибыль ${formatMoneyString(profit)} ₽.`,
    });
  }

  // 6. Determine overall status (never mark green 'complete' if data is missing or deadline is missed)
  const hasMissing = missingFields.length > 0 || costTotal === null || revenueTotal === null;
  let status: CalculationStatus;
  if (hasMissing) {
    status = 'preliminary';
  } else if (meetsDeadline === false) {
    status = 'infeasible';
  } else {
    status = 'complete';
  }

  return {
    engineVersion: ENGINE_VERSION,
    inputHash,
    calculatedAt,
    requestSeq: input.requestSeq ?? null,
    status,
    statusLabel: STATUS_LABELS[status],
    isComplete: status === 'complete',
    missingFields,
    diagnostics,
    assumptions,
    schedule: {
      effectiveCrews,
      frontLimited,
      peakHeadcount,
      effectiveOutputPerShift:
        effectiveOutputPerShift !== null ? formatTrimmedDecimal(effectiveOutputPerShift, 4) : null,
      personHoursPerUnit:
        personHoursPerUnit !== null ? formatTrimmedDecimal(personHoursPerUnit, 4) : null,
      totalProductivePersonHours:
        totalProductivePersonHours !== null
          ? formatTrimmedDecimal(totalProductivePersonHours, 2)
          : null,
      workShifts,
      workStartDate,
      workFinishDate,
      calendarDurationDays,
      contractualFinishDate: input.contractualFinishDate,
      calendarDelayDays,
      meetsDeadline,
      dailyLoad,
      dailyLoadTruncated,
    },
    economics: {
      currency: input.currency,
      taxBasis: input.taxBasis,
      revenueWork: revenueWork !== null ? formatMoneyString(revenueWork) : null,
      revenueMaterial: revenueMaterial !== null ? formatMoneyString(revenueMaterial) : null,
      revenueTotal: revenueTotal !== null ? formatMoneyString(revenueTotal) : null,
      informationalCustomerMaterial:
        informationalCustomerMaterial !== null
          ? formatMoneyString(informationalCustomerMaterial)
          : null,
      costPiecework: costPiecework !== null ? formatMoneyString(costPiecework) : null,
      costSalary: costSalary !== null ? formatMoneyString(costSalary) : null,
      costMaterial: costMaterial !== null ? formatMoneyString(costMaterial) : null,
      costOverheadFixed: formatMoneyString(costOverheadFixed),
      costOverheadTime: costOverheadTime !== null ? formatMoneyString(costOverheadTime) : null,
      costOverheadTotal: costOverheadTotal !== null ? formatMoneyString(costOverheadTotal) : null,
      costOther: formatMoneyString(costOther),
      costBaseBeforeReserve:
        costBaseBeforeReserve !== null ? formatMoneyString(costBaseBeforeReserve) : null,
      costReserve: costReserve !== null ? formatMoneyString(costReserve) : null,
      costTotal: costTotal !== null ? formatMoneyString(costTotal) : null,
      knownCostSubtotal: formatMoneyString(knownCostSubtotal),
      grossContributionBeforeOverhead:
        grossContributionBeforeOverhead !== null
          ? formatMoneyString(grossContributionBeforeOverhead)
          : null,
      profit: profit !== null ? formatMoneyString(profit) : null,
      marginPct: marginPct !== null ? formatFixedString(marginPct, 2) : null,
      markupPct: markupPct !== null ? formatFixedString(markupPct, 2) : null,
      requiredContractPrice:
        requiredContractPrice !== null ? formatMoneyString(requiredContractPrice) : null,
      priceDeltaToTarget:
        priceDeltaToTarget !== null ? formatMoneyString(priceDeltaToTarget) : null,
      roundingRule: ROUNDING_RULE_LABEL,
    },
  };
}
