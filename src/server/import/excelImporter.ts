import crypto from 'node:crypto';
import ExcelJS from 'exceljs';
import type { SupplyMode, TaxBasis } from '../../shared/contracts.js';
import type {
  ColumnMapping,
  EstimateLine,
  EstimateRowType,
  EstimateVersion,
  EstimateVersionDiff,
  ImportProfile,
  RawSheetRowPreview,
  SheetPreview,
} from '../../shared/mvpContracts.js';
import {
  ExactDecimal,
  formatMoneyString,
  formatTrimmedDecimal,
  parseStrictDecimal,
  roundMoney,
} from '../calculation/decimalUtils.js';
import { resolveEstimateLineContractMoney } from '../calculation/estimateFinance.js';
import { computeEstimateReconciliation } from '../calculation/scenarioSolver.js';

const MAX_PREVIEW_ROWS = 250;

export function normalizeUnit(raw: string): string {
  const s = raw.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, '');
  if (s === 'м2' || s === 'м²' || s === 'квм') return 'м²';
  if (s === 'м3' || s === 'м³' || s === 'кубм') return 'м³';
  if (s === 'мп' || s === 'пм' || s === 'м') return 'м';
  if (s === '100м' || s === '100мп') return '100 м';
  if (s === 'шт' || s === 'ед') return 'шт';
  if (s === 'компл' || s === 'к-т' || s === 'кмп') return 'компл';
  if (s === 'узел' || s === 'узл') return 'узел';
  if (s === 'точка' || s === 'тчк') return 'точка';
  if (s === 'кг') return 'кг';
  if (s === 'т' || s === 'тн') return 'т';
  return raw.trim();
}

export function parseRussianNumber(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = raw
    .replace(/\u00A0/g, ' ')
    .replace(/₽|руб\.?|р\.?/gi, '')
    .replace(/\s+/g, '')
    .replace(',', '.')
    .trim();
  if (!cleaned) return null;
  const parsed = parseStrictDecimal(cleaned);
  return parsed ? formatTrimmedDecimal(parsed, 4) : null;
}

function extractCellInfo(cell: ExcelJS.Cell): {
  display: string | null;
  formula: string | null;
  missingCached: boolean;
} {
  const val = cell.value;
  if (val === null || val === undefined) {
    return { display: null, formula: null, missingCached: false };
  }
  if (typeof val === 'number') {
    return { display: String(val), formula: null, missingCached: false };
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return { display: trimmed === '' ? null : trimmed, formula: null, missingCached: false };
  }
  if (typeof val === 'boolean') {
    return { display: val ? 'Да' : 'Нет', formula: null, missingCached: false };
  }
  if (val instanceof Date) {
    return { display: val.toISOString().slice(0, 10), formula: null, missingCached: false };
  }
  if (typeof val === 'object') {
    // RichText
    if ('richText' in val && Array.isArray(val.richText)) {
      const txt = val.richText.map((r) => r.text).join('').trim();
      return { display: txt || null, formula: null, missingCached: false };
    }
    // Hyperlink — treat as plain text, never execute URL
    if ('text' in val && typeof val.text === 'string') {
      return { display: val.text.trim() || null, formula: null, missingCached: false };
    }
    // Formula object: NEVER execute formulas, only read cached result (IMPORT_AI.md)
    if ('formula' in val || 'sharedFormula' in val) {
      const formulaStr =
        'formula' in val && typeof val.formula === 'string'
          ? `=${val.formula}`
          : '=sharedFormula';
      const res = 'result' in val ? val.result : undefined;
      if (res === undefined || res === null) {
        return { display: null, formula: formulaStr, missingCached: true };
      }
      if (typeof res === 'object' && 'error' in res) {
        return { display: null, formula: formulaStr, missingCached: true };
      }
      return { display: String(res), formula: formulaStr, missingCached: false };
    }
  }
  return { display: String(val).trim() || null, formula: null, missingCached: false };
}

