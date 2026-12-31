import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { BaselineRecord, ExportRequest, MvpCalculationSnapshot, ProjectRecord, ScenarioOperation, ScenarioRecord } from '../src/shared/mvpContracts.js';
import { createApiAppWithLifecycle, type CreatedApiApp } from '../src/server/app.js';
import { generatePdfExport, generateXlsxExport } from '../src/server/export/exporters.js';

const now = '2027-01-01T00:00:00Z';
const project: ProjectRecord = {
  id: 'project_formats', code: 'TEST', name: 'Испытательный объект',
  clientName: 'Заказчик', contractorName: 'Подрядчик', currency: 'RUB',
  plannedStartDate: '2027-02-01', contractualFinishDate: '2028-06-30', workWeekDays: 7,
  holidays: [], taxBasis: 'without_vat', defaultSupplyMode: 'contractor_supplied',
  archived: false, baselineId: null, activeEstimateVersionId: null,
  activeScenarioId: 'scenario_formats', createdAt: now, updatedAt: now,
};

const internalNote = 'SYNTHETIC_PRIVATE_COMMENT_487';
const privateRate = '97123.45';
const privatePurchase = '87234.56';
const op = (i: number, patch: Partial<ScenarioOperation> = {}): ScenarioOperation => ({
  id: `op${i}`, code: `А${i}`, section: i <= 2 ? 'Монтаж' : `Раздел ${i}`,
  groupLabel: i <= 2 ? 'Участок с перерывом' : `Этап ${i}`, label: `Работа ${i}`,
  workTypeId: null, trade: 'Монтажники', frontId: 'early',
  unit: 'м²', volume: '30', allocations: [], normPerShift: '10', normSource: 'confirmed',
  crewSize: 2, shiftHours: '8', efficiencyFactor: '1', maxCrewsByFront: 1,
  resourcePoolId: 'pool', assignedCrews: 1, paymentMode: 'piecework', internalPieceRate: privateRate,
  pieceRateSource: 'confirmed', monthlySalaryPerWorker: null, supplyMode: 'contractor_supplied',
  contractWorkTotal: '12500000', contractMaterialTotal: '200000', contractCombinedTotal: '0',
  informationalCustomerMaterial: null, internalMaterialPurchaseCost: privatePurchase,
  materialCostSource: 'confirmed', milestoneIds: [], notes: internalNote,
  ...patch,
});
const scenario: ScenarioRecord = {
  id: 'scenario_formats', projectId: project.id, estimateVersionId: null, parentScenarioId: null,
  name: 'Контрольный синтетический сценарий', mode: 'fixed_resources', isFrozen: true,
  plannedStartDate: project.plannedStartDate, contractualFinishDate: project.contractualFinishDate,
  workWeekDays: 7, holidays: [], taxBasis: 'without_vat', fixedOverhead: '0', monthlyOverhead: '0',
  otherDirectCost: '0', reservePct: '0', targetMarginPct: '20',
  fronts: [
    { id: 'early', code: 'E', name: 'Фронт А', releaseDate: null, maxCrews: 1, zone: 'А', notes: '' },
    { id: 'late', code: 'L', name: 'Фронт Б', releaseDate: '2028-06-01', maxCrews: 1, zone: 'Б', notes: '' },
  ],
  milestones: [{ id: 'ms', name: 'Поставка оборудования', date: '2028-06-01', kind: 'material_delivery',
    responsibleParty: 'SYNTHETIC_PRIVATE_PERSON_671', notes: internalNote }],
  resourcePools: [{
    id: 'pool', name: 'Бригада', trade: 'Монтажники', crewSize: 2,
    paymentMode: 'piecework', availableCrews: 1, monthlySalaryPerWorker: null,
    defaultPieceRate: privateRate, availabilityStart: null, availabilityEnd: null,
    applicableWorkTypeIds: [], notes: internalNote,
  }],
  operations: [op(1), op(2, { frontId: 'late', milestoneIds: ['ms'] }),
    ...Array.from({ length: 28 }, (_, i) => op(i + 3))],
  dependencies: [], latestSnapshot: null, createdAt: now, updatedAt: now,
};

