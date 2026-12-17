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
import { resolveEstimateLineContractMoney } from './estimateFinance.js';
import { calculateMvpScenario } from './mvpEngine.js';

/**
 * Recompute reconciliation totals for an estimate version from its lines (pure Decimal).
 * Uses canonical line money resolution so combinedTotal ("Всего") is never double-counted
 * when workTotal or materialTotal already carries the breakdown (F1/F2/F3).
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
    const resolved = resolveEstimateLineContractMoney(line);
    computedWorkTotal = computedWorkTotal.plus(resolved.workRevenue);
    computedMaterialTotal = computedMaterialTotal.plus(resolved.materialRevenue);
    computedCombinedTotal = computedCombinedTotal.plus(resolved.combinedRevenue);
    customerSuppliedInfoTotal = customerSuppliedInfoTotal.plus(resolved.customerSuppliedInfo);
    if (resolved.combinedMismatchWarning && !line.mismatchWarning) {
      mismatchCount += 1;
    }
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
      `По ${mismatchCount} строкам обнаружено расхождение сумм (Объём × Расценка или колонка «Всего» ≠ Работы + Материалы).`,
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
    vatRatePct: parent.vatRatePct,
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
 * P4/P7 Scenario Explorer: builds a smart bounded candidate set (current baseline, proportional steps,
 * single-pool bottleneck increments, and grid combinations across pools and optional work weeks),
 * runs the exact deterministic calculation engine on each candidate, and ranks feasible variants.
 * Never promises global mathematical optimality (per CALCULATIONS.md §3 & ADR-007).
 * Never marks a variant economically feasible when costTotal or marginPct is unknown (F5).
 */