function detectColumnMappingFromHeaders(
  headerRow: Array<string | null>,
  subHeaderRow?: Array<string | null>,
): {
  columns: ColumnMapping;
  hasWasBecame: boolean;
  was: Partial<ColumnMapping>;
  became: Partial<ColumnMapping>;
} {
  const combinedHeaders = headerRow.map((h, i) => {
    const top = (h ?? '').toLowerCase().trim();
    const sub = (subHeaderRow?.[i] ?? '').toLowerCase().trim();
    return `${top} ${sub}`.trim();
  });

  const columns: ColumnMapping = {
    code: null,
    description: null,
    unit: null,
    quantity: null,
    workUnitPrice: null,
    materialUnitPrice: null,
    workTotal: null,
    materialTotal: null,
    combinedTotal: null,
    section: null,
    front: null,
    supplyMode: null,
  };

  const was: Partial<ColumnMapping> = {};
  const became: Partial<ColumnMapping> = {};
  let hasWasBecame = false;

  combinedHeaders.forEach((h, idx) => {
    const col1 = idx + 1;
    if (!h) return;

    const isWas = h.includes('было');
    const isBecame = h.includes('стало');
    if (isWas || isBecame) hasWasBecame = true;

    if (columns.code === null && (/^(№|код|шифр|поз|п\/п)/i.test(h) || h.includes('шифр'))) {
      columns.code = col1;
    } else if (
      columns.description === null &&
      (h.includes('наименование') || h.includes('вид работ') || h.includes('описание'))
    ) {
      columns.description = col1;
    } else if (columns.unit === null && (h.includes('ед') || h.includes('изм'))) {
      columns.unit = col1;
    } else if (
      columns.quantity === null &&
      !isWas &&
      !isBecame &&
      (h.includes('кол') || h.includes('объем') || h.includes('объём'))
    ) {
      columns.quantity = col1;
    } else if (h.includes('раздел')) {
      if (columns.section === null) columns.section = col1;
    } else if (h.includes('фронт') || h.includes('секц') || h.includes('этаж') || h.includes('зона')) {
      if (columns.front === null) columns.front = col1;
    } else if (h.includes('снабж') || h.includes('давальч') || h.includes('поставк')) {
      if (columns.supplyMode === null) columns.supplyMode = col1;
    } else if (isWas) {
      if (h.includes('работ') && (h.includes('сумм') || h.includes('стоим') || h.includes('итог'))) {
        was.workTotal = col1;
      } else if (h.includes('работ') && h.includes('цен')) {
        was.workUnitPrice = col1;
      } else if (h.includes('мат') && (h.includes('сумм') || h.includes('стоим'))) {
        was.materialTotal = col1;
      } else if (h.includes('кол') || h.includes('объ')) {
        was.quantity = col1;
      } else {
        was.combinedTotal = col1;
      }
    } else if (isBecame) {
      if (h.includes('работ') && (h.includes('сумм') || h.includes('стоим') || h.includes('итог'))) {
        became.workTotal = col1;
      } else if (h.includes('работ') && h.includes('цен')) {
        became.workUnitPrice = col1;
      } else if (h.includes('мат') && (h.includes('сумм') || h.includes('стоим'))) {
        became.materialTotal = col1;
      } else if (h.includes('кол') || h.includes('объ')) {
        became.quantity = col1;
      } else {
        became.combinedTotal = col1;
      }
    } else if (h.includes('работ') && (h.includes('цена') || h.includes('расцен'))) {
      if (columns.workUnitPrice === null) columns.workUnitPrice = col1;
    } else if (h.includes('мат') && (h.includes('цена') || h.includes('расцен'))) {
      if (columns.materialUnitPrice === null) columns.materialUnitPrice = col1;
    } else if (h.includes('работ') && (h.includes('стоим') || h.includes('сумм') || h.includes('всего'))) {
      if (columns.workTotal === null) columns.workTotal = col1;
    } else if (h.includes('мат') && (h.includes('стоим') || h.includes('сумм') || h.includes('всего'))) {
      if (columns.materialTotal === null) columns.materialTotal = col1;
    } else if (
      columns.combinedTotal === null &&
      (h.includes('итого') || h.includes('всего') || h.includes('общ') || h.includes('сумма'))
    ) {
      columns.combinedTotal = col1;
    } else if (columns.workUnitPrice === null && (h.includes('цена') || h.includes('расцен'))) {
      columns.workUnitPrice = col1;
    }
  });

  // If primary columns are empty but "became" exists, populate default from became
  if (hasWasBecame) {
    if (columns.workUnitPrice === null && became.workUnitPrice) columns.workUnitPrice = became.workUnitPrice;
    if (columns.workTotal === null && became.workTotal) columns.workTotal = became.workTotal;
    if (columns.materialTotal === null && became.materialTotal) columns.materialTotal = became.materialTotal;
    if (columns.combinedTotal === null && became.combinedTotal) columns.combinedTotal = became.combinedTotal;
    if (columns.quantity === null && became.quantity) columns.quantity = became.quantity;
  }

  return { columns, hasWasBecame, was, became };
}

