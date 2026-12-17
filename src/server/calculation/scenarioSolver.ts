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
 * P4 / C10 / P7.1: Create a new EstimateVersion by proportionally adjusting prices on selected lines only.
 * Fully aligned with canonical estimateFinance.ts rules:
 * - Never mutates parent version or unselected lines.
 * - Forbids directly editing control column `combinedTotal` ("Всего") when separate `workTotal`/`materialTotal`
 *   already exist (prompts explicit `'work'`, `'material'`, or `'work_and_material'` split).
 * - Automatically updates dependent `combinedTotal` when `workTotal` or `materialTotal` changes.
 * - Supports explicit `'work_and_material'` proportional distribution across works and contractor materials.
 * - Verifies actual contract total delta against requested target delta (within rounding remainder).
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

  const prevReconciliation = computeEstimateReconciliation(parent.lines);
  const prevContractTotal =
    parseStrictDecimal(prevReconciliation.computedContractTotal) ?? new ExactDecimal(0);

  const selectedAccountable = parent.lines.filter((line) => {
    if (!selectedSet.has(line.id)) return false;
    return (
      line.rowType !== 'subtotal' &&
      line.rowType !== 'section' &&
      line.rowType !== 'ignored' &&
      line.rowType !== 'note'
    );
  });

  // P7.1: Forbid adjusting redundant control column "Всего" when separate work/material components exist!
  if (request.targetField === 'combined') {
    const withSeparate = selectedAccountable.filter((line) => {
      const res = resolveEstimateLineContractMoney(line);
      return res.hasSeparateComponents;
    });
    if (withSeparate.length > 0) {
      throw new Error(
        `Нельзя корректировать контрольную колонку «Всего» как самостоятельную выручку при наличии отдельных колонок работ и материалов (${withSeparate.length} поз.). Выберите поле «Работы», «Материалы» или явное пропорциональное распределение «Работы + материалы».`,
      );
    }
  }

  // Build adjustable component entries: each entry is either a single field or work+material sub-components
  interface ComponentTarget {
    line: EstimateLine;
    component: 'work' | 'material' | 'combined';
    oldVal: ExactDecimalValue;
  }

  const targets: ComponentTarget[] = [];
  for (const line of selectedAccountable) {
    const resolved = resolveEstimateLineContractMoney(line);
    if (request.targetField === 'work') {
      if (resolved.workRevenue.gt(0) && (parseStrictDecimal(line.workTotal) !== null || !resolved.hasSeparateComponents)) {
        targets.push({ line, component: 'work', oldVal: resolved.workRevenue });
      }
    } else if (request.targetField === 'material') {
      if (line.supplyMode === 'customer_supplied') continue;
      if (resolved.materialRevenue.gt(0)) {
        targets.push({ line, component: 'material', oldVal: resolved.materialRevenue });
      }
    } else if (request.targetField === 'combined') {
      if (resolved.combinedRevenue.gt(0)) {
        targets.push({ line, component: 'combined', oldVal: resolved.combinedRevenue });
      } else if (line.rowType === 'work' && !resolved.hasSeparateComponents && resolved.workRevenue.gt(0)) {
        targets.push({ line, component: 'combined', oldVal: resolved.workRevenue });
      }
    } else if (request.targetField === 'work_and_material') {
      if (resolved.workRevenue.gt(0)) {
        targets.push({
          line,
          component: resolved.hasSeparateComponents ? 'work' : 'combined',
          oldVal: resolved.workRevenue,
        });
      }
      if (line.supplyMode !== 'customer_supplied' && resolved.materialRevenue.gt(0)) {
        targets.push({
          line,
          component: resolved.hasSeparateComponents ? 'material' : 'combined',
          oldVal: resolved.materialRevenue,
        });
      }
      if (!resolved.hasSeparateComponents && resolved.combinedRevenue.gt(0)) {
        targets.push({
          line,
          component: 'combined',
          oldVal: resolved.combinedRevenue,
        });
      }
    }
  }

  if (targets.length === 0) {
    throw new Error(
      'Среди выбранных строк нет положительных договорных позиций для выбранного поля корректировки.',
    );
  }

  const baseSum = targets.reduce((acc, t) => acc.plus(t.oldVal), new ExactDecimal(0));
  const totalTargetDelta =
    request.mode === 'target_delta'
      ? roundMoney(valueDec)
      : roundMoney(baseSum.mul(valueDec).div(100));

  // Track updated component totals per line
  const updatedWorkById = new Map<string, ExactDecimalValue>();
  const updatedMatById = new Map<string, ExactDecimalValue>();
  const updatedCombById = new Map<string, ExactDecimalValue>();
  const touchedLineIds = new Set<string>();
  let appliedDeltaSum = new ExactDecimal(0);

  for (const t of targets) {
    const shareDelta = roundMoney(totalTargetDelta.mul(t.oldVal).div(baseSum));
    const nextVal = roundMoney(t.oldVal.plus(shareDelta));
    if (nextVal.lt(0)) {
      throw new Error(
        `Корректировка приводит к отрицательной сумме по позиции «${t.line.description}».`,
      );
    }
    touchedLineIds.add(t.line.id);
    if (t.component === 'work') {
      updatedWorkById.set(t.line.id, nextVal);
    } else if (t.component === 'material') {
      updatedMatById.set(t.line.id, nextVal);
    } else {
      updatedCombById.set(t.line.id, nextVal);
    }
    appliedDeltaSum = appliedDeltaSum.plus(nextVal.minus(t.oldVal));
  }

  const roundingRemainder = roundMoney(totalTargetDelta.minus(appliedDeltaSum));

  const newLines: EstimateLine[] = parent.lines.map((orig) => {
    const cloned: EstimateLine = structuredClone(orig);
    if (!touchedLineIds.has(orig.id)) {
      return cloned;
    }

    const qty = parseStrictDecimal(cloned.quantity);
    const nextWork = updatedWorkById.get(orig.id);
    const nextMat = updatedMatById.get(orig.id);
    const nextComb = updatedCombById.get(orig.id);

    if (nextWork !== undefined) {
      cloned.workTotal = formatMoneyString(nextWork);
      if (qty && qty.gt(0)) {
        cloned.workUnitPrice = formatMoneyString(nextWork.div(qty));
      }
    }
    if (nextMat !== undefined) {
      if (cloned.rowType === 'material' && parseStrictDecimal(cloned.materialTotal) === null && parseStrictDecimal(cloned.combinedTotal) !== null) {
        cloned.combinedTotal = formatMoneyString(nextMat);
      } else {
        cloned.materialTotal = formatMoneyString(nextMat);
      }
      if (qty && qty.gt(0)) {
        cloned.materialUnitPrice = formatMoneyString(nextMat.div(qty));
      }
    }
    if (nextComb !== undefined) {
      cloned.combinedTotal = formatMoneyString(nextComb);
    }

    // P7.1: Keep dependent control total "Всего" synchronized whenever separate work/material changed!
    if ((nextWork !== undefined || nextMat !== undefined) && cloned.combinedTotal !== null) {
      const wNow = parseStrictDecimal(cloned.workTotal) ?? new ExactDecimal(0);
      const mNow = parseStrictDecimal(cloned.materialTotal) ?? new ExactDecimal(0);
      cloned.combinedTotal = formatMoneyString(roundMoney(wNow.plus(mNow)));
    }

    cloned.mismatchWarning = null;
    cloned.confidence = 'manual';
    return cloned;
  });

  const reconciliation = computeEstimateReconciliation(newLines);
  const newContractTotal =
    parseStrictDecimal(reconciliation.computedContractTotal) ?? new ExactDecimal(0);
  const actualContractDelta = roundMoney(newContractTotal.minus(prevContractTotal));

  // Verify actual change in canonical contract revenue equals appliedDeltaSum (within 0.01 RUB)!
  const contractDrift = actualContractDelta.minus(appliedDeltaSum).abs();
  if (contractDrift.gt(new ExactDecimal('0.01'))) {
    throw new Error(
      `Фактическое изменение договорной суммы (${formatMoneyString(actualContractDelta)} ₽) не совпало с расчётным изменением (${formatMoneyString(appliedDeltaSum)} ₽). Проверьте структуру колонок сметы.`,
    );
  }

  const changedLines = parent.lines
    .filter((orig) => touchedLineIds.has(orig.id))
    .map((orig) => {
      const updated = newLines.find((l) => l.id === orig.id)!;
      const oldRev = resolveEstimateLineContractMoney(orig).totalRevenue;
      const newRev = resolveEstimateLineContractMoney(updated).totalRevenue;
      return {
        logicalLineKey: orig.logicalLineKey,
        description: orig.description,
        oldQuantity: orig.quantity,
        newQuantity: updated.quantity,
        oldTotal: formatMoneyString(oldRev),
        newTotal: formatMoneyString(newRev),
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
      `Корректировка выбранных позиций (${changedLines.length} шт.): факт ${formatMoneyString(actualContractDelta)} ₽ (запрошено ${request.mode === 'target_delta' ? `${formatMoneyString(totalTargetDelta)} ₽` : `${request.value}%`}).`,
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
    actualContractDelta: formatMoneyString(actualContractDelta),
    createdAt: new Date().toISOString(),
    confirmedAt: null,
  };
}

/**
 * P4/P7/P7.1 Scenario Explorer: builds a smart bounded candidate set, runs the exact deterministic
 * calculation engine WITH linked EstimateVersion audit on each candidate, and strictly separates
 * confirmed feasible variants from preliminary (incomplete data) and infeasible variants.
 * Never promises global mathematical optimality (per CALCULATIONS.md §3 & ADR-007).
 * Never marks an incomplete, unallocated, or unreconciled variant as confirmed feasible (P7.1 / F5).
 */
export function exploreScenarioVariants(
  baseScenario: ScenarioRecord,
  request: ScenarioExploreRequest,
  options?: { estimateVersion?: EstimateVersion | null },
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

    for (const ww of workWeeks) {
      for (const b of activeBounds) {
        for (let c = b.minCrews; c <= b.maxCrews; c += 1) {
          addConfig({ ...curProfile, [b.poolId]: c }, ww);
          addConfig({ ...minProfile, [b.poolId]: c }, ww);
        }
      }
    }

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
    for (const op of trial.operations) {
      if (op.resourcePoolId && poolCrews[op.resourcePoolId] !== undefined) {
        op.assignedCrews = poolCrews[op.resourcePoolId];
      }
    }

    // P7.1: Always pass EstimateVersion so allocation completeness, revenue reconciliation, and estimate errors are audited!
    const snap = calculateMvpScenario(trial, { estimateVersion: options?.estimateVersion ?? null });
    const finish = snap.schedule.workFinishDate;
    const delay =
      targetFinishDate && finish ? diffCalendarDays(targetFinishDate, finish) : snap.schedule.calendarDelayDays;
    const deadlineOk = delay === null ? null : delay <= 0;

    const costVal = parseStrictDecimal(snap.economics.costTotal);
    const marginVal = parseStrictDecimal(snap.economics.marginPct);
    const hasIntegrityIssues =
      snap.allocationAudit.unbalancedCount > 0 ||
      snap.economics.isRevenueReconciled === false ||
      !snap.isComplete;

    let feasibilityStatus: 'confirmed' | 'preliminary' | 'infeasible' = 'infeasible';
    let reason = '';

    if (request.mode === 'fixed_deadline') {
      if (snap.status === 'invalid') {
        feasibilityStatus = 'infeasible';
        reason = 'Невалидные исходные данные или цикл зависимостей';
      } else if (deadlineOk === true) {
        if (!hasIntegrityIssues && costVal !== null) {
          feasibilityStatus = 'confirmed';
          reason = `Подтверждённо укладывается в срок (${finish}) с себестоимостью ${snap.economics.costTotal} ₽`;
        } else {
          feasibilityStatus = 'preliminary';
          const details: string[] = [];
          if (snap.allocationAudit.unbalancedCount > 0) {
            details.push(`нераспределено строк сметы: ${snap.allocationAudit.unbalancedCount}`);
          }
          if (snap.economics.isRevenueReconciled === false) {
            details.push('расхождение выручки со сметой');
          }
          if (costVal === null) {
            details.push('неполная себестоимость');
          }
          if (details.length === 0) {
            details.push(snap.statusLabel.toLowerCase());
          }
          reason = `Предварительно укладывается в срок (${finish}), но расчёт не подтверждён (${details.join(', ')})`;
        }
      } else if (delay !== null && delay > 0) {
        feasibilityStatus = 'infeasible';
        reason = `Просрочка ${delay} кал. дн. (ограничение фронта/зависимостей или нехватка бригад)`;
      } else {
        feasibilityStatus = 'infeasible';
        reason = 'Недостаточно данных для подтверждения срока';
      }
    } else if (request.mode === 'fixed_budget') {
      const economicsKnown = costVal !== null && marginVal !== null;
      if (!economicsKnown || snap.status === 'invalid') {
        feasibilityStatus = 'infeasible';
        reason = 'Недостаточно данных по себестоимости/марже — вариант нельзя признать экономически допустимым';
      } else {
        const marginOk = targetMargin !== null ? marginVal.gte(targetMargin) : true;
        const costOk = maxCost !== null ? costVal.lte(maxCost) : true;
        if (marginOk && costOk) {
          if (!hasIntegrityIssues) {
            feasibilityStatus = 'confirmed';
            reason = `Подтверждённо укладывается в экономическую цель (маржа ${snap.economics.marginPct}%, окончание ${finish ?? '—'})`;
          } else {
            feasibilityStatus = 'preliminary';
            reason = `Предварительно укладывается в экономическую цель (маржа ${snap.economics.marginPct}%), но имеются незакрытые проверки сметы/норм`;
          }
        } else {
          feasibilityStatus = 'infeasible';
          reason = `Не достигает целевой маржи/бюджета (маржа ${snap.economics.marginPct}%, себестоимость ${snap.economics.costTotal} ₽)`;
        }
      }
    } else {
      if (snap.status === 'complete' && !hasIntegrityIssues) {
        feasibilityStatus = 'confirmed';
        reason = `Подтверждённый расчёт: окончание ${finish ?? '—'}, прибыль ${snap.economics.profit ?? '—'} ₽`;
      } else if (snap.status === 'preliminary') {
        feasibilityStatus = 'preliminary';
        reason = `Предварительный расчёт (${snap.statusLabel}): окончание ${finish ?? '—'}`;
      } else {
        feasibilityStatus = 'infeasible';
        reason = `Нарушены ограничения или расчёт невалиден (${snap.statusLabel})`;
      }
    }

    const meetsTarget = feasibilityStatus === 'confirmed';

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
      feasibilityStatus,
      reason,
    };
  });

  const rankOf = (s: ScenarioVariantCandidate['feasibilityStatus']): number =>
    s === 'confirmed' ? 0 : s === 'preliminary' ? 1 : 2;

  // Deterministic ranking: confirmed first, then preliminary, then infeasible
  candidates.sort((a, b) => {
    const ra = rankOf(a.feasibilityStatus);
    const rb = rankOf(b.feasibilityStatus);
    if (ra !== rb) return ra - rb;

    if (request.mode === 'fixed_deadline') {
      if (a.feasibilityStatus === 'confirmed' || a.feasibilityStatus === 'preliminary') {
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

  const confirmedFeasibleCount = candidates.filter((c) => c.feasibilityStatus === 'confirmed').length;
  const preliminaryFeasibleCount = candidates.filter((c) => c.feasibilityStatus === 'preliminary').length;

  return {
    mode: request.mode,
    exploredCount: candidates.length,
    feasibleCount: confirmedFeasibleCount,
    confirmedFeasibleCount,
    preliminaryFeasibleCount,
    bestCandidate: candidates[0] ?? null,
    candidates,
    disclaimer:
      'Результат выбран среди проверенных вариантов в заданных границах пулов и графиков работы. Подтверждённо допустимыми считаются только полные сверенные расчёты без нераспределённых строк сметы. Эвристический перебор не гарантирует глобальную математическую оптимальность.',
  };
}
