import crypto from 'node:crypto';
import { estimateLinesRevision } from '../../shared/variantEstimateRevision.js';
import type { CalculationStatus, DiagnosticMessage, MissingFieldInfo } from '../../shared/contracts.js';
import type {
  AllocationAuditItem,
  DailyProjectLoad,
  EstimateVersion,
  GroupScheduleRollup,
  MonthlyProjectLoadSummary,
  MvpCalculationSnapshot,
  NormalizedEstimateSnapshot,
  ScenarioOperation,
  ScenarioRecord,
  ScheduledOperationResult,
  SectionEconomicsSummary,
  WorkInterval,
} from '../../shared/mvpContracts.js';
import {
  addCalendarDays,
  computeProRataMonthFraction,
  daysInCalendarMonth,
  diffCalendarDays,
  inclusiveCalendarDays,
  isValidIsoDate,
  isWorkingDay,
  parseUtcDate,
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
import {
  formatTaxBasisLabel,
  isAccountableRowType,
  normalizeTaxBasis,
  resolveEstimateLineContractMoney,
} from './estimateFinance.js';

export const MVP_ENGINE_VERSION = '1.1.0-p7';
export const MVP_ROUNDING_RULE =
  'Decimal (ROUND_HALF_UP до 0,01 ₽; итог = сумма округлённых статей)';

const MAX_HORIZON_DAYS = 1825; // 5 years guard against infinite loops (S05)
const MAX_DAILY_LOAD_DAYS = MAX_HORIZON_DAYS; // S-P7-3: no artificial 1-year truncation!

const STATUS_LABELS: Record<CalculationStatus, string> = {
  complete: 'Расчёт полный',
  preliminary: 'Предварительная оценка (неполные данные)',
  infeasible: 'Нарушение ограничений (срок или ресурсы не выполняются)',
  invalid: 'Ошибка входных параметров',
};

function computeScenarioHash(scenario: ScenarioRecord): string {
  const payload = {
    plannedStartDate: scenario.plannedStartDate,
    contractualFinishDate: scenario.contractualFinishDate,
    workWeekDays: scenario.workWeekDays,
    holidays: scenario.holidays,
    taxBasis: scenario.taxBasis,
    vatRatePct: scenario.vatRatePct ?? null,
    fixedOverhead: scenario.fixedOverhead,
    monthlyOverhead: scenario.monthlyOverhead,
    otherDirectCost: scenario.otherDirectCost,
    reservePct: scenario.reservePct,
    targetMarginPct: scenario.targetMarginPct,
    fronts: scenario.fronts,
    milestones: scenario.milestones,
    resourcePools: scenario.resourcePools,
    operations: scenario.operations,
    dependencies: scenario.dependencies,
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function getYearMonth(isoDate: string): string {
  return isoDate.slice(0, 7);
}

function buildMonthsRange(startIso: string, endIso: string): string[] {
  if (diffCalendarDays(startIso, endIso) < 0) {
    return [getYearMonth(startIso)];
  }
  const start = parseUtcDate(startIso);
  const end = parseUtcDate(endIso);
  let y = start.getUTCFullYear();
  let m = start.getUTCMonth() + 1;
  const endY = end.getUTCFullYear();
  const endM = end.getUTCMonth() + 1;

  const months: string[] = [];
  while (y < endY || (y === endY && m <= endM)) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (months.length > 72) break;
  }
  return months;
}

function addWorkingDays(
  fromIso: string,
  workingDays: number,
  workWeekDays: ScenarioRecord['workWeekDays'],
  holidaysSet: ReadonlySet<string>,
): string {
  let cursor = fromIso;
  let added = 0;
  let guard = 0;
  while (added < workingDays && guard < MAX_HORIZON_DAYS) {
    cursor = addCalendarDays(cursor, 1);
    if (isWorkingDay(cursor, workWeekDays, holidaysSet)) {
      added += 1;
    }
    guard += 1;
  }
  return cursor;
}

function computeWorkIntervals(workDates: string[]): WorkInterval[] {
  if (workDates.length === 0) return [];
  const intervals: WorkInterval[] = [];
  let start = workDates[0];
  let prev = workDates[0];
  let shifts = 1;

  for (let i = 1; i < workDates.length; i += 1) {
    const cur = workDates[i];
    if (diffCalendarDays(prev, cur) === 1) {
      prev = cur;
      shifts += 1;
    } else {
      intervals.push({ startDate: start, endDate: prev, shifts });
      start = cur;
      prev = cur;
      shifts = 1;
    }
  }
  intervals.push({ startDate: start, endDate: prev, shifts });
  return intervals;
}

function buildRollups(
  scheduledOps: ScheduledOperationResult[],
  level: 'section' | 'group',
): GroupScheduleRollup[] {
  const buckets = new Map<string, ScheduledOperationResult[]>();
  for (const op of scheduledOps) {
    const key = level === 'section' ? op.section : `${op.section}::${op.groupLabel}`;
    const arr = buckets.get(key) ?? [];
    arr.push(op);
    buckets.set(key, arr);
  }

  const rollups: GroupScheduleRollup[] = [];
  for (const [key, ops] of buckets.entries()) {
    const first = ops[0];
    let minStart: string | null = null;
    let maxFinish: string | null = null;
    const monthWorkDaySets = new Map<string, Set<string>>();
    let totalWorkShifts = 0;

    // Unit safety check (I02): only sum volume if all ops have identical normalized unit
    const distinctUnits = new Set(ops.map((o) => o.unit.trim().toLowerCase()));
    const homogeneousUnit = distinctUnits.size === 1 ? first.unit : null;
    let volumeSum = new ExactDecimal(0);
    let revSum = new ExactDecimal(0);
    let directCostSum: ExactDecimalValue | null = new ExactDecimal(0);

    for (const op of ops) {
      if (op.startDate && (!minStart || diffCalendarDays(minStart, op.startDate) < 0)) {
        minStart = op.startDate;
      }
      if (op.finishDate && (!maxFinish || diffCalendarDays(maxFinish, op.finishDate) > 0)) {
        maxFinish = op.finishDate;
      }
      totalWorkShifts += op.workShifts ?? 0;

      for (const wd of op.workDates) {
        const ym = getYearMonth(wd);
        const set = monthWorkDaySets.get(ym) ?? new Set<string>();
        set.add(wd);
        monthWorkDaySets.set(ym, set);
      }

      if (homogeneousUnit !== null) {
        const v = parseStrictDecimal(op.volume);
        if (v) volumeSum = volumeSum.plus(v);
      }

      const rev = parseStrictDecimal(op.contractRevenue);
      if (rev) revSum = revSum.plus(rev);

      if (directCostSum !== null) {
        const cPiece = op.costPiecework !== null ? parseStrictDecimal(op.costPiecework) : null;
        const cSal = op.allocatedSalaryCost !== null ? parseStrictDecimal(op.allocatedSalaryCost) : null;
        const cMat = op.costMaterial !== null ? parseStrictDecimal(op.costMaterial) : null;
        if (cPiece === null || cSal === null || cMat === null) {
          directCostSum = null;
        } else {
          directCostSum = directCostSum.plus(cPiece).plus(cSal).plus(cMat);
        }
      }
    }

    const activeMonths = Array.from(monthWorkDaySets.keys()).sort();
    const occupiedMonthIntervals = activeMonths.map((month) => {
      const workDays = monthWorkDaySets.get(month)?.size ?? 0;
      return {
        month,
        workDays,
        isPartial: workDays < 15,
      };
    });

    rollups.push({
      key,
      level,
      section: first.section,
      label: level === 'section' ? first.section : first.groupLabel,
      operationIds: ops.map((o) => o.operationId),
      startDate: minStart,
      finishDate: maxFinish,
      activeMonths,
      occupiedMonthIntervals,
      totalWorkShifts,
      unit: homogeneousUnit,
      totalVolume: homogeneousUnit !== null ? formatTrimmedDecimal(volumeSum, 3) : null,
      contractRevenue: formatMoneyString(revSum),
      internalDirectCost: directCostSum !== null ? formatMoneyString(directCostSum) : null,
    });
  }

  return rollups;
}

function buildInvalidMvpSnapshot(
  scenario: ScenarioRecord,
  inputHash: string,
  calculatedAt: string,
  requestSeq: number | null,
  diagnostics: DiagnosticMessage[],
  missingFields: MissingFieldInfo[],
  normalizedEstimate: NormalizedEstimateSnapshot | null,
): MvpCalculationSnapshot {
  return {
    id: `snap_${crypto.randomUUID().slice(0, 10)}`,
    scenarioId: scenario.id,
    projectId: scenario.projectId,
    estimateVersionId: scenario.estimateVersionId,
    normalizedEstimate,
    engineVersion: MVP_ENGINE_VERSION,
    inputHash,
    calculatedAt,
    requestSeq,
    status: 'invalid',
    statusLabel: STATUS_LABELS.invalid,
    isComplete: false,
    missingFields,
    diagnostics,
    assumptions: [],
    schedule: {
      plannedStartDate: scenario.plannedStartDate,
      workStartDate: null,
      workFinishDate: null,
      contractualFinishDate: scenario.contractualFinishDate,
      calendarDurationDays: null,
      totalWorkShifts: 0,
      calendarDelayDays: null,
      meetsDeadline: null,
      peakHeadcount: 0,
      peakHeadcountDate: null,
      totalAvailableHeadcount: 0,
      maxDeficitHeadcount: 0,
      totalProductivePersonHours: '0',
      scheduledOperations: [],
      sectionRollups: [],
      groupRollups: [],
      milestones: scenario.milestones,
      dailyLoad: [],
      dailyLoadTruncated: false,
      monthsAxis: isValidIsoDate(scenario.plannedStartDate)
        ? [getYearMonth(scenario.plannedStartDate)]
        : [],
    },
    economics: {
      currency: 'RUB',
      taxBasis: scenario.taxBasis,
      revenueWork: '0.00',
      revenueMaterial: '0.00',
      revenueCombined: '0.00',
      revenueTotal: '0.00',
      informationalCustomerMaterial: '0.00',
      costPiecework: null,
      costSalary: null,
      costSalaryUnallocatedIdle: null,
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
      bySection: [],
      roundingRule: MVP_ROUNDING_RULE,
    },
    allocationAudit: {
      checkedLines: 0,
      unbalancedCount: 0,
      items: [],
    },
  };
}

/**
 * Verify DAG and detect cycles using Kahn's topological sort (S05).
 */
function checkDagAndComputeDownstreamDepth(
  operations: ScenarioOperation[],
  dependencies: ScenarioRecord['dependencies'],
): { valid: boolean; cycleNodes: string[]; downstreamDepth: Map<string, number> } {
  const opIds = new Set(operations.map((o) => o.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const op of operations) {
    inDegree.set(op.id, 0);
    adj.set(op.id, []);
  }

  for (const dep of dependencies) {
    if (!opIds.has(dep.predecessorId) || !opIds.has(dep.successorId)) {
      continue;
    }
    adj.get(dep.predecessorId)!.push(dep.successorId);
    inDegree.set(dep.successorId, (inDegree.get(dep.successorId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topoOrder.push(cur);
    for (const next of adj.get(cur) ?? []) {
      const nd = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nd);
      if (nd === 0) queue.push(next);
    }
  }

  if (topoOrder.length !== operations.length) {
    const cycleNodes = operations
      .filter((o) => (inDegree.get(o.id) ?? 0) > 0)
      .map((o) => `${o.code || o.id} (${o.label})`);
    return { valid: false, cycleNodes, downstreamDepth: new Map() };
  }

  // Compute longest downstream chain length for deterministic critical-first priority
  const downstreamDepth = new Map<string, number>();
  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const id = topoOrder[i];
    let maxChild = 0;
    for (const next of adj.get(id) ?? []) {
      const childDepth = (downstreamDepth.get(next) ?? 0) + 1;
      if (childDepth > maxChild) maxChild = childDepth;
    }
    downstreamDepth.set(id, maxChild);
  }

  return { valid: true, cycleNodes: [], downstreamDepth };
}

function auditAllocations(
  operations: ScenarioOperation[],
  estimateVersion?: EstimateVersion | null,
): MvpCalculationSnapshot['allocationAudit'] {
  if (!estimateVersion) {
    return {
      checkedLines: 0,
      unbalancedCount: 0,
      unallocatedCount: 0,
      estimateContractTotal: null,
      allocatedContractTotal: null,
      isRevenueReconciled: true,
      items: [],
    };
  }
  const qtyByLine = new Map<string, ExactDecimalValue>();
  const valByLine = new Map<string, ExactDecimalValue>();
  const allocatedLineIds = new Set<string>();

  for (const op of operations) {
    for (const alloc of op.allocations) {
      allocatedLineIds.add(alloc.estimateLineId);
      const q = parseStrictDecimal(alloc.quantityShare) ?? new ExactDecimal(0);
      const cf = parseStrictDecimal(alloc.conversionFactor) ?? new ExactDecimal(1);
      const lineQty = cf.gt(0) ? q.div(cf) : q;
      qtyByLine.set(
        alloc.estimateLineId,
        (qtyByLine.get(alloc.estimateLineId) ?? new ExactDecimal(0)).plus(lineQty),
      );
      const w = parseStrictDecimal(alloc.contractWorkValue) ?? new ExactDecimal(0);
      const m = parseStrictDecimal(alloc.contractMaterialValue) ?? new ExactDecimal(0);
      const c = parseStrictDecimal(alloc.contractCombinedValue) ?? new ExactDecimal(0);
      valByLine.set(
        alloc.estimateLineId,
        (valByLine.get(alloc.estimateLineId) ?? new ExactDecimal(0)).plus(w).plus(m).plus(c),
      );
    }
  }

  const items: AllocationAuditItem[] = [];
  let unbalancedCount = 0;
  let unallocatedCount = 0;
  let expectedContractSum = new ExactDecimal(0);
  let allocatedContractSum = new ExactDecimal(0);

  // F4 / P7.1: Audit EVERY accountable line in estimateVersion (including skipped lines and unknown quantities/amounts!)
  for (const line of estimateVersion.lines) {
    if (!isAccountableRowType(line.rowType)) continue;
    const resolved = resolveEstimateLineContractMoney(line);
    const parsedExpectedQty = parseStrictDecimal(line.quantity);
    const expectedQty = parsedExpectedQty ?? new ExactDecimal(0);
    const expectedVal = resolved.totalRevenue;
    const isAllocated = allocatedLineIds.has(line.id);
    const allocQty = qtyByLine.get(line.id) ?? new ExactDecimal(0);
    const allocVal = roundMoney(valByLine.get(line.id) ?? new ExactDecimal(0));

    expectedContractSum = expectedContractSum.plus(expectedVal);
    allocatedContractSum = allocatedContractSum.plus(allocVal);

    const hasUnknownLineData = parsedExpectedQty === null || resolved.hasUnknownAmount;
    const qtyOk = parsedExpectedQty !== null && expectedQty.minus(allocQty).abs().lte(new ExactDecimal('0.01'));
    const valOk = !resolved.hasUnknownAmount && expectedVal.minus(allocVal).abs().lte(new ExactDecimal('0.05'));
    const isZeroDummy =
      !hasUnknownLineData && expectedQty.eq(0) && expectedVal.eq(0) && resolved.customerSuppliedInfo.eq(0);
    const isBalanced = isZeroDummy ? true : !hasUnknownLineData && isAllocated && qtyOk && valOk;

    let itemStatus: AllocationAuditItem['status'] = 'balanced';
    if (!isBalanced) {
      unbalancedCount += 1;
      if (!isAllocated) {
        unallocatedCount += 1;
        itemStatus = 'unallocated';
      } else {
        itemStatus = 'imbalanced';
      }
    }

    items.push({
      estimateLineId: line.id,
      logicalLineKey: line.logicalLineKey,
      expectedQuantity: formatTrimmedDecimal(expectedQty, 3),
      allocatedQuantity: formatTrimmedDecimal(allocQty, 3),
      expectedValue: formatMoneyString(expectedVal),
      allocatedValue: formatMoneyString(allocVal),
      isBalanced,
      status: itemStatus,
    });
  }

  const isRevenueReconciled = expectedContractSum
    .minus(allocatedContractSum)
    .abs()
    .lte(new ExactDecimal('0.05'));

  return {
    checkedLines: items.length,
    unbalancedCount,
    unallocatedCount,
    estimateContractTotal: formatMoneyString(roundMoney(expectedContractSum)),
    allocatedContractTotal: formatMoneyString(roundMoney(allocatedContractSum)),
    isRevenueReconciled,
    items,
  };
}

/**
 * Pure deterministic multi-operation MVP calculation engine (P2/P3/P4/P7).
 * Single source of truth for schedule, daily headcount, economics, baselines, and exports.
 * Zero side effects; zero HTTP/UI/LLM/DB dependencies.
 */
export function calculateMvpScenario(
  scenario: ScenarioRecord,
  options?: {
    calculatedAt?: string;
    requestSeq?: number | null;
    estimateVersion?: EstimateVersion | null;
  },
): MvpCalculationSnapshot {
  const calculatedAt = options?.calculatedAt ?? new Date().toISOString();
  const requestSeq = options?.requestSeq ?? null;
  const inputHash = computeScenarioHash(scenario);
  const linkedEstimate = options?.estimateVersion;
  // Capture primitive values at calculation time. Later edits to the same draft
  // version must not silently change a published revision's normalized XLSX.
  const normalizedEstimate: NormalizedEstimateSnapshot | null = linkedEstimate &&
    linkedEstimate.id === scenario.estimateVersionId && linkedEstimate.projectId === scenario.projectId
    ? {
      versionId: linkedEstimate.id,
      linesRevision: estimateLinesRevision(linkedEstimate),
      label: linkedEstimate.label,
      lines: linkedEstimate.lines.map((line) => ({
        sourceSheet: line.sourceSheet,
        sourceRow: line.sourceRow,
        code: line.code,
        section: line.section,
        rowType: line.rowType,
        description: line.description,
        normalizedUnit: line.normalizedUnit,
        originalUnit: line.originalUnit,
        quantity: line.quantity,
        workUnitPrice: line.workUnitPrice,
        workTotal: line.workTotal,
        materialTotal: line.materialTotal,
        combinedTotal: line.combinedTotal,
        supplyMode: line.supplyMode,
        logicalLineKey: line.logicalLineKey,
      })),
    }
    : null;

  const normTax = normalizeTaxBasis(scenario.taxBasis, scenario.vatRatePct);
  const taxLabel = formatTaxBasisLabel(scenario.taxBasis, scenario.vatRatePct);

  const diagnostics: DiagnosticMessage[] = [];
  const missingFields: MissingFieldInfo[] = [];
  const assumptions: string[] = [
    normTax.kind === 'without_vat'
      ? 'Единая налоговая база расчёта: все суммы сопоставлены без НДС.'
      : `Единая налоговая база расчёта: все суммы сопоставлены ${taxLabel.toLowerCase()}.`,
    'Эвристический ресурсный планировщик (FS + лаг, ограниченные пулы бригад и фронты работ, без двойного бронирования; глобальный оптимум не обещается).',
    'Точная десятичная арифметика (Decimal, ROUND_HALF_UP до 0,01 ₽); неизвестные значения не заменяются нулями.',
  ];

  // 1. Validate scenario-level inputs
  if (!isValidIsoDate(scenario.plannedStartDate)) {
    diagnostics.push({
      code: 'INVALID_START_DATE',
      severity: 'error',
      field: 'plannedStartDate',
      message: 'Дата планового старта проекта должна быть в формате ГГГГ-ММ-ДД.',
    });
  }
  if (scenario.contractualFinishDate && !isValidIsoDate(scenario.contractualFinishDate)) {
    diagnostics.push({
      code: 'INVALID_CONTRACT_FINISH',
      severity: 'error',
      field: 'contractualFinishDate',
      message: 'Дата договорного окончания должна быть в формате ГГГГ-ММ-ДД.',
    });
  }

  const fixedOverhead = parseStrictDecimal(scenario.fixedOverhead);
  const monthlyOverhead = parseStrictDecimal(scenario.monthlyOverhead);
  const otherDirectCost = parseStrictDecimal(scenario.otherDirectCost);
  const reservePct = parseStrictDecimal(scenario.reservePct);
  const targetMarginPct = parseStrictDecimal(scenario.targetMarginPct);

  if (!fixedOverhead || fixedOverhead.lt(0)) {
    diagnostics.push({
      code: 'INVALID_FIXED_OVERHEAD',
      severity: 'error',
      field: 'fixedOverhead',
      message: 'Фиксированные накладные должны быть ≥ 0.',
    });
  }
  if (!monthlyOverhead || monthlyOverhead.lt(0)) {
    diagnostics.push({
      code: 'INVALID_MONTHLY_OVERHEAD',
      severity: 'error',
      field: 'monthlyOverhead',
      message: 'Временные накладные в месяц должны быть ≥ 0.',
    });
  }
  if (!otherDirectCost || otherDirectCost.lt(0)) {
    diagnostics.push({
      code: 'INVALID_OTHER_COST',
      severity: 'error',
      field: 'otherDirectCost',
      message: 'Прочие прямые расходы должны быть ≥ 0.',
    });
  }
  if (!reservePct || reservePct.lt(0) || reservePct.gt(100)) {
    diagnostics.push({
      code: 'INVALID_RESERVE_PCT',
      severity: 'error',
      field: 'reservePct',
      message: 'Резерв должен быть от 0% до 100%.',
    });
  }
  if (!targetMarginPct || targetMarginPct.lt(0) || targetMarginPct.gte(100)) {
    diagnostics.push({
      code: 'INVALID_TARGET_MARGIN',
      severity: 'error',
      field: 'targetMarginPct',
      message: 'Целевая маржа должна быть ≥ 0% и строго меньше 100% (иначе деление на ноль).',
    });
  }

  // F10: Validate configurable VAT rate and reject mixed VAT bases between scenario, estimate version, and lines!
  if (scenario.vatRatePct !== undefined) {
    const vatDec = parseStrictDecimal(scenario.vatRatePct);
    if (!vatDec || vatDec.lt(0) || vatDec.gte(100)) {
      diagnostics.push({
        code: 'INVALID_VAT_RATE',
        severity: 'error',
        field: 'vatRatePct',
        message: 'Ставка НДС должна быть в диапазоне от 0% до 99.99%.',
      });
    }
  }

  if (options?.estimateVersion) {
    const ev = options.estimateVersion;
    const evTax = normalizeTaxBasis(ev.taxBasis, ev.vatRatePct);
    if (
      evTax.kind !== normTax.kind ||
      (evTax.kind === 'with_vat' && evTax.vatRatePct !== normTax.vatRatePct)
    ) {
      diagnostics.push({
        code: 'MIXED_VAT_BASIS',
        severity: 'error',
        field: 'taxBasis',
        message: `Смешение налоговых баз: смета задана как «${formatTaxBasisLabel(ev.taxBasis, ev.vatRatePct)}», а сценарий — как «${taxLabel}». Приведите смету и сценарий к единой базе НДС.`,
      });
    } else {
      const mismatchedLine = ev.lines.find(
        (l) => isAccountableRowType(l.rowType) && normalizeTaxBasis(l.taxBasis, ev.vatRatePct).kind !== normTax.kind,
      );
      if (mismatchedLine) {
        diagnostics.push({
          code: 'MIXED_VAT_BASIS',
          severity: 'error',
          field: 'taxBasis',
          message: `В смете смешаны строки с НДС и без НДС (например, строка «${mismatchedLine.description}»). Приведите все позиции к единой налоговой базе.`,
        });
      }
    }
  }

  if (scenario.overheadStartDate && !isValidIsoDate(scenario.overheadStartDate)) {
    diagnostics.push({
      code: 'INVALID_OVERHEAD_WINDOW',
      severity: 'error',
      field: 'overheadStartDate',
      message: 'Дата начала начисления временных накладных должна быть в формате ГГГГ-ММ-ДД.',
    });
  }
  if (scenario.overheadEndDate && !isValidIsoDate(scenario.overheadEndDate)) {
    diagnostics.push({
      code: 'INVALID_OVERHEAD_WINDOW',
      severity: 'error',
      field: 'overheadEndDate',
      message: 'Дата окончания начисления временных накладных должна быть в формате ГГГГ-ММ-ДД.',
    });
  }
  if (
    scenario.overheadStartDate &&
    scenario.overheadEndDate &&
    isValidIsoDate(scenario.overheadStartDate) &&
    isValidIsoDate(scenario.overheadEndDate) &&
    diffCalendarDays(scenario.overheadStartDate, scenario.overheadEndDate) < 0
  ) {
    diagnostics.push({
      code: 'INVALID_OVERHEAD_WINDOW',
      severity: 'error',
      field: 'overheadStartDate',
      message: `Дата начала начисления накладных (${scenario.overheadStartDate}) позже даты окончания (${scenario.overheadEndDate}).`,
    });
  }

  // Validate pool and front date windows
  for (const pool of scenario.resourcePools) {
    if (
      pool.availabilityStart &&
      pool.availabilityEnd &&
      isValidIsoDate(pool.availabilityStart) &&
      isValidIsoDate(pool.availabilityEnd) &&
      diffCalendarDays(pool.availabilityStart, pool.availabilityEnd) < 0
    ) {
      diagnostics.push({
        code: 'INVALID_POOL_WINDOW',
        severity: 'error',
        field: `resourcePool.${pool.id}`,
        message: `Пул «${pool.name}»: дата начала доступности (${pool.availabilityStart}) позже даты окончания (${pool.availabilityEnd}).`,
      });
    }
    if (
      pool.retentionStart &&
      pool.retentionEnd &&
      isValidIsoDate(pool.retentionStart) &&
      isValidIsoDate(pool.retentionEnd) &&
      diffCalendarDays(pool.retentionStart, pool.retentionEnd) < 0
    ) {
      diagnostics.push({
        code: 'INVALID_POOL_RETENTION_WINDOW',
        severity: 'error',
        field: `resourcePool.${pool.id}`,
        message: `Пул «${pool.name}»: дата начала периода содержания (${pool.retentionStart}) позже даты окончания (${pool.retentionEnd}).`,
      });
    }
  }
  for (const front of scenario.fronts) {
    if (
      front.releaseDate &&
      front.availableUntil &&
      isValidIsoDate(front.releaseDate) &&
      isValidIsoDate(front.availableUntil) &&
      diffCalendarDays(front.releaseDate, front.availableUntil) < 0
    ) {
      diagnostics.push({
        code: 'INVALID_FRONT_WINDOW',
        severity: 'error',
        field: `front.${front.id}`,
        message: `Фронт «${front.name}»: дата освобождения (${front.releaseDate}) позже даты закрытия (${front.availableUntil}).`,
      });
    }
  }

  // Validate calendar has at least one working day in next 60 days (S05 empty calendar guard)
  const holidaysSet = new Set(scenario.holidays.filter((h) => isValidIsoDate(h)));
  if (isValidIsoDate(scenario.plannedStartDate)) {
    let foundWorkday = false;
    for (let i = 0; i < 60; i += 1) {
      if (isWorkingDay(addCalendarDays(scenario.plannedStartDate, i), scenario.workWeekDays, holidaysSet)) {
        foundWorkday = true;
        break;
      }
    }
    if (!foundWorkday) {
      diagnostics.push({
        code: 'EMPTY_CALENDAR',
        severity: 'error',
        field: 'holidays',
        message: 'В рабочем календаре отсутствуют рабочие дни в ближайшие 60 дней.',
      });
    }
  }

  // Validate dependencies & DAG cycles (S05)
  const opById = new Map(scenario.operations.map((o) => [o.id, o]));
  for (const dep of scenario.dependencies) {
    if (dep.predecessorId === dep.successorId) {
      diagnostics.push({
        code: 'SELF_DEPENDENCY',
        severity: 'error',
        field: 'dependencies',
        message: `Операция «${opById.get(dep.predecessorId)?.label ?? dep.predecessorId}» ссылается сама на себя.`,
      });
    } else if (!opById.has(dep.predecessorId) || !opById.has(dep.successorId)) {
      diagnostics.push({
        code: 'BROKEN_DEPENDENCY',
        severity: 'error',
        field: 'dependencies',
        message: 'Обнаружена зависимость на несуществующую операцию в сценарии.',
      });
    }
  }

  const dagCheck = checkDagAndComputeDownstreamDepth(scenario.operations, scenario.dependencies);
  if (!dagCheck.valid) {
    diagnostics.push({
      code: 'DEPENDENCY_CYCLE',
      severity: 'error',
      field: 'dependencies',
      message: `Обнаружен цикл технологических зависимостей: ${dagCheck.cycleNodes.join(' → ')}. Исправьте связи перед расчётом.`,
    });
  }

  // Validate operation numeric parameters
  for (const op of scenario.operations) {
    const vol = parseStrictDecimal(op.volume);
    if (!vol || vol.lt(0)) {
      diagnostics.push({
        code: 'INVALID_OP_VOLUME',
        severity: 'error',
        field: `operation.${op.id}.volume`,
        message: `Операция «${op.label}»: некорректный объём.`,
      });
    }
    if (op.normPerShift !== null) {
      const norm = parseStrictDecimal(op.normPerShift);
      if (!norm || norm.lte(0)) {
        diagnostics.push({
          code: 'INVALID_OP_NORM',
          severity: 'error',
          field: `operation.${op.id}.normPerShift`,
          message: `Операция «${op.label}»: норма выработки должна быть > 0 (или не задана).`,
        });
      }
    }
    const eff = parseStrictDecimal(op.efficiencyFactor);
    if (!eff || eff.lte(0)) {
      diagnostics.push({
        code: 'INVALID_OP_EFF',
        severity: 'error',
        field: `operation.${op.id}.efficiencyFactor`,
        message: `Операция «${op.label}»: коэффициент производительности должен быть > 0.`,
      });
    }
    const sh = parseStrictDecimal(op.shiftHours);
    if (!sh || sh.lte(0) || sh.gt(24)) {
      diagnostics.push({
        code: 'INVALID_OP_SHIFT',
        severity: 'error',
        field: `operation.${op.id}.shiftHours`,
        message: `Операция «${op.label}»: длительность смены должна быть от 0 до 24 ч.`,
      });
    }
    if (!Number.isInteger(op.assignedCrews) || op.assignedCrews < 1) {
      diagnostics.push({
        code: 'INVALID_OP_CREWS',
        severity: 'error',
        field: `operation.${op.id}.assignedCrews`,
        message: `Операция «${op.label}»: число бригад должно быть ≥ 1.`,
      });
    }
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    return buildInvalidMvpSnapshot(
      scenario,
      inputHash,
      calculatedAt,
      requestSeq,
      diagnostics,
      missingFields,
      normalizedEstimate,
    );
  }

  // 2. Build lookup maps
  const frontById = new Map(scenario.fronts.map((f) => [f.id, f]));
  const milestoneById = new Map(scenario.milestones.map((m) => [m.id, m]));
  const poolById = new Map(scenario.resourcePools.map((p) => [p.id, p]));
  const predsByOpId = new Map<string, ScenarioRecord['dependencies']>();
  for (const dep of scenario.dependencies) {
    const arr = predsByOpId.get(dep.successorId) ?? [];
    arr.push(dep);
    predsByOpId.set(dep.successorId, arr);
  }

  // Prepare per-operation state for resource-constrained scheduling
  interface OpSimState {
    op: ScenarioOperation;
    volume: ExactDecimalValue;
    remainingVolume: ExactDecimalValue;
    effectiveOutputPerShift: ExactDecimalValue | null;
    personHoursPerUnit: ExactDecimalValue | null;
    totalProductivePersonHours: ExactDecimalValue | null;
    crewSize: number;
    frontCap: number;
    frontLimited: boolean;
    poolLimited: boolean;
    canSchedule: boolean;
    done: boolean;
    startDate: string | null;
    finishDate: string | null;
    workDates: string[];
    maxActiveCrews: number;
    delayedByMilestone: string | null;
    delayedByPredecessor: string | null;
    productiveHoursDone: ExactDecimalValue;
  }

  const simStates = new Map<string, OpSimState>();
  let anyUnschedulableOp = false;

  for (const op of scenario.operations) {
    const vol = parseStrictDecimal(op.volume)!;
    const eff = parseStrictDecimal(op.efficiencyFactor)!;
    const sh = parseStrictDecimal(op.shiftHours)!;
    const pool = op.resourcePoolId ? poolById.get(op.resourcePoolId) ?? null : null;
    const crewSize = pool ? pool.crewSize : op.crewSize;
    const front = op.frontId ? frontById.get(op.frontId) ?? null : null;

    let frontCap = Number.POSITIVE_INFINITY;
    if (op.maxCrewsByFront !== null) frontCap = Math.min(frontCap, op.maxCrewsByFront);
    if (front && front.maxCrews !== null) frontCap = Math.min(frontCap, front.maxCrews);
    const frontLimited = op.assignedCrews > frontCap;

    let canSchedule = true;
    let effectiveOutputPerShift: ExactDecimalValue | null = null;
    let personHoursPerUnit: ExactDecimalValue | null = null;
    let totalProductivePersonHours: ExactDecimalValue | null = null;

    if (op.normPerShift === null) {
      canSchedule = false;
      anyUnschedulableOp = true;
      missingFields.push({
        field: `operation.${op.id}.normPerShift`,
        label: `Норма выработки (${op.label})`,
      });
      diagnostics.push({
        code: 'MISSING_NORM',
        severity: 'warning',
        field: `operation.${op.id}.normPerShift`,
        message: `Операция «${op.label}»: не задана норма выработки — сроки не рассчитаны.`,
      });
    } else {
      const norm = parseStrictDecimal(op.normPerShift)!;
      effectiveOutputPerShift = norm.mul(eff);
      personHoursPerUnit = new ExactDecimal(crewSize).mul(sh).div(effectiveOutputPerShift);
      totalProductivePersonHours = vol.mul(personHoursPerUnit);
    }

    if (pool && pool.availableCrews <= 0 && vol.gt(0)) {
      canSchedule = false;
      anyUnschedulableOp = true;
      diagnostics.push({
        code: 'UNAVAILABLE_POOL',
        severity: 'warning',
        field: `pool.${pool.id}`,
        message: `Пул «${pool.name}» имеет 0 доступных бригад — операция «${op.label}» не может быть выполнена.`,
      });
    }

    if (frontLimited) {
      diagnostics.push({
        code: 'FRONT_CAPACITY_LIMITED',
        severity: 'warning',
        field: `operation.${op.id}.maxCrewsByFront`,
        message: `Операция «${op.label}»: фронт ограничивает число бригад до ${frontCap} (назначено ${op.assignedCrews}).`,
      });
    }

    if (op.normSource === 'ai_suggested' || op.normSource === 'estimated_from_analog') {
      diagnostics.push({
        code: 'PRELIMINARY_NORM_SOURCE',
        severity: 'info',
        field: `operation.${op.id}.normPerShift`,
        message: `Операция «${op.label}»: используется неподтверждённая норма (${op.normSource === 'ai_suggested' ? 'предложение ИИ' : 'аналог'}).`,
      });
    }

    simStates.set(op.id, {
      op,
      volume: vol,
      remainingVolume: vol,
      effectiveOutputPerShift,
      personHoursPerUnit,
      totalProductivePersonHours,
      crewSize,
      frontCap,
      frontLimited,
      poolLimited: false,
      canSchedule,
      done: vol.eq(0),
      startDate: null,
      finishDate: null,
      workDates: [],
      maxActiveCrews: 0,
      delayedByMilestone: null,
      delayedByPredecessor: null,
      productiveHoursDone: new ExactDecimal(0),
    });
  }

  // 3. Forward Resource-Constrained Heuristic Scheduler (P3: S01-S06)
  const totalAvailableHeadcount = scenario.resourcePools.reduce(
    (acc, p) => acc + p.availableCrews * p.crewSize,
    0,
  );

  // Track pool usage spans, max simultaneous crews, and daily active crews for exact salary & idle calculation (C03, C04, F8, F9)
  const poolFirstDate = new Map<string, string>();
  const poolLastDate = new Map<string, string>();
  const poolMaxSimultaneousCrews = new Map<string, number>();
  const poolDailyActiveCrews = new Map<string, Map<string, number>>();

  const dailyRawMap = new Map<string, DailyProjectLoad>();
  let horizonExceeded = false;
  let scannedDays = 0;
  let cursor = scenario.plannedStartDate;

  const schedulableStates = Array.from(simStates.values()).filter((s) => s.canSchedule && !s.done);

  while (schedulableStates.some((s) => !s.done)) {
    if (scannedDays >= MAX_HORIZON_DAYS) {
      horizonExceeded = true;
      diagnostics.push({
        code: 'HORIZON_EXCEEDED',
        severity: 'warning',
        message:
          'Горизонт планирования превысил 5 лет: часть операций не завершена (проверьте доступность пулов, закрытие фронтов, вехи или нормы).',
      });
      break;
    }

    const workday = isWorkingDay(cursor, scenario.workWeekDays, holidaysSet);
    const byTrade: Record<string, number> = {};
    const byPool: Record<string, number> = {};
    const activeOperationIds: string[] = [];

    // Compute available pool crews on date cursor
    const poolAvailToday = new Map<string, number>();
    let availableHeadcountToday = 0;
    for (const pool of scenario.resourcePools) {
      const afterStart =
        !pool.availabilityStart || diffCalendarDays(pool.availabilityStart, cursor) >= 0;
      const beforeEnd =
        !pool.availabilityEnd || diffCalendarDays(cursor, pool.availabilityEnd) >= 0;
      const avail = afterStart && beforeEnd ? pool.availableCrews : 0;
      poolAvailToday.set(pool.id, avail);
      availableHeadcountToday += avail * pool.crewSize;
    }

    const frontAvailToday = new Map<string, number>();
    for (const front of scenario.fronts) {
      const released =
        !front.releaseDate || diffCalendarDays(front.releaseDate, cursor) >= 0;
      const beforeClose =
        !front.availableUntil || diffCalendarDays(cursor, front.availableUntil) >= 0;
      const isBlocked = (front.blockedPeriods ?? []).some(
        (bp) =>
          isValidIsoDate(bp.startDate) &&
          isValidIsoDate(bp.endDate) &&
          diffCalendarDays(bp.startDate, cursor) >= 0 &&
          diffCalendarDays(cursor, bp.endDate) >= 0,
      );
      frontAvailToday.set(
        front.id,
        released && beforeClose && !isBlocked ? (front.maxCrews ?? Number.POSITIVE_INFINITY) : 0,
      );
    }

    let totalHeadcountToday = 0;
    let deficitHeadcountToday = 0;

    if (workday) {
      // Find all ready operations for date `cursor`
      const ready: Array<{ state: OpSimState; earliest: string }> = [];

      for (const st of schedulableStates) {
        if (st.done) continue;

        let earliest = scenario.plannedStartDate;
        let predsSatisfied = true;

        // Check FS predecessors
        const preds = predsByOpId.get(st.op.id) ?? [];
        for (const dep of preds) {
          const predSt = simStates.get(dep.predecessorId);
          if (!predSt) continue;
          if (!predSt.done) {
            predsSatisfied = false;
            break;
          }
          if (predSt.finishDate) {
            let allowedAfterPred: string;
            if (dep.lagDays <= 0) {
              allowedAfterPred = addCalendarDays(predSt.finishDate, 1);
            } else if (dep.lagCalendar === 'work') {
              allowedAfterPred = addCalendarDays(
                addWorkingDays(predSt.finishDate, dep.lagDays, scenario.workWeekDays, holidaysSet),
                1,
              );
            } else {
              allowedAfterPred = addCalendarDays(predSt.finishDate, dep.lagDays + 1);
            }
            if (diffCalendarDays(earliest, allowedAfterPred) > 0) {
              earliest = allowedAfterPred;
              st.delayedByPredecessor = predSt.op.label;
            }
          }
        }

        if (!predsSatisfied) continue;

        // Check front release date ("доступно с даты")
        const front = st.op.frontId ? frontById.get(st.op.frontId) : null;
        if (front?.releaseDate && diffCalendarDays(earliest, front.releaseDate) > 0) {
          earliest = front.releaseDate;
        }

        // Check linked milestones ("доступно с даты" per S02)
        for (const msId of st.op.milestoneIds) {
          const ms = milestoneById.get(msId);
          if (ms && diffCalendarDays(earliest, ms.date) > 0) {
            earliest = ms.date;
            st.delayedByMilestone = `${ms.name} (${ms.date})`;
          }
        }

        if (diffCalendarDays(earliest, cursor) >= 0) {
          ready.push({ state: st, earliest });
        }
      }

      // Deterministic priority: (1) longer downstream chain, (2) earlier earliestStart, (3) stable ID
      ready.sort((a, b) => {
        const depthDiff =
          (dagCheck.downstreamDepth.get(b.state.op.id) ?? 0) -
          (dagCheck.downstreamDepth.get(a.state.op.id) ?? 0);
        if (depthDiff !== 0) return depthDiff;
        const dateDiff = diffCalendarDays(b.earliest, a.earliest);
        if (dateDiff !== 0) return dateDiff;
        return a.state.op.id.localeCompare(b.state.op.id);
      });

      const poolUsedToday = new Map<string, number>();

      for (const { state: st } of ready) {
        const desiredCrews = Math.min(st.op.assignedCrews, st.frontCap);
        // S-P7-2: Keep total front capacity separate from per-operation maxCrewsByFront!
        const frontPoolRemaining = st.op.frontId
          ? (frontAvailToday.get(st.op.frontId) ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY;
        const opFrontLimit =
          st.op.maxCrewsByFront !== null ? st.op.maxCrewsByFront : Number.POSITIVE_INFINITY;
        const frontAllowedForOp = Math.min(frontPoolRemaining, opFrontLimit);

        const poolId = st.op.resourcePoolId;
        const poolRemaining = poolId
          ? (poolAvailToday.get(poolId) ?? 0)
          : Number.POSITIVE_INFINITY;

        const grantedCrews = Math.min(desiredCrews, frontAllowedForOp, poolRemaining);

        if (grantedCrews < desiredCrews) {
          if (poolId && poolRemaining < desiredCrews) {
            st.poolLimited = true;
          }
          deficitHeadcountToday += (desiredCrews - Math.max(0, grantedCrews)) * st.crewSize;
        }

        if (grantedCrews >= 1 && st.effectiveOutputPerShift && st.personHoursPerUnit) {
          // Deduct from pool & front for today -> guarantees zero double booking!
          if (poolId) {
            poolAvailToday.set(poolId, poolRemaining - grantedCrews);
            const usedNow = (poolUsedToday.get(poolId) ?? 0) + grantedCrews;
            poolUsedToday.set(poolId, usedNow);
            let dailyPoolMap = poolDailyActiveCrews.get(poolId);
            if (!dailyPoolMap) {
              dailyPoolMap = new Map<string, number>();
              poolDailyActiveCrews.set(poolId, dailyPoolMap);
            }
            dailyPoolMap.set(cursor, usedNow);
            if (!poolFirstDate.has(poolId)) poolFirstDate.set(poolId, cursor);
            poolLastDate.set(poolId, cursor);
            if (usedNow > (poolMaxSimultaneousCrews.get(poolId) ?? 0)) {
              poolMaxSimultaneousCrews.set(poolId, usedNow);
            }
          }
          if (st.op.frontId && Number.isFinite(frontPoolRemaining)) {
            frontAvailToday.set(st.op.frontId, frontPoolRemaining - grantedCrews);
          }

          const dailyCap = st.effectiveOutputPerShift.mul(grantedCrews);
          const doneToday = st.remainingVolume.gt(dailyCap) ? dailyCap : st.remainingVolume;
          st.remainingVolume = st.remainingVolume.minus(doneToday);
          st.productiveHoursDone = st.productiveHoursDone.plus(
            doneToday.mul(st.personHoursPerUnit),
          );

          if (!st.startDate) st.startDate = cursor;
          st.finishDate = cursor;
          st.workDates.push(cursor);
          if (grantedCrews > st.maxActiveCrews) st.maxActiveCrews = grantedCrews;
          if (st.remainingVolume.lte(0)) {
            st.remainingVolume = new ExactDecimal(0);
            st.done = true;
          }

          const hc = grantedCrews * st.crewSize;
          totalHeadcountToday += hc;
          byTrade[st.op.trade] = (byTrade[st.op.trade] ?? 0) + hc;
          if (poolId) {
            byPool[poolId] = (byPool[poolId] ?? 0) + hc;
          }
          activeOperationIds.push(st.op.id);
        }
      }
    }

    dailyRawMap.set(cursor, {
      date: cursor,
      isWorkday: workday,
      totalHeadcount: totalHeadcountToday,
      availableHeadcount: availableHeadcountToday,
      deficitHeadcount: deficitHeadcountToday,
      byTrade,
      byPool,
      activeOperationIds,
    });

    cursor = addCalendarDays(cursor, 1);
    scannedDays += 1;
  }

  // 4. Overall Schedule Bounds & Daily Timeline
  let workStartDate: string | null = null;
  let workFinishDate: string | null = null;
  let totalWorkShifts = 0;
  let totalProductivePersonHours = new ExactDecimal(0);

  for (const st of simStates.values()) {
    if (st.startDate && (!workStartDate || diffCalendarDays(workStartDate, st.startDate) < 0)) {
      workStartDate = st.startDate;
    }
    if (st.finishDate && (!workFinishDate || diffCalendarDays(workFinishDate, st.finishDate) > 0)) {
      workFinishDate = st.finishDate;
    }
    totalWorkShifts += st.workDates.length;
    if (st.totalProductivePersonHours) {
      totalProductivePersonHours = totalProductivePersonHours.plus(st.totalProductivePersonHours);
    }
  }

  const calendarDurationDays =
    workStartDate && workFinishDate ? inclusiveCalendarDays(workStartDate, workFinishDate) : null;

  let calendarDelayDays: number | null = null;
  let meetsDeadline: boolean | null = null;
  if (scenario.contractualFinishDate && workFinishDate && !anyUnschedulableOp && !horizonExceeded) {
    calendarDelayDays = diffCalendarDays(scenario.contractualFinishDate, workFinishDate);
    meetsDeadline = calendarDelayDays <= 0;
    if (!meetsDeadline) {
      diagnostics.push({
        code: 'DEADLINE_EXCEEDED',
        severity: 'warning',
        field: 'contractualFinishDate',
        message: `Прогнозное окончание (${workFinishDate}) позже договорного срока (${scenario.contractualFinishDate}) на ${calendarDelayDays} кал. дн.`,
      });
    }
  } else if (scenario.contractualFinishDate && scenario.operations.length === 0) {
    calendarDelayDays = 0;
    meetsDeadline = true;
  }

  // Build daily load timeline from plannedStartDate to max(workFinishDate, contractualFinishDate)
  let visualEnd = workFinishDate ?? scenario.plannedStartDate;
  if (scenario.contractualFinishDate && diffCalendarDays(visualEnd, scenario.contractualFinishDate) > 0) {
    visualEnd = scenario.contractualFinishDate;
  }
  const totalSpanDays = Math.max(1, inclusiveCalendarDays(scenario.plannedStartDate, visualEnd));
  const dailyLoadTruncated = totalSpanDays > MAX_DAILY_LOAD_DAYS;
  const daysToExport = Math.min(totalSpanDays, MAX_DAILY_LOAD_DAYS);

  const dailyLoad: DailyProjectLoad[] = [];
  let peakHeadcount = 0;
  let peakHeadcountDate: string | null = null;
  let maxDeficitHeadcount = 0;

  for (let i = 0; i < daysToExport; i += 1) {
    const iso = addCalendarDays(scenario.plannedStartDate, i);
    const entry = dailyRawMap.get(iso) ?? {
      date: iso,
      isWorkday: isWorkingDay(iso, scenario.workWeekDays, holidaysSet),
      totalHeadcount: 0,
      availableHeadcount: totalAvailableHeadcount,
      deficitHeadcount: 0,
      byTrade: {},
      byPool: {},
      activeOperationIds: [],
    };
    if (entry.totalHeadcount > peakHeadcount) {
      peakHeadcount = entry.totalHeadcount;
      peakHeadcountDate = iso;
    }
    if (entry.deficitHeadcount > maxDeficitHeadcount) {
      maxDeficitHeadcount = entry.deficitHeadcount;
    }
    dailyLoad.push(entry);
  }

  // Also check peak beyond truncated preview
  for (const entry of dailyRawMap.values()) {
    if (entry.totalHeadcount > peakHeadcount) {
      peakHeadcount = entry.totalHeadcount;
      peakHeadcountDate = entry.date;
    }
    if (entry.deficitHeadcount > maxDeficitHeadcount) {
      maxDeficitHeadcount = entry.deficitHeadcount;
    }
  }

  const monthsAxis = buildMonthsRange(scenario.plannedStartDate, visualEnd);

  // Build monthly headcount rollup for multi-year UI/export clarity (S-P7-3)
  const monthlyBucketMap = new Map<
    string,
    { workDays: number; peakHeadcount: number; sumHeadcount: number; maxDeficit: number; byTradePeak: Record<string, number> }
  >();
  for (const d of dailyLoad) {
    const ym = getYearMonth(d.date);
    let bucket = monthlyBucketMap.get(ym);
    if (!bucket) {
      bucket = { workDays: 0, peakHeadcount: 0, sumHeadcount: 0, maxDeficit: 0, byTradePeak: {} };
      monthlyBucketMap.set(ym, bucket);
    }
    if (d.isWorkday) {
      bucket.workDays += 1;
      bucket.sumHeadcount += d.totalHeadcount;
    }
    if (d.totalHeadcount > bucket.peakHeadcount) bucket.peakHeadcount = d.totalHeadcount;
    if (d.deficitHeadcount > bucket.maxDeficit) bucket.maxDeficit = d.deficitHeadcount;
    for (const [trade, hc] of Object.entries(d.byTrade)) {
      if (hc > (bucket.byTradePeak[trade] ?? 0)) {
        bucket.byTradePeak[trade] = hc;
      }
    }
  }
  const monthlyLoadSummary: MonthlyProjectLoadSummary[] = monthsAxis.map((month) => {
    const b = monthlyBucketMap.get(month);
    if (!b) {
      return { month, workDays: 0, peakHeadcount: 0, avgHeadcount: '0.0', maxDeficit: 0, byTradePeak: {} };
    }
    const avg = b.workDays > 0 ? new ExactDecimal(b.sumHeadcount).div(b.workDays) : new ExactDecimal(0);
    return {
      month,
      workDays: b.workDays,
      peakHeadcount: b.peakHeadcount,
      avgHeadcount: formatFixedString(avg, 1),
      maxDeficit: b.maxDeficit,
      byTradePeak: b.byTradePeak,
    };
  });

  // 5. Economics — Revenue & Direct Costs (Exact Decimal, C01–C11, F1–F10)
  let revenueWork = new ExactDecimal(0);
  let revenueMaterial = new ExactDecimal(0);
  let revenueCombined = new ExactDecimal(0);
  let informationalCustomerMaterial = new ExactDecimal(0);

  let costPieceworkTotal: ExactDecimalValue | null = new ExactDecimal(0);
  let costMaterialTotal: ExactDecimalValue | null = new ExactDecimal(0);

  const opPieceCostMap = new Map<string, ExactDecimalValue | null>();
  const opMaterialCostMap = new Map<string, ExactDecimalValue | null>();
  const opAllocatedSalaryMap = new Map<string, ExactDecimalValue | null>();

  for (const st of simStates.values()) {
    const { op } = st;
    const rw = roundMoney(parseStrictDecimal(op.contractWorkTotal) ?? new ExactDecimal(0));
    const rc = roundMoney(parseStrictDecimal(op.contractCombinedTotal) ?? new ExactDecimal(0));
    let rm = new ExactDecimal(0);

    if (op.supplyMode === 'customer_supplied') {
      const infoMat = roundMoney(
        parseStrictDecimal(op.informationalCustomerMaterial ?? op.contractMaterialTotal) ??
          new ExactDecimal(0),
      );
      informationalCustomerMaterial = informationalCustomerMaterial.plus(infoMat);
      rm = new ExactDecimal(0);
    } else if (op.supplyMode === 'contractor_supplied' || op.supplyMode === 'mixed') {
      rm = roundMoney(parseStrictDecimal(op.contractMaterialTotal) ?? new ExactDecimal(0));
      if (op.supplyMode === 'mixed' && op.informationalCustomerMaterial) {
        const infoMat = roundMoney(parseStrictDecimal(op.informationalCustomerMaterial) ?? new ExactDecimal(0));
        informationalCustomerMaterial = informationalCustomerMaterial.plus(infoMat);
      }
    }

    revenueWork = revenueWork.plus(rw);
    revenueMaterial = revenueMaterial.plus(rm);
    revenueCombined = revenueCombined.plus(rc);

    // Piecework labor
    if (op.paymentMode === 'piecework') {
      opAllocatedSalaryMap.set(op.id, new ExactDecimal(0));
      if (st.volume.eq(0)) {
        opPieceCostMap.set(op.id, new ExactDecimal(0));
      } else if (op.internalPieceRate === null) {
        opPieceCostMap.set(op.id, null);
        costPieceworkTotal = null;
        missingFields.push({
          field: `operation.${op.id}.internalPieceRate`,
          label: `Сдельная ставка (${op.label})`,
        });
        diagnostics.push({
          code: 'MISSING_PIECE_RATE',
          severity: 'warning',
          field: `operation.${op.id}.internalPieceRate`,
          message: `Операция «${op.label}»: не указана внутренняя сдельная ставка (не приравнена к 0).`,
        });
      } else {
        const rate = parseStrictDecimal(op.internalPieceRate)!;
        const cPiece = roundMoney(st.volume.mul(rate));
        opPieceCostMap.set(op.id, cPiece);
        if (costPieceworkTotal !== null) {
          costPieceworkTotal = costPieceworkTotal.plus(cPiece);
        }
      }
    } else {
      opPieceCostMap.set(op.id, new ExactDecimal(0));
    }

    // Materials purchase cost
    if (op.supplyMode === 'customer_supplied' || op.supplyMode === 'works_only') {
      opMaterialCostMap.set(op.id, new ExactDecimal(0));
    } else if (op.internalMaterialPurchaseCost === null) {
      opMaterialCostMap.set(op.id, null);
      costMaterialTotal = null;
      missingFields.push({
        field: `operation.${op.id}.internalMaterialPurchaseCost`,
        label: `Закупочная себестоимость материалов (${op.label})`,
      });
      diagnostics.push({
        code: 'MISSING_MATERIAL_PURCHASE',
        severity: 'warning',
        field: `operation.${op.id}.internalMaterialPurchaseCost`,
        message: `Операция «${op.label}»: не указана закупочная стоимость материалов подрядчика.`,
      });
    } else {
      const cm = roundMoney(parseStrictDecimal(op.internalMaterialPurchaseCost)!);
      opMaterialCostMap.set(op.id, cm);
      if (costMaterialTotal !== null) {
        costMaterialTotal = costMaterialTotal.plus(cm);
      }
    }
  }

  // Salaried labor calculation — separates permanent_staff vs temporary_staff, tracks paid idle & unused staff (C03, C04, F8, F9)
  let costSalaryTotal: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalaryPermanent: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalaryTemporary: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalaryPaidIdle: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalaryUnusedStaff: ExactDecimalValue | null = new ExactDecimal(0);
  let costSalaryUnallocatedIdle: ExactDecimalValue | null = new ExactDecimal(0);

  const salariedOpsByGroup = new Map<string, OpSimState[]>();
  for (const st of simStates.values()) {
    if (st.op.paymentMode !== 'salary') continue;
    const key = st.op.resourcePoolId ? `pool:${st.op.resourcePoolId}` : `op:${st.op.id}`;
    const arr = salariedOpsByGroup.get(key) ?? [];
    arr.push(st);
    salariedOpsByGroup.set(key, arr);
  }

  // Also include permanent_staff salaried pools that had 0 assigned operations so unused permanent headcount is never hidden!
  for (const pool of scenario.resourcePools) {
    if (pool.paymentMode === 'salary' && pool.staffingType === 'permanent_staff' && pool.availableCrews > 0) {
      const key = `pool:${pool.id}`;
      if (!salariedOpsByGroup.has(key)) {
        salariedOpsByGroup.set(key, []);
      }
    }
  }

  const markSalaryUnknown = (states: OpSimState[]) => {
    costSalaryTotal = null;
    costSalaryPermanent = null;
    costSalaryTemporary = null;
    costSalaryPaidIdle = null;
    costSalaryUnusedStaff = null;
    costSalaryUnallocatedIdle = null;
    for (const s of states) opAllocatedSalaryMap.set(s.op.id, null);
  };

  for (const [groupKey, states] of salariedOpsByGroup.entries()) {
    const isPool = groupKey.startsWith('pool:');
    const pool = isPool ? poolById.get(groupKey.slice(5)) ?? null : null;
    const staffingType =
      pool?.staffingType === 'permanent_staff'
        ? 'permanent_staff'
        : 'temporary_staff';

    const nonZeroStates = states.filter((s) => s.volume.gt(0));
    if (nonZeroStates.length === 0 && staffingType !== 'permanent_staff') {
      for (const s of states) opAllocatedSalaryMap.set(s.op.id, new ExactDecimal(0));
      continue;
    }

    const salaryStr =
      pool?.monthlySalaryPerWorker ?? nonZeroStates[0]?.op.monthlySalaryPerWorker ?? null;
    const monthlySalary = parseStrictDecimal(salaryStr);

    if (monthlySalary === null) {
      markSalaryUnknown(nonZeroStates);
      if (nonZeroStates.length > 0) {
        for (const s of nonZeroStates) {
          missingFields.push({
            field: `operation.${s.op.id}.monthlySalaryPerWorker`,
            label: `Оклад работника (${pool ? pool.name : s.op.label})`,
          });
        }
      } else if (pool) {
        missingFields.push({
          field: `resourcePool.${pool.id}.monthlySalaryPerWorker`,
          label: `Оклад работника (${pool.name})`,
        });
      }
      diagnostics.push({
        code: 'MISSING_SALARY',
        severity: 'warning',
        message: `Не указана полная месячная стоимость штатного работника для «${pool ? pool.name : nonZeroStates[0]?.op.label ?? groupKey}».`,
      });
      continue;
    }

    // Actual work span [spanStart, spanFinish] for this pool's operations
    let spanStart: string | null = null;
    let spanFinish: string | null = null;
    let missingDates = false;
    for (const s of nonZeroStates) {
      if (!s.startDate || !s.finishDate) {
        missingDates = true;
      } else {
        if (!spanStart || diffCalendarDays(spanStart, s.startDate) < 0) spanStart = s.startDate;
        if (!spanFinish || diffCalendarDays(spanFinish, s.finishDate) > 0) spanFinish = s.finishDate;
      }
    }

    if (missingDates) {
      markSalaryUnknown(nonZeroStates);
      continue;
    }

    // Determine retention window [retentionStart, retentionEnd]
    // P7.1: Supports explicit retentionStart/retentionEnd independent of operation dates AND pre-front mobilization idle!
    let retentionStart: string | null = spanStart;
    let retentionEnd: string | null = spanFinish;

    if (staffingType === 'permanent_staff') {
      const retentionMode = pool?.retentionMode ?? 'project_span';
      if (retentionMode === 'project_span' && workStartDate && workFinishDate) {
        // Permanent staff retained from project start (if earlier than first work day due to delayed front) through finish
        const baseStart =
          diffCalendarDays(scenario.plannedStartDate, workStartDate) > 0
            ? scenario.plannedStartDate
            : workStartDate;
        retentionStart = baseStart;
        retentionEnd = workFinishDate;
        if (pool?.availabilityStart && diffCalendarDays(retentionStart, pool.availabilityStart) > 0) {
          retentionStart = pool.availabilityStart;
        }
        if (pool?.availabilityEnd && diffCalendarDays(pool.availabilityEnd, retentionEnd) > 0) {
          retentionEnd = pool.availabilityEnd;
        }
      }
    }

    // Explicit pool retention/mobilization period applies to BOTH permanent_staff and temporary_staff
    if (pool?.retentionStart && isValidIsoDate(pool.retentionStart)) {
      if (!retentionStart || diffCalendarDays(pool.retentionStart, retentionStart) > 0) {
        retentionStart = pool.retentionStart;
      }
    }
    if (pool?.retentionEnd && isValidIsoDate(pool.retentionEnd)) {
      if (!retentionEnd || diffCalendarDays(retentionEnd, pool.retentionEnd) > 0) {
        retentionEnd = pool.retentionEnd;
      }
    }

    if (!retentionStart || !retentionEnd || diffCalendarDays(retentionStart, retentionEnd) < 0) {
      for (const s of states) opAllocatedSalaryMap.set(s.op.id, new ExactDecimal(0));
      continue;
    }

    const crewSize = pool ? pool.crewSize : nonZeroStates[0].crewSize;
    const usedCrewsPeak = pool
      ? poolMaxSimultaneousCrews.get(pool.id) ?? 0
      : nonZeroStates.length > 0
        ? Math.max(1, nonZeroStates[0].maxActiveCrews)
        : 0;

    const totalRetainedCrews =
      staffingType === 'permanent_staff' && pool
        ? Math.max(pool.availableCrews, usedCrewsPeak)
        : usedCrewsPeak;

    if (totalRetainedCrews <= 0) {
      for (const s of states) opAllocatedSalaryMap.set(s.op.id, new ExactDecimal(0));
      continue;
    }

    const unusedCrews =
      staffingType === 'permanent_staff'
        ? Math.max(0, totalRetainedCrews - usedCrewsPeak)
        : 0;

    const retentionMonthFraction = computeProRataMonthFraction(retentionStart, retentionEnd);
    const groupSalary = roundMoney(
      monthlySalary.mul(totalRetainedCrews * crewSize).mul(retentionMonthFraction),
    );
    const unusedCost =
      unusedCrews > 0
        ? roundMoney(monthlySalary.mul(unusedCrews * crewSize).mul(retentionMonthFraction))
        : new ExactDecimal(0);
    const mobilizedCost = roundMoney(groupSalary.minus(unusedCost));

    // Split mobilizedCost into productive vs paidIdle by evaluating each calendar day in [retentionStart, retentionEnd]
    let productiveCost = new ExactDecimal(0);
    let paidIdleCost = new ExactDecimal(0);

    if (usedCrewsPeak > 0 && mobilizedCost.gt(0)) {
      const dailyActiveMap = pool ? poolDailyActiveCrews.get(pool.id) : null;
      const opWorkSet = !pool
        ? new Set(nonZeroStates.flatMap((s) => s.workDates))
        : null;

      // Compute active vs idle workdays inside [spanStart, spanFinish] to weight weekends/holidays inside active work span
      let spanWorkdayActiveCrews = new ExactDecimal(0);
      let spanWorkdayCapacityCrews = new ExactDecimal(0);
      if (spanStart && spanFinish) {
        const spanDays = inclusiveCalendarDays(spanStart, spanFinish);
        for (let i = 0; i < spanDays; i += 1) {
          const d = addCalendarDays(spanStart, i);
          if (!isWorkingDay(d, scenario.workWeekDays, holidaysSet)) continue;
          const active = dailyActiveMap
            ? Math.min(usedCrewsPeak, dailyActiveMap.get(d) ?? 0)
            : opWorkSet?.has(d)
              ? usedCrewsPeak
              : 0;
          spanWorkdayActiveCrews = spanWorkdayActiveCrews.plus(active);
          spanWorkdayCapacityCrews = spanWorkdayCapacityCrews.plus(usedCrewsPeak);
        }
      }
      const inSpanUtilization = spanWorkdayCapacityCrews.gt(0)
        ? spanWorkdayActiveCrews.div(spanWorkdayCapacityCrews)
        : new ExactDecimal(0);

      let prodCrewMonthFrac = new ExactDecimal(0);
      let totalCrewMonthFrac = new ExactDecimal(0);

      const retDays = inclusiveCalendarDays(retentionStart, retentionEnd);
      for (let i = 0; i < retDays; i += 1) {
        const d = addCalendarDays(retentionStart, i);
        const dt = parseUtcDate(d);
        const dim = daysInCalendarMonth(dt.getUTCFullYear(), dt.getUTCMonth() + 1);
        const dayWeight = new ExactDecimal(1).div(dim);
        totalCrewMonthFrac = totalCrewMonthFrac.plus(dayWeight.mul(usedCrewsPeak));

        const insideActiveSpan =
          spanStart !== null &&
          spanFinish !== null &&
          diffCalendarDays(spanStart, d) >= 0 &&
          diffCalendarDays(d, spanFinish) >= 0;

        if (!insideActiveSpan) {
          // Retained outside active work span -> 100% paid idle!
          continue;
        }

        if (isWorkingDay(d, scenario.workWeekDays, holidaysSet)) {
          const active = dailyActiveMap
            ? Math.min(usedCrewsPeak, dailyActiveMap.get(d) ?? 0)
            : opWorkSet?.has(d)
              ? usedCrewsPeak
              : 0;
          prodCrewMonthFrac = prodCrewMonthFrac.plus(dayWeight.mul(active));
        } else {
          // Normal weekend/holiday inside active assignment span follows active workday utilization ratio
          prodCrewMonthFrac = prodCrewMonthFrac.plus(
            dayWeight.mul(usedCrewsPeak).mul(inSpanUtilization),
          );
        }
      }

      if (totalCrewMonthFrac.gt(0)) {
        productiveCost = roundMoney(
          mobilizedCost.mul(prodCrewMonthFrac).div(totalCrewMonthFrac),
        );
        if (productiveCost.gt(mobilizedCost)) productiveCost = mobilizedCost;
        paidIdleCost = roundMoney(mobilizedCost.minus(productiveCost));
      }
    }

    if (costSalaryTotal !== null) {
      costSalaryTotal = costSalaryTotal.plus(groupSalary);
      if (staffingType === 'permanent_staff' && costSalaryPermanent !== null) {
        costSalaryPermanent = costSalaryPermanent.plus(groupSalary);
      } else if (costSalaryTemporary !== null) {
        costSalaryTemporary = costSalaryTemporary.plus(groupSalary);
      }
      if (costSalaryPaidIdle !== null) {
        costSalaryPaidIdle = costSalaryPaidIdle.plus(paidIdleCost);
      }
      if (costSalaryUnusedStaff !== null) {
        costSalaryUnusedStaff = costSalaryUnusedStaff.plus(unusedCost);
      }
    }

    // Allocate productive salary across operations proportionally to productive hours (C04 exact reconciliation)
    let totalProdHours = new ExactDecimal(0);
    for (const s of nonZeroStates) {
      totalProdHours = totalProdHours.plus(s.productiveHoursDone);
    }

    let allocatedSum = new ExactDecimal(0);
    if (totalProdHours.gt(0) && nonZeroStates.length > 0) {
      for (let i = 0; i < nonZeroStates.length; i += 1) {
        const s = nonZeroStates[i];
        const share =
          i === nonZeroStates.length - 1
            ? roundMoney(productiveCost.minus(allocatedSum))
            : roundMoney(productiveCost.mul(s.productiveHoursDone).div(totalProdHours));
        opAllocatedSalaryMap.set(s.op.id, share);
        allocatedSum = allocatedSum.plus(share);
      }
    } else {
      for (const s of nonZeroStates) opAllocatedSalaryMap.set(s.op.id, new ExactDecimal(0));
    }

    const unallocatedTotalForGroup = roundMoney(groupSalary.minus(allocatedSum));
    if (costSalaryUnallocatedIdle !== null) {
      costSalaryUnallocatedIdle = costSalaryUnallocatedIdle.plus(unallocatedTotalForGroup);
    }

    const typeRu = staffingType === 'permanent_staff' ? 'Постоянный штат' : 'Привлечённый штат';
    assumptions.push(
      `${typeRu} «${pool ? pool.name : nonZeroStates[0]?.op.label ?? groupKey}»: ${totalRetainedCrews * crewSize} чел. (${totalRetainedCrews} бриг.) с ${retentionStart} по ${retentionEnd} = ${formatMoneyString(groupSalary)} ₽ (продуктивно ${formatMoneyString(allocatedSum)} ₽, оплачиваемый простой ${formatMoneyString(paidIdleCost)} ₽, незадействованный штат ${formatMoneyString(unusedCost)} ₽).`,
    );
  }

  // Overhead & Reserve (P7.1: supports independent overheadStartDate/overheadEndDate period)
  const costOverheadFixed = roundMoney(fixedOverhead!);
  let costOverheadTime: ExactDecimalValue | null = null;
  const hasExplicitOverheadPeriod = Boolean(scenario.overheadStartDate || scenario.overheadEndDate);
  if (monthlyOverhead!.eq(0) || (scenario.operations.length === 0 && !hasExplicitOverheadPeriod)) {
    costOverheadTime = new ExactDecimal(0);
  } else if (hasExplicitOverheadPeriod) {
    const ovStart = scenario.overheadStartDate ?? workStartDate ?? scenario.plannedStartDate;
    const ovEnd = scenario.overheadEndDate ?? workFinishDate;
    if (ovStart && ovEnd && diffCalendarDays(ovStart, ovEnd) >= 0 && !anyUnschedulableOp && !horizonExceeded) {
      const overheadMonthFraction = computeProRataMonthFraction(ovStart, ovEnd);
      costOverheadTime = roundMoney(monthlyOverhead!.mul(overheadMonthFraction));
      assumptions.push(
        `Временные накладные начислены за заданный период с ${ovStart} по ${ovEnd} = ${formatMoneyString(costOverheadTime)} ₽.`,
      );
    } else {
      costOverheadTime = null;
      diagnostics.push({
        code: 'TIME_OVERHEAD_REQUIRES_SCHEDULE',
        severity: 'warning',
        field: 'monthlyOverhead',
        message: 'Невозможно рассчитать временные накладные за заданный период (проверьте даты окончания графика/накладных).',
      });
    }
  } else if (workStartDate && workFinishDate && !anyUnschedulableOp && !horizonExceeded) {
    const projectMonthFraction = computeProRataMonthFraction(workStartDate, workFinishDate);
    costOverheadTime = roundMoney(monthlyOverhead!.mul(projectMonthFraction));
  } else {
    costOverheadTime = null;
    diagnostics.push({
      code: 'TIME_OVERHEAD_REQUIRES_SCHEDULE',
      severity: 'warning',
      field: 'monthlyOverhead',
      message: 'Временные накладные зависят от календарного срока всех операций и не рассчитаны полностью.',
    });
  }

  const costOverheadTotal =
    costOverheadTime !== null ? roundMoney(costOverheadFixed.plus(costOverheadTime)) : null;
  const costOther = roundMoney(otherDirectCost!);

  // Known cost subtotal (always visible even for incomplete calculations)
  let knownCostSubtotal = costOverheadFixed.plus(costOther);
  for (const val of opPieceCostMap.values()) {
    if (val !== null) knownCostSubtotal = knownCostSubtotal.plus(val);
  }
  for (const val of opMaterialCostMap.values()) {
    if (val !== null) knownCostSubtotal = knownCostSubtotal.plus(val);
  }
  if (costSalaryTotal !== null) {
    knownCostSubtotal = knownCostSubtotal.plus(costSalaryTotal);
  }
  if (costOverheadTime !== null) {
    knownCostSubtotal = knownCostSubtotal.plus(costOverheadTime);
  }
  knownCostSubtotal = roundMoney(knownCostSubtotal);

  const revenueTotal = roundMoney(revenueWork.plus(revenueMaterial).plus(revenueCombined));

  const allCostsKnown =
    costPieceworkTotal !== null &&
    costSalaryTotal !== null &&
    costMaterialTotal !== null &&
    costOverheadTotal !== null;

  const costBaseBeforeReserve = allCostsKnown
    ? roundMoney(
        costPieceworkTotal!
          .plus(costSalaryTotal!)
          .plus(costMaterialTotal!)
          .plus(costOverheadTotal!)
          .plus(costOther),
      )
    : null;

  const costReserve =
    costBaseBeforeReserve !== null
      ? roundMoney(costBaseBeforeReserve.mul(reservePct!).div(100))
      : null;

  const costTotal =
    costBaseBeforeReserve !== null && costReserve !== null
      ? roundMoney(costBaseBeforeReserve.plus(costReserve))
      : null;

  const directKnown =
    costPieceworkTotal !== null && costSalaryTotal !== null && costMaterialTotal !== null;
  const grossContributionBeforeOverhead = directKnown
    ? roundMoney(
        revenueTotal
          .minus(costPieceworkTotal!)
          .minus(costSalaryTotal!)
          .minus(costMaterialTotal!),
      )
    : null;

  const profit = costTotal !== null ? roundMoney(revenueTotal.minus(costTotal)) : null;

  let marginPct: ExactDecimalValue | null = null;
  if (profit !== null) {
    if (revenueTotal.gt(0)) {
      marginPct = profit.div(revenueTotal).mul(100);
    } else {
      diagnostics.push({
        code: 'MARGIN_UNDEFINED_ZERO_REVENUE',
        severity: 'warning',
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
    const denom = new ExactDecimal(1).minus(targetMarginPct!.div(100));
    requiredContractPrice = roundMoney(costTotal.div(denom));
    priceDeltaToTarget = roundMoney(requiredContractPrice.minus(revenueTotal));
  }

  if (profit !== null && profit.lt(0)) {
    diagnostics.push({
      code: 'NEGATIVE_PROFIT',
      severity: 'warning',
      message: `Объект убыточен по текущему сценарию: прибыль ${formatMoneyString(profit)} ₽.`,
    });
  }

  // 6. Build scheduledOperations & section/group rollups
  const scheduledOperations: ScheduledOperationResult[] = [];
  for (const op of scenario.operations) {
    const st = simStates.get(op.id)!;
    const pool = op.resourcePoolId ? poolById.get(op.resourcePoolId) : null;
    const front = op.frontId ? frontById.get(op.frontId) : null;

    const rw = roundMoney(parseStrictDecimal(op.contractWorkTotal) ?? new ExactDecimal(0));
    const rm =
      op.supplyMode === 'contractor_supplied' || op.supplyMode === 'mixed'
        ? roundMoney(parseStrictDecimal(op.contractMaterialTotal) ?? new ExactDecimal(0))
        : new ExactDecimal(0);
    const rc = roundMoney(parseStrictDecimal(op.contractCombinedTotal) ?? new ExactDecimal(0));
    const opRevenue = roundMoney(rw.plus(rm).plus(rc));

    const cPiece = opPieceCostMap.get(op.id) ?? null;
    const cSal = opAllocatedSalaryMap.get(op.id) ?? null;
    const cMat = opMaterialCostMap.get(op.id) ?? null;

    const intervals = computeWorkIntervals(st.workDates);
    const activeMonths = Array.from(new Set(st.workDates.map(getYearMonth))).sort();
    const calDur =
      st.startDate && st.finishDate ? inclusiveCalendarDays(st.startDate, st.finishDate) : null;

    let idleDaysInsideSpan = 0;
    if (st.startDate && st.finishDate) {
      const workSet = new Set(st.workDates);
      const span = inclusiveCalendarDays(st.startDate, st.finishDate);
      for (let i = 0; i < span; i += 1) {
        const d = addCalendarDays(st.startDate, i);
        if (isWorkingDay(d, scenario.workWeekDays, holidaysSet) && !workSet.has(d)) {
          idleDaysInsideSpan += 1;
        }
      }
    }

    const opMissing =
      (st.volume.gt(0) && op.normPerShift === null) ||
      cPiece === null ||
      cSal === null ||
      cMat === null;
    const opStatus: CalculationStatus = opMissing
      ? 'preliminary'
      : !st.done && st.volume.gt(0)
        ? 'infeasible'
        : 'complete';

    scheduledOperations.push({
      operationId: op.id,
      code: op.code,
      section: op.section,
      groupLabel: op.groupLabel,
      label: op.label,
      trade: op.trade,
      frontId: op.frontId,
      frontName: front ? front.name : 'Общий фронт',
      unit: op.unit,
      volume: op.volume,
      resourcePoolId: op.resourcePoolId,
      resourcePoolName: pool ? pool.name : op.trade,
      paymentMode: op.paymentMode,
      assignedCrews: op.assignedCrews,
      effectiveCrews: st.maxActiveCrews > 0 ? st.maxActiveCrews : Math.min(op.assignedCrews, st.frontCap),
      crewSize: st.crewSize,
      headcount: (st.maxActiveCrews > 0 ? st.maxActiveCrews : 0) * st.crewSize,
      effectiveOutputPerShift:
        st.effectiveOutputPerShift !== null
          ? formatTrimmedDecimal(st.effectiveOutputPerShift, 4)
          : null,
      personHoursPerUnit:
        st.personHoursPerUnit !== null ? formatTrimmedDecimal(st.personHoursPerUnit, 4) : null,
      totalProductivePersonHours:
        st.totalProductivePersonHours !== null
          ? formatTrimmedDecimal(st.totalProductivePersonHours, 2)
          : null,
      workShifts: st.canSchedule ? st.workDates.length : null,
      startDate: st.startDate,
      finishDate: st.finishDate,
      calendarDurationDays: calDur,
      workIntervals: intervals,
      activeMonths,
      workDates: st.workDates,
      idleDaysInsideSpan,
      frontLimited: st.frontLimited,
      poolLimited: st.poolLimited,
      delayedByMilestone: st.delayedByMilestone,
      delayedByPredecessor: st.delayedByPredecessor,
      contractRevenue: formatMoneyString(opRevenue),
      costPiecework: cPiece !== null ? formatMoneyString(cPiece) : null,
      allocatedSalaryCost: cSal !== null ? formatMoneyString(cSal) : null,
      costMaterial: cMat !== null ? formatMoneyString(cMat) : null,
      normSource: op.normSource,
      status: opStatus,
      notes: op.notes,
    });
  }

  const sectionRollups = buildRollups(scheduledOperations, 'section');
  const groupRollups = buildRollups(scheduledOperations, 'group');

  // Build section economics summary
  const bySectionMap = new Map<string, SectionEconomicsSummary>();
  for (const op of scenario.operations) {
    const existing = bySectionMap.get(op.section);
    const rw = roundMoney(parseStrictDecimal(op.contractWorkTotal) ?? new ExactDecimal(0));
    const rm =
      op.supplyMode === 'contractor_supplied' || op.supplyMode === 'mixed'
        ? roundMoney(parseStrictDecimal(op.contractMaterialTotal) ?? new ExactDecimal(0))
        : new ExactDecimal(0);
    const rc = roundMoney(parseStrictDecimal(op.contractCombinedTotal) ?? new ExactDecimal(0));
    const cP = opPieceCostMap.get(op.id) ?? null;
    const cS = opAllocatedSalaryMap.get(op.id) ?? null;
    const cM = opMaterialCostMap.get(op.id) ?? null;

    if (!existing) {
      const direct =
        cP !== null && cS !== null && cM !== null ? formatMoneyString(cP.plus(cS).plus(cM)) : null;
      bySectionMap.set(op.section, {
        section: op.section,
        revenueWork: formatMoneyString(rw),
        revenueMaterial: formatMoneyString(rm),
        revenueCombined: formatMoneyString(rc),
        revenueTotal: formatMoneyString(rw.plus(rm).plus(rc)),
        costPiecework: cP !== null ? formatMoneyString(cP) : null,
        allocatedSalaryCost: cS !== null ? formatMoneyString(cS) : null,
        costMaterial: cM !== null ? formatMoneyString(cM) : null,
        directCostTotal: direct,
      });
    } else {
      const nextRW = parseStrictDecimal(existing.revenueWork)!.plus(rw);
      const nextRM = parseStrictDecimal(existing.revenueMaterial)!.plus(rm);
      const nextRC = parseStrictDecimal(existing.revenueCombined)!.plus(rc);
      const nextCP =
        existing.costPiecework !== null && cP !== null
          ? parseStrictDecimal(existing.costPiecework)!.plus(cP)
          : null;
      const nextCS =
        existing.allocatedSalaryCost !== null && cS !== null
          ? parseStrictDecimal(existing.allocatedSalaryCost)!.plus(cS)
          : null;
      const nextCM =
        existing.costMaterial !== null && cM !== null
          ? parseStrictDecimal(existing.costMaterial)!.plus(cM)
          : null;
      const nextDirect =
        nextCP !== null && nextCS !== null && nextCM !== null
          ? formatMoneyString(nextCP.plus(nextCS).plus(nextCM))
          : null;

      bySectionMap.set(op.section, {
        section: op.section,
        revenueWork: formatMoneyString(nextRW),
        revenueMaterial: formatMoneyString(nextRM),
        revenueCombined: formatMoneyString(nextRC),
        revenueTotal: formatMoneyString(nextRW.plus(nextRM).plus(nextRC)),
        costPiecework: nextCP !== null ? formatMoneyString(nextCP) : null,
        allocatedSalaryCost: nextCS !== null ? formatMoneyString(nextCS) : null,
        costMaterial: nextCM !== null ? formatMoneyString(nextCM) : null,
        directCostTotal: nextDirect,
      });
    }
  }

  // F4 & F7: Allocation conservation audit & revenue reconciliation against estimateVersion!
  const allocationAudit = auditAllocations(scenario.operations, options?.estimateVersion);
  if (allocationAudit.unbalancedCount > 0) {
    diagnostics.push({
      code: 'ALLOCATION_IMBALANCE',
      severity: 'warning',
      message: `Обнаружено расхождение распределения объёмов/сумм сметы по ${allocationAudit.unbalancedCount} строкам (включая полностью пропущенные: ${allocationAudit.unallocatedCount ?? 0}).`,
    });
  }

  let estimateContractTotalDec: ExactDecimalValue | null = null;
  let revenueReconciliationDiffDec: ExactDecimalValue | null = null;
  let isRevenueReconciled = true;
  if (options?.estimateVersion) {
    estimateContractTotalDec =
      parseStrictDecimal(allocationAudit.estimateContractTotal ?? null) ??
      parseStrictDecimal(options.estimateVersion.reconciliation.computedContractTotal) ??
      new ExactDecimal(0);
    revenueReconciliationDiffDec = roundMoney(revenueTotal.minus(estimateContractTotalDec));
    isRevenueReconciled = revenueReconciliationDiffDec.abs().lte(new ExactDecimal('0.05'));
    if (!isRevenueReconciled) {
      diagnostics.push({
        code: 'REVENUE_ESTIMATE_MISMATCH',
        severity: 'warning',
        message: `Выручка производственной модели (${formatMoneyString(revenueTotal)} ₽) расходится с договорной суммой сметы (${formatMoneyString(estimateContractTotalDec)} ₽) на ${formatMoneyString(revenueReconciliationDiffDec)} ₽.`,
      });
    }
  }

  // P7.1: Check unknown operation volumes and unresolved source estimate errors (never allow status = 'complete'!)
  let hasUnresolvedEstimateErrors = false;
  for (const op of scenario.operations) {
    if (op.volumeUnknown) {
      hasUnresolvedEstimateErrors = true;
      missingFields.push({
        field: `operation.${op.id}.volume`,
        label: `Объём операции (${op.label})`,
      });
      diagnostics.push({
        code: 'ESTIMATE_UNKNOWN_VOLUME',
        severity: 'warning',
        field: `operation.${op.id}.volume`,
        message: `Операция «${op.label}» связана со строкой сметы с неизвестным объёмом (пустое значение или формула без кеша Excel).`,
      });
    }
  }

  if (options?.estimateVersion) {
    const ev = options.estimateVersion;
    const missingCachedLines = ev.lines.filter((l) => isAccountableRowType(l.rowType) && l.missingCachedValue);
    const mismatchLines = ev.lines.filter(
      (l) =>
        isAccountableRowType(l.rowType) &&
        (Boolean(l.mismatchWarning) || Boolean(resolveEstimateLineContractMoney(l).combinedMismatchWarning)),
    );
    const unknownVolumeLines = ev.lines.filter(
      (l) => isAccountableRowType(l.rowType) && parseStrictDecimal(l.quantity) === null,
    );
    const unknownAmountLines = ev.lines.filter(
      (l) => isAccountableRowType(l.rowType) && resolveEstimateLineContractMoney(l).hasUnknownAmount,
    );

    if (missingCachedLines.length > 0 || ev.reconciliation.missingCachedCount > 0) {
      hasUnresolvedEstimateErrors = true;
      diagnostics.push({
        code: 'ESTIMATE_MISSING_CACHED_VALUES',
        severity: 'warning',
        message: `В исходной смете есть формулы Excel без вычисленного кеш-значения (${Math.max(missingCachedLines.length, ev.reconciliation.missingCachedCount)} шт.) — расчёт не может быть подтверждённым.`,
      });
    }
    if (mismatchLines.length > 0 || ev.reconciliation.mismatchCount > 0) {
      hasUnresolvedEstimateErrors = true;
      diagnostics.push({
        code: 'ESTIMATE_SUM_MISMATCH',
        severity: 'warning',
        message: `В исходной смете остаются неразрешённые расхождения сумм (${Math.max(mismatchLines.length, ev.reconciliation.mismatchCount)} шт.) — расчёт не может быть подтверждённым.`,
      });
    }
    if (unknownVolumeLines.length > 0) {
      hasUnresolvedEstimateErrors = true;
      diagnostics.push({
        code: 'ESTIMATE_UNKNOWN_VOLUME',
        severity: 'warning',
        message: `В смете есть учитываемые позиции с неизвестным объёмом (${unknownVolumeLines.length} шт.) — неизвестные объёмы не преобразуются в подтверждённый 0.`,
      });
    }
    if (unknownAmountLines.length > 0) {
      hasUnresolvedEstimateErrors = true;
      diagnostics.push({
        code: 'ESTIMATE_UNKNOWN_AMOUNT',
        severity: 'warning',
        message: `В смете есть учитываемые позиции без договорной суммы (${unknownAmountLines.length} шт.) — неизвестные суммы не преобразуются в подтверждённый 0.`,
      });
    }
  }

  // Determine overall status (never green when missing data, preliminary AI norms, unallocated lines, revenue mismatch, unresolved estimate errors, or missed deadline)
  const hasUnconfirmedNorms = scenario.operations.some(
    (o) =>
      (parseStrictDecimal(o.volume)?.gt(0) ?? true) &&
      (o.normSource === 'ai_suggested' || o.normSource === 'missing'),
  );
  const hasMissing =
    missingFields.length > 0 ||
    costTotal === null ||
    anyUnschedulableOp ||
    hasUnconfirmedNorms ||
    hasUnresolvedEstimateErrors ||
    allocationAudit.unbalancedCount > 0 ||
    !isRevenueReconciled;

  let status: CalculationStatus;
  if (horizonExceeded) {
    status = 'infeasible';
  } else if (hasMissing) {
    status = 'preliminary';
  } else if (meetsDeadline === false) {
    status = 'infeasible';
  } else {
    status = 'complete';
  }

  return {
    id: `snap_${crypto.randomUUID().slice(0, 10)}`,
    scenarioId: scenario.id,
    projectId: scenario.projectId,
    estimateVersionId: scenario.estimateVersionId,
    normalizedEstimate,
    engineVersion: MVP_ENGINE_VERSION,
    inputHash,
    calculatedAt,
    requestSeq,
    status,
    statusLabel: STATUS_LABELS[status],
    isComplete: status === 'complete',
    missingFields,
    diagnostics,
    assumptions,
    schedule: {
      plannedStartDate: scenario.plannedStartDate,
      workStartDate,
      workFinishDate,
      contractualFinishDate: scenario.contractualFinishDate,
      calendarDurationDays,
      totalWorkShifts,
      calendarDelayDays,
      meetsDeadline,
      peakHeadcount,
      peakHeadcountDate,
      totalAvailableHeadcount,
      maxDeficitHeadcount,
      totalProductivePersonHours: formatTrimmedDecimal(totalProductivePersonHours, 2),
      scheduledOperations,
      sectionRollups,
      groupRollups,
      milestones: scenario.milestones,
      dailyLoad,
      monthlyLoadSummary,
      dailyLoadTruncated,
      monthsAxis,
    },
    economics: {
      currency: 'RUB',
      taxBasis: scenario.taxBasis,
      vatRatePct: normTax.vatRatePct,
      revenueWork: formatMoneyString(revenueWork),
      revenueMaterial: formatMoneyString(revenueMaterial),
      revenueCombined: formatMoneyString(revenueCombined),
      revenueTotal: formatMoneyString(revenueTotal),
      informationalCustomerMaterial: formatMoneyString(informationalCustomerMaterial),
      costPiecework: costPieceworkTotal !== null ? formatMoneyString(costPieceworkTotal) : null,
      costSalary: costSalaryTotal !== null ? formatMoneyString(costSalaryTotal) : null,
      costSalaryPermanent:
        costSalaryPermanent !== null ? formatMoneyString(costSalaryPermanent) : null,
      costSalaryTemporary:
        costSalaryTemporary !== null ? formatMoneyString(costSalaryTemporary) : null,
      costSalaryPaidIdle:
        costSalaryPaidIdle !== null ? formatMoneyString(costSalaryPaidIdle) : null,
      costSalaryUnusedStaff:
        costSalaryUnusedStaff !== null ? formatMoneyString(costSalaryUnusedStaff) : null,
      costSalaryUnallocatedIdle:
        costSalaryUnallocatedIdle !== null ? formatMoneyString(costSalaryUnallocatedIdle) : null,
      costMaterial: costMaterialTotal !== null ? formatMoneyString(costMaterialTotal) : null,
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
      estimateContractTotal:
        estimateContractTotalDec !== null ? formatMoneyString(estimateContractTotalDec) : null,
      revenueReconciliationDiff:
        revenueReconciliationDiffDec !== null
          ? formatMoneyString(revenueReconciliationDiffDec)
          : null,
      isRevenueReconciled,
      bySection: Array.from(bySectionMap.values()),
      roundingRule: MVP_ROUNDING_RULE,
    },
    allocationAudit,
  };
}
