import crypto from 'node:crypto';
import type {
  EstimateLine,
  EstimateReconciliation,
  EstimateVersion,
  PriceAdjustmentRequest,
  ScenarioExploreRequest,
  ScenarioExploreResponse,
  ScenarioRecord,
  ScenarioVariantCandidate,
} from '../../shared/mvpContracts.js';
import { diffCalendarDays } from './calendar.js';
import {
  ExactDecimal,
  type ExactDecimalValue,
  formatMoneyString,
  parseStrictDecimal,
  roundMoney,
} from './decimalUtils.js';
import { calculateMvpScenario } from './mvpEngine.js';

/**
 * Recompute reconciliation totals for an estimate version from its lines (pure Decimal).
 */
export function computeEstimateReconciliation(lines: EstimateLine[]): EstimateReconciliation {
  let includedMoneyRows = 0;
  let excludedRows = 0;
  let subtotalRowsCount = 0;
  let computedWorkTotal = new ExactDecimal(0);
  let computedMaterialTotal = new ExactDecimal(0);
  let computedCombinedTotal = new ExactDecimal(0);
  let customerSuppliedInfoTotal = new ExactDecimal(0);
  let reportedSubtotalsSum: ExactDecimalValue | null = null;
  let mismatchCount = 0;
  let missingCachedCount = 0;
  const warnings: string[] = [];

  for (const line of lines) {
    if (line.missingCachedValue) missingCachedCount += 1;
    if (line.mismatchWarning) mismatchCount += 1;

    if (line.rowType === 'subtotal') {
      subtotalRowsCount += 1;
      const subVal =
        parseStrictDecimal(line.combinedTotal) ??
        (parseStrictDecimal(line.workTotal) ?? new ExactDecimal(0)).plus(
          parseStrictDecimal(line.materialTotal) ?? new ExactDecimal(0),
        );
      reportedSubtotalsSum = (reportedSubtotalsSum ?? new ExactDecimal(0)).plus(subVal);
      continue;
    }

    if (
      line.rowType === 'section' ||
      line.rowType === 'note' ||
      line.rowType === 'ignored'
    ) {
      excludedRows += 1;
      continue;
    }

    includedMoneyRows += 1;
    const w = parseStrictDecimal(line.workTotal) ?? new ExactDecimal(0);
    const m = parseStrictDecimal(line.materialTotal) ?? new ExactDecimal(0);
    const c = parseStrictDecimal(line.combinedTotal) ?? new ExactDecimal(0);

    computedWorkTotal = computedWorkTotal.plus(roundMoney(w));
    if (line.supplyMode === 'customer_supplied') {
      customerSuppliedInfoTotal = customerSuppliedInfoTotal.plus(roundMoney(m));
    } else {
      computedMaterialTotal = computedMaterialTotal.plus(roundMoney(m));
    }
    computedCombinedTotal = computedCombinedTotal.plus(roundMoney(c));
  }

  const computedContractTotal = roundMoney(
    computedWorkTotal.plus(computedMaterialTotal).plus(computedCombinedTotal),
  );

  if (missingCachedCount > 0) {
    warnings.push(
      `Обнаружено ${missingCachedCount} строк с формулами без сохранённого вычисленного значения (cached value) — пересохраните книгу в Excel или введите значения вручную.`,
    );
  }
  if (mismatchCount > 0) {
    warnings.push(
      `По ${mismatchCount} строкам произведение Объём × Расценка отличается от указанной суммы.`,
    );
  }

  return {
    totalSourceRows: lines.length,
    includedMoneyRows,
    excludedRows,
    subtotalRowsCount,
    computedWorkTotal: formatMoneyString(computedWorkTotal),
    computedMaterialTotal: formatMoneyString(computedMaterialTotal),
    computedCombinedTotal: formatMoneyString(computedCombinedTotal),
    computedContractTotal: formatMoneyString(computedContractTotal),
    customerSuppliedInfoTotal: formatMoneyString(customerSuppliedInfoTotal),
    reportedSubtotalsSum:
      reportedSubtotalsSum !== null ? formatMoneyString(reportedSubtotalsSum) : null,
    mismatchCount,
    missingCachedCount,
    warnings,
  };
}

