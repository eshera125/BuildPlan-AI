import type { TaxBasis } from '../../shared/contracts.js';
import type { EstimateLine, ScenarioOperation } from '../../shared/mvpContracts.js';
import {
  ExactDecimal,
  type ExactDecimalValue,
  formatMoneyString,
  parseStrictDecimal,
  roundMoney,
} from './decimalUtils.js';

export interface ResolvedLineContractMoney {
  /** Whether this row contributes to contract/accounting totals (work | material | combined | adjustment) */
  isAccountable: boolean;
  /** Work portion counted in contractor contract revenue */
  workRevenue: ExactDecimalValue;
  /** Material portion counted in contractor contract revenue (0 for customer_supplied) */
  materialRevenue: ExactDecimalValue;
  /** Combined portion counted in contractor contract revenue (0 if work/material already broken out to prevent double-counting!) */
  combinedRevenue: ExactDecimalValue;
  /** Total contractor contract revenue for this line */
  totalRevenue: ExactDecimalValue;
  /** Informational value of customer-supplied material (excluded from contractor revenue & purchase cost) */
  customerSuppliedInfo: ExactDecimalValue;
  /** True when combinedTotal ("Всего") was present alongside workTotal/materialTotal and intentionally not double-counted */
  combinedWasRedundantTotal: boolean;
  /** Non-null warning when combinedTotal disagrees with workTotal + materialTotal beyond 0.05 RUB */
  combinedMismatchWarning: string | null;
  /** True when workTotal or materialTotal is explicitly present on the line */
  hasSeparateComponents: boolean;
  /** True when an accountable line has NO money values at all (all null) or missing cached Excel formula */
  hasUnknownAmount: boolean;
}

/**
 * Normalizes unit strings for strict compatibility comparisons across estimate lines, norms, and rates.
 */
export function normalizeUnitKey(unit: string | null | undefined): string {
  const raw = (unit ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!raw) return '';
  if (raw === 'м2' || raw === 'кв.м' || raw === 'квм' || raw === 'm2' || raw === 'm²' || raw === 'м²') {
    return 'м²';
  }
  if (raw === 'м3' || raw === 'куб.м' || raw === 'кубм' || raw === 'm3' || raw === 'm³' || raw === 'м³') {
    return 'м³';
  }
  if (raw === 'п.м.' || raw === 'п.м' || raw === 'пм' || raw === 'м.п.' || raw === 'м.п' || raw === 'мп' || raw === 'м') {
    return 'м';
  }
  if (raw === 'шт.' || raw === 'шт' || raw === 'ед.' || raw === 'ед') {
    return 'шт';
  }
  if (raw === 'компл.' || raw === 'компл' || raw === 'к-т') {
    return 'компл';
  }
  if (raw === 'тн' || raw === 'т.' || raw === 'т') {
    return 'т';
  }
  if (raw === 'кг.' || raw === 'кг') {
    return 'кг';
  }
  return raw;
}

export function isAccountableRowType(rowType: EstimateLine['rowType']): boolean {
  return (
    rowType === 'work' ||
    rowType === 'material' ||
    rowType === 'combined' ||
    rowType === 'adjustment'
  );
}

/**
 * Canonical financial resolution of a single EstimateLine using exact Decimal math.
 *
 * Critical P7 invariants:
 * - F1: Never double-count `combinedTotal` ("Всего") when `workTotal` or `materialTotal` already carries the breakdown.
 *   If `workTotal` or `materialTotal` is present (non-null), those components are the authoritative revenue split;
 *   `combinedTotal` is treated strictly as a cross-check total (generating a warning if it disagrees with `w + m`).
 * - F2: Standalone `material` rows with `contractor_supplied` or `mixed` supply count toward contractor `materialRevenue`
 *   (falling back to `combinedTotal` if the sheet put material sum in the single total column).
 * - F3: `customer_supplied` material rows go exclusively to `customerSuppliedInfo`, never to contractor revenue.
 *   For `work` or `combined` rows with `customer_supplied`, `materialTotal` goes to `customerSuppliedInfo`, while `workTotal`
 *   (or `combinedTotal` when no separate `workTotal`/`materialTotal` exists) remains work/combined revenue.
 */
