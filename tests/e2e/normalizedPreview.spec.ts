import { expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { BaselineRecord, EstimateVersion, ProjectRecord, ScenarioRecord, WorkbookPreviewResponse } from '../../src/shared/mvpContracts';
import { test } from './localServer';

const chooseMode = (page: Page) => page.getByText('Вид документа', { exact: true }).locator('..').getByRole('combobox');
const downloadXlsx = (page: Page) => page.getByRole('button', { name: 'Скачать XLSX', exact: true });
async function openExport(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('navigation').getByRole('button', { name: 'Экспорт ГПР', exact: true }).click();
  await chooseMode(page).selectOption('normalized_estimate');
}

test('U04: normalized preview and downloaded workbook share the same frozen estimate rows, not later edits', async ({ page, localServer }) => {
  const api = `${localServer.url}/api/v1/mvp`;
  const initial = await page.request.post(api + '/projects', { data: {
    code: 'SYN-R2', name: 'Синтетическая проверка сметы', taxBasis: 'without_vat', defaultSupplyMode: 'works_only',
    plannedStartDate: '2027-02-01', contractualFinishDate: '2027-05-01', workWeekDays: 5,
  } });
  expect(initial.status()).toBe(201);
  const { project, scenario } = await initial.json() as { project: ProjectRecord; scenario: ScenarioRecord };
  const projectUrl = `${api}/projects/${project.id}`;
  const scenarioUrl = `${api}/scenarios/${scenario.id}`;
  await openExport(page, localServer.url);
  await expect(downloadXlsx(page)).toBeDisabled();
  await expect(page.getByText(/У этого сценария нет связанной сметы/)).toBeVisible();
  await chooseMode(page).selectOption('contract');
  await expect(downloadXlsx(page)).toBeEnabled(); // only normalized estimate needs rows

  const first = 'Сборка стойки СИНТЕТИКА-01';
  const changed = 'Изменённая стойка СИНТЕТИКА-02';
  const book = new ExcelJS.Workbook();
  const input = book.addWorksheet('Участок');
  input.addRow(['Код', 'Наименование', 'Ед. изм.', 'Количество', 'Цена работ', 'Сумма работ']);
  input.addRow(['СТ-01', first, 'шт.', 2, 10, 20]);
  const buffer = Buffer.from(await book.xlsx.writeBuffer());
  const upload = await page.request.post(projectUrl + '/import/upload', { multipart: {
    file: { name: 'synth-r2.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer },
  } });
  expect(upload.status()).toBe(201);
  const parsed = await upload.json() as WorkbookPreviewResponse;
  const confirm = await page.request.post(projectUrl + '/import/confirm', { data: {
    sourceFileId: parsed.sourceFile.id, label: 'Синтетическая смета Р2', taxBasis: 'without_vat',
    defaultSupplyMode: 'works_only', profile: { ...parsed.sheets[0].suggestedProfile, name: 'Р2' },
  } });
  expect(confirm.status()).toBe(201);
  const version = await confirm.json() as EstimateVersion;
  expect(version.status).toBe('draft');
  expect(version.lines.some(l => l.description === first)).toBe(true);
  const gen = await page.request.post(scenarioUrl + '/generate-from-estimate', { data: { estimateVersionId: version.id } });
  expect(gen.status()).toBe(200);
  const generated = await gen.json() as ScenarioRecord;
  const approval = await page.request.post(projectUrl + '/baselines', { data: {
    scenarioId: scenario.id, snapshotId: generated.latestSnapshot!.id, title: 'Сохранённая базовая смета', confirmPreliminary: true,
  } });
  expect(approval.status()).toBe(201);
  const baseline = await approval.json() as BaselineRecord;
  const edit = await page.request.put(`${api}/estimate-versions/${version.id}/lines`, { data: {
    lines: version.lines.map(l => l.description === first ? { ...l, description: changed } : l),
  } });
  expect(edit.status()).toBe(200);

  await openExport(page, localServer.url); // starts on the approved baseline
  const table = page.getByRole('table', { name: 'Строки сметы из снимка' });
  const verify = async (id: string, line: string, excluded: string, isBaseline: boolean) => {
    await expect(page.getByText(id, { exact: true })).toBeVisible();
    await expect(table.getByText(line, { exact: true })).toBeVisible();
    await expect(table.getByText(excluded, { exact: true })).toHaveCount(0);
    const [download, response] = await Promise.all([page.waitForEvent('download'),
      page.waitForResponse(r => r.url() === projectUrl + '/export'), downloadXlsx(page).click()]);
    expect(response.status()).toBe(200);
    expect(response.headers()['x-export-snapshot-id']).toBe(id);
    expect(response.request().postDataJSON()).toMatchObject({ snapshotId: id, mode: 'normalized_estimate', sourceType: isBaseline ? 'baseline' : 'scenario' });
    const downloaded = new ExcelJS.Workbook();
    await downloaded.xlsx.readFile((await download.path())!);
    const ws = downloaded.getWorksheet('Нормализованная смета')!;
    const names: string[] = [];
    ws.eachRow(row => names.push(row.getCell(6).text));
    expect(names).toContain(line);
    expect(names).not.toContain(excluded);
    if (isBaseline && baseline.snapshot.isComplete) expect(ws.getCell('A3').text).toBe('УТВЕРЖДЁННЫЙ БАЗОВЫЙ ПЛАН');
    else {
      expect(ws.getCell('A3').text).toMatch(/^ПРОЕКТ \(/);
      if (isBaseline) await expect(page.getByText(/Предварительный базовый план \(файл будет помечен как проект\)/)).toBeVisible();
    }
  };
  await verify(baseline.snapshot.id, first, changed, true);
  await page.getByRole('button', { name: /Текущий сценарий/ }).click();
  await verify(generated.latestSnapshot!.id, first, changed, false);

  const recalc = await page.request.put(scenarioUrl, { data: { fixedOverhead: '49' } });
  expect(recalc.status()).toBe(200);
  const newer = await recalc.json() as ScenarioRecord;
  expect(newer.latestSnapshot!.id).not.toBe(generated.latestSnapshot!.id);
  await openExport(page, localServer.url);
  await verify(baseline.snapshot.id, first, changed, true);
  await page.getByRole('button', { name: /Текущий сценарий/ }).click();
  await verify(newer.latestSnapshot!.id, changed, first, false);
});

test('U02/U04 R3: approval after freeze preserves the reviewed lines, even when the draft estimate changes', async ({ page, localServer }) => {
  const api = `${localServer.url}/api/v1/mvp`;
  const created = await page.request.post(api + '/projects', { data: {
    code: 'SYN-R3', name: 'Проверка утверждения снимка', taxBasis: 'without_vat', defaultSupplyMode: 'works_only',
    plannedStartDate: '2027-02-01', contractualFinishDate: '2027-05-01', workWeekDays: 5,
  } });
  expect(created.status()).toBe(201);
  const { project, scenario } = await created.json() as { project: ProjectRecord; scenario: ScenarioRecord };
  const projectUrl = `${api}/projects/${project.id}`;
  const scenarioUrl = `${api}/scenarios/${scenario.id}`;
  const first = 'Монтаж линии СИНТЕТИКА-А';
  const changed = 'Монтаж линии СИНТЕТИКА-Б';
  const book = new ExcelJS.Workbook();
  const input = book.addWorksheet('Участок');
  input.addRow(['Код', 'Наименование', 'Ед. изм.', 'Количество', 'Цена работ', 'Сумма работ']);
  input.addRow(['Л-1', first, 'м', 200, 50, 10000]);
  const upload = await page.request.post(projectUrl + '/import/upload', { multipart: {
    file: { name: 'synth-r3.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await book.xlsx.writeBuffer()) },
  } });
  expect(upload.status()).toBe(201);
  const parsed = await upload.json() as WorkbookPreviewResponse;
  const confirm = await page.request.post(projectUrl + '/import/confirm', { data: {
    sourceFileId: parsed.sourceFile.id, label: 'Синтетическая смета Р3', taxBasis: 'without_vat',
    defaultSupplyMode: 'works_only', profile: { ...parsed.sheets[0].suggestedProfile, name: 'Р3' },
  } });
  expect(confirm.status()).toBe(201);
  const version = await confirm.json() as EstimateVersion;
  expect(version.status).toBe('draft');
  const generated = await page.request.post(scenarioUrl + '/generate-from-estimate', { data: { estimateVersionId: version.id } });
  expect(generated.status()).toBe(200);
  const gen = await generated.json() as ScenarioRecord;
  const pool = gen.resourcePools.find(p => p.name === 'Бригады ЭОМ (сделка)')!;
  expect(pool).toBeTruthy();
  const calculation = await page.request.put(scenarioUrl, { data: {
    operations: gen.operations.map(op => ({ ...op, resourcePoolId: pool.id, crewSize: 3, assignedCrews: 1,
      normPerShift: '100', normSource: 'confirmed', internalPieceRate: '20', pieceRateSource: 'confirmed', paymentMode: 'piecework' })),
  } });
  expect(calculation.status()).toBe(200);
  const saved = await calculation.json() as ScenarioRecord;
  expect(saved.latestSnapshot?.isComplete, JSON.stringify(saved.latestSnapshot?.missingFields)).toBe(true);
  await page.goto(localServer.url, { waitUntil: 'domcontentloaded' });
  const switcher = page.getByText('Активный объект', { exact: true }).locator('..').getByRole('combobox');
  await switcher.selectOption(project.id);
  const nav = (name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true });
  await nav('Экономика и сценарии').click();
  const [freeze] = await Promise.all([
    page.waitForResponse(r => r.url() === scenarioUrl + '/freeze'),
    page.getByRole('button', { name: 'Зафиксировать', exact: true }).click(),
  ]);
  expect(freeze.status()).toBe(200);
  await expect(page.getByText(/Сценарий зафиксирован \(неизменяем\)/)).toBeVisible();
  const frozen = await freeze.json() as ScenarioRecord;
  expect(frozen.isFrozen).toBe(true);
  const edit = await page.request.put(`${api}/estimate-versions/${version.id}/lines`, { data: {
    lines: version.lines.map(l => l.description === first ? { ...l, description: changed } : l),
  } });
  expect(edit.status()).toBe(200);
  expect((await edit.json() as EstimateVersion).lines.some(l => l.description === changed)).toBe(true);
  await nav('Экспорт ГПР').click();
  await chooseMode(page).selectOption('normalized_estimate');
  const preview = page.getByRole('table', { name: 'Строки сметы из снимка' });
  await expect(preview.getByText(first, { exact: true })).toBeVisible();
  await expect(preview.getByText(changed, { exact: true })).toHaveCount(0);
  await expect(page.getByText(frozen.latestSnapshot!.id, { exact: true })).toBeVisible();
  await nav('Экономика и сценарии').click();
  await expect(page.getByLabel(/Подтверждаю допущения/)).toHaveCount(0);
  const [approval] = await Promise.all([
    page.waitForResponse(r => r.url() === projectUrl + '/baselines'),
    page.getByRole('button', { name: 'Зафиксировать базовый план', exact: true }).click(),
  ]);
  expect(approval.request().postDataJSON()).toMatchObject({ snapshotId: frozen.latestSnapshot!.id, scenarioId: scenario.id, confirmPreliminary: false });
  expect(approval.status()).toBe(201);
  const baseline = await approval.json() as BaselineRecord;
  expect(baseline.snapshot.id).toBe(frozen.latestSnapshot!.id);
  await nav('Экспорт ГПР').click();
  await page.getByRole('button', { name: /Базовый план/ }).click();
  await chooseMode(page).selectOption('normalized_estimate');
  await expect(preview.getByText(first, { exact: true })).toBeVisible();
  const [download, response] = await Promise.all([
    page.waitForEvent('download'), page.waitForResponse(r => r.url() === projectUrl + '/export'), downloadXlsx(page).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.headers()['x-export-snapshot-id']).toBe(baseline.snapshot.id);
  const output = new ExcelJS.Workbook();
  await output.xlsx.readFile((await download.path())!);
  const ws = output.getWorksheet('Нормализованная смета')!;
  const names: string[] = [];
  ws.eachRow(row => names.push(row.getCell(6).text));
  expect(names).toContain(first);
  expect(names).not.toContain(changed);
  expect(ws.getCell('A3').text).toBe('УТВЕРЖДЁННЫЙ БАЗОВЫЙ ПЛАН');
});