/**
 * Inspect an uploaded .xlsx / .xlsm buffer in read-only mode (macros never executed).
 */
export async function inspectWorkbookBuffer(
  buffer: Buffer,
): Promise<{ sha256: string; sheets: SheetPreview[]; warnings: string[] }> {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const workbook = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await workbook.xlsx.load(buffer as any);

  const sheets: SheetPreview[] = [];
  const warnings: string[] = [];

  workbook.eachSheet((worksheet) => {
    const totalRows = worksheet.rowCount;
    const totalColumns = Math.min(Math.max(worksheet.columnCount, 1), 40);
    let hiddenRowCount = 0;
    let formulaCellCount = 0;
    let missingCachedValueCount = 0;
    const mergedCellCount = worksheet.hasMerges
      ? Object.keys((worksheet as unknown as { _merges?: Record<string, unknown> })._merges ?? {}).length
      : 0;

    const previewRows: RawSheetRowPreview[] = [];

    for (let r = 1; r <= Math.min(totalRows, MAX_PREVIEW_ROWS); r += 1) {
      const row = worksheet.getRow(r);
      const isHidden = Boolean(row.hidden);
      if (isHidden) hiddenRowCount += 1;

      const values: Array<string | null> = [];
      const formulas: Array<string | null> = [];
      const missingCachedCells: number[] = [];

      for (let c = 1; c <= totalColumns; c += 1) {
        const info = extractCellInfo(row.getCell(c));
        values.push(info.display);
        formulas.push(info.formula);
        if (info.formula) formulaCellCount += 1;
        if (info.missingCached) {
          missingCachedValueCount += 1;
          missingCachedCells.push(c);
        }
      }

      previewRows.push({
        rowNumber: r,
        isHidden,
        values,
        formulas,
        missingCachedCells,
      });
    }

    // Heuristic header row detection (look for row containing "наименование" or >= 3 non-empty text cells)
    let headerRowIdx = 1;
    for (const pr of previewRows.slice(0, 15)) {
      const joined = pr.values.filter(Boolean).join(' ').toLowerCase();
      if (
        joined.includes('наименование') ||
        (joined.includes('ед') && (joined.includes('кол') || joined.includes('объ')))
      ) {
        headerRowIdx = pr.rowNumber;
        break;
      }
    }

    const headerRowObj = previewRows.find((r) => r.rowNumber === headerRowIdx);
    const nextRowObj = previewRows.find((r) => r.rowNumber === headerRowIdx + 1);
    // Check if next row is a subheader (multi-level header like "Было / Стало" or "Работа / Материал")
    const nextJoined = (nextRowObj?.values ?? []).filter(Boolean).join(' ').toLowerCase();
    const hasSubHeader =
      nextJoined.includes('было') ||
      nextJoined.includes('стало') ||
      (nextJoined.includes('цена') && nextJoined.includes('стоим')) ||
      (nextJoined.includes('работ') && nextJoined.includes('мат'));

    const dataStartRowIndex = headerRowIdx + (hasSubHeader ? 2 : 1);
    const detected = detectColumnMappingFromHeaders(
      headerRowObj?.values ?? [],
      hasSubHeader ? nextRowObj?.values : undefined,
    );

    const headersPreview = (headerRowObj?.values ?? []).map((v, i) => {
      const sub = hasSubHeader ? nextRowObj?.values[i] : null;
      return [v, sub].filter(Boolean).join(' / ') || `Колонка ${i + 1}`;
    });

    if (missingCachedValueCount > 0) {
      warnings.push(
        `Лист «${worksheet.name}»: ${missingCachedValueCount} ячеек с формулами без сохранённого результата (cached value).`,
      );
    }

    sheets.push({
      name: worksheet.name,
      totalRows,
      totalColumns,
      hiddenRowCount,
      mergedCellCount,
      formulaCellCount,
      missingCachedValueCount,
      headersPreview,
      rows: previewRows,
      suggestedProfile: {
        sheetName: worksheet.name,
        headerRowIndex: headerRowIdx,
        dataStartRowIndex,
        dataEndRowIndex: null,
        includeHiddenRows: false,
        priceVariant: detected.hasWasBecame ? 'became' : 'primary',
        columns: detected.columns,
      },
      hasWasBecameColumns: detected.hasWasBecame,
      wasBecameMapping: detected.hasWasBecame
        ? { was: detected.was, became: detected.became }
        : undefined,
    });
  });

  return { sha256, sheets, warnings };
}