const req = {
  scale: 'months', pageSize: 'A4', orientation: 'landscape', aggregationLevel: 'group',
  includeVolumes: false, includeContractSums: false, includeMilestones: true,
  contractNumber: 'Д-001', appendixTitle: 'График монтажа', clientName: '', contractorName: '',
  editionDate: '2027-01-20', notes: '', sourceType: 'baseline',
} as const;
let snapshot: MvpCalculationSnapshot;
let currentSnapshot: MvpCalculationSnapshot;
let baseline: BaselineRecord;
let api: CreatedApiApp;
let scratch: string;
let projectId: string;
let scenarioId: string;
const revisionFor = (mode: 'contract' | 'production', snap = snapshot) => mode === 'contract' ? snap.id.replace(/^snap_/, '') : snap.id;
const makeRequest = (mode: 'contract' | 'production', format: 'xlsx' | 'pdf', draft = false): ExportRequest => ({
  ...req, mode, format, aggregationLevel: mode === 'contract' ? 'group' : 'operation',
  sourceType: draft ? 'scenario' : 'baseline',
  snapshotId: draft ? currentSnapshot.id : snapshot.id,
});
async function exportFile(mode: 'contract' | 'production', format: 'xlsx' | 'pdf', draft = false, pageSize: 'A3' | 'A4' = 'A4', options: Partial<ExportRequest> = {}) {
  const expected = draft ? currentSnapshot : snapshot;
  const response = await request(api.app).post(`/api/v1/mvp/projects/${projectId}/export`)
    .send({ ...makeRequest(mode, format, draft), pageSize, ...options,
      ...(draft ? { scenarioId } : { baselineId: baseline.id }) })
    .buffer(true)
    .parse((res, callback) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    });
  expect(response.status).toBe(200);
  expect(response.headers['x-export-snapshot-id']).toBe(expected.id);
  expect(response.headers['content-disposition']).toContain(expected.id.replace(/^snap_/, ''));
  const buffer = response.body as Buffer;
  const workspace = await request(api.app).get(`/api/v1/mvp/projects/${projectId}/workspace`);
  expect(workspace.status).toBe(200);
  expect(workspace.body.exports).toEqual(expect.arrayContaining([expect.objectContaining({
    id: response.headers['x-export-artifact-id'], snapshotId: expected.id, mode, format,
    isBaseline: !draft, sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  })]));
  expect(workspace.body.baselines[0].snapshot).toEqual(snapshot);
  if (process.env.BUILDPLAN_EXPORT_FIXTURE_DIR) {
    const name = `${mode}-${pageSize.toLowerCase()}-${options.orientation ? options.orientation + '-' : ''}${options.includeContractSums ? 'sums-' : ''}${options.scale ? options.scale + '-' : ''}${draft ? 'draft-' : ''}${expected.id.replace(/^snap_/, '')}.${format}`;
    fs.writeFileSync(path.join(process.env.BUILDPLAN_EXPORT_FIXTURE_DIR, name), buffer);
  }
  return buffer;
}
const loadXlsx = async (data: Buffer) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  return wb;
};
const cellText = (wb: ExcelJS.Workbook) => wb.worksheets.flatMap(ws => {
  const vals: string[] = [];
  ws.eachRow(row => row.eachCell(c => vals.push(String(c.value ?? ''))));
  return vals;
}).join(' ');
const secretValues = () => [
  /себестоимость|прибыль|фот|закупочн|внутренн.*ставк/i,
  privateRate, privatePurchase, internalNote, 'SYNTHETIC_PRIVATE_PERSON_671',
  snapshot.economics.profit!, snapshot.economics.costTotal!,
];
const checkNoLeaks = (text: string) => {
  for (const secret of secretValues()) {
    if (typeof secret === 'string') expect(text).not.toContain(secret);
    else expect(text).not.toMatch(secret);
  }
};

function checkPrintHeader(ws: ExcelJS.Worksheet, lastMetadataRow: number, headerRow: number) {
  expect(ws.pageSetup.printTitlesRow).toBe(`1:${headerRow}`);
  expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: headerRow });
  for (let i = 1; i <= lastMetadataRow; i++) {
    const row = ws.getRow(i);
    const master = row.getCell(1);
    expect(master.text.length).toBeGreaterThan(0);
    expect(master.alignment.wrapText).toBe(true);
    expect(row.height).toBeGreaterThanOrEqual((master.font.size ?? 14) * 1.5);
    expect(row.getCell(ws.getRow(headerRow).cellCount).master.address).toBe(master.address);
  }
}