export function exploreScenarioVariants(
  baseScenario: ScenarioRecord,
  request: ScenarioExploreRequest,
): ScenarioExploreResponse {
  const maxVariants = Math.min(Math.max(request.maxVariants ?? 48, 1), 120);
  const activeBounds = request.poolBounds
    .filter((b) => baseScenario.resourcePools.some((p) => p.id === b.poolId))
    .map((b) => {
      const minC = Math.max(1, Math.min(b.minCrews, b.maxCrews));
      const maxC = Math.max(minC, Math.min(b.maxCrews, minC + 10));
      return { poolId: b.poolId, minCrews: minC, maxCrews: maxC };
    });

  const workWeeks: Array<5 | 6 | 7> =
    request.allowedWorkWeeks && request.allowedWorkWeeks.length > 0
      ? Array.from(new Set(request.allowedWorkWeeks))
      : [baseScenario.workWeekDays];

  // Build diverse deterministic candidate configurations (avoids starving later pools when maxVariants is hit)
  const candidateConfigs: Array<{ poolCrews: Record<string, number>; workWeekDays: 5 | 6 | 7 }> = [];
  const seenKeys = new Set<string>();

  const addConfig = (poolCrews: Record<string, number>, ww: 5 | 6 | 7) => {
    if (candidateConfigs.length >= maxVariants) return;
    const key =
      `${ww}|` +
      activeBounds.map((b) => `${b.poolId}:${poolCrews[b.poolId] ?? b.minCrews}`).join(',');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidateConfigs.push({ poolCrews: { ...poolCrews }, workWeekDays: ww });
  };

  if (activeBounds.length === 0) {
    for (const ww of workWeeks) addConfig({}, ww);
  } else {
    // 1. Key anchor profiles: all-min, current-clamped, all-mid, all-max across allowed workweeks
    const minProfile: Record<string, number> = {};
    const curProfile: Record<string, number> = {};
    const midProfile: Record<string, number> = {};
    const maxProfile: Record<string, number> = {};

    for (const b of activeBounds) {
      const pool = baseScenario.resourcePools.find((p) => p.id === b.poolId);
      const cur = Math.max(b.minCrews, Math.min(b.maxCrews, pool?.availableCrews ?? b.minCrews));
      minProfile[b.poolId] = b.minCrews;
      curProfile[b.poolId] = cur;
      midProfile[b.poolId] = Math.round((b.minCrews + b.maxCrews) / 2);
      maxProfile[b.poolId] = b.maxCrews;
    }

    for (const ww of workWeeks) {
      addConfig(curProfile, ww);
      addConfig(minProfile, ww);
      addConfig(midProfile, ww);
      addConfig(maxProfile, ww);
    }

    // 2. Single-pool sweeps from current and min profiles (ensures every pool gets explored independently!)
    for (const ww of workWeeks) {
      for (const b of activeBounds) {
        for (let c = b.minCrews; c <= b.maxCrews; c += 1) {
          addConfig({ ...curProfile, [b.poolId]: c }, ww);
          addConfig({ ...minProfile, [b.poolId]: c }, ww);
        }
      }
    }

    // 3. Stratified Cartesian combinations over endpoints/midpoints, then full grid until maxVariants
    const totalCartesian = activeBounds.reduce(
      (acc, b) => acc * (b.maxCrews - b.minCrews + 1),
      1,
    );

    const buildGrid = (valuePicker: (b: (typeof activeBounds)[number]) => number[]) => {
      let combos: Array<Record<string, number>> = [{}];
      for (const b of activeBounds) {
        const vals = valuePicker(b);
        const next: Array<Record<string, number>> = [];
        for (const combo of combos) {
          for (const v of vals) {
            next.push({ ...combo, [b.poolId]: v });
            if (next.length >= maxVariants * 2) break;
          }
          if (next.length >= maxVariants * 2) break;
        }
        combos = next;
      }
      for (const ww of workWeeks) {
        for (const combo of combos) {
          addConfig(combo, ww);
          if (candidateConfigs.length >= maxVariants) return;
        }
      }
    };

    if (totalCartesian * workWeeks.length <= maxVariants) {
      buildGrid((b) =>
        Array.from({ length: b.maxCrews - b.minCrews + 1 }, (_, i) => b.minCrews + i),
      );
    } else {
      // Sample 3 levels per pool first (min, mid, max), then fill remaining budget
      buildGrid((b) =>
        Array.from(
          new Set([b.minCrews, Math.round((b.minCrews + b.maxCrews) / 2), b.maxCrews]),
        ),
      );
      buildGrid((b) =>
        Array.from({ length: b.maxCrews - b.minCrews + 1 }, (_, i) => b.minCrews + i),
      );
    }
  }

  const targetFinishDate = request.targetFinishDate ?? baseScenario.contractualFinishDate;
  const targetMargin = parseStrictDecimal(request.targetMarginPct ?? baseScenario.targetMarginPct);
  const maxCost = parseStrictDecimal(request.maxCostTotal ?? null);
  const poolNameById = new Map(baseScenario.resourcePools.map((p) => [p.id, p.name]));

  const candidates: ScenarioVariantCandidate[] = candidateConfigs.map(({ poolCrews, workWeekDays }, idx) => {
    const trial: ScenarioRecord = structuredClone(baseScenario);
    trial.contractualFinishDate = targetFinishDate;
    trial.workWeekDays = workWeekDays;
    for (const pool of trial.resourcePools) {
      if (poolCrews[pool.id] !== undefined) {
        pool.availableCrews = poolCrews[pool.id];
      }
    }
    // Scale operation assignedCrews cleanly to pool availability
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
        reason =
          costVal !== null
            ? `Укладывается в срок (${finish}) с себестоимостью ${snap.economics.costTotal} ₽`
            : `Укладывается в срок (${finish}), но себестоимость неполная (требует ввода затрат)`;
      } else if (delay !== null && delay > 0) {
        reason = `Просрочка ${delay} кал. дн. (ограничение фронта/зависимостей или нехватка бригад)`;
      } else {
        reason = 'Недостаточно данных для подтверждения срока';
      }
    } else if (request.mode === 'fixed_budget') {
      // F5: STRICT — NEVER treat unknown cost or unknown margin as economically feasible!
      const economicsKnown = costVal !== null && marginVal !== null;
      if (!economicsKnown || snap.status === 'invalid') {
        meetsTarget = false;
        reason = 'Недостаточно данных по себестоимости/марже — вариант нельзя признать экономически допустимым';
      } else {
        const marginOk = targetMargin !== null ? marginVal.gte(targetMargin) : true;
        const costOk = maxCost !== null ? costVal.lte(maxCost) : true;
        meetsTarget = marginOk && costOk;
        if (meetsTarget) {
          reason = `Укладывается в экономическую цель (маржа ${snap.economics.marginPct}%, окончание ${finish ?? '—'})`;
        } else {
          reason = `Не достигает целевой маржи/бюджета (маржа ${snap.economics.marginPct}%, себестоимость ${snap.economics.costTotal} ₽)`;
        }
      }
    } else {
      meetsTarget = snap.status === 'complete';
      reason =
        snap.status === 'complete'
          ? `Окончание ${finish ?? '—'}, прибыль ${snap.economics.profit ?? '—'} ₽`
          : `Расчёт неполный или нарушены ограничения (${snap.statusLabel})`;
    }

    const poolSummaryBase = Object.entries(poolCrews)
      .map(([pid, cnt]) => `${poolNameById.get(pid) ?? pid}: ${cnt} бриг.`)
      .join(' · ');
    const weekSuffix = workWeeks.length > 1 ? ` · ${workWeekDays} дн/нед` : '';

    return {
      id: `var_${idx + 1}`,
      label: `Вариант ${idx + 1}`,
      poolCrews,
      workWeekDays,
      poolSummary: (poolSummaryBase || 'Текущий состав пулов') + weekSuffix,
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
      'Результат выбран среди проверенных допустимых вариантов в заданных границах пулов и графиков работы. Эвристический перебор не гарантирует глобальную математическую оптимальность.',
  };
}