/**
 * P4 / C10: Create a new EstimateVersion by proportionally adjusting prices on selected lines only.
 * Never modifies the parent version or unselected lines/materials.
 * Transparently reports rounding remainder without silently faking totals.
 */
export function createAdjustedEstimateVersion(
  parent: EstimateVersion,
  request: PriceAdjustmentRequest,
  nextVersionNumber: number,
): EstimateVersion {
  const selectedSet = new Set(request.lineIds);
  const valueDec = parseStrictDecimal(request.value);
  if (valueDec === null) {
    throw new Error('Некорректное числовое значение корректировки.');
  }

  const getFieldTotal = (line: EstimateLine): ExactDecimalValue => {
    if (request.targetField === 'work') {
      return parseStrictDecimal(line.workTotal) ?? new ExactDecimal(0);
    }
    if (request.targetField === 'material') {
      return parseStrictDecimal(line.materialTotal) ?? new ExactDecimal(0);
    }
    return parseStrictDecimal(line.combinedTotal) ?? new ExactDecimal(0);
  };

  // Eligible positive selected lines
  const eligibleLines = parent.lines.filter((line) => {
    if (!selectedSet.has(line.id)) return false;
    if (line.rowType === 'subtotal' || line.rowType === 'section' || line.rowType === 'ignored' || line.rowType === 'note') {
      return false;
    }
    if (request.targetField === 'material' && line.supplyMode === 'customer_supplied') {
      return false;
    }
    return getFieldTotal(line).gt(0);
  });

  if (eligibleLines.length === 0) {
    throw new Error(
      'Среди выбранных строк нет положительных денежных позиций для выбранного поля корректировки.',
    );
  }

  const baseSum = eligibleLines.reduce(
    (acc, line) => acc.plus(getFieldTotal(line)),
    new ExactDecimal(0),
  );

  const totalTargetDelta =
    request.mode === 'target_delta'
      ? roundMoney(valueDec)
      : roundMoney(baseSum.mul(valueDec).div(100));

  const newTotalById = new Map<string, ExactDecimalValue>();
  let appliedDeltaSum = new ExactDecimal(0);

  for (const line of eligibleLines) {
    const oldVal = getFieldTotal(line);
    const shareDelta = roundMoney(totalTargetDelta.mul(oldVal).div(baseSum));
    const nextVal = roundMoney(oldVal.plus(shareDelta));
    if (nextVal.lt(0)) {
      throw new Error(
        `Корректировка приводит к отрицательной сумме по позиции «${line.description}».`,
      );
    }
    newTotalById.set(line.id, nextVal);
    appliedDeltaSum = appliedDeltaSum.plus(nextVal.minus(oldVal));
  }

  const roundingRemainder = roundMoney(totalTargetDelta.minus(appliedDeltaSum));

  const newLines: EstimateLine[] = parent.lines.map((orig) => {
    const cloned: EstimateLine = structuredClone(orig);
    const updatedTotal = newTotalById.get(orig.id);
    if (updatedTotal === undefined) {
      return cloned;
    }

    const qty = parseStrictDecimal(cloned.quantity);
    const formattedTotal = formatMoneyString(updatedTotal);

    if (request.targetField === 'work') {
      cloned.workTotal = formattedTotal;
      if (qty && qty.gt(0)) {
        cloned.workUnitPrice = formatMoneyString(updatedTotal.div(qty));
      }
    } else if (request.targetField === 'material') {
      cloned.materialTotal = formattedTotal;
      if (qty && qty.gt(0)) {
        cloned.materialUnitPrice = formatMoneyString(updatedTotal.div(qty));
      }
    } else {
      cloned.combinedTotal = formattedTotal;
    }

    cloned.mismatchWarning = null;
    cloned.confidence = 'manual';
    return cloned;
  });

  const reconciliation = computeEstimateReconciliation(newLines);
  const changedLines = eligibleLines.map((orig) => {
    const updated = newLines.find((l) => l.id === orig.id)!;
    return {
      logicalLineKey: orig.logicalLineKey,
      description: orig.description,
      oldQuantity: orig.quantity,
      newQuantity: updated.quantity,
      oldTotal: formatMoneyString(getFieldTotal(orig)),
      newTotal: formatMoneyString(getFieldTotal(updated)),
    };
  });

  return {
    id: `ev_${crypto.randomUUID().slice(0, 8)}`,
    projectId: parent.projectId,
    parentVersionId: parent.id,
    sourceFileId: parent.sourceFileId,
    versionNumber: nextVersionNumber,
    status: 'draft',
    label: request.label.trim() || `Версия ${nextVersionNumber} (корректировка цен)`,
    comment:
      request.comment?.trim() ||
      `Корректировка выбранных позиций (${eligibleLines.length} шт.): ${request.mode === 'target_delta' ? `${formatMoneyString(totalTargetDelta)} ₽` : `${request.value}%`}.`,
    taxBasis: parent.taxBasis,
    profileSnapshot: parent.profileSnapshot ? structuredClone(parent.profileSnapshot) : null,
    lines: newLines,
    reconciliation,
    diffFromParent: {
      parentVersionId: parent.id,
      addedKeys: [],
      removedKeys: [],
      changedLines,
      ambiguousMatches: [],
    },
    roundingRemainder: formatMoneyString(roundingRemainder),
    createdAt: new Date().toISOString(),
    confirmedAt: null,
  };
}