describe('§4 U04: approved baseline four-file export', () => {
  beforeAll(async () => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'buildplan-export-formats-'));
    api = createApiAppWithLifecycle({ dataDir: scratch, backupsDir: path.join(scratch, 'backups') });
    const created = await request(api.app).post('/api/v1/mvp/projects').send(project);
    expect(created.status).toBe(201);
    projectId = created.body.project.id;
    scenarioId = created.body.scenario.id;
    const edited = await request(api.app).put(`/api/v1/mvp/scenarios/${scenarioId}`).send({
      name: scenario.name, mode: scenario.mode, plannedStartDate: scenario.plannedStartDate,
      contractualFinishDate: scenario.contractualFinishDate, workWeekDays: scenario.workWeekDays,
      taxBasis: scenario.taxBasis, fronts: scenario.fronts, milestones: scenario.milestones,
      resourcePools: scenario.resourcePools, operations: scenario.operations, dependencies: scenario.dependencies,
      reservePct: scenario.reservePct, targetMarginPct: scenario.targetMarginPct,
    });
    expect(edited.status).toBe(200);
    expect(edited.body.latestSnapshot.isComplete).toBe(true);
    const approved = await request(api.app).post(`/api/v1/mvp/projects/${projectId}/baselines`)
      .send({ scenarioId, snapshotId: edited.body.latestSnapshot.id, title: 'Утверждённый синтетический план', confirmPreliminary: false });
    expect(approved.status).toBe(201);
    baseline = approved.body;
    snapshot = baseline.snapshot;
    expect(snapshot.isComplete).toBe(true);
    expect(snapshot.schedule.scheduledOperations).toHaveLength(30);
    expect(snapshot.schedule.groupRollups).toHaveLength(29);
    const changed = await request(api.app).put(`/api/v1/mvp/scenarios/${scenarioId}`).send({
      operations: scenario.operations.map(item => item.id === 'op2'
        ? { ...item, volume: '150' } : item),
    });
    expect(changed.status).toBe(200);
    currentSnapshot = changed.body.latestSnapshot;
    expect(currentSnapshot.id).not.toBe(snapshot.id);
    expect(currentSnapshot.schedule.workFinishDate).toBe('2028-06-15');
    expect(currentSnapshot.schedule.workFinishDate).not.toBe(snapshot.schedule.workFinishDate);
  });
  afterAll(() => {
    api?.closeStorage();
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  });

  it('reopens both XLSX files and compares revision, row dates, milestone, gap and all workbook data', async () => {
    expect(snapshot.isComplete).toBe(true);
    expect(snapshot.schedule.workStartDate).toBe('2027-02-01');
    expect(snapshot.schedule.workFinishDate).toBe('2028-06-03');
    const contractBuffer = await exportFile('contract', 'xlsx');
    const contract = await loadXlsx(contractBuffer);
    const archive = await JSZip.loadAsync(contractBuffer);
    for (const [fileName, entry] of Object.entries(archive.files)) {
      expect(fileName).not.toMatch(/externalLinks|vbaProject|comments|customXml|embeddings/i);
      if (!entry.dir && /\.(xml|rels)$/.test(fileName)) checkNoLeaks(await entry.async('string'));
    }
    expect(contract.worksheets.map(ws => [ws.name, ws.state])).toEqual([['Договорной ГПР', 'visible']]);
    // The full serialised workbook model includes metadata, hidden sheets, formulas and comments.
    checkNoLeaks(JSON.stringify(contract.model));
    for (const sheet of contract.worksheets) {
      sheet.eachRow(row => row.eachCell(c => {
        expect(c.formula).toBeUndefined();
        expect(c.note).toBeUndefined();
        expect(c.hyperlink).toBeUndefined();
      }));
    }
    const contractText = cellText(contract);
    expect(contractText).toContain(revisionFor('contract'));
    expect(contractText).not.toContain(snapshot.id);
    expect(contractText).toContain('20.01.2027');
    expect(contractText).toContain('УТВЕРЖДЁННЫЙ БАЗОВЫЙ');
    expect(contractText).toContain('Поставка оборудования');
    expect(contractText).toContain('01.06.2028');
    const cs = contract.worksheets[0];
    checkPrintHeader(cs, 7, 9);
    expect(cs.getCell('A2').text).toBe('Объект: Испытательный объект');
    expect(cs.getCell('A3').text).toBe('Договор: Д-001');
    expect(cs.getCell('A5').text).toBe('Заказчик: Заказчик');
    expect(cs.getCell('A6').text).toBe('Подрядчик: Подрядчик');
    for (const [i, row] of snapshot.schedule.groupRollups.entries()) {
      const actual = cs.getRow(i + 10);
      expect(actual.getCell(2).value).toBe(`${row.section} — ${row.label}`);
      expect((actual.getCell(3).value as Date).toISOString().slice(0, 10)).toBe(row.startDate);
      expect((actual.getCell(4).value as Date).toISOString().slice(0, 10)).toBe(row.finishDate);
      for (const [j, month] of snapshot.schedule.monthsAxis.entries()) {
        const occupancy = row.occupiedMonthIntervals.find(x => x.month === month);
        expect(actual.getCell(j + 5).value || '').toBe(occupancy ? occupancy.isPartial ? '◐' : '■' : '');
      }
    }
    const gap = snapshot.schedule.groupRollups.find(r => r.label === 'Участок с перерывом')!;
    expect(gap.activeMonths).toEqual(['2027-02', '2028-06']);
    const production = await loadXlsx(await exportFile('production', 'xlsx'));
    const prodText = cellText(production);
    expect(prodText).toContain(snapshot.id);
    expect(prodText).toContain('20.01.2027');
    expect(prodText).toContain('Поставка оборудования');
    expect(prodText).toContain('03.06.2028');
    const ps = production.worksheets[0];
    checkPrintHeader(ps, 6, 8);
    expect(ps.getCell('A2').text).toBe(`Снимок: ${snapshot.id}`);
    expect(ps.getCell('A4').text).toContain('Окончание: 03.06.2028');
    expect(ps.getCell('A5').text).toContain('20.01.2027');
    for (const [i, item] of snapshot.schedule.scheduledOperations.entries()) {
      const row = ps.getRow(i + 9);
      expect(row.getCell(3).value).toBe(item.label);
      expect((row.getCell(11).value as Date).toISOString().slice(0, 10)).toBe(item.startDate);
      expect((row.getCell(12).value as Date).toISOString().slice(0, 10)).toBe(item.finishDate);
      for (const [j, month] of snapshot.schedule.monthsAxis.entries()) {
        expect(row.getCell(j + 13).value || '').toBe(item.activeMonths.includes(month) ? item.headcount : '');
      }
    }
  });

  it('exports the complete 516-day approved Gantt in both modes and formats, including late work and gaps', async () => {
    const days = snapshot.schedule.dailyLoad.map(d => d.date);
    expect(days.length).toBe(516);
    expect(days[0]).toBe('2027-02-01');
    expect(days.at(-1)).toBe('2028-06-30');
    const finalWork = snapshot.schedule.workFinishDate!;
    expect(finalWork).toBe('2028-06-03');
    expect(days.indexOf(finalWork)).toBeGreaterThan(90);
    const dailyLabel = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}\n${day.slice(0, 4)}`;
    for (const mode of ['contract', 'production'] as const) {
      const xlsx = await exportFile(mode, 'xlsx', false, 'A4', { scale: 'days' });
      const wb = await loadXlsx(xlsx);
      const ganttSheets = wb.worksheets.filter(ws => ws.name.startsWith(mode === 'contract' ? 'Договорной ГПР' : 'Рабочий ГПР'));
      expect(ganttSheets.length).toBeGreaterThan(1);
      const headerRow = mode === 'contract' ? 9 : 8;
      const firstDayCol = mode === 'contract' ? 5 : 13;
      const expectedRows = mode === 'contract'
        ? snapshot.schedule.groupRollups.map(r => ({
          label: `${r.section} — ${r.label}`, count: '■',
          active: new Set(snapshot.schedule.scheduledOperations.filter(o => r.operationIds.includes(o.operationId)).flatMap(o => o.workDates)),
        }))
        : snapshot.schedule.scheduledOperations.map(o => ({ label: o.label, count: o.headcount, active: new Set(o.workDates) }));
      let consumed = 0;
      for (const ws of ganttSheets) {
        expect(ws.state).toBe('visible');
        checkPrintHeader(ws, mode === 'contract' ? 7 : 6, headerRow);
        expect(ws.getCell('A1').text).toContain(`Период ${ganttSheets.indexOf(ws) + 1} из ${ganttSheets.length}`);
        const heading = ws.getRow(headerRow);
        for (let col = firstDayCol; col <= heading.cellCount; col++) {
          const day = days[consumed++];
          expect(heading.getCell(col).text).toBe(dailyLabel(day));
          for (const [i, expected] of expectedRows.entries()) {
            const row = ws.getRow(headerRow + 1 + i);
            expect(row.getCell(mode === 'contract' ? 2 : 3).text).toBe(expected.label);
            expect(row.getCell(col).value || '').toBe(expected.active.has(day) ? expected.count : '');
          }
        }
      }
      expect(consumed).toBe(days.length);
      if (mode === 'contract') checkNoLeaks(JSON.stringify(wb.model));
      const pdf = await exportFile(mode, 'pdf', false, 'A3', { scale: 'days' });
      // Check the actual vector fills, not just revision/date metadata: the
      // number of Gantt bars must equal every occupied day across all rows.
      const expectedBars = expectedRows.reduce((n, r) => n + r.active.size, 0);
      const pdfBars = dailyPdfBarsPerPage(pdf, mode);
      expect(pdfBars.reduce((sum, n) => sum + n, 0)).toBe(expectedBars);
      checkPdfGeometry(pdf);
      if (hasPoppler) {
        const pages = pdfText(pdf).split('\f').filter(page => page.trim());
        expect(pages).toHaveLength(pdfBars.length);
        const seen = new Map<number, string[]>();
        const counts = new Map<number, number>();
        for (const [pageIndex, page] of pages.entries()) {
          const period = page.match(/Период (\d+) из (\d+)/);
          expect(period).not.toBeNull();
          const band = Number(period![1]);
          counts.set(band, (counts.get(band) ?? 0) + pdfBars[pageIndex]);
          const lines = page.split(/\r?\n/);
          const header = lines.findIndex(line => line.includes('Начало – Окончание'));
          if (header < 0) continue; // final summary/signatures-only page
          const labels = [...lines[header].matchAll(/\b(\d{2})\.(\d{2})\b/g)];
          const years = [...lines[header + 1].matchAll(/\b(20\d{2})\b/g)];
          expect(labels.length).toBe(years.length);
          const dates = labels.map((match, i) => `${years[i][1]}-${match[2]}-${match[1]}`);
          if (seen.has(band)) expect(dates).toEqual(seen.get(band));
          else seen.set(band, dates);
        }
        const completeAxis = [...seen.entries()].sort(([a], [b]) => a - b).flatMap(([, d]) => d);
        expect(completeAxis).toEqual(days);
        for (const [band, dates] of seen) {
          const expected = expectedRows.reduce((n, r) => n + dates.filter(d => r.active.has(d)).length, 0);
          expect(counts.get(band), `PDF period ${band}`).toBe(expected);
        }
      }
    }
  }, 120_000);

  it('renders work on the 97th and very last calendar day in the incomplete final band of all four files', async () => {
    const lastDate = '2027-05-08';
    const boundaryProject = { ...project, code: 'BOUNDARY', name: 'Последний календарный день', contractualFinishDate: lastDate };
    const created = await request(api.app).post('/api/v1/mvp/projects').send(boundaryProject);
    expect(created.status).toBe(201);
    const pid = created.body.project.id;
    const sid = created.body.scenario.id;
    const edited = await request(api.app).put(`/api/v1/mvp/scenarios/${sid}`).send({
      plannedStartDate: project.plannedStartDate, contractualFinishDate: lastDate, workWeekDays: 7,
      fronts: [{ ...scenario.fronts[1], releaseDate: lastDate }], resourcePools: scenario.resourcePools,
      operations: [op(2, { frontId: 'late', volume: '10', label: 'Работа в последний день' })],
    });
    expect(edited.status).toBe(200);
    const current = edited.body.latestSnapshot as MvpCalculationSnapshot;
    expect(current.isComplete).toBe(true);
    const approval = await request(api.app).post(`/api/v1/mvp/projects/${pid}/baselines`).send({
      scenarioId: sid, snapshotId: current.id, title: 'Граница шкалы', confirmPreliminary: false,
    });
    expect(approval.status).toBe(201);
    const snap = approval.body.snapshot as MvpCalculationSnapshot;
    expect(snap.schedule.dailyLoad).toHaveLength(97);
    expect(snap.schedule.dailyLoad.at(-1)?.date).toBe(lastDate);
    expect(snap.schedule.scheduledOperations[0].workDates).toEqual([lastDate]);
    for (const mode of ['contract', 'production'] as const) {
      const xlsx = await generateXlsxExport({ project: boundaryProject, snapshot: snap, isBaseline: true,
        request: { ...makeRequest(mode, 'xlsx'), scale: 'days', snapshotId: snap.id } });
      const sheets = (await loadXlsx(xlsx)).worksheets.filter(ws => ws.name.startsWith(mode === 'contract' ? 'Договорной ГПР' : 'Рабочий ГПР'));
      expect(sheets).toHaveLength(14); // 13 full seven-day sheets, one six-day sheet
      const last = sheets.at(-1)!;
      const header = last.getRow(mode === 'contract' ? 9 : 8);
      expect(header.cellCount).toBe((mode === 'contract' ? 4 : 12) + 6);
      expect(header.getCell(header.cellCount).text).toBe('08.05\n2027');
      const row = last.getRow(header.number + 1);
      const finalCell = row.getCell(header.cellCount);
      expect(finalCell.value).toBe(mode === 'contract' ? '■' : snap.schedule.scheduledOperations[0].headcount);
      expect(finalCell.fill).toMatchObject({ type: 'pattern', fgColor: { argb: mode === 'contract' ? 'FF1D4ED8' : 'FF0284C7' } });
      expect(row.getCell(header.cellCount - 1).value || '').toBe('');
      const pdf = await generatePdfExport({project: boundaryProject, snapshot: snap, isBaseline: true,
        request: { ...makeRequest(mode, 'pdf'), pageSize: 'A3', scale: 'days', snapshotId: snap.id }});
      const bars = dailyPdfBarsPerPage(pdf, mode);
      expect(bars.reduce((sum, n) => sum + n, 0)).toBe(1);
      if (hasPoppler) {
        const pages = pdfText(pdf).split('\f').filter(page => page.trim());
        expect(pages).toHaveLength(bars.length);
        const activePage = pages[bars.indexOf(1)];
        expect(activePage).toContain('Период 7 из 7');
        const heading = activePage.split(/\r?\n/).find(line => line.includes('Начало – Окончание'))!;
        expect(heading.trim().endsWith('08.05')).toBe(true);
      }
      checkPdfGeometry(pdf);
    }
  }, 30_000);

  it('continues a full 74-week schedule across XLSX worksheets and PDF pages', async () => {
    const days = snapshot.schedule.dailyLoad.map(d => d.date);
    const weekDates: string[][] = [];
    for (let i = 0; i < days.length; i += 7) weekDates.push(days.slice(i, i + 7));
    expect(weekDates).toHaveLength(74);
    for (const mode of ['contract', 'production'] as const) {
      const wb = await loadXlsx(await exportFile(mode, 'xlsx', false, 'A4', { scale: 'weeks' }));
      const sheets = wb.worksheets.filter(ws => ws.name.startsWith(mode === 'contract' ? 'Договорной ГПР' : 'Рабочий ГПР'));
      expect(sheets.length).toBeGreaterThan(1);
      let consumed = 0;
      for (const ws of sheets) {
        const heading = ws.getRow(mode === 'contract' ? 9 : 8);
        for (let col = mode === 'contract' ? 5 : 13; col <= heading.cellCount; col++) {
          const dates = weekDates[consumed];
          expect(heading.getCell(col).text).toBe(`Нед ${++consumed}\n${dates[0].split('-').reverse().join('.')}`);
          if (mode === 'contract') {
            for (const [i, r] of snapshot.schedule.groupRollups.entries()) {
              const count = snapshot.schedule.scheduledOperations.filter(o => r.operationIds.includes(o.operationId))
                .reduce((n, o) => n + o.workDates.filter(d => dates.includes(d)).length, 0);
              expect(ws.getRow(10 + i).getCell(col).value || '').toBe(count ? count < 3 ? '◐' : '■' : '');
            }
          } else {
            for (const [i, o] of snapshot.schedule.scheduledOperations.entries()) {
              expect(ws.getRow(9 + i).getCell(col).value || '').toBe(o.workDates.some(d => dates.includes(d)) ? o.headcount : '');
            }
          }
        }
      }
      expect(consumed).toBe(weekDates.length);
      const pdf = await exportFile(mode, 'pdf', false, 'A3', { scale: 'weeks' });
      checkPdfGeometry(pdf);
      if (hasPoppler) {
        const body = pdfText(pdf);
        for (const [i, dates] of weekDates.entries()) {
          expect(body).toMatch(new RegExp(`Нед ${i + 1}(?!\\d)`));
          expect(body).toContain(dates[0].split('-').reverse().join('.'));
        }
      }
    }
  }, 120_000);

  it('rejects day/week export of a genuinely truncated calculation axis without creating artifacts', async () => {
    const created = await request(api.app).post('/api/v1/mvp/projects').send({
      ...project, code: 'TRUNCATED', name: 'Проверка предела дневной шкалы', contractualFinishDate: '2034-01-01',
    });
    expect(created.status).toBe(201);
    const longProjectId = created.body.project.id;
    const longScenarioId = created.body.scenario.id;
    const edited = await request(api.app).put(`/api/v1/mvp/scenarios/${longScenarioId}`).send({
      contractualFinishDate: '2034-01-01', fronts: scenario.fronts.slice(0, 1),
      resourcePools: scenario.resourcePools, operations: [scenario.operations[0]],
    });
    expect(edited.status).toBe(200);
    const longSnapshot = edited.body.latestSnapshot;
    expect(longSnapshot.schedule.dailyLoadTruncated).toBe(true);
    const route = `/api/v1/mvp/projects/${longProjectId}/export`;
    for (const mode of ['contract', 'production'] as const) {
      for (const format of ['xlsx', 'pdf'] as const) {
        for (const scale of ['days', 'weeks'] as const) {
          const response = await request(api.app).post(route).send({ ...makeRequest(mode, format, true),
            mode, format, scale, scenarioId: longScenarioId, snapshotId: longSnapshot.id });
          expect(response.status).toBe(422);
          expect(response.body.code).toBe('DAY_SCALE_TRUNCATED');
          expect(response.headers['x-export-artifact-id']).toBeUndefined();
        }
      }
    }
    const workspace = await request(api.app).get(`/api/v1/mvp/projects/${longProjectId}/workspace`);
    expect(workspace.body.exports).toHaveLength(0);
    const queryOverflow = await request(api.app).get(route).query({ sourceType: 'scenario', mode: 'contract',
      format: 'xlsx', scale: 'days', scenarioId: longScenarioId, snapshotId: longSnapshot.id });
    expect(queryOverflow.status).toBe(422);
    expect(queryOverflow.body.code).toBe('DAY_SCALE_TRUNCATED');
    for (const mode of ['contract', 'production'] as const) {
      for (const format of ['xlsx', 'pdf'] as const) {
        const monthOverflow = await request(api.app).post(route).send({ ...makeRequest(mode, format, true),
          mode, format, scale: 'months', scenarioId: longScenarioId, snapshotId: longSnapshot.id });
        expect(monthOverflow.status).toBe(422);
        expect(monthOverflow.body.code).toBe('MONTH_SCALE_TRUNCATED');
        expect(monthOverflow.headers['x-export-artifact-id']).toBeUndefined();
      }
    }
    expect((await request(api.app).get(`/api/v1/mvp/projects/${longProjectId}/workspace`)).body.exports).toHaveLength(0);
    const shorter = await request(api.app).put(`/api/v1/mvp/scenarios/${longScenarioId}`).send({ contractualFinishDate: '2032-03-01' });
    expect(shorter.status).toBe(200);
    const monthlySnapshot = shorter.body.latestSnapshot;
    expect(monthlySnapshot.schedule.dailyLoadTruncated).toBe(true);
    for (const format of ['xlsx', 'pdf'] as const) {
      const prod = await request(api.app).post(route).send({ ...makeRequest('production', format, true),
        scale: 'months', scenarioId: longScenarioId, snapshotId: monthlySnapshot.id });
      expect(prod.status).toBe(422);
      expect(prod.body.code).toBe('PRODUCTION_LOAD_TRUNCATED');
      expect(prod.headers['x-export-artifact-id']).toBeUndefined();
    }
    expect((await request(api.app).get(`/api/v1/mvp/projects/${longProjectId}/workspace`)).body.exports).toHaveLength(0);
    const monthly = await request(api.app).post(route).send({ ...makeRequest('contract', 'xlsx', true),
      mode: 'contract', format: 'xlsx', scale: 'months', scenarioId: longScenarioId, snapshotId: monthlySnapshot.id })
      .buffer(true).parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(monthly.status).toBe(200);
    const wb = await loadXlsx(monthly.body as Buffer);
    expect(wb.worksheets.length).toBeGreaterThan(1);
    const axis = wb.worksheets.flatMap(ws => {
      const h = ws.getRow(9);
      return Array.from({length: h.cellCount - 4}, (_, i) => h.getCell(i + 5).text);
    });
    const months = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
    expect(axis).toEqual(monthlySnapshot.schedule.monthsAxis.map((m: string) => `${months[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`));
    expect(axis.at(-1)).toBe('Мар 2032');
    const monthlyPdf = await request(api.app).post(route).send({ ...makeRequest('contract', 'pdf', true),
      scale: 'months', scenarioId: longScenarioId, snapshotId: monthlySnapshot.id })
      .buffer(true).parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(monthlyPdf.status).toBe(200);
    checkPdfGeometry(monthlyPdf.body as Buffer);
    if (hasPoppler) expect(pdfText(monthlyPdf.body as Buffer)).toContain('Мар 2032');
  });

  it('all four schedule formats carry a real revision and clear unapproved-scenario marking', async () => {
    for (const mode of ['contract', 'production'] as const) {
      const wb = await loadXlsx(await exportFile(mode, 'xlsx', true));
      expect(cellText(wb)).toContain(revisionFor(mode, currentSnapshot));
      expect(cellText(wb)).toContain('ПРОЕКТ (ПРЕДВАРИТЕЛЬНЫЙ');
      checkPrintHeader(wb.worksheets[0], mode === 'contract' ? 7 : 6, mode === 'contract' ? 9 : 8);
      expect(wb.worksheets[0].getCell(mode === 'contract' ? 'A7' : 'A6').text).toContain('НЕ УТВЕРЖДЁННЫЙ БАЗОВЫЙ ПЛАН');
      const pdf = await exportFile(mode, 'pdf', true);
      expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      if (hasPoppler) {
        const body = pdfText(pdf);
        expect(body).toContain(revisionFor(mode, currentSnapshot));
        expect(body).toContain('ВНИМАНИЕ: ПРОЕКТ');
      }
    }
  });

  it('adds enough height for long Cyrillic contract metadata at minimum table width', async () => {
    const narrow = { ...snapshot, schedule: { ...snapshot.schedule, monthsAxis: [] } };
    const longClient = 'Общество с ограниченной ответственностью «' + 'Широкий строительный участок '.repeat(3) + '»';
    const longTitle = 'Приложение к договору. ' + 'Подробный график производства строительных работ '.repeat(3);
    const data = await generateXlsxExport({
      project, snapshot: narrow, isBaseline: true,
      request: { ...makeRequest('contract', 'xlsx'), appendixTitle: longTitle, clientName: longClient },
    });
    const ws = (await loadXlsx(data)).worksheets[0];
    checkPrintHeader(ws, 7, 9);
    expect(ws.getCell('A1').text).toBe(longTitle);
    expect(ws.getCell('A5').text).toBe(`Заказчик: ${longClient}`);
    expect(ws.getRow(1).height).toBeGreaterThan(60);
    expect(ws.getRow(5).height).toBeGreaterThan(45);
    if (process.env.BUILDPLAN_EXPORT_FIXTURE_DIR) {
      fs.writeFileSync(path.join(process.env.BUILDPLAN_EXPORT_FIXTURE_DIR, 'contract-a4-long-header.xlsx'), data);
    }
  });

  it('both baseline PDFs paginate, embed Cyrillic font maps and contain no private literals', async () => {
    for (const mode of ['contract', 'production'] as const) {
      const pdf = await exportFile(mode, 'pdf');
      if (process.env.BUILDPLAN_EXPORT_FIXTURE_DIR) {
        const a3 = await exportFile(mode, 'pdf', false, 'A3');
        expect((a3.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(1);
        if (hasPoppler) expect(pdfText(a3)).toContain(revisionFor(mode));
      }
      const raw = pdf.toString('latin1');
      expect(raw).toMatch(/\/ToUnicode\b/);
      expect((raw.match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(2);
      if (mode === 'contract') checkNoLeaks(raw);
      if (hasPoppler) {
        const body = pdfText(pdf);
        expect(body).toContain(revisionFor(mode));
        expect(body).toContain('Испытательный объект');
        expect(body).toContain('20.01.2027');
        expect(body).toContain('Поставка оборудования: 01.06.2028');
        expect(body).toContain('03.06.2028');
        expect(body).toContain('Фев 2027');
        expect(body).toContain('Июн 2028');
        expect(body).not.toContain('ВНИМАНИЕ: ПРОЕКТ');
        const lines = body.split(/\r?\n/).map(line => line.replace(/\s+/g, ' '));
        const ruDate = (iso: string | null) => iso?.split('-').reverse().join('.') ?? '—';
        if (mode === 'contract') {
          expect(body).not.toContain(snapshot.id);
          expect(body).toContain('Участок с перерывом');
          for (const row of snapshot.schedule.groupRollups) {
            expect(lines.some(line => line.includes(`${row.section} — ${row.label}`) &&
              line.includes(`${ruDate(row.startDate)} – ${ruDate(row.finishDate)}`))).toBe(true);
          }
          checkNoLeaks(body);
          if (hasPdfinfo) {
            for (const flags of [[], ['-custom'], ['-meta']]) {
              const info = spawnSync('pdfinfo', ['-enc', 'UTF-8', ...flags, '-'], { input: pdf, encoding: 'utf8' });
              expect(info.status, info.stderr).toBe(0);
              checkNoLeaks(info.stdout);
            }
          }
        } else {
          expect(body).toContain('Работа 1');
          expect(body).toContain('Работа 30');
          for (const row of snapshot.schedule.scheduledOperations) {
            expect(lines.some(line => line.includes(`${row.section}: ${row.label} (${row.frontName})`) &&
              line.includes(`${ruDate(row.startDate)} – ${ruDate(row.finishDate)}`))).toBe(true);
          }
        }
      }
    }
  });

  it('keeps every drawn Gantt cell and decoded label inside A4/A3 margins, for both orientations and cost modes', async () => {
    for (const pageSize of ['A4', 'A3'] as const) {
      for (const orientation of ['portrait', 'landscape'] as const) {
        for (const [mode, includeContractSums] of [['contract', false], ['contract', true], ['production', false]] as const) {
          const pdf = await exportFile(mode, 'pdf', false, pageSize, { orientation, includeContractSums });
          checkPdfGeometry(pdf);
          if (hasPoppler) {
            const body = pdfText(pdf);
            expect(body).toContain('Фев 2027');
            expect(body).toContain('Июн 2028');
            expect(body).toContain('Поставка оборудования: 01.06.2028');
            for (const [month, label] of snapshot.schedule.monthsAxis.map(month => [month,
              `${['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'][Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`] as const)) {
              expect(body, month).toContain(label);
            }
            if (mode === 'contract') checkNoLeaks(body);
            expect(body).toContain(mode === 'contract' ? 'Участок с перерывом' : 'Работа 30');
          }
        }
      }
    }
    // Week/day headings use two and one lines respectively. Test the narrowest
    // table on a short but genuinely occupied schedule to avoid hundreds of pages.
    const short = { ...snapshot, schedule: { ...snapshot.schedule, dailyLoad: snapshot.schedule.dailyLoad.slice(0, 15) } };
    for (const scale of ['weeks', 'days'] as const) {
      const pdf = await generatePdfExport({project, snapshot: short, isBaseline: true,
        request: { ...makeRequest('contract', 'pdf'), orientation: 'portrait', includeContractSums: true, scale }});
      checkPdfGeometry(pdf);
      if (hasPoppler) {
        const body = pdfText(pdf);
        expect(body).toContain('01.02');
        expect(body).toContain(scale === 'weeks' ? 'Нед 3' : '15.02');
      }
    }
  }, 30_000);
});

// Poppler is optional for general CI; Windows acceptance executes the actual text checks
// whenever it is present, in addition to the portable assertions above.
const hasPoppler = spawnSync('pdftotext', ['-v']).status === 0;
const hasPdfinfo = spawnSync('pdfinfo', ['-v']).status === 0;
if (!hasPoppler) console.warn('U04: pdftotext unavailable; strict PDF text/date/leakage checks NOT performed.');
if (!hasPdfinfo) console.warn('U04: pdfinfo unavailable; decoded PDF metadata checks NOT performed.');
function pdfText(pdf: Buffer): string {
  const result = spawnSync('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], {
    input: pdf, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

// Verify the actual vector coordinates, independently of the layout constants.
// PDFKit emits one FlateDecode content stream per page with a single initial
// coordinate transform to a top-left origin. No Poppler is needed for strokes.
function checkPdfGeometry(pdf: Buffer) {
  const raw = pdf.toString('latin1');
  const box = raw.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/);
  expect(box).not.toBeNull();
  const width = Number(box![1]);
  const height = Number(box![2]);
  let rectangles = 0;
  let dividers = 0;
  let pages = 0;
  for (const match of raw.matchAll(/\bstream\r?\n/g)) {
    const end = raw.indexOf('endstream', match.index);
    if (end < 0) continue;
    let body: string;
    try { body = inflateSync(pdf.subarray(match.index + match[0].length, end)).toString('ascii'); }
    catch { continue; }
    if (!/^1 0 0 -1/.test(body)) continue;
    pages++;
    for (const rect of body.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re$/gm)) {
      const [, x, y, w, h] = rect.map(Number);
      expect(x).toBeGreaterThanOrEqual(31.99);
      expect(x + w).toBeLessThanOrEqual(width - 31.99);
      expect(y + h).toBeLessThanOrEqual(height - 31.99);
      rectangles++;
    }
    for (const line of body.matchAll(/^([\d.]+) ([\d.]+) [ml]$/gm)) {
      expect(Number(line[1])).toBeLessThanOrEqual(width - 31.99);
      dividers++;
    }
  }
  expect(pages).toBeGreaterThan(0);
  expect(rectangles).toBeGreaterThan(0);
  expect(dividers).toBeGreaterThan(0);
  if (hasPoppler) {
    const words = spawnSync('pdftotext', ['-bbox', '-enc', 'UTF-8', '-', '-'], {
      input: pdf, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
    });
    expect(words.status, words.stderr).toBe(0);
    let count = 0;
    for (const word of words.stdout.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)"/g)) {
      const [, xMin, yMin, xMax, yMax] = word.map(Number);
      expect(xMin).toBeGreaterThanOrEqual(31.5);
      expect(yMin).toBeGreaterThanOrEqual(31.5);
      expect(xMax).toBeLessThanOrEqual(width - 31.5);
      expect(yMax).toBeLessThanOrEqual(height - 31.5);
      count++;
    }
    expect(count).toBeGreaterThan(0);
  }
}

function dailyPdfBarsPerPage(pdf: Buffer, mode: 'contract' | 'production'): number[] {
  const raw = pdf.toString('latin1');
  const rgb = mode === 'contract' ? [29, 78, 216] : [2, 132, 199];
  const counts: number[] = [];
  for (const match of raw.matchAll(/\bstream\r?\n/g)) {
    const end = raw.indexOf('endstream', match.index);
    if (end < 0) continue;
    let body: string;
    try { body = inflateSync(pdf.subarray(match.index + match[0].length, end)).toString('ascii'); }
    catch { continue; }
    if (!/^1 0 0 -1/.test(body)) continue;
    let count = 0;
    for (const fill of body.matchAll(/^([\d.]+) ([\d.]+) ([\d.]+) (?:scn|rg)\s*\r?\nf$/gm)) {
      const components = fill.slice(1).map(Number);
      if (components.every((value, i) => Math.abs(value * 255 - rgb[i]) < 0.01)) count++;
    }
    counts.push(count);
  }
  return counts;
}