function classifyRowType(
  code: string,
  description: string,
  unit: string,
  quantity: string | null,
  workTotal: string | null,
  materialTotal: string | null,
  combinedTotal: string | null,
): EstimateRowType {
  const descLow = description.toLowerCase().trim();
  const codeLow = code.toLowerCase().trim();

  if (!description && !workTotal && !materialTotal && !combinedTotal) {
    return 'ignored';
  }
  if (
    descLow.startsWith('итого') ||
    descLow.startsWith('всего по') ||
    descLow === 'всего' ||
    descLow.includes('итого по разделу') ||
    descLow.includes('в т.ч. ндс') ||
    descLow.includes('итого с ндс') ||
    descLow.includes('итого без ндс')
  ) {
    return 'subtotal';
  }
  if (
    descLow.startsWith('раздел') ||
    codeLow.startsWith('раздел') ||
    (!unit && quantity === null && workTotal === null && materialTotal === null && combinedTotal === null)
  ) {
    return 'section';
  }
  if (descLow.startsWith('примечан') || descLow.startsWith('комментар')) {
    return 'note';
  }
  if (
    (materialTotal !== null && parseStrictDecimal(materialTotal)?.gt(0)) &&
    (workTotal === null || parseStrictDecimal(workTotal)?.eq(0)) &&
    (combinedTotal === null || parseStrictDecimal(combinedTotal)?.eq(0))
  ) {
    return 'material';
  }
  if (
    descLow.includes('материал') &&
    !descLow.includes('монтаж') &&
    !descLow.includes('прокладка') &&
    !descLow.includes('установка') &&
    (workTotal === null || parseStrictDecimal(workTotal)?.eq(0))
  ) {
    return 'material';
  }
  if (
    combinedTotal !== null &&
    parseStrictDecimal(combinedTotal)?.gt(0) &&
    workTotal === null &&
    materialTotal === null
  ) {
    return 'combined';
  }
  return 'work';
}

function parseSupplyModeCell(raw: string | null, fallback: SupplyMode): SupplyMode {
  if (!raw) return fallback;
  const low = raw.toLowerCase();
  if (low.includes('смеш') || low.includes('частичн')) return 'mixed';
  if (low.includes('давальч') || low.includes('заказчик')) return 'customer_supplied';
  if (low.includes('только работ') || low.includes('без мат')) return 'works_only';
  if (low.includes('подрядч')) return 'contractor_supplied';
  return fallback;
}

function buildLogicalLineKey(section: string, code: string, description: string): string {
  const normDesc = description
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim()
    .slice(0, 64);
  const normSec = section.toLowerCase().trim().slice(0, 24);
  const normCode = code.toLowerCase().trim().slice(0, 24);
  return `${normSec}|${normCode}|${normDesc}`;
}

