import type { SupplyMode } from '../../shared/contracts.js';
import type {
  CatalogState,
  EstimateLine,
  EstimateVersion,
  LineAllocation,
  OperationDependency,
  ResourcePoolRecord,
  ScenarioOperation,
  WorkFront,
} from '../../shared/mvpContracts.js';
import {
  ExactDecimal,
  formatMoneyString,
  parseStrictDecimal,
  roundMoney,
} from './decimalUtils.js';
import { resolveEstimateLineContractMoney } from './estimateFinance.js';

export interface GeneratedOperationsBundle {
  fronts: WorkFront[];
  operations: ScenarioOperation[];
  dependencies: OperationDependency[];
  warnings: string[];
}

function makeDeterministicId(prefix: string, index: number, salt: string): string {
  const cleanSalt = salt.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'x';
  return `${prefix}_${cleanSalt}_${index}`;
}

/**
 * Pure calculation module: converts a confirmed (or draft) EstimateVersion into production
 * ScenarioOperations, WorkFronts, and per-front OperationDependencies using exact Decimal arithmetic.
 *
 * Fixes P7 critical defects:
 * - F1: Never double-counts `combinedTotal` when `workTotal` or `materialTotal` exists.
 * - F2: Preserves ALL standalone `material` lines (both `contractor_supplied` and `customer_supplied`),
 *   linking them to matching operations in the same section+front or creating a dedicated supply operation
 *   when a section/front has only standalone material lines.
 * - F3: Marks `internalMaterialPurchaseCost = null` (`materialCostSource = 'missing'`) whenever contractor
 *   supplies materials on `work`, `material`, `combined`, or `mixed` lines — never silently assumes 0.00!
 * - F6: 100% `decimal.js` arithmetic — zero JS `Number` accumulation for money or volumes.
 * - S-P7-1: Generates technological dependencies PER FRONT (`frontId` + `workTypeCode`), so multi-front
 *   projects receive complete technological chains on every front without overwriting earlier fronts.
 */