export function resolveEstimateLineContractMoney(line: EstimateLine): ResolvedLineContractMoney {
  const zero = new ExactDecimal(0);

  if (!isAccountableRowType(line.rowType)) {
    return {
      isAccountable: false,
      workRevenue: zero,
      materialRevenue: zero,
      combinedRevenue: zero,
      totalRevenue: zero,
      customerSuppliedInfo: zero,
      combinedWasRedundantTotal: false,
      combinedMismatchWarning: null,
      hasSeparateComponents: false,
      hasUnknownAmount: false,
    };
  }

  const wDec = parseStrictDecimal(line.workTotal);
  const mDec = parseStrictDecimal(line.materialTotal);
  const cDec = parseStrictDecimal(line.combinedTotal);

  const wVal = wDec ?? zero;
  const mVal = mDec ?? zero;
  const cVal = cDec ?? zero;

  const hasSeparateWork = wDec !== null;
  const hasSeparateMat = mDec !== null;
  const hasAnySeparate = hasSeparateWork || hasSeparateMat;
  const hasUnknownAmount = (wDec === null && mDec === null && cDec === null) || Boolean(line.missingCachedValue);

  let combinedWasRedundantTotal = false;
  let combinedMismatchWarning: string | null = null;

  if (hasAnySeparate && cDec !== null) {
    combinedWasRedundantTotal = true;
    const sumWM = roundMoney(wVal.plus(mVal));
    const diff = cVal.minus(sumWM).abs();
    if (diff.gt(new ExactDecimal('0.05'))) {
      combinedMismatchWarning = `Колонка «Всего» (${formatMoneyString(cVal)}) расходится с суммой Работа+Материал (${formatMoneyString(sumWM)}) на ${formatMoneyString(diff)} ₽. Использована расшифровка без двойного учёта.`;
    }
  }

  // Case 1: Standalone material row
  if (line.rowType === 'material') {
    const rawMaterialValue = hasSeparateMat
      ? mVal
      : cDec !== null
        ? cVal
        : wVal;

    if (line.supplyMode === 'customer_supplied') {
      return {
        isAccountable: true,
        workRevenue: zero,
        materialRevenue: zero,
        combinedRevenue: zero,
        totalRevenue: zero,
        customerSuppliedInfo: roundMoney(rawMaterialValue),
        combinedWasRedundantTotal,
        combinedMismatchWarning,
        hasSeparateComponents: hasAnySeparate,
        hasUnknownAmount,
      };
    }

    const matRev = roundMoney(rawMaterialValue);
    return {
      isAccountable: true,
      workRevenue: zero,
      materialRevenue: matRev,
      combinedRevenue: zero,
      totalRevenue: matRev,
      customerSuppliedInfo: zero,
      combinedWasRedundantTotal,
      combinedMismatchWarning,
      hasSeparateComponents: hasAnySeparate,
      hasUnknownAmount,
    };
  }

  // Case 2: Work, Combined, or Adjustment row
  let workRev = zero;
  let matRev = zero;
  let combRev = zero;
  let custInfo = zero;

  if (hasAnySeparate) {
    workRev = roundMoney(wVal);
    if (line.supplyMode === 'customer_supplied') {
      custInfo = roundMoney(mVal);
      matRev = zero;
    } else {
      matRev = roundMoney(mVal);
    }
    // Never add combinedTotal again when work or material totals are present!
    combRev = zero;
  } else if (cDec !== null) {
    // Only a single total column ("Всего") was populated
    if (line.rowType === 'work') {
      workRev = roundMoney(cVal);
    } else {
      combRev = roundMoney(cVal);
    }
  }

  const totalRevenue = roundMoney(workRev.plus(matRev).plus(combRev));

  return {
    isAccountable: true,
    workRevenue: workRev,
    materialRevenue: matRev,
    combinedRevenue: combRev,
    totalRevenue,
    customerSuppliedInfo: custInfo,
    combinedWasRedundantTotal,
    combinedMismatchWarning,
    hasSeparateComponents: hasAnySeparate,
    hasUnknownAmount,
  };
}

export interface NormalizedTaxBasis {
  kind: 'without_vat' | 'with_vat';
  vatRatePct: string;
}

/**
 * Normalizes legacy 'with_vat_20' and configurable 'with_vat' + vatRatePct into a canonical structure.
 */
export function normalizeTaxBasis(taxBasis: TaxBasis, vatRatePct?: string | null): NormalizedTaxBasis {
  if (taxBasis === 'without_vat') {
    return { kind: 'without_vat', vatRatePct: '0' };
  }
  const parsed = parseStrictDecimal(vatRatePct ?? null);
  if (parsed !== null && parsed.gte(0) && parsed.lt(100)) {
    return {
      kind: 'with_vat',
      vatRatePct: parsed.toDecimalPlaces(2).toString(),
    };
  }
  return { kind: 'with_vat', vatRatePct: '20' };
}

