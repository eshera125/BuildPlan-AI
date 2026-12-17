import fs from 'node:fs';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type {
  EstimateVersion,
  ExportRequest,
  GroupScheduleRollup,
  MvpCalculationSnapshot,
  ProjectRecord,
  ScheduledOperationResult,
} from '../../shared/mvpContracts.js';
import { formatTaxBasisLabel } from '../calculation/estimateFinance.js';

const RU_MONTHS_SHORT = [
  'Янв',
  'Фев',
  'Мар',
  'Апр',
  'Май',
  'Июн',
  'Июл',
  'Авг',
  'Сен',
  'Окт',
  'Ноя',
  'Дек',
];

function formatMonthLabel(ym: string): string {
  const [y, mStr] = ym.split('-');
  const m = Number(mStr);
  return `${RU_MONTHS_SHORT[m - 1] ?? mStr} ${y}`;
}

function formatRuDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}.${parts[1]}.${parts[0]}`;
}

function toExcelDate(iso: string | null): Date | string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d));
}

function parseNum(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function formatRubPlain(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return 'Не определено';
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  return `${n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₽`;
}

function resolveCyrillicFontPaths(): { regular: string | null; bold: string | null } {
  const regularCandidates = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    'C:\\Windows\\Fonts\\arial.ttf',
    'C:\\Windows\\Fonts\\calibri.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
  ];
  const boldCandidates = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    'C:\\Windows\\Fonts\\arialbd.ttf',
    'C:\\Windows\\Fonts\\calibrib.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  ];
  const regular = regularCandidates.find((p) => fs.existsSync(p)) ?? null;
  const bold = boldCandidates.find((p) => fs.existsSync(p)) ?? regular;
  return { regular, bold };
}

function buildPeriodsForScale(
  snapshot: MvpCalculationSnapshot,
  scale: ExportRequest['scale'],
): Array<{ key: string; label: string; matchOp: (op: ScheduledOperationResult) => boolean; matchRollup: (r: GroupScheduleRollup) => { active: boolean; partial: boolean } }> {
  if (scale === 'months') {
    return snapshot.schedule.monthsAxis.map((ym) => ({
      key: ym,
      label: formatMonthLabel(ym),
      matchOp: (op) => op.activeMonths.includes(ym),
      matchRollup: (r) => {
        const occ = r.occupiedMonthIntervals.find((o) => o.month === ym);
        return { active: Boolean(occ), partial: Boolean(occ?.isPartial) };
      },
    }));
  }

  if (scale === 'weeks') {
    const weeks: Array<{ key: string; label: string; dates: Set<string> }> = [];
    const days = snapshot.schedule.dailyLoad;
    for (let i = 0; i < days.length; i += 7) {
      const slice = days.slice(i, i + 7);
      if (slice.length === 0) continue;
      const start = slice[0].date;
      weeks.push({
        key: `w_${i}`,
        label: `Нед ${Math.floor(i / 7) + 1}\n${start.slice(8, 10)}.${start.slice(5, 7)}`,
        dates: new Set(slice.map((d) => d.date)),
      });
    }
    return weeks.map((w) => ({
      key: w.key,
      label: w.label,
      matchOp: (op) => op.workDates.some((d) => w.dates.has(d)),
      matchRollup: (r) => {
        const ops = snapshot.schedule.scheduledOperations.filter((o) =>
          r.operationIds.includes(o.operationId),
        );
        const count = ops.reduce(
          (acc, o) => acc + o.workDates.filter((d) => w.dates.has(d)).length,
          0,
        );
        return { active: count > 0, partial: count > 0 && count < 3 };
      },
    }));
  }

  // days scale (capped to 90 days in Gantt columns to prevent 1500+ Excel columns; full daily load is on Sheet 2)
  const daySlice = snapshot.schedule.dailyLoad.slice(0, 90);
  return daySlice.map((d) => ({
    key: d.date,
    label: `${d.date.slice(8, 10)}.${d.date.slice(5, 7)}`,
    matchOp: (op) => op.workDates.includes(d.date),
    matchRollup: (r) => {
      const ops = snapshot.schedule.scheduledOperations.filter((o) =>
        r.operationIds.includes(o.operationId),
      );
      const active = ops.some((o) => o.workDates.includes(d.date));
      return { active, partial: false };
    },
  }));
}

/**
 * Generates native editable XLSX workbook from a single CalculationSnapshot (EXPORT.md).
 * Strictly enforces zero leakage of internal costs/rates/profit in contractual mode!
 */
export async function generateXlsxExport(params: {
  project: ProjectRecord;
  snapshot: MvpCalculationSnapshot;
  request: ExportRequest;
  isBaseline: boolean;
  estimateVersion?: EstimateVersion | null;
}): Promise<Buffer> {
  const { project, snapshot, request, isBaseline, estimateVersion } = params;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'BuildPlan AI';
  wb.created = new Date(snapshot.calculatedAt);

  const paperSize = (request.pageSize === 'A3' ? 8 : 9) as ExcelJS.PaperSize; // 8=A3, 9=A4 in OOXML
  const orientation = request.orientation;
  const taxLabel = formatTaxBasisLabel(snapshot.economics.taxBasis, snapshot.economics.vatRatePct);

  if (request.mode === 'contract') {
    const ws = wb.addWorksheet('Договорной ГПР', {
      pageSetup: {
        paperSize,
        orientation,
        fitToPage: true,
        fitToWidth: 1,
        fitToHeight: 0,
      },
    });

    const isDraftWarning = !isBaseline || !snapshot.isComplete;
    const statusBanner = isDraftWarning
      ? 'ПРОЕКТ (ПРЕДВАРИТЕЛЬНЫЙ ГРАФИК — НЕ УТВЕРЖДЁННЫЙ БАЗОВЫЙ ПЛАН)'
      : 'УТВЕРЖДЁННЫЙ БАЗОВЫЙ ГРАФИК ПРОИЗВОДСТВА РАБОТ';

    ws.addRow([request.appendixTitle || 'Приложение к договору — График производства работ (ГПР)']);
    ws.getRow(1).font = { bold: true, size: 14 };
    ws.addRow([
      `Объект: ${project.name}`,
      '',
      request.contractNumber ? `Договор: ${request.contractNumber}` : '',
      `Редакция: ${snapshot.id.slice(0, 12)} от ${formatRuDate(request.editionDate || snapshot.calculatedAt.slice(0, 10))} (${taxLabel})`,
    ]);
    ws.addRow([
      `Заказчик: ${request.clientName || project.clientName || '—'}`,
      '',
      `Подрядчик: ${request.contractorName || project.contractorName || '—'}`,
      statusBanner,
    ]);
    ws.getRow(3).getCell(4).font = {
      bold: true,
      color: { argb: isDraftWarning ? 'FFB45309' : 'FF15803D' },
    };
    ws.addRow([]);

    const periods = buildPeriodsForScale(snapshot, request.scale);

    // Header row (row 5)
    const headers: string[] = ['№', 'Раздел / Этап работ'];
    if (request.includeVolumes) {
      headers.push('Ед. изм.', 'Объём');
    }
    if (request.includeContractSums) {
      headers.push(`Договорная стоимость (${taxLabel}), ₽`);
    }
    headers.push('Начало', 'Окончание', ...periods.map((p) => p.label));

    const headerRow = ws.addRow(headers);
    headerRow.height = 28;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
    });

    const rollups =
      request.aggregationLevel === 'section'
        ? snapshot.schedule.sectionRollups
        : request.aggregationLevel === 'group'
          ? snapshot.schedule.groupRollups
          : null;

    if (rollups) {
      rollups.forEach((r, idx) => {
        const rowValues: Array<string | number | Date | null> = [
          idx + 1,
          request.aggregationLevel === 'group' ? `${r.section} — ${r.label}` : r.label,
        ];
        if (request.includeVolumes) {
          rowValues.push(r.unit ?? '—', r.totalVolume ? parseNum(r.totalVolume) : '—');
        }
        if (request.includeContractSums) {
          rowValues.push(parseNum(r.contractRevenue));
        }
        rowValues.push(toExcelDate(r.startDate), toExcelDate(r.finishDate));

        const fixedColsCount = rowValues.length;
        for (const p of periods) {
          const m = p.matchRollup(r);
          rowValues.push(m.active ? (m.partial ? '◐' : '■') : '');
        }

        const row = ws.addRow(rowValues);
        row.height = 22;
        row.eachCell((cell, colNumber) => {
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          };
          cell.alignment = {
            vertical: 'middle',
            horizontal: colNumber === 2 ? 'left' : 'center',
          };
          if (colNumber > fixedColsCount) {
            const p = periods[colNumber - fixedColsCount - 1];
            const m = p.matchRollup(r);
            if (m.active) {
              cell.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: m.partial ? 'FF93C5FD' : 'FF1D4ED8' },
              };
              cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
            }
          }
        });

        const startCol = fixedColsCount - 1;
        const finishCol = fixedColsCount;
        row.getCell(startCol).numFmt = 'dd.mm.yyyy';
        row.getCell(finishCol).numFmt = 'dd.mm.yyyy';
        if (request.includeContractSums) {
          const sumCol = request.includeVolumes ? 5 : 3;
          row.getCell(sumCol).numFmt = '#,##0.00';
          row.getCell(sumCol).alignment = { horizontal: 'right', vertical: 'middle' };
        }
      });
    } else {
      snapshot.schedule.scheduledOperations.forEach((op, idx) => {
        const rowValues: Array<string | number | Date | null> = [
          idx + 1,
          `${op.section}: ${op.label} (${op.frontName})`,
        ];
        if (request.includeVolumes) {
          rowValues.push(op.unit, parseNum(op.volume));
        }
        if (request.includeContractSums) {
          rowValues.push(parseNum(op.contractRevenue));
        }
        rowValues.push(toExcelDate(op.startDate), toExcelDate(op.finishDate));

        const fixedColsCount = rowValues.length;
        for (const p of periods) {
          rowValues.push(p.matchOp(op) ? '■' : '');
        }

        const row = ws.addRow(rowValues);
        row.height = 22;
        row.eachCell((cell, colNumber) => {
          cell.border = {
            top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          };
          cell.alignment = { vertical: 'middle', horizontal: colNumber === 2 ? 'left' : 'center' };
          if (colNumber > fixedColsCount && periods[colNumber - fixedColsCount - 1].matchOp(op)) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
            cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
          }
        });
        row.getCell(fixedColsCount - 1).numFmt = 'dd.mm.yyyy';
        row.getCell(fixedColsCount).numFmt = 'dd.mm.yyyy';
        if (request.includeContractSums) {
          const sumCol = request.includeVolumes ? 5 : 3;
          row.getCell(sumCol).numFmt = '#,##0.00';
          row.getCell(sumCol).alignment = { horizontal: 'right', vertical: 'middle' };
        }
      });
    }

    if (request.includeMilestones && snapshot.schedule.milestones.length > 0) {
      ws.addRow([]);
      const msTitle = ws.addRow(['', 'Контрольные вехи (фронты и поставки)']);
      msTitle.font = { bold: true };
      for (const ms of snapshot.schedule.milestones) {
        const r = ws.addRow([
          '◆',
          `${ms.name}${ms.responsibleParty ? ` (${ms.responsibleParty})` : ''}`,
          formatRuDate(ms.date),
        ]);
        r.font = { italic: true };
      }
    }

    ws.addRow([]);
    ws.addRow([
      '',
      `Итоговый период выполнения работ: с ${formatRuDate(snapshot.schedule.workStartDate)} по ${formatRuDate(snapshot.schedule.workFinishDate)} (договорной срок: ${formatRuDate(snapshot.schedule.contractualFinishDate)}).`,
    ]);
    ws.addRow([
      '',
      'Условные обозначения: ■ — активный период выполнения работ; ◐ — частичная занятость в месяце; пустая ячейка — технологический перерыв/работы не ведутся.',
    ]);
    if (request.notes) {
      ws.addRow(['', `Примечание: ${request.notes}`]);
    }
    ws.addRow([]);
    ws.addRow(['', 'ОТ ЗАКАЗЧИКА:', '', 'ОТ ПОДРЯДЧИКА:']);
    ws.addRow(['', '_______________________ / ___________________ /', '', '_______________________ / ___________________ /']);

    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 5 }];
    ws.getColumn(1).width = 6;
    ws.getColumn(2).width = 44;
    for (let c = 3; c <= headers.length; c += 1) {
      ws.getColumn(c).width = 14;
    }
    ws.pageSetup.printTitlesRow = '5:5';
  } else if (request.mode === 'production') {
    const ws = wb.addWorksheet('Рабочий ГПР', {
      pageSetup: { paperSize, orientation, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });

    ws.addRow([`Производственный график работ — ${project.name}`]);
    ws.getRow(1).font = { bold: true, size: 14 };
    ws.addRow([
      `Снимок: ${snapshot.id}`,
      `Статус: ${snapshot.statusLabel}`,
      `Старт: ${formatRuDate(snapshot.schedule.workStartDate)}`,
      `Окончание: ${formatRuDate(snapshot.schedule.workFinishDate)}`,
      `Пик людей: ${snapshot.schedule.peakHeadcount} чел.`,
    ]);
    ws.addRow([]);

    const periods = buildPeriodsForScale(snapshot, request.scale);
    const headers = [
      'Код',
      'Раздел',
      'Операция',
      'Фронт',
      'Специальность / Пул',
      'Объём',
      'Ед.',
      'Смен',
      'Бригад',
      'Чел.',
      'Начало',
      'Окончание',
      ...periods.map((p) => p.label),
    ];
    const hRow = ws.addRow(headers);
    hRow.height = 26;
    hRow.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });

    for (const op of snapshot.schedule.scheduledOperations) {
      const vals: Array<string | number | Date | null> = [
        op.code,
        op.section,
        op.label,
        op.frontName,
        op.resourcePoolName,
        parseNum(op.volume),
        op.unit,
        op.workShifts,
        op.effectiveCrews,
        op.headcount,
        toExcelDate(op.startDate),
        toExcelDate(op.finishDate),
        ...periods.map((p) => (p.matchOp(op) ? op.headcount : '')),
      ];
      const row = ws.addRow(vals);
      row.getCell(11).numFmt = 'dd.mm.yyyy';
      row.getCell(12).numFmt = 'dd.mm.yyyy';
      row.eachCell((cell, colIdx) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
        if (colIdx > 12 && periods[colIdx - 13].matchOp(op)) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0284C7' } };
          cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
          cell.alignment = { horizontal: 'center' };
        }
      });
    }

    ws.views = [{ state: 'frozen', xSplit: 3, ySplit: 4 }];
    ws.getColumn(1).width = 10;
    ws.getColumn(2).width = 14;
    ws.getColumn(3).width = 38;
    ws.getColumn(4).width = 16;
    ws.getColumn(5).width = 22;
    for (let c = 6; c <= headers.length; c += 1) ws.getColumn(c).width = 11;

    // Sheet 2: Monthly Load Summary (compact multi-year overview)
    const wsMonthly = wb.addWorksheet('Помесячная численность');
    const mh = wsMonthly.addRow([
      'Месяц',
      'Рабочих дней',
      'Пик, чел.',
      'Средняя в раб. дни, чел.',
      'Макс. дефицит, чел.',
    ]);
    mh.font = { bold: true };
    for (const m of snapshot.schedule.monthlyLoadSummary ?? []) {
      const r = wsMonthly.addRow([
        formatMonthLabel(m.month),
        m.workDays,
        m.peakHeadcount,
        parseNum(m.avgHeadcount),
        m.maxDeficit,
      ]);
      r.getCell(4).numFmt = '0.0';
    }
    wsMonthly.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
    wsMonthly.columns.forEach((col) => {
      col.width = 20;
    });

    // Sheet 3: Full Daily Planned Headcount (no 1-year truncation)
    const wsLoad = wb.addWorksheet('Плановая численность');
    const trades = Array.from(
      new Set(snapshot.schedule.scheduledOperations.map((o) => o.trade)),
    );
    const loadHeaders = [
      'Дата',
      'Рабочий день',
      'План людей (всего)',
      'Доступно по пулам',
      'Дефицит, чел.',
      ...trades,
    ];
    const lh = wsLoad.addRow(loadHeaders);
    lh.font = { bold: true };
    for (const d of snapshot.schedule.dailyLoad) {
      const r = wsLoad.addRow([
        toExcelDate(d.date),
        d.isWorkday ? 'Да' : 'Вых',
        d.totalHeadcount,
        d.availableHeadcount,
        d.deficitHeadcount,
        ...trades.map((t) => d.byTrade[t] ?? 0),
      ]);
      r.getCell(1).numFmt = 'dd.mm.yyyy';
    }
    wsLoad.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
    wsLoad.columns.forEach((col) => {
      col.width = 16;
    });
  } else if (request.mode === 'economics') {
    const ws = wb.addWorksheet('Экономическая сводка');
    ws.addRow([`Внутренний экономический отчёт — ${project.name}`]);
    ws.getRow(1).font = { bold: true, size: 14 };
    ws.addRow([
      `Снимок: ${snapshot.id}`,
      `Статус: ${snapshot.statusLabel}`,
      `База: ${taxLabel}`,
    ]);
    ws.addRow([]);

    const eco = snapshot.economics;
    const summaryRows: Array<[string, number | string | null]> = [
      ['Выручка по работам, ₽', parseNum(eco.revenueWork)],
      ['Выручка по материалам подрядчика, ₽', parseNum(eco.revenueMaterial)],
      ['Выручка по комплексным позициям, ₽', parseNum(eco.revenueCombined)],
      ['ИТОГО ДОГОВОРНАЯ ВЫРУЧКА, ₽', parseNum(eco.revenueTotal)],
      ['Итого по смете (контроль сверки), ₽', eco.estimateContractTotal !== undefined ? (parseNum(eco.estimateContractTotal) ?? 'Не привязана') : 'Не привязана'],
      ['Сверка выручки со сметой', eco.isRevenueReconciled === false ? `РАСХОЖДЕНИЕ (${eco.revenueReconciliationDiff ?? '—'} ₽)` : 'Совпадает'],
      ['Давальческие материалы (информационно, не в выручке), ₽', parseNum(eco.informationalCustomerMaterial)],
      ['Сдельный труд (бригады), ₽', parseNum(eco.costPiecework) ?? 'Не определено'],
      ['Штатный ФОТ (итого без двойного учёта), ₽', parseNum(eco.costSalary) ?? 'Не определено'],
      ['  — в т.ч. постоянный штат, ₽', parseNum(eco.costSalaryPermanent) ?? 'Не определено'],
      ['  — в т.ч. временно привлечённый штат, ₽', parseNum(eco.costSalaryTemporary) ?? 'Не определено'],
      ['  — из них оплачиваемый простой штата, ₽', parseNum(eco.costSalaryPaidIdle) ?? 'Не определено'],
      ['  — из них неиспользованные штатные бригады, ₽', parseNum(eco.costSalaryUnusedStaff) ?? 'Не определено'],
      ['Закупка материалов подрядчика, ₽', parseNum(eco.costMaterial) ?? 'Не определено'],
      ['Накладные фиксированные, ₽', parseNum(eco.costOverheadFixed)],
      ['Накладные временные, ₽', parseNum(eco.costOverheadTime) ?? 'Не определено'],
      ['Прочие прямые расходы, ₽', parseNum(eco.costOther)],
      ['Резерв, ₽', parseNum(eco.costReserve) ?? 'Не определено'],
      ['ИТОГО СЕБЕСТОИМОСТЬ, ₽', parseNum(eco.costTotal) ?? 'Не определено'],
      ['ПРИБЫЛЬ ДОГОВОРА, ₽', parseNum(eco.profit) ?? 'Не определено'],
      ['Маржа (прибыль / выручка), %', parseNum(eco.marginPct) ?? 'Не определена'],
      ['Наценка (прибыль / себестоимость), %', parseNum(eco.markupPct) ?? 'Не определена'],
      ['Требуемая цена для целевой маржи, ₽', parseNum(eco.requiredContractPrice) ?? 'Не определено'],
      ['Отклонение от целевой цены, ₽', parseNum(eco.priceDeltaToTarget) ?? 'Не определено'],
    ];

    const sh = ws.addRow(['Показатель', 'Значение']);
    sh.font = { bold: true };
    for (const [label, val] of summaryRows) {
      const r = ws.addRow([label, val]);
      if (typeof val === 'number') {
        r.getCell(2).numFmt = '#,##0.00';
      }
      if (label.startsWith('ИТОГО') || label.startsWith('ПРИБЫЛЬ')) {
        r.font = { bold: true };
      }
    }

    ws.addRow([]);
    const secHeader = ws.addRow([
      'Раздел',
      'Выручка работы',
      'Выручка материалы',
      'Выручка итого',
      'Сдельный труд',
      'Штатный ФОТ (распр.)',
      'Материалы закупка',
      'Прямые затраты',
    ]);
    secHeader.font = { bold: true };
    for (const s of eco.bySection) {
      const r = ws.addRow([
        s.section,
        parseNum(s.revenueWork),
        parseNum(s.revenueMaterial),
        parseNum(s.revenueTotal),
        parseNum(s.costPiecework) ?? '—',
        parseNum(s.allocatedSalaryCost) ?? '—',
        parseNum(s.costMaterial) ?? '—',
        parseNum(s.directCostTotal) ?? '—',
      ]);
      for (let c = 2; c <= 8; c += 1) {
        if (typeof r.getCell(c).value === 'number') r.getCell(c).numFmt = '#,##0.00';
      }
    }
    ws.addRow([]);
    ws.addRow(['Правило округления:', eco.roundingRule]);
    ws.getColumn(1).width = 50;
    for (let c = 2; c <= 8; c += 1) ws.getColumn(c).width = 18;
  } else {
    // normalized_estimate
    const ws = wb.addWorksheet('Нормализованная смета');
    ws.addRow([`Нормализованная смета — ${project.name} (${estimateVersion?.label ?? 'текущая версия'})`]);
    ws.getRow(1).font = { bold: true, size: 13 };
    const hdr = ws.addRow([
      'Лист',
      'Строка',
      'Код',
      'Раздел',
      'Тип строки',
      'Наименование',
      'Ед.',
      'Объём',
      'Цена работ',
      'Сумма работ',
      'Сумма мат.',
      'Комплексная сумма',
      'Снабжение',
      'Ключ строки',
    ]);
    hdr.font = { bold: true };
    for (const line of estimateVersion?.lines ?? []) {
      const r = ws.addRow([
        line.sourceSheet,
        line.sourceRow,
        line.code,
        line.section,
        line.rowType,
        line.description,
        line.normalizedUnit || line.originalUnit,
        parseNum(line.quantity),
        parseNum(line.workUnitPrice),
        parseNum(line.workTotal),
        parseNum(line.materialTotal),
        parseNum(line.combinedTotal),
        line.supplyMode,
        line.logicalLineKey,
      ]);
      for (const c of [9, 10, 11, 12]) {
        if (typeof r.getCell(c).value === 'number') r.getCell(c).numFmt = '#,##0.00';
      }
    }
    ws.getColumn(6).width = 44;
    ws.getColumn(14).width = 32;
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

/**
 * Generates vector/text Cyrillic PDF directly from MvpCalculationSnapshot (EXPORT.md).
 * Multi-page (both vertical rows and horizontal period bands — NO silent period truncation!),
 * repeated table headers, graphical Gantt bars, zero internal cost leakage in contract mode.
 */
export async function generatePdfExport(params: {
  project: ProjectRecord;
  snapshot: MvpCalculationSnapshot;
  request: ExportRequest;
  isBaseline: boolean;
}): Promise<Buffer> {
  const { project, snapshot, request, isBaseline } = params;
  const fonts = resolveCyrillicFontPaths();
  const taxLabel = formatTaxBasisLabel(snapshot.economics.taxBasis, snapshot.economics.vatRatePct);

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: request.pageSize,
      layout: request.orientation,
      margin: 32,
      bufferPages: true,
      info: {
        Title:
          request.mode === 'contract'
            ? `Договорной ГПР — ${project.name}`
            : `Производственный ГПР — ${project.name}`,
        Author: 'BuildPlan AI',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    if (fonts.regular) {
      doc.registerFont('AppRegular', fonts.regular);
      doc.registerFont('AppBold', fonts.bold ?? fonts.regular);
    }

    const applyRegularFont = () => doc.font(fonts.regular ? 'AppRegular' : 'Helvetica');
    const applyBoldFont = () => doc.font(fonts.bold ? 'AppBold' : 'Helvetica-Bold');

    const pageW = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const startX = doc.page.margins.left;
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 38;

    const allPeriods = buildPeriodsForScale(snapshot, request.scale);
    const maxColsPerBand = request.pageSize === 'A3' ? 14 : 9;

    // Split periods into horizontal continuation bands so NO months/weeks are silently truncated!
    const periodBands: Array<typeof allPeriods> = [];
    if (allPeriods.length === 0) {
      periodBands.push([]);
    } else {
      for (let i = 0; i < allPeriods.length; i += maxColsPerBand) {
        periodBands.push(allPeriods.slice(i, i + maxColsPerBand));
      }
    }

    const isContract = request.mode === 'contract';
    const isDraftWarning = isContract && (!isBaseline || !snapshot.isComplete);

    const drawHeader = (bandIndex: number) => {
      let y = doc.page.margins.top;
      const bandSuffix =
        periodBands.length > 1
          ? ` — Период ${bandIndex + 1} из ${periodBands.length}`
          : '';
      applyBoldFont().fontSize(13).fillColor('#0F172A');
      doc.text(
        (isContract
          ? request.appendixTitle || 'График производства работ (договорной вид)'
          : `Производственный график работ — ${project.name}`) + bandSuffix,
        startX,
        y,
        { width: pageW },
      );
      y += 20;

      applyRegularFont().fontSize(8.5).fillColor('#334155');
      const metaLine = isContract
        ? `Объект: ${project.name}   |   Договор: ${request.contractNumber || '—'}   |   Редакция: ${snapshot.id.slice(0, 12)} от ${formatRuDate(request.editionDate || snapshot.calculatedAt.slice(0, 10))} (${taxLabel})`
        : `Объект: ${project.name}   |   Снимок: ${snapshot.id.slice(0, 12)}   |   Период: ${formatRuDate(snapshot.schedule.workStartDate)} – ${formatRuDate(snapshot.schedule.workFinishDate)}   |   Пик: ${snapshot.schedule.peakHeadcount} чел.`;
      doc.text(metaLine, startX, y, { width: pageW });
      y += 14;

      if (isDraftWarning) {
        applyBoldFont().fontSize(8.5).fillColor('#B45309');
        doc.text(
          'ВНИМАНИЕ: ПРОЕКТ / ПРЕДВАРИТЕЛЬНЫЙ ГРАФИК (не является утверждённым базовым планом)',
          startX,
          y,
          { width: pageW },
        );
        y += 14;
      } else if (isContract) {
        applyRegularFont().fontSize(8).fillColor('#475569');
        doc.text(
          `Заказчик: ${request.clientName || project.clientName || '—'}   |   Подрядчик: ${request.contractorName || project.contractorName || '—'}`,
          startX,
          y,
          { width: pageW },
        );
        y += 14;
      }

      y += 4;
      return y;
    };

    const colNumW = 24;
    const colNameW = isContract ? 220 : 200;
    const colExtraW = isContract ? (request.includeContractSums ? 90 : 0) : 78;
    const colDatesW = 112;
    const ganttW = Math.max(160, pageW - colNumW - colNameW - colExtraW - colDatesW);

    interface PdfRowBase {
      label: string;
      extra: string;
      start: string | null;
      finish: string | null;
      matchCell: (p: (typeof allPeriods)[number]) => { active: boolean; partial: boolean };
    }

    const baseRows: PdfRowBase[] = [];
    if (isContract && request.aggregationLevel !== 'operation') {
      const rollups =
        request.aggregationLevel === 'section'
          ? snapshot.schedule.sectionRollups
          : snapshot.schedule.groupRollups;
      for (const r of rollups) {
        baseRows.push({
          label:
            request.aggregationLevel === 'group' ? `${r.section} — ${r.label}` : r.label,
          extra: request.includeContractSums ? formatRubPlain(r.contractRevenue) : '',
          start: r.startDate,
          finish: r.finishDate,
          matchCell: (p) => p.matchRollup(r),
        });
      }
    } else {
      for (const op of snapshot.schedule.scheduledOperations) {
        baseRows.push({
          label: `${op.section}: ${op.label} (${op.frontName})`,
          extra: isContract
            ? request.includeContractSums
              ? formatRubPlain(op.contractRevenue)
              : ''
            : `${op.effectiveCrews} бр. / ${op.headcount} чел.`,
          start: op.startDate,
          finish: op.finishDate,
          matchCell: (p) => ({ active: p.matchOp(op), partial: false }),
        });
      }
    }

    const rowH = 22;
    let y = doc.page.margins.top;

    periodBands.forEach((bandPeriods, bandIndex) => {
      if (bandIndex > 0) {
        doc.addPage();
      }
      const periodColW = bandPeriods.length > 0 ? ganttW / bandPeriods.length : ganttW;

      const drawTableHeader = (startY: number) => {
        const h = 24;
        doc.rect(startX, startY, pageW, h).fill('#0F172A');
        applyBoldFont().fontSize(7.5).fillColor('#FFFFFF');
        let x = startX;
        doc.text('№', x + 3, startY + 8, { width: colNumW - 6, align: 'center' });
        x += colNumW;
        doc.text(isContract ? 'Раздел / Этап работ' : 'Операция / Фронт', x + 4, startY + 8, {
          width: colNameW - 8,
        });
        x += colNameW;
        if (colExtraW > 0) {
          doc.text(isContract ? 'Сумма договора' : 'Ресурс / чел.', x + 3, startY + 8, {
            width: colExtraW - 6,
            align: 'center',
          });
          x += colExtraW;
        }
        doc.text('Начало – Окончание', x + 3, startY + 8, { width: colDatesW - 6, align: 'center' });
        x += colDatesW;

        for (const p of bandPeriods) {
          doc.text(p.label.replace('\n', ' '), x + 2, startY + 8, {
            width: periodColW - 4,
            align: 'center',
          });
          x += periodColW;
        }
        return startY + h;
      };

      y = drawTableHeader(drawHeader(bandIndex));

      baseRows.forEach((item, idx) => {
        if (y + rowH > bottomLimit) {
          doc.addPage();
          y = drawTableHeader(drawHeader(bandIndex));
        }

        if (idx % 2 === 1) {
          doc.rect(startX, y, pageW, rowH).fill('#F8FAFC');
        }
        doc.rect(startX, y, pageW, rowH).strokeColor('#CBD5E1').lineWidth(0.5).stroke();

        let x = startX;
        applyRegularFont().fontSize(7.5).fillColor('#0F172A');
        doc.text(String(idx + 1), x + 2, y + 7, { width: colNumW - 4, align: 'center' });
        x += colNumW;
        doc.text(item.label, x + 4, y + 6, { width: colNameW - 8, height: rowH - 6, ellipsis: true });
        x += colNameW;

        if (colExtraW > 0) {
          doc.text(item.extra, x + 3, y + 7, {
            width: colExtraW - 6,
            align: isContract ? 'right' : 'center',
          });
          x += colExtraW;
        }

        doc.text(`${formatRuDate(item.start)} – ${formatRuDate(item.finish)}`, x + 2, y + 7, {
          width: colDatesW - 4,
          align: 'center',
        });
        x += colDatesW;

        for (const p of bandPeriods) {
          const cell = item.matchCell(p);
          doc
            .moveTo(x, y)
            .lineTo(x, y + rowH)
            .strokeColor('#E2E8F0')
            .lineWidth(0.4)
            .stroke();
          if (cell.active) {
            doc
              .rect(x + 2, y + 5, Math.max(4, periodColW - 4), rowH - 10)
              .fill(cell.partial ? '#93C5FD' : isContract ? '#1D4ED8' : '#0284C7');
          }
          x += periodColW;
        }

        y += rowH;
      });
    });

    // Milestones & Legend & Signature block on the final band
    if (y + 72 > bottomLimit) {
      doc.addPage();
      y = drawHeader(periodBands.length - 1);
    }
    y += 10;
    applyRegularFont().fontSize(7.5).fillColor('#475569');
    doc.text(
      `Итоговый период работ: ${formatRuDate(snapshot.schedule.workStartDate)} – ${formatRuDate(snapshot.schedule.workFinishDate)} (договорной срок: ${formatRuDate(snapshot.schedule.contractualFinishDate)}). Синяя полоса — период выполнения работ; светло-синяя — частичная занятость в периоде.`,
      startX,
      y,
      { width: pageW },
    );
    y += 16;

    if (request.includeMilestones && snapshot.schedule.milestones.length > 0) {
      const msList = snapshot.schedule.milestones
        .map((m) => `${m.name}: ${formatRuDate(m.date)}`)
        .join('  •  ');
      doc.text(`Контрольные вехи: ${msList}`, startX, y, { width: pageW });
      y += 14;
    }

    if (isContract) {
      y += 12;
      applyBoldFont().fontSize(8).fillColor('#0F172A');
      doc.text('ОТ ЗАКАЗЧИКА: _________________________ / _______________ /', startX, y);
      doc.text(
        'ОТ ПОДРЯДЧИКА: _________________________ / _______________ /',
        startX + pageW / 2,
        y,
      );
    }

    // Add page numbers on all pages
    const pageRange = doc.bufferedPageRange();
    for (let i = 0; i < pageRange.count; i += 1) {
      doc.switchToPage(i);
      applyRegularFont().fontSize(7.5).fillColor('#64748B');
      doc.text(
        `BuildPlan AI   |   Редакция ${snapshot.id.slice(0, 12)}   |   Стр. ${i + 1} из ${pageRange.count}`,
        startX,
        doc.page.height - doc.page.margins.bottom - 12,
        { width: pageW, align: 'right' },
      );
    }

    doc.end();
  });
}