/**
 * Parse a workbook buffer with a confirmed ImportProfile into normalized EstimateLines & reconciliation.
 */
export async function parseEstimateFromWorkbook(
  buffer: Buffer,
  profile: Omit<ImportProfile, 'id' | 'createdAt'>,
  options: {
    taxBasis: TaxBasis;
    defaultSupplyMode: SupplyMode;
  },
): Promise<{ lines: EstimateLine[]; reconciliation: ReturnType<typeof computeEstimateReconciliation> }> {
  const workbook = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await workbook.xlsx.load(buffer as any);

  const worksheet =
    workbook.getWorksheet(profile.sheetName) ?? workbook.worksheets[0];
  if (!worksheet) {
    throw new Error('В загруженном файле не найдено ни одного листа.');
  }

  const startRow = Math.max(1, profile.dataStartRowIndex);
  const endRow = profile.dataEndRowIndex
    ? Math.min(profile.dataEndRowIndex, worksheet.rowCount)
    : worksheet.rowCount;

  const lines: EstimateLine[] = [];
  let currentSection = 'Общий раздел';
  const keyCounts = new Map<string, number>();

  const readCol = (row: ExcelJS.Row, colIdx: number | null) => {
    if (!colIdx || colIdx < 1) {
      return { display: null, formula: null, missingCached: false };
    }
    return extractCellInfo(row.getCell(colIdx));
  };

  for (let r = startRow; r <= endRow; r += 1) {
    const row = worksheet.getRow(r);
    if (row.hidden && !profile.includeHiddenRows) {
      continue;
    }

    const codeCell = readCol(row, profile.columns.code);
    const descCell = readCol(row, profile.columns.description);
    const unitCell = readCol(row, profile.columns.unit);
    const qtyCell = readCol(row, profile.columns.quantity);
    const workPriceCell = readCol(row, profile.columns.workUnitPrice);
    const matPriceCell = readCol(row, profile.columns.materialUnitPrice);
    const workTotalCell = readCol(row, profile.columns.workTotal);
    const matTotalCell = readCol(row, profile.columns.materialTotal);
    const combTotalCell = readCol(row, profile.columns.combinedTotal);
    const secCell = readCol(row, profile.columns.section);
    const frontCell = readCol(row, profile.columns.front);
    const supplyCell = readCol(row, profile.columns.supplyMode);

    const code = codeCell.display ?? '';
    const description = descCell.display ?? '';
    const originalUnit = unitCell.display ?? '';
    const normalizedUnit = normalizeUnit(originalUnit);
    const quantity = parseRussianNumber(qtyCell.display);
    const workUnitPrice = parseRussianNumber(workPriceCell.display);
    const materialUnitPrice = parseRussianNumber(matPriceCell.display);
    let workTotal = parseRussianNumber(workTotalCell.display);
    let materialTotal = parseRussianNumber(matTotalCell.display);
    const combinedTotal = parseRussianNumber(combTotalCell.display);

    const hasFormula = Boolean(
      qtyCell.formula ||
        workPriceCell.formula ||
        matPriceCell.formula ||
        workTotalCell.formula ||
        matTotalCell.formula ||
        combTotalCell.formula,
    );
    const missingCachedValue = Boolean(
      qtyCell.missingCached ||
        workPriceCell.missingCached ||
        matPriceCell.missingCached ||
        workTotalCell.missingCached ||
        matTotalCell.missingCached ||
        combTotalCell.missingCached,
    );

    if (secCell.display) {
      currentSection = secCell.display;
    }

    const rowType = classifyRowType(
      code,
      description,
      originalUnit,
      quantity,
      workTotal,
      materialTotal,
      combinedTotal,
    );

    if (rowType === 'ignored') {
      continue;
    }

    if (rowType === 'section') {
      currentSection = description.replace(/^раздел\s*\d*\.?\s*/i, '').trim() || description;
    }

    // Determine supply mode (also detect давальческие keywords in description)
    let supplyMode = parseSupplyModeCell(supplyCell.display, options.defaultSupplyMode);
    if (description.toLowerCase().includes('давальч') || description.toLowerCase().includes('поставка заказчика')) {
      supplyMode = 'customer_supplied';
    }

    // Verify qty * unitPrice vs reported totals (never silently overwrite cached formula missing value with 0!)
    let mismatchWarning: string | null = null;
    const qtyDec = parseStrictDecimal(quantity);
    const wpDec = parseStrictDecimal(workUnitPrice);
    const mpDec = parseStrictDecimal(materialUnitPrice);
    const wtDec = parseStrictDecimal(workTotal);
    const mtDec = parseStrictDecimal(materialTotal);

    if (rowType === 'work' || rowType === 'material' || rowType === 'combined') {
      if (qtyDec && wpDec) {
        const calcW = roundMoney(qtyDec.mul(wpDec));
        if (wtDec === null && !workTotalCell.missingCached) {
          workTotal = formatMoneyString(calcW);
        } else if (wtDec !== null && calcW.minus(wtDec).abs().gt(new ExactDecimal('1'))) {
          mismatchWarning = `Работы: объём × цена (${formatMoneyString(calcW)} ₽) ≠ сумма в смете (${formatMoneyString(wtDec)} ₽)`;
        }
      }
      if (qtyDec && mpDec) {
        const calcM = roundMoney(qtyDec.mul(mpDec));
        if (mtDec === null && !matTotalCell.missingCached) {
          materialTotal = formatMoneyString(calcM);
        } else if (mtDec !== null && calcM.minus(mtDec).abs().gt(new ExactDecimal('1'))) {
          const msg = `Материалы: объём × цена (${formatMoneyString(calcM)} ₽) ≠ сумма в смете (${formatMoneyString(mtDec)} ₽)`;
          mismatchWarning = mismatchWarning ? `${mismatchWarning}; ${msg}` : msg;
        }
      }
      const ctDec = parseStrictDecimal(combinedTotal);
      const effWtDec = parseStrictDecimal(workTotal);
      const effMtDec = parseStrictDecimal(materialTotal);
      if (ctDec !== null && (effWtDec !== null || effMtDec !== null)) {
        const sumWM = roundMoney((effWtDec ?? new ExactDecimal(0)).plus(effMtDec ?? new ExactDecimal(0)));
        if (ctDec.minus(sumWM).abs().gt(new ExactDecimal('1'))) {
          const msg = `Итого «Всего» (${formatMoneyString(ctDec)} ₽) ≠ Работы + Материалы (${formatMoneyString(sumWM)} ₽)`;
          mismatchWarning = mismatchWarning ? `${mismatchWarning}; ${msg}` : msg;
        }
      }
    }

    const baseKey = buildLogicalLineKey(currentSection, code, description);
    const seen = keyCounts.get(baseKey) ?? 0;
    keyCounts.set(baseKey, seen + 1);
    const logicalLineKey = seen === 0 ? baseKey : `${baseKey}#${seen + 1}`;

    lines.push({
      id: `line_${crypto.randomUUID().slice(0, 8)}`,
      logicalLineKey,
      sourceSheet: worksheet.name,
      sourceRow: r,
      code,
      description,
      originalUnit,
      normalizedUnit,
      section: currentSection,
      front: frontCell.display ?? '',
      rowType,
      quantity,
      workUnitPrice: workUnitPrice !== null ? formatMoneyString(parseStrictDecimal(workUnitPrice)!) : null,
      materialUnitPrice:
        materialUnitPrice !== null ? formatMoneyString(parseStrictDecimal(materialUnitPrice)!) : null,
      workTotal: workTotal !== null ? formatMoneyString(parseStrictDecimal(workTotal)!) : null,
      materialTotal:
        materialTotal !== null ? formatMoneyString(parseStrictDecimal(materialTotal)!) : null,
      combinedTotal:
        combinedTotal !== null ? formatMoneyString(parseStrictDecimal(combinedTotal)!) : null,
      supplyMode,
      taxBasis: options.taxBasis,
      hasFormula,
      missingCachedValue,
      mismatchWarning,
      confidence: missingCachedValue || mismatchWarning ? 'low' : 'high',
      workTypeCode: null,
      groupLabel: null,
      notes: '',
    });
  }

  const reconciliation = computeEstimateReconciliation(lines);
  return { lines, reconciliation };
}