export function generateOperationsFromEstimatePure(
  estimateVersion: EstimateVersion,
  existingFronts: WorkFront[],
  pools: ResourcePoolRecord[],
  catalog: CatalogState,
  idPrefix = 'gen',
): GeneratedOperationsBundle {
  const warnings: string[] = [];
  const fronts: WorkFront[] = existingFronts.map((f) => ({ ...f }));
  const frontByName = new Map<string, WorkFront>();
  for (const f of fronts) {
    frontByName.set(f.name.trim().toLowerCase(), f);
  }

  const ensureFront = (name: string): WorkFront => {
    const clean = name.trim() || 'Общий фронт';
    const key = clean.toLowerCase();
    const found = frontByName.get(key);
    if (found) return found;
    const created: WorkFront = {
      id: makeDeterministicId('front', fronts.length + 1, idPrefix),
      code: `Ф-${fronts.length + 1}`,
      name: clean,
      releaseDate: null,
      availableUntil: null,
      maxCrews: 3,
      zone: clean,
      notes: 'Создан автоматически из сметы',
    };
    fronts.push(created);
    frontByName.set(key, created);
    return created;
  };

  const workLines = estimateVersion.lines.filter(
    (l) => l.rowType === 'work' || l.rowType === 'combined' || l.rowType === 'adjustment',
  );
  const matLines = estimateVersion.lines.filter((l) => l.rowType === 'material');

  // Group work/combined lines strictly by section + front + workTypeCode/description + unit
  // Never sum heterogeneous units!
  const groupedWork = new Map<string, EstimateLine[]>();
  for (const line of workLines) {
    const front = ensureFront(line.front || line.section || 'Общий фронт');
    const unitKey = (line.normalizedUnit || line.originalUnit || 'шт').trim();
    const typeKey = line.workTypeCode || line.groupLabel || line.description.slice(0, 48);
    const key = `${line.section}|||${front.id}|||${typeKey}|||${unitKey}`;
    const arr = groupedWork.get(key) ?? [];
    arr.push(line);
    groupedWork.set(key, arr);
  }

  const operations: ScenarioOperation[] = [];
  // Track operations by frontId -> workTypeCode -> operationId[] (S-P7-1 multi-front fix!)
  const opsByFrontAndWorkType = new Map<string, Map<string, string[]>>();
  const opsBySectionAndFront = new Map<string, ScenarioOperation[]>();
  const opsBySectionOnly = new Map<string, ScenarioOperation[]>();
  let opIndex = 1;

  for (const [, groupLines] of groupedWork.entries()) {
    const first = groupLines[0];
    const front = ensureFront(first.front || first.section || 'Общий фронт');
    const wt = first.workTypeCode
      ? catalog.workTypes.find((w) => w.code === first.workTypeCode) ?? null
      : null;
    const norm = wt
      ? catalog.norms.find((n) => n.workTypeId === wt.id) ?? null
      : null;
    const rate = wt
      ? catalog.rates.find((r) => r.targetId === wt.id && r.rateType === 'piece_per_unit') ?? null
      : null;
    const pool = wt
      ? pools.find(
          (p) => p.applicableWorkTypeIds.includes(wt.id) || p.trade === wt.trade,
        ) ?? pools[0] ?? null
      : pools[0] ?? null;

    let totalVolume = new ExactDecimal(0);
    let totalWork = new ExactDecimal(0);
    let totalMat = new ExactDecimal(0);
    let totalComb = new ExactDecimal(0);
    let totalCustomerInfo = new ExactDecimal(0);
    let hasContractorMaterialNeed = false;
    let hasCustomerSupplied = false;
    let hasContractorSupplied = false;
    let hasWorksOnly = false;

    const allocations: LineAllocation[] = [];

    for (const line of groupLines) {
      const qtyDec = parseStrictDecimal(line.quantity) ?? new ExactDecimal(0);
      const resolved = resolveEstimateLineContractMoney(line);

      totalVolume = totalVolume.plus(qtyDec);
      totalWork = totalWork.plus(resolved.workRevenue);
      totalMat = totalMat.plus(resolved.materialRevenue);
      totalComb = totalComb.plus(resolved.combinedRevenue);
      totalCustomerInfo = totalCustomerInfo.plus(resolved.customerSuppliedInfo);

      if (line.supplyMode === 'customer_supplied') hasCustomerSupplied = true;
      else if (line.supplyMode === 'contractor_supplied' || line.supplyMode === 'mixed') hasContractorSupplied = true;
      else hasWorksOnly = true;

      // Contractor must purchase material when supply is contractor_supplied or mixed AND
      // there is contractor material revenue OR a combined rate with non-zero revenue
      if (
        (line.supplyMode === 'contractor_supplied' || line.supplyMode === 'mixed') &&
        (resolved.materialRevenue.gt(0) ||
          (line.rowType === 'combined' && resolved.totalRevenue.gt(0)))
      ) {
        hasContractorMaterialNeed = true;
      }

      if (resolved.combinedMismatchWarning) {
        warnings.push(`Строка ${line.sourceRow} (${line.description}): ${resolved.combinedMismatchWarning}`);
      }

      allocations.push({
        estimateLineId: line.id,
        quantityShare: qtyDec.toDecimalPlaces(4).toString(),
        contractWorkValue: formatMoneyString(resolved.workRevenue),
        contractMaterialValue: formatMoneyString(resolved.materialRevenue),
        contractCombinedValue: formatMoneyString(resolved.combinedRevenue),
        role: line.rowType === 'combined' ? 'combined' : 'work',
        conversionFactor: '1',
      });
    }

    const supplyMode: SupplyMode =
      hasContractorSupplied && hasCustomerSupplied
        ? 'mixed'
        : hasContractorSupplied
          ? 'contractor_supplied'
          : hasCustomerSupplied
            ? 'customer_supplied'
            : hasWorksOnly
              ? 'works_only'
              : first.supplyMode;

    const opId = makeDeterministicId('op', opIndex, idPrefix);
    const op: ScenarioOperation = {
      id: opId,
      code: `ОП-${String(opIndex).padStart(2, '0')}`,
      section: first.section || 'Основной раздел',
      groupLabel: first.groupLabel || wt?.label || first.description.slice(0, 60),
      label: wt ? `${wt.label} (${front.name})` : `${first.description.slice(0, 60)} (${front.name})`,
      workTypeId: wt?.id ?? null,
      trade: wt?.trade ?? pool?.trade ?? 'Монтажники',
      frontId: front.id,
      unit: first.normalizedUnit || first.originalUnit || 'шт',
      volume: totalVolume.toDecimalPlaces(3).toString(),
      allocations,
      normPerShift: norm?.quantityPerShift ?? null,
      normSource: norm ? norm.source : 'missing',
      crewSize: norm?.crewSize ?? pool?.crewSize ?? 4,
      shiftHours: norm?.shiftHours ?? '8',
      efficiencyFactor: '1',
      maxCrewsByFront: front.maxCrews ?? 2,
      resourcePoolId: pool?.id ?? null,
      assignedCrews: 1,
      paymentMode: pool?.paymentMode ?? 'piecework',
      internalPieceRate:
        pool?.paymentMode === 'salary'
          ? null
          : rate?.amount ?? pool?.defaultPieceRate ?? null,
      pieceRateSource:
        pool?.paymentMode === 'salary'
          ? 'confirmed'
          : rate || pool?.defaultPieceRate
            ? 'confirmed'
            : 'missing',
      monthlySalaryPerWorker:
        pool?.paymentMode === 'salary' ? pool.monthlySalaryPerWorker : null,
      supplyMode,
      contractWorkTotal: formatMoneyString(roundMoney(totalWork)),
      contractMaterialTotal: formatMoneyString(roundMoney(totalMat)),
      contractCombinedTotal: formatMoneyString(roundMoney(totalComb)),
      informationalCustomerMaterial: totalCustomerInfo.gt(0)
        ? formatMoneyString(roundMoney(totalCustomerInfo))
        : null,
      internalMaterialPurchaseCost: hasContractorMaterialNeed ? null : '0.00',
      materialCostSource: hasContractorMaterialNeed ? 'missing' : 'confirmed',
      milestoneIds: [],
      notes: wt ? `Сформировано из сметы (${groupLines.length} поз.)` : 'Требуется проверка нормы и расценки',
    };

    operations.push(op);

    // Record for per-front dependency generation (S-P7-1)
    if (wt) {
      let byCode = opsByFrontAndWorkType.get(front.id);
      if (!byCode) {
        byCode = new Map<string, string[]>();
        opsByFrontAndWorkType.set(front.id, byCode);
      }
      const list = byCode.get(wt.code) ?? [];
      list.push(opId);
      byCode.set(wt.code, list);
    }

    const secFrontKey = `${op.section}|||${front.id}`;
    const sfList = opsBySectionAndFront.get(secFrontKey) ?? [];
    sfList.push(op);
    opsBySectionAndFront.set(secFrontKey, sfList);

    const sList = opsBySectionOnly.get(op.section) ?? [];
    sList.push(op);
    opsBySectionOnly.set(op.section, sList);

    opIndex += 1;
  }

  // F2: Process ALL standalone material lines (both contractor_supplied/mixed AND customer_supplied!)
  // Group unattached materials if no work operation exists in their section/front
  const orphanMaterialBuckets = new Map<string, { front: WorkFront; section: string; lines: EstimateLine[] }>();

  for (const ml of matLines) {
    const front = ensureFront(ml.front || ml.section || 'Общий фронт');
    const resolved = resolveEstimateLineContractMoney(ml);
    const qtyDec = parseStrictDecimal(ml.quantity) ?? new ExactDecimal(0);

    if (resolved.combinedMismatchWarning) {
      warnings.push(`Материал стр. ${ml.sourceRow} (${ml.description}): ${resolved.combinedMismatchWarning}`);
    }

    // Prefer linking to an operation in the exact same section + front, else same section, else create dedicated supply operation
    const secFrontKey = `${ml.section || 'Основной раздел'}|||${front.id}`;
    const targetOp =
      opsBySectionAndFront.get(secFrontKey)?.[0] ??
      opsBySectionOnly.get(ml.section || 'Основной раздел')?.[0] ??
      null;

    if (targetOp) {
      targetOp.allocations.push({
        estimateLineId: ml.id,
        quantityShare: qtyDec.toDecimalPlaces(4).toString(),
        contractWorkValue: '0.00',
        contractMaterialValue: formatMoneyString(resolved.materialRevenue),
        contractCombinedValue: '0.00',
        role: 'material',
        conversionFactor: '1',
      });

      if (ml.supplyMode === 'customer_supplied') {
        const prevInfo = parseStrictDecimal(targetOp.informationalCustomerMaterial) ?? new ExactDecimal(0);
        targetOp.informationalCustomerMaterial = formatMoneyString(
          roundMoney(prevInfo.plus(resolved.customerSuppliedInfo)),
        );
        if (targetOp.supplyMode === 'contractor_supplied') {
          targetOp.supplyMode = 'mixed';
        } else if (targetOp.supplyMode === 'works_only') {
          targetOp.supplyMode = 'customer_supplied';
        }
      } else {
        const prevMat = parseStrictDecimal(targetOp.contractMaterialTotal) ?? new ExactDecimal(0);
        targetOp.contractMaterialTotal = formatMoneyString(
          roundMoney(prevMat.plus(resolved.materialRevenue)),
        );
        if (targetOp.supplyMode === 'customer_supplied') {
          targetOp.supplyMode = 'mixed';
        } else if (targetOp.supplyMode === 'works_only') {
          targetOp.supplyMode = 'contractor_supplied';
        }
        if (resolved.materialRevenue.gt(0)) {
          // Do NOT guess purchase cost = 0 or contract price! Require explicit contractor purchase cost.
          targetOp.internalMaterialPurchaseCost = null;
          targetOp.materialCostSource = 'missing';
        }
      }
    } else {
      const bucketKey = `${ml.section || 'Материалы'}|||${front.id}`;
      const existing = orphanMaterialBuckets.get(bucketKey);
      if (existing) {
        existing.lines.push(ml);
      } else {
        orphanMaterialBuckets.set(bucketKey, {
          front,
          section: ml.section || 'Материалы и поставка',
          lines: [ml],
        });
      }
    }
  }

  // Create dedicated supply-only operations (volume = '0') for sections/fronts that contain ONLY standalone material lines
  for (const [, bucket] of orphanMaterialBuckets.entries()) {
    let totalMat = new ExactDecimal(0);
    let totalCustomerInfo = new ExactDecimal(0);
    let hasContractor = false;
    let hasCustomer = false;
    const allocations: LineAllocation[] = [];

    for (const ml of bucket.lines) {
      const qtyDec = parseStrictDecimal(ml.quantity) ?? new ExactDecimal(0);
      const resolved = resolveEstimateLineContractMoney(ml);
      totalMat = totalMat.plus(resolved.materialRevenue);
      totalCustomerInfo = totalCustomerInfo.plus(resolved.customerSuppliedInfo);
      if (ml.supplyMode === 'customer_supplied') hasCustomer = true;
      else hasContractor = true;

      allocations.push({
        estimateLineId: ml.id,
        quantityShare: qtyDec.toDecimalPlaces(4).toString(),
        contractWorkValue: '0.00',
        contractMaterialValue: formatMoneyString(resolved.materialRevenue),
        contractCombinedValue: '0.00',
        role: 'material',
        conversionFactor: '1',
      });
    }

    const supplyMode: SupplyMode =
      hasContractor && hasCustomer
        ? 'mixed'
        : hasContractor
          ? 'contractor_supplied'
          : 'customer_supplied';

    const opId = makeDeterministicId('op', opIndex, idPrefix);
    operations.push({
      id: opId,
      code: `ОП-${String(opIndex).padStart(2, '0')}`,
      section: bucket.section,
      groupLabel: `Поставка материалов (${bucket.section})`,
      label: `Поставка материалов — ${bucket.section} (${bucket.front.name})`,
      workTypeId: null,
      trade: 'Снабжение',
      frontId: bucket.front.id,
      unit: 'компл',
      volume: '0',
      allocations,
      normPerShift: null,
      normSource: 'confirmed',
      crewSize: 1,
      shiftHours: '8',
      efficiencyFactor: '1',
      maxCrewsByFront: null,
      resourcePoolId: null,
      assignedCrews: 1,
      paymentMode: 'piecework',
      internalPieceRate: '0',
      pieceRateSource: 'confirmed',
      monthlySalaryPerWorker: null,
      supplyMode,
      contractWorkTotal: '0.00',
      contractMaterialTotal: formatMoneyString(roundMoney(totalMat)),
      contractCombinedTotal: '0.00',
      informationalCustomerMaterial: totalCustomerInfo.gt(0)
        ? formatMoneyString(roundMoney(totalCustomerInfo))
        : null,
      internalMaterialPurchaseCost: hasContractor && totalMat.gt(0) ? null : '0.00',
      materialCostSource: hasContractor && totalMat.gt(0) ? 'missing' : 'confirmed',
      milestoneIds: [],
      notes: `Отдельная позиция материалов из сметы (${bucket.lines.length} поз., без самостоятельной трудоёмкости).`,
    });
    opIndex += 1;
  }

  // S-P7-1: Generate technological dependencies PER FRONT (never overwriting earlier fronts!)
  const dependencies: OperationDependency[] = [];
  const seenDepPairs = new Set<string>();
  let depIndex = 1;

  for (const [, byCode] of opsByFrontAndWorkType.entries()) {
    for (const tpl of catalog.dependencyTemplates) {
      const predIds = byCode.get(tpl.predecessorWorkTypeCode);
      const succIds = byCode.get(tpl.successorWorkTypeCode);
      if (!predIds || !succIds) continue;

      for (const predId of predIds) {
        for (const succId of succIds) {
          if (predId === succId) continue;
          const pairKey = `${predId}->${succId}`;
          if (seenDepPairs.has(pairKey)) continue;
          seenDepPairs.add(pairKey);

          dependencies.push({
            id: makeDeterministicId('dep', depIndex, idPrefix),
            predecessorId: predId,
            successorId: succId,
            relation: 'FS',
            lagDays: tpl.lagDays,
            lagCalendar: tpl.lagCalendar,
            source: tpl.source,
            rationale: tpl.rationale,
          });
          depIndex += 1;
        }
      }
    }
  }

  return { fronts, operations, dependencies, warnings };
}