export function formatTaxBasisLabel(taxBasis: TaxBasis, vatRatePct?: string | null): string {
  const norm = normalizeTaxBasis(taxBasis, vatRatePct);
  if (norm.kind === 'without_vat') {
    return 'Без НДС';
  }
  return `С НДС ${norm.vatRatePct}%`;
}

/**
 * Pure exact Decimal split of an operation across two fronts (replaces JS Number arithmetic).
 */
export function splitOperationExactDecimal(
  op: ScenarioOperation,
  secondFrontId: string | null,
  newId: string,
  ratioFirst = '0.5',
): [ScenarioOperation, ScenarioOperation] {
  const r1 = parseStrictDecimal(ratioFirst) ?? new ExactDecimal('0.5');
  const vol = parseStrictDecimal(op.volume) ?? new ExactDecimal(0);
  const vol1 = vol.mul(r1).toDecimalPlaces(3);
  const vol2 = vol.minus(vol1).toDecimalPlaces(3);

  const splitMoney = (raw: string): [string, string] => {
    const val = parseStrictDecimal(raw) ?? new ExactDecimal(0);
    const part1 = roundMoney(val.mul(r1));
    const part2 = roundMoney(val.minus(part1));
    return [formatMoneyString(part1), formatMoneyString(part2)];
  };

  const splitNullableMoney = (raw: string | null): [string | null, string | null] => {
    if (raw === null) return [null, null];
    const parsed = parseStrictDecimal(raw);
    if (parsed === null) return [null, null];
    const part1 = roundMoney(parsed.mul(r1));
    const part2 = roundMoney(parsed.minus(part1));
    return [formatMoneyString(part1), formatMoneyString(part2)];
  };

  const [w1, w2] = splitMoney(op.contractWorkTotal);
  const [m1, m2] = splitMoney(op.contractMaterialTotal);
  const [c1, c2] = splitMoney(op.contractCombinedTotal);
  const [im1, im2] = splitNullableMoney(op.internalMaterialPurchaseCost);
  const [cm1, cm2] = splitNullableMoney(op.informationalCustomerMaterial);

  const allocs1 = op.allocations.map((a) => {
    const q = parseStrictDecimal(a.quantityShare) ?? new ExactDecimal(0);
    const q1 = q.mul(r1).toDecimalPlaces(4);
    const [aw1] = splitMoney(a.contractWorkValue);
    const [am1] = splitMoney(a.contractMaterialValue);
    const [ac1] = splitMoney(a.contractCombinedValue);
    return {
      ...a,
      quantityShare: q1.toString(),
      contractWorkValue: aw1,
      contractMaterialValue: am1,
      contractCombinedValue: ac1,
    };
  });

  const allocs2 = op.allocations.map((a, idx) => {
    const q = parseStrictDecimal(a.quantityShare) ?? new ExactDecimal(0);
    const q1 = parseStrictDecimal(allocs1[idx].quantityShare) ?? new ExactDecimal(0);
    const q2 = q.minus(q1).toDecimalPlaces(4);
    const [, aw2] = splitMoney(a.contractWorkValue);
    const [, am2] = splitMoney(a.contractMaterialValue);
    const [, ac2] = splitMoney(a.contractCombinedValue);
    return {
      ...a,
      quantityShare: q2.toString(),
      contractWorkValue: aw2,
      contractMaterialValue: am2,
      contractCombinedValue: ac2,
    };
  });

  const first: ScenarioOperation = {
    ...op,
    label: `${op.label} (часть 1)`,
    volume: vol1.toString(),
    contractWorkTotal: w1,
    contractMaterialTotal: m1,
    contractCombinedTotal: c1,
    internalMaterialPurchaseCost: im1,
    informationalCustomerMaterial: cm1,
    allocations: allocs1,
  };

  const second: ScenarioOperation = {
    ...op,
    id: newId,
    code: `${op.code}-2`,
    label: `${op.label} (часть 2)`,
    frontId: secondFrontId,
    volume: vol2.toString(),
    contractWorkTotal: w2,
    contractMaterialTotal: m2,
    contractCombinedTotal: c2,
    internalMaterialPurchaseCost: im2,
    informationalCustomerMaterial: cm2,
    allocations: allocs2,
  };

  return [first, second];
}
