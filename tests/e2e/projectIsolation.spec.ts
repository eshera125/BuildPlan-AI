import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type APIResponse, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { MvpBootstrapResponse, ProjectRecord, ProjectWorkspaceResponse, ScenarioRecord } from '../../src/shared/mvpContracts';
import { test } from './localServer';

const api = '/api/v1/mvp';
const nav = (p: Page, name: string) => p.getByRole('navigation').getByRole('button', { name, exact: true });
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
const switcher = (p: Page) => p.getByText('Активный объект', { exact: true }).locator('..').getByRole('combobox');
const overhead = (p: Page) => p.getByText('Накладные фикс., ₽', { exact: true }).locator('..').locator('input');
const pathname = (url: string) => new URL(url).pathname;

async function workspace(page: Page, url: string, id: string) {
  const res = await page.request.get(url + api + '/projects/' + id + '/workspace');
  expect(res.ok()).toBe(true);
  return await res.json() as ProjectWorkspaceResponse;
}

async function setup(page: Page, url: string) {
  const boot = await (await page.request.get(url + api + '/bootstrap')).json() as MvpBootstrapResponse;
  expect(boot).toMatchObject({ storageMode: 'sqlite', openRouterSettings: { apiKeyConfigured: false } });
  const b = await workspace(page, url, boot.activeProjectId!); // independently seeded B has a baseline
  const res = await page.request.post(url + api + '/projects', { data: {
    name: 'Испытательный объект Альфа', code: 'SYN-R1-ALPHA',
    taxBasis: 'without_vat', defaultSupplyMode: 'works_only', workWeekDays: 5,
    plannedStartDate: '2027-02-01', contractualFinishDate: '2027-06-01',
  } });
  expect(res.status()).toBe(201);
  const a = await res.json() as { project: ProjectRecord; scenario: ScenarioRecord };
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(switcher(page)).toHaveValue(a.project.id);
  await expect(page.getByRole('heading', { name: a.project.name, exact: true })).toBeVisible();
  return { a, b };
}

// Hold only delivery: the real production server already accepted the action.
async function holdReply(page: Page, path: string, method: string) {
  let arrived!: (r: APIResponse) => void, release!: () => void;
  const received = new Promise<APIResponse>(resolve => { arrived = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**' + path, async route => {
    if (route.request().method() !== method) return route.continue();
    const response = await route.fetch();
    arrived(response);
    await gate;
    await route.fulfill({ response });
  });
  return { received, release };
}