/**
 * P4 Scenario Explorer: enumerates bounded crew combinations across resource pools,
 * runs the exact deterministic calculation engine on each candidate, and ranks feasible variants.
 * Never promises global mathematical optimality (per CALCULATIONS.md §3 & ADR-007).
 */
export function exploreScenarioVariants(
  baseScenario: ScenarioRecord,
  request: ScenarioExploreRequest,
): ScenarioExploreResponse {
  const maxVariants = Math.min(Math.max(request.maxVariants ?? 48, 1), 100);
  const activeBounds = request.poolBounds.filter((b) =>
    baseScenario.resourcePools.some((p) => p.id === b.poolId),
  );

  // Build Cartesian combinations up to maxVariants
  const combinations: Array<Record<string, number>> = [{}];
  for (const bound of activeBounds) {
    const minC = Math.max(1, Math.min(bound.minCrews, bound.maxCrews));
    const maxC = Math.max(minC, Math.min(bound.maxCrews, minC + 8));
    const nextCombos: Array<Record<string, number>> = [];
    for (const combo of combinations) {
      for (let c = minC; c <= maxC; c += 1) {
        nextCombos.push({ ...combo, [bound.poolId]: c });
        if (nextCombos.length >= maxVariants) break;
      }
      if (nextCombos.length >= maxVariants) break;
    }
    combinations.length = 0;
    combinations.push(...nextCombos);
  }

  const targetFinishDate = request.targetFinishDate ?? baseScenario.contractualFinishDate;
  const targetMargin = parseStrictDecimal(request.targetMarginPct ?? baseScenario.targetMarginPct);
  const maxCost = parseStrictDecimal(request.maxCostTotal ?? null);
  const poolNameById = new Map(baseScenario.resourcePools.map((p) => [p.id, p.name]));

  const candidates: ScenarioVariantCandidate[] = combinations.map((poolCrews, idx) => {
    const trial: ScenarioRecord = structuredClone(baseScenario);
    trial.contractualFinishDate = targetFinishDate;
    for (const pool of trial.resourcePools) {
      if (poolCrews[pool.id] !== undefined) {
        pool.availableCrews = poolCrews[pool.id];
      }
    }
    // Match operation assignedCrews to pool availability if pool was scaled up/down
    for (const op of trial.operations) {
      if (op.resourcePoolId && poolCrews[op.resourcePoolId] !== undefined) {
        op.assignedCrews = poolCrews[op.resourcePoolId];
      }
    }

    const snap = calculateMvpScenario(trial);
    const finish = snap.schedule.workFinishDate;
    const delay =
      targetFinishDate && finish ? diffCalendarDays(targetFinishDate, finish) : snap.schedule.calendarDelayDays;
    const deadlineOk = delay === null ? null : delay <= 0;

    const costVal = parseStrictDecimal(snap.economics.costTotal);
    const marginVal = parseStrictDecimal(snap.economics.marginPct);

    let meetsTarget = false;
    let reason = '';

    if (request.mode === 'fixed_deadline') {
      meetsTarget = deadlineOk === true && snap.status !== 'invalid';
      if (meetsTarget) {
        reason = `Укладывается в срок (${finish}) с себестоимостью ${snap.economics.costTotal ?? '—'} ₽`;
      } else if (delay !== null && delay > 0) {
        reason = `Просрочка ${delay} кал. дн. (ограничение фронта/зависимостей или нехватка бригад)`;
      } else {
        reason = 'Недостаточно данных для подтверждения срока';
      }
    } else if (request.mode === 'fixed_budget') {
      const marginOk = targetMargin !== null && marginVal !== null ? marginVal.gte(targetMargin) : true;
      const costOk = maxCost !== null && costVal !== null ? costVal.lte(maxCost) : true;
      meetsTarget = marginOk && costOk && snap.status !== 'invalid';
      if (meetsTarget) {
        reason = `Укладывается в экономическую цель (маржа ${snap.economics.marginPct ?? '—'}%, окончание ${finish ?? '—'})`;
      } else {
        reason = `Не достигает целевой маржи/бюджета (маржа ${snap.economics.marginPct ?? '—'}%)`;
      }
    } else {
      meetsTarget = snap.status === 'complete';
      reason = `Окончание ${finish ?? '—'}, прибыль ${snap.economics.profit ?? '—'} ₽`;
    }

    const poolSummary = Object.entries(poolCrews)
      .map(([pid, cnt]) => `${poolNameById.get(pid) ?? pid}: ${cnt} бриг.`)
      .join(' · ');

    return {
      id: `var_${idx + 1}`,
      label: `Вариант ${idx + 1}`,
      poolCrews,
      poolSummary: poolSummary || 'Текущий состав пулов',
      status: snap.status,
      workFinishDate: finish,
      calendarDelayDays: delay,
      meetsDeadline: deadlineOk,
      peakHeadcount: snap.schedule.peakHeadcount,
      revenueTotal: snap.economics.revenueTotal,
      costTotal: snap.economics.costTotal,
      profit: snap.economics.profit,
      marginPct: snap.economics.marginPct,
      meetsTarget,
      reason,
    };
  });

  // Deterministic ranking by mode
  candidates.sort((a, b) => {
    if (a.meetsTarget !== b.meetsTarget) return a.meetsTarget ? -1 : 1;
    if (request.mode === 'fixed_deadline') {
      // Feasible: lowest cost, then earliest finish. Infeasible: smallest delay, then lowest cost
      if (a.meetsTarget) {
        const ca = parseStrictDecimal(a.costTotal) ?? new ExactDecimal('999999999999');
        const cb = parseStrictDecimal(b.costTotal) ?? new ExactDecimal('999999999999');
        const cmp = ca.comparedTo(cb);
        if (cmp !== 0) return cmp;
      }
      const da = a.calendarDelayDays ?? 99999;
      const db = b.calendarDelayDays ?? 99999;
      if (da !== db) return da - db;
    } else if (request.mode === 'fixed_budget') {
      // Earliest finish, then highest profit
      if (a.workFinishDate && b.workFinishDate) {
        const df = diffCalendarDays(b.workFinishDate, a.workFinishDate);
        if (df !== 0) return df;
      }
      const pa = parseStrictDecimal(a.profit) ?? new ExactDecimal('-999999999999');
      const pb = parseStrictDecimal(b.profit) ?? new ExactDecimal('-999999999999');
      const cmp = pb.comparedTo(pa);
      if (cmp !== 0) return cmp;
    }
    return a.id.localeCompare(b.id);
  });

  const feasibleCount = candidates.filter((c) => c.meetsTarget).length;

  return {
    mode: request.mode,
    exploredCount: candidates.length,
    feasibleCount,
    bestCandidate: candidates[0] ?? null,
    candidates,
    disclaimer:
      'Результат выбран среди проверенных допустимых вариантов в заданных границах пулов. Эвристический перебор не гарантирует глобальную математическую оптимальность.',
  };
}