/**
 * Compute diff between parent EstimateVersion and a newly imported set of lines (I06).
 * Matches by stable logicalLineKey first, flags fuzzy/ambiguous matches for manual review.
 */
export function computeEstimateDiff(
  parent: EstimateVersion,
  newLines: EstimateLine[],
): EstimateVersionDiff {
  const moneyTypes = new Set<EstimateRowType>(['work', 'material', 'combined', 'adjustment']);
  const oldMoney = parent.lines.filter((l) => moneyTypes.has(l.rowType));
  const newMoney = newLines.filter((l) => moneyTypes.has(l.rowType));

  const oldByKey = new Map(oldMoney.map((l) => [l.logicalLineKey, l]));
  const newByKey = new Map(newMoney.map((l) => [l.logicalLineKey, l]));

  const addedKeys: string[] = [];
  const removedKeys: string[] = [];
  const changedLines: EstimateVersionDiff['changedLines'] = [];
  const ambiguousMatches: EstimateVersionDiff['ambiguousMatches'] = [];

  const getSum = (l: EstimateLine): string => {
    const resolved = resolveEstimateLineContractMoney(l);
    return formatMoneyString(resolved.totalRevenue);
  };

  for (const oldLine of oldMoney) {
    if (!newByKey.has(oldLine.logicalLineKey)) {
      removedKeys.push(oldLine.logicalLineKey);
    }
  }

  for (const newLine of newMoney) {
    const matched = oldByKey.get(newLine.logicalLineKey);
    if (matched) {
      const oldSum = getSum(matched);
      const newSum = getSum(newLine);
      if (matched.quantity !== newLine.quantity || oldSum !== newSum) {
        changedLines.push({
          logicalLineKey: newLine.logicalLineKey,
          description: newLine.description,
          oldQuantity: matched.quantity,
          newQuantity: newLine.quantity,
          oldTotal: oldSum,
          newTotal: newSum,
        });
      }
    } else {
      addedKeys.push(newLine.logicalLineKey);
      // Check fuzzy candidates among removed lines in the same section/unit
      const words = newLine.description
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      const candidates = oldMoney
        .filter(
          (o) =>
            !newByKey.has(o.logicalLineKey) &&
            o.section === newLine.section &&
            words.some((w) => o.description.toLowerCase().includes(w)),
        )
        .map((o) => o.logicalLineKey);
      if (candidates.length > 0) {
        ambiguousMatches.push({
          newLineId: newLine.id,
          description: newLine.description,
          candidateKeys: candidates,
        });
      }
    }
  }

  return {
    parentVersionId: parent.id,
    addedKeys,
    removedKeys,
    changedLines,
    ambiguousMatches,
  };
}