test('U02/U04: an old real import reply from A cannot replace B, drop its draft or download A from B', async ({ page, localServer }) => {
  const { url } = localServer;
  const { a, b } = await setup(page, url);
  const scenarioB = b.scenarios.find(s => s.id === b.project.activeScenarioId)!;
  const baselineB = b.baselines.find(base => base.id === b.project.baselineId)!;
  const importPath = api + '/projects/' + a.project.id + '/import/confirm';
  const savePath = api + '/scenarios/' + scenarioB.id;
  const old = await holdReply(page, importPath, 'POST');
  const draftB = await holdReply(page, savePath, 'PUT');
  const bValue = '902345.67';
  try {
    await nav(page, 'Смета').click();
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Проверка');
    sheet.addRow(['Код', 'Наименование', 'Ед. изм.', 'Количество', 'Цена работ', 'Сумма работ']);
    sheet.addRow(['Т-1', 'Синтетическая линия', 'м', 10, 10, 100]);
    await page.locator('input[type=file]').setInputFiles({
      name: 'synth-import.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    });
    await button(page, 'Подтвердить импорт и создать версию сметы').click();
    expect((await old.received).status()).toBe(201);
    await switcher(page).selectOption(b.project.id);
    await expect(page.getByRole('heading', { name: b.project.name, exact: true })).toBeVisible();
    await nav(page, 'Экспорт ГПР').click();
    await page.getByRole('button', { name: /Текущий сценарий/ }).click();
    await expect(page.getByText(scenarioB.latestSnapshot!.id, { exact: true })).toBeVisible();
    await nav(page, 'Экономика и сценарии').click();
    await overhead(page).fill(bValue);
    const bReply = await draftB.received;
    expect(bReply.status()).toBe(200);
    const savedB = await bReply.json() as ScenarioRecord;
    expect(savedB.fixedOverhead).toBe(bValue);
    await nav(page, 'Экспорт ГПР').click();
    await expect(page.getByText(baselineB.snapshot.id, { exact: true })).toBeVisible();
    const lateRequestsToA: string[] = [];
    page.on('request', r => {
      if (pathname(r.url()).includes('/projects/' + a.project.id)) lateRequestsToA.push(r.method() + ' ' + pathname(r.url()));
    });
    const arrived = page.waitForResponse(r => pathname(r.url()) === importPath);
    old.release();
    expect(await (await arrived).finished()).toBeNull();
    // Let fetch consume the body; hold B's acknowledgement throughout the replay.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(switcher(page)).toHaveValue(b.project.id);
    await expect(page.locator('header').getByText(b.project.name, { exact: true })).toBeVisible();
    await expect(page.getByText(baselineB.snapshot.id, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /Текущий сценарий/ }).click();
    await expect(button(page, 'Скачать XLSX')).toBeDisabled();
    await nav(page, 'Экономика и сценарии').click();
    await expect(overhead(page)).toHaveValue(bValue);
    await expect(page.getByText('Пересчитывается…', { exact: true }).first()).toBeVisible();
    draftB.release();
    await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();

    await nav(page, 'Экспорт ГПР').click();
    await page.getByRole('button', { name: /Текущий сценарий/ }).click();
    const id = savedB.latestSnapshot!.id;
    await expect(page.getByText(id, { exact: true })).toBeVisible();
    const [download, response] = await Promise.all([
      page.waitForEvent('download'), page.waitForResponse(r => pathname(r.url()).endsWith('/export')),
      button(page, 'Скачать XLSX').click(),
    ]);
    expect(response.status()).toBe(200);
    expect(pathname(response.url())).toBe(api + '/projects/' + b.project.id + '/export');
    expect(response.request().postDataJSON()).toMatchObject({ scenarioId: scenarioB.id, snapshotId: id });
    expect(response.headers()['x-export-snapshot-id']).toBe(id);
    const revision = id.replace(/^snap_/, '');
    expect(download.suggestedFilename()).toContain('_Contract_GPR_' + revision + '.xlsx');
    const file = (await download.path())!;
    const actual = new ExcelJS.Workbook();
    await actual.xlsx.readFile(file);
    const text: string[] = [];
    actual.worksheets[0].eachRow(row => row.eachCell(cell => { text.push(cell.text); }));
    expect(text.join('\n')).toContain(b.project.name);
    expect(text.join('\n')).toContain(revision);
    expect(text.join('\n')).not.toContain(a.project.name);
    const artifact = (await workspace(page, url, b.project.id)).exports.find(e => e.id === response.headers()['x-export-artifact-id']);
    expect(artifact).toMatchObject({ projectId: b.project.id, snapshotId: id, fileName: download.suggestedFilename(),
      sha256: createHash('sha256').update(await readFile(file)).digest('hex') });
    expect((await workspace(page, url, a.project.id)).exports).toHaveLength(0);
    expect(lateRequestsToA).toEqual([]);
  } finally { old.release(); draftB.release(); }
});

test('U04: a file requested in A but delivered after choosing B is not downloaded in B', async ({ page, localServer }) => {
  const { a, b } = await setup(page, localServer.url);
  const oldPath = api + '/projects/' + a.project.id + '/export';
  const held = await holdReply(page, oldPath, 'POST');
  const downloads: string[] = [];
  page.on('download', d => downloads.push(d.suggestedFilename()));
  try {
    await nav(page, 'Экспорт ГПР').click();
    await button(page, 'Скачать XLSX').click();
    expect((await held.received).status()).toBe(200);
    await switcher(page).selectOption(b.project.id);
    await expect(page.getByRole('heading', { name: b.project.name, exact: true })).toBeVisible();
    const arrived = page.waitForResponse(r => pathname(r.url()) === oldPath);
    held.release();
    expect(await (await arrived).finished()).toBeNull();
    await nav(page, 'Экспорт ГПР').click();
    await expect(page.locator('header').getByText(b.project.name, { exact: true })).toBeVisible();
    const [dl, current] = await Promise.all([page.waitForEvent('download'),
      page.waitForResponse(r => pathname(r.url()) === api + '/projects/' + b.project.id + '/export'),
      button(page, 'Скачать XLSX').click()]);
    expect(current.status()).toBe(200);
    expect(dl.suggestedFilename()).toContain(current.headers()['x-export-snapshot-id'].replace(/^snap_/, ''));
    expect(downloads).toEqual([dl.suggestedFilename()]);
  } finally { held.release(); }
});

test('U04: explicitly opening an archived object keeps the selector, header and preview on that object', async ({ page, localServer }) => {
  const { a, b } = await setup(page, localServer.url);
  const archive = await page.request.patch(localServer.url + api + '/projects/' + a.project.id, { data: { archived: true } });
  expect(archive.ok()).toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(switcher(page)).toHaveValue(b.project.id);
  await nav(page, 'Объекты').click();
  await page.getByRole('button', { name: /^Архив \(/ }).click();
  const row = page.getByRole('row').filter({ has: page.getByText(a.project.name, { exact: true }) });
  await row.getByRole('button', { name: 'Открыть', exact: true }).click();
  await expect(page.getByRole('heading', { name: a.project.name, exact: true })).toBeVisible();
  await expect(switcher(page)).toHaveValue(a.project.id);
  await expect(switcher(page).locator('option:checked')).toContainText(a.project.name + ' (архив)');
  await nav(page, 'Экспорт ГПР').click();
  await expect(page.locator('header').getByText(a.project.name, { exact: true })).toBeVisible();
  await expect(page.getByText(a.scenario.latestSnapshot!.id, { exact: true })).toBeVisible();
});