/**
 * Generates a realistic synthetic Russian contractor .xlsx estimate for demo & I01/I02/I03 testing.
 */
export async function generateSyntheticEstimateWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BuildPlan AI';
  wb.created = new Date('2027-01-15T10:00:00Z');

  const ws = wb.addWorksheet('Смета КП');
  ws.addRow(['Локальная смета №1 (синтетический пример для проверки импорта P1)']);
  ws.addRow(['Объект: ЖК «Северный», корпус 2 — Инженерные и отделочные работы (без НДС)']);
  ws.addRow([]);

  // Multi-level header (rows 4-5) including Было / Стало
  ws.addRow([
    'Код',
    'Раздел',
    'Наименование работ и материалов',
    'Фронт',
    'Ед. изм.',
    'Объём',
    'Цена работы',
    'Цена материала',
    'Стоимость работ (Было)',
    'Стоимость работ (Стало)',
    'Стоимость материалов',
    'Снабжение',
  ]);
  ws.addRow([
    'п/п',
    '',
    '',
    'секция',
    '',
    'кол-во',
    'руб.',
    'руб.',
    'было, руб.',
    'стало, руб.',
    'руб.',
    'режим',
  ]);
  ws.getRow(4).font = { bold: true };
  ws.getRow(5).font = { italic: true };

  // Section 1: ЭОМ
  ws.addRow(['', 'ЭОМ', 'Раздел 1. Электромонтажные работы (ЭОМ)', '', '', '', '', '', '', '', '', '']);
  ws.addRow([
    'ЭОМ-01',
    'ЭОМ',
    'Прокладка кабельных линий ВВГнг(А)-LS 3х1,5 по лоткам',
    'Секция 1',
    'м',
    6500,
    180,
    0,
    1100000,
    1170000,
    0,
    'Давальческий',
  ]);
  ws.addRow([
    'ЭОМ-02',
    'ЭОМ',
    'Прокладка кабельных линий ВВГнг(А)-LS 3х2,5 по лоткам',
    'Секция 1',
    'м',
    5500,
    210,
    0,
    1100000,
    1155000,
    0,
    'Давальческий',
  ]);
  ws.addRow([
    'ЭОМ-03',
    'ЭОМ',
    'Прокладка силового кабеля большого сечения 5х50 в стояках',
    'Электрощитовая',
    'м',
    800,
    650,
    0,
    500000,
    520000,
    0,
    'Давальческий',
  ]);
  ws.addRow([
    'ЭОМ-М1',
    'ЭОМ',
    'Кабель силовой (поставка заказчика — давальческий материал)',
    'Секция 1',
    'компл',
    1,
    0,
    1000000,
    0,
    0,
    1000000,
    'Давальческий',
  ]);
  ws.addRow([
    '',
    'ЭОМ',
    'Итого по разделу ЭОМ (работы)',
    '',
    '',
    '',
    '',
    '',
    2700000,
    2845000,
    1000000,
    '',
  ]);

  // Section 2: ОВ/ВК
  ws.addRow(['', 'ОВ/ВК', 'Раздел 2. Отопление и тепловые узлы (ОВ/ВК)', '', '', '', '', '', '', '', '', '']);
  ws.addRow([
    'ОВ-01',
    'ОВ/ВК',
    'Монтаж и обвязка узлов учёта тепла на этажах',
    'Секция 1',
    'узел',
    60,
    11500,
    0,
    660000,
    690000,
    0,
    'Только работы',
  ]);
  ws.addRow([
    'ОВ-02',
    'ОВ/ВК',
    'Гидравлические испытания и сдача тепловых узлов',
    'Секция 1',
    'узел',
    60,
    3500,
    0,
    200000,
    210000,
    0,
    'Только работы',
  ]);

  // Section 3: Отделка
  ws.addRow(['', 'Отделка', 'Раздел 3. Отделочные работы', '', '', '', '', '', '', '', '', '']);
  ws.addRow([
    'ОТД-01',
    'Отделка',
    'Механизированная штукатурка стен гипсовой смесью',
    'Секция 2',
    'м2',
    1000,
    850,
    220,
    800000,
    850000,
    220000,
    'Подрядчик',
  ]);
  ws.addRow([
    'ОТД-02',
    'Отделка',
    'Шпатлёвка и окраска стен МОП в 2 слоя',
    'Секция 2',
    'м2',
    1000,
    620,
    190,
    600000,
    620000,
    190000,
    'Подрядчик',
  ]);

  // Hidden audit row (should be excluded by default unless includeHiddenRows = true)
  const hiddenRow = ws.addRow([
    'СЛУЖ-01',
    'Отделка',
    'Скрытая служебная строка-черновик (не включать по умолчанию)',
    'Секция 2',
    'м2',
    100,
    500,
    0,
    50000,
    50000,
    0,
    'Подрядчик',
  ]);
  hiddenRow.hidden = true;

  ws.addRow([
    '',
    '',
    'Итого по смете (без давальческих материалов)',
    '',
    '',
    '',
    '',
    '',
    4960000,
    5215000,
    410000,
    '',
  ]);

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
