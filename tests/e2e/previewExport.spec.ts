import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, type Page } from '@playwright/test';
import type { MvpBootstrapResponse, ProjectWorkspaceResponse, ScenarioRecord } from '../../src/shared/mvpContracts';
import { test } from './localServer';

const api = '/api/v1/mvp';
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const pending = (page: Page) => page.getByText('Пересчитывается…', { exact: false }).first();
const failed = (page: Page) => page.getByText(/Не сохранено/).first();
const scenarioSource = (page: Page) => page.getByRole('button', { name: /Текущий сценарий/ });
const baselineSource = (page: Page) => page.getByRole('button', { name: /Базовый план/ });
const xlsx = (page: Page) => page.getByRole('button', { name: 'Скачать XLSX', exact: true });
const pdf = (page: Page) => page.getByRole('button', { name: 'Скачать PDF', exact: true });
const overhead = (page: Page) => page.getByText('Накладные фикс., ₽', { exact: true }).locator('..').locator('input');

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function getWorkspace(page: Page, url: string, projectId: string) {
  const response = await page.request.get(url + api + '/projects/' + projectId + '/workspace');
  expect(response.ok()).toBe(true);
  return await response.json() as ProjectWorkspaceResponse;
}

async function openDemo(page: Page, url: string) {
  const [bootstrap] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === api + '/bootstrap'),
    page.goto(url, { waitUntil: 'domcontentloaded' }),
  ]);
  expect(bootstrap.ok()).toBe(true);
  const boot = await bootstrap.json() as MvpBootstrapResponse;
  expect(boot).toMatchObject({ storageMode: 'sqlite', openRouterSettings: { apiKeyConfigured: false } });
  expect(boot.projects).toHaveLength(1);
  const projectId = boot.activeProjectId!;
  expect(boot.projects[0]).toMatchObject({ id: projectId, name: expect.stringContaining('Северный') });
  const ws = await getWorkspace(page, url, projectId);
  const scenario = ws.scenarios.find(s => s.id === ws.project.activeScenarioId)!;
  const baseline = ws.baselines.find(b => b.id === ws.project.baselineId)!;
  expect(scenario.latestSnapshot?.id).toBeTruthy();
  expect(baseline.snapshot.id).toBeTruthy();
  await nav(page, 'Экономика и сценарии').click();
  await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
  return { projectId, scenario, baseline };
}

async function checkDownload(page: Page, url: string, projectId: string, snapshotId: string, isBaseline: boolean) {
  const [response, download] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === api + '/projects/' + projectId + '/export'),
    page.waitForEvent('download'),
    xlsx(page).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({ sourceType: isBaseline ? 'baseline' : 'scenario', snapshotId });
  expect(response.headers()['x-export-snapshot-id']).toBe(snapshotId);
  const artifactId = response.headers()['x-export-artifact-id'];
  expect(artifactId).toBeTruthy();
  const path = await download.path();
  expect(path).toBeTruthy();
  expect(await download.failure()).toBeNull();
  const hash = createHash('sha256').update(await readFile(path!)).digest('hex');
  expect(response.headers()['x-export-sha256']).toBe(hash);
  const workspace = await getWorkspace(page, url, projectId);
  expect(workspace.exports.find(a => a.id === artifactId)).toMatchObject({ snapshotId, isBaseline, sha256: hash, fileName: download.suggestedFilename() });
  await expect(page.getByText(download.suggestedFilename(), { exact: true })).toBeVisible();
}

test('U02: immediate debounce status, stale A response and failed save; baseline available while scenario is blocked', async ({ page, localServer, browser }) => {
  const { projectId, scenario, baseline } = await openDemo(page, localServer.url);
  const putPath = api + '/scenarios/' + scenario.id;
  const a = '181001';
  const b = '182002';
  const bad = '183003';
  const arrivedA = gate();
  const releaseA = gate();
  const finishedA = gate();
  const arrivedBad = gate();
  const releaseBad = gate();
  const seen: string[] = [];
  await page.route('**' + putPath, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const value = String(route.request().postDataJSON().fixedOverhead);
    seen.push(value);
    if (value === a) {
      const realResponse = await route.fetch();
      expect(realResponse.ok()).toBe(true); // A really reaches and changes the isolated SQLite.
      arrivedA.release();
      await releaseA.promise;
      try { await route.fulfill({ response: realResponse }); }
      catch { /* AbortController can close A's browser-side request. */ }
      finally { finishedA.release(); }
    } else if (value === bad) {
      arrivedBad.release();
      await releaseBad.promise;
      await route.fulfill({ status: 500, json: { code: 'STORAGE_WRITE_ERROR', message: 'Синтетический отказ записи' } });
    } else await route.continue();
  });
  try {
    // Freeze page timers to prove the pending state is visible BEFORE the debounced HTTP request.
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await overhead(page).fill(a);
    await expect(pending(page)).toBeVisible();
    expect(seen).toEqual([]);
    await page.clock.runFor(250);
    await arrivedA.promise;
    await overhead(page).fill(b);
    await expect(pending(page)).toBeVisible();
    expect(seen).toEqual([a]);
    await page.clock.runFor(250);
    await page.clock.resume();
    // The B response is real. A's older HTTP response remains held until B is reflected on screen.
    await expect.poll(async () => (await getWorkspace(page, localServer.url, projectId)).scenarios.find(s => s.id === scenario.id)?.fixedOverhead).toBe(b);
    await expect(pending(page)).toHaveCount(0);
    await expect(overhead(page)).toHaveValue(b);
    await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();
    const savedB = (await getWorkspace(page, localServer.url, projectId)).scenarios.find(s => s.id === scenario.id)!;
    expect(savedB.latestSnapshot?.id).not.toBe(scenario.latestSnapshot?.id);
    releaseA.release();
    await finishedA.promise;
    await expect(overhead(page)).toHaveValue(b);
    await expect(pending(page)).toHaveCount(0);
    await expect(failed(page)).toHaveCount(0);

    await overhead(page).fill(bad);
    await expect(pending(page)).toBeVisible();
    await arrivedBad.promise;
    await nav(page, 'Экспорт ГПР').click();
    await scenarioSource(page).click();
    await expect(xlsx(page)).toBeDisabled();
    await expect(pdf(page)).toBeDisabled();
    await expect(pending(page)).toBeVisible();
    releaseBad.release();
    await expect(failed(page)).toBeVisible();
    await expect(pending(page)).toHaveCount(0);
    await expect(xlsx(page)).toBeDisabled();
    await expect(pdf(page)).toBeDisabled();
    // Failure is not a successful save. Baseline export remains available with its own immutable ID.
    await expect(page.getByText(/Сценарий сохранён|Изменения сохранены/)).toHaveCount(0);
    await baselineSource(page).click();
    await expect(xlsx(page)).toBeEnabled();
    await checkDownload(page, localServer.url, projectId, baseline.snapshot.id, true);
    await scenarioSource(page).click();
    await expect(failed(page)).toBeVisible();
    await expect(xlsx(page)).toBeDisabled();
    const ws = await getWorkspace(page, localServer.url, projectId);
    expect(ws.scenarios.find(s => s.id === scenario.id)).toEqual(savedB);
    expect(ws.baselines.find(b => b.id === baseline.id)).toEqual(baseline);
    await nav(page, 'Экономика и сценарии').click();
    await expect(overhead(page)).toHaveValue(bad);
    await expect(failed(page)).toBeVisible();
    await page.close();
    expect(await localServer.restart()).not.toBe(localServer.pid);
    const context = await browser.newContext({ locale: 'ru-RU' });
    try {
      const reopened = await context.newPage();
      await reopened.goto(localServer.url, { waitUntil: 'domcontentloaded' });
      await nav(reopened, 'Экономика и сценарии').click();
      await expect(overhead(reopened)).toHaveValue(b);
      await expect(failed(reopened)).toHaveCount(0);
      await expect(pending(reopened)).toHaveCount(0);
      const afterRestart = await getWorkspace(reopened, localServer.url, projectId);
      expect(afterRestart.scenarios.find(s => s.id === scenario.id)).toEqual(savedB);
    } finally { await context.close(); }
  } finally {
    releaseA.release();
    releaseBad.release();
  }
});

test('U04: stale preview returns 409 without a file, refresh uses exact saved snapshot, and restart restores the latest saved data', async ({ page, localServer, browser }) => {
  const { projectId, scenario, baseline } = await openDemo(page, localServer.url);
  const projectPath = api + '/projects/' + projectId;
  await nav(page, 'Экспорт ГПР').click();
  await scenarioSource(page).click();
  const preview = (p: Page, id: string) => p.getByText(id, { exact: true });
  await expect(preview(page, scenario.latestSnapshot!.id)).toBeVisible();
  // Second real client saves a newer scenario. Do not mock server conflict or export bytes.
  const savedResponse = await page.request.put(localServer.url + api + '/scenarios/' + scenario.id, { data: { fixedOverhead: '187654.32' } });
  expect(savedResponse.status()).toBe(200);
  const saved = await savedResponse.json() as ScenarioRecord;
  expect(saved.latestSnapshot?.id).not.toBe(scenario.latestSnapshot?.id);
  expect(saved.fixedOverhead).toBe('187654.32');
  const oldExports = (await getWorkspace(page, localServer.url, projectId)).exports;
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  const [conflict] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === projectPath + '/export'),
    xlsx(page).click(),
  ]);
  expect(conflict.status()).toBe(409);
  expect(conflict.request().postDataJSON()).toMatchObject({ snapshotId: scenario.latestSnapshot!.id });
  expect(await conflict.json()).toMatchObject({ code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: scenario.latestSnapshot!.id, currentSnapshotId: saved.latestSnapshot!.id });
  const refresh = page.getByRole('button', { name: /Обновить предпросмотр/ });
  await expect(refresh).toBeVisible();
  expect(downloads).toBe(0);
  expect((await getWorkspace(page, localServer.url, projectId)).exports).toEqual(oldExports);
  await refresh.click();
  await expect(preview(page, saved.latestSnapshot!.id)).toBeVisible();
  await checkDownload(page, localServer.url, projectId, saved.latestSnapshot!.id, false);
  expect(downloads).toBe(1);
  await page.close();
  expect(await localServer.restart()).not.toBe(localServer.pid);
  const context = await browser.newContext({ locale: 'ru-RU' });
  try {
    const reopened = await context.newPage();
    await reopened.goto(localServer.url, { waitUntil: 'domcontentloaded' });
    const ws = await getWorkspace(reopened, localServer.url, projectId);
    expect(ws.scenarios.find(s => s.id === scenario.id)).toEqual(saved);
    expect(ws.baselines.find(b => b.id === baseline.id)).toEqual(baseline);
    expect(ws.exports).toHaveLength(oldExports.length + 1);
    await nav(reopened, 'Экономика и сценарии').click();
    await expect(overhead(reopened)).toHaveValue(saved.fixedOverhead);
    await expect(failed(reopened)).toHaveCount(0);
    await expect(pending(reopened)).toHaveCount(0);
    await nav(reopened, 'Экспорт ГПР').click();
    await scenarioSource(reopened).click();
    await expect(preview(reopened, saved.latestSnapshot!.id)).toBeVisible();
    await expect(xlsx(reopened)).toBeEnabled();
  } finally { await context.close(); }
});

test('U02 R3: approval from a stale preview returns conflict without creating a baseline, then displays the saved revision', async ({ page, localServer }) => {
  const { projectId, scenario } = await openDemo(page, localServer.url);
  const projectPath = api + '/projects/' + projectId;
  const before = await getWorkspace(page, localServer.url, projectId);
  const oldSnapshotId = scenario.latestSnapshot!.id;
  const approve = page.getByRole('button', { name: 'Зафиксировать базовый план', exact: true });
  const prelim = page.getByLabel(/Подтверждаю допущения/);
  if (await prelim.count()) await prelim.check();
  // An independent client's real edit occurs after the first page loaded the scenario.
  const newerResponse = await page.request.put(localServer.url + api + '/scenarios/' + scenario.id, { data: { fixedOverhead: '192837.46' } });
  expect(newerResponse.status()).toBe(200);
  const newer = await newerResponse.json() as ScenarioRecord;
  expect(newer.latestSnapshot!.id).not.toBe(oldSnapshotId);
  await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
  const [conflict] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === projectPath + '/baselines'), approve.click(),
  ]);
  expect(conflict.request().postDataJSON()).toMatchObject({ scenarioId: scenario.id, snapshotId: oldSnapshotId });
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: 'SNAPSHOT_CONFLICT', requestedSnapshotId: oldSnapshotId, currentSnapshotId: newer.latestSnapshot!.id });
  await expect(page.getByText(/Снимок сценария изменился.*Предпросмотр обновлён.*Проверьте новую редакцию/)).toBeVisible();
  await expect(page.getByText(/Базовый план утверждён и сохранён как неизменяемый снимок/)).toHaveCount(0);
  await expect(overhead(page)).toHaveValue('192837.46');
  const after = await getWorkspace(page, localServer.url, projectId);
  expect(after.baselines).toEqual(before.baselines);
  expect(after.project.baselineId).toBe(before.project.baselineId);
  await nav(page, 'Экспорт ГПР').click();
  await scenarioSource(page).click();
  await expect(page.getByText(newer.latestSnapshot!.id, { exact: true })).toBeVisible();
});

test('U02 R3: a selected non-first project and its saved scenario survive a server restart and fresh browser context', async ({ page, localServer, browser }) => {
  const { url } = localServer;
  const initialBoot = await (await page.request.get(url + api + '/bootstrap')).json() as MvpBootstrapResponse;
  const create = await page.request.post(url + api + '/projects', { data: {
    name: 'Другой синтетический объект R3', code: 'SYN-R3-OTHER', taxBasis: 'without_vat', defaultSupplyMode: 'works_only',
    workWeekDays: 5, plannedStartDate: '2027-02-01', contractualFinishDate: '2027-06-01',
  } });
  expect(create.status()).toBe(201);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const switcher = (p: Page) => p.getByText('Активный объект', { exact: true }).locator('..').getByRole('combobox');
  const boot = await (await page.request.get(url + api + '/bootstrap')).json() as MvpBootstrapResponse;
  expect(boot.projects).toHaveLength(initialBoot.projects.length + 1);
  const first = boot.projects[0];
  const target = boot.projects[1];
  expect(first.id).not.toBe(target.id);
  // Explicitly open another project first, then select the non-first object.
  await switcher(page).selectOption(first.id);
  await expect(page.getByRole('heading', { name: first.name, exact: true })).toBeVisible();
  await switcher(page).selectOption(target.id);
  await expect(page.getByRole('heading', { name: target.name, exact: true })).toBeVisible();
  await nav(page, 'Экономика и сценарии').click();
  await page.getByPlaceholder('Название нового сценария…').fill('Контрольный сценарий R3');
  const [cloneResponse] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === api + '/projects/' + target.id + '/scenarios' && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Клонировать сценарий', exact: true }).click(),
  ]);
  expect(cloneResponse.status()).toBe(201);
  const clone = await cloneResponse.json() as ScenarioRecord;
  await expect(page.getByRole('row').filter({ has: page.getByText(clone.name, { exact: true }) }).getByRole('button', { name: 'Активен', exact: true })).toBeVisible();
  await overhead(page).fill('35467.89');
  await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();
  const before = await getWorkspace(page, url, target.id);
  const scenario = before.scenarios.find(s => s.id === clone.id)!;
  expect(scenario.fixedOverhead).toBe('35467.89');
  expect(before.project.activeScenarioId).toBe(clone.id);
  const id = scenario.latestSnapshot!.id;
  await page.close();
  expect(await localServer.restart()).not.toBe(localServer.pid);
  const context = await browser.newContext({ locale: 'ru-RU' });
  try {
    const reopened = await context.newPage();
    await reopened.goto(url, { waitUntil: 'domcontentloaded' });
    // Do not manually choose project or scenario: this must already be the restored selection.
    await expect(switcher(reopened)).toHaveValue(target.id);
    await expect(reopened.getByRole('heading', { name: target.name, exact: true })).toBeVisible();
    await nav(reopened, 'Экономика и сценарии').click();
    await expect(overhead(reopened)).toHaveValue('35467.89');
    await expect(reopened.getByRole('row').filter({ has: reopened.getByText(clone.name, { exact: true }) }).getByRole('button', { name: 'Активен', exact: true })).toBeVisible();
    await nav(reopened, 'Экспорт ГПР').click();
    if (await scenarioSource(reopened).count()) await scenarioSource(reopened).click();
    await expect(reopened.getByText(id, { exact: true })).toBeVisible();
    const after = await getWorkspace(reopened, url, target.id);
    expect(after.project.activeScenarioId).toBe(clone.id);
    expect(after.scenarios.find(s => s.id === clone.id)).toEqual(scenario);
  } finally { await context.close(); }
});

test('U04 R3: truncated long calendar blocks daily and workforce output but allows complete contractual monthly Gantt', async ({ page, localServer }) => {
  const { url } = localServer;
  const { projectId, scenario } = await openDemo(page, url);
  // The actual engine caps daily load at five years. A six-year contractual
  // window remains representable as months, but must not claim full manpower.
  const farEnd = `${Number(scenario.plannedStartDate.slice(0, 4)) + 6}-01-01`;
  const save = await page.request.put(url + api + '/scenarios/' + scenario.id, { data: { contractualFinishDate: farEnd } });
  expect(save.status()).toBe(200);
  const saved = await save.json() as ScenarioRecord;
  const snapshot = saved.latestSnapshot!;
  expect(snapshot.schedule.dailyLoadTruncated).toBe(true);
  expect(snapshot.schedule.dailyLoad.at(-1)!.date < farEnd).toBe(true);
  expect(snapshot.schedule.monthsAxis.at(-1)).toBe(farEnd.slice(0, 7));
  const before = (await getWorkspace(page, url, projectId)).exports;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await nav(page, 'Экспорт ГПР').click();
  await scenarioSource(page).click();
  const scale = page.getByText('Масштаб', { exact: true }).locator('..').getByRole('combobox');
  const mode = page.getByText('Вид документа', { exact: true }).locator('..').getByRole('combobox');
  await expect(page.getByText(snapshot.id, { exact: true })).toBeVisible();
  await mode.selectOption('contract');
  await scale.selectOption('days');
  await expect(page.getByText(/нет полного календаря для масштаба «Дни» или «Недели».*Выберите масштаб «Месяцы»/)).toBeVisible();
  await expect(xlsx(page)).toBeDisabled();
  await expect(pdf(page)).toBeDisabled();
  await scale.selectOption('weeks');
  await expect(xlsx(page)).toBeDisabled();
  await expect(pdf(page)).toBeDisabled();
  expect((await getWorkspace(page, url, projectId)).exports).toEqual(before);
  await scale.selectOption('months');
  await expect(page.getByText(/нет полного календаря для масштаба/)).toHaveCount(0);
  await expect(xlsx(page)).toBeEnabled();
  await expect(pdf(page)).toBeEnabled();
  await checkDownload(page, url, projectId, snapshot.id, false);
  const after = (await getWorkspace(page, url, projectId)).exports;
  expect(after).toHaveLength(before.length + 1);
  await mode.selectOption('production');
  await expect(scale).toHaveValue('months');
  await expect(page.getByText(/не содержит данных о численности за весь период.*Доступен договорной график/)).toBeVisible();
  await expect(xlsx(page)).toBeDisabled();
  await expect(pdf(page)).toBeDisabled();
  expect((await getWorkspace(page, url, projectId)).exports).toEqual(after);
});

test('U02: switching scenario cancels the debounce and switching project aborts the in-flight response', async ({ page, localServer }) => {
  const { projectId, scenario } = await openDemo(page, localServer.url);
  const initial = await getWorkspace(page, localServer.url, projectId);
  const target = initial.scenarios.find(s => s.id !== scenario.id)!;
  const created = await page.request.post(localServer.url + api + '/projects', { data: {
    name: 'Синтетический объект переключения', code: 'SYN-SWITCH', taxBasis: 'without_vat', defaultSupplyMode: 'works_only',
    plannedStartDate: '2027-03-01', contractualFinishDate: '2027-03-19', workWeekDays: 5,
  } });
  expect(created.status()).toBe(201);
  const second = (await created.json()) as { project: { id: string }; scenario: ScenarioRecord };
  await page.reload({ waitUntil: 'domcontentloaded' });
  const projectSwitcher = page.getByText('Активный объект', { exact: true }).locator('..').getByRole('combobox');
  await projectSwitcher.selectOption(projectId);
  await nav(page, 'Экономика и сценарии').click();
  await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
  const writes: string[] = [];
  const targetArrived = gate();
  const releaseTarget = gate();
  const finishedTarget = gate();
  let persistedTarget: ScenarioRecord | null = null;
  await page.route('**' + api + '/scenarios/*', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    writes.push(id);
    if (id !== target.id) return route.continue();
    const real = await route.fetch();
    expect(real.ok()).toBe(true);
    persistedTarget = await real.json() as ScenarioRecord;
    targetArrived.release();
    await releaseTarget.promise;
    try { await route.fulfill({ response: real }); }
    catch { /* The browser should abort this now-obsolete response. */ }
    finally { finishedTarget.release(); }
  });
  try {
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await overhead(page).fill('184444');
    await expect(pending(page)).toBeVisible();
    expect(writes).toEqual([]);
    const targetRow = page.getByRole('row').filter({ has: page.getByText(target.name, { exact: true }) });
    await targetRow.getByRole('button', { name: 'Выбрать', exact: true }).click();
    await expect(targetRow.getByRole('button', { name: 'Активен', exact: true })).toBeVisible();
    await page.clock.runFor(250);
    await page.clock.resume();
    await expect(pending(page)).toHaveCount(0);
    await expect(overhead(page)).toHaveValue(target.fixedOverhead);
    await expect.poll(async () => (await getWorkspace(page, localServer.url, projectId)).project.activeScenarioId).toBe(target.id);
    expect(writes).toEqual([]); // The original scenario never sent a PUT.
    expect((await getWorkspace(page, localServer.url, projectId)).scenarios.find(s => s.id === scenario.id)).toEqual(scenario);

    await overhead(page).fill('185555');
    await expect(pending(page)).toBeVisible();
    await targetArrived.promise;
    const abort = page.waitForEvent('requestfailed', { predicate: r => r.method() === 'PUT' && r.url().endsWith('/scenarios/' + target.id) });
    await projectSwitcher.selectOption(second.project.id);
    await abort;
    releaseTarget.release();
    await finishedTarget.promise;
    await nav(page, 'Экономика и сценарии').click();
    await expect(overhead(page)).toHaveValue(second.scenario.fixedOverhead);
    await expect(projectSwitcher).toHaveValue(second.project.id);
    await expect(pending(page)).toHaveCount(0);
    await expect(failed(page)).toHaveCount(0);
    expect(writes).toEqual([target.id]);
    const secondWs = await getWorkspace(page, localServer.url, second.project.id);
    expect(secondWs.scenarios).toEqual([second.scenario]);
    // Aborting a response is not a rollback: the real target PUT already committed before switching.
    const firstWs = await getWorkspace(page, localServer.url, projectId);
    expect(firstWs.scenarios.find(s => s.id === target.id)).toEqual(persistedTarget);
    expect(persistedTarget).toMatchObject({ fixedOverhead: '185555' });
  } finally { releaseTarget.release(); }
});

test('U02: clone locks the old editor until the committed selection reaches the UI', async ({ page, localServer }) => {
  const { projectId, scenario } = await openDemo(page, localServer.url);
  const arrived = gate();
  const release = gate();
  const path = api + '/projects/' + projectId + '/workspace';
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith(api + '/scenarios/')) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await page.route('**' + path, async route => {
    const response = await route.fetch();
    const real = await response.json() as ProjectWorkspaceResponse;
    if (real.project.activeScenarioId !== scenario.id) {
      arrived.release();
      await release.promise;
    }
    await route.fulfill({ response });
  });
  try {
    const cloneButton = page.getByRole('button', { name: 'Клонировать сценарий', exact: true });
    await cloneButton.click();
    await arrived.promise;
    const server = await getWorkspace(page, localServer.url, projectId);
    const clone = server.scenarios.find(s => s.id === server.project.activeScenarioId)!;
    expect(clone.id).not.toBe(scenario.id);
    await expect(page.getByText(/Создаётся и открывается копия сценария/)).toBeVisible();
    await expect(overhead(page)).toBeDisabled();
    await expect(cloneButton).toBeDisabled();
    await expect(nav(page, 'Работы')).toBeDisabled();
    await overhead(page).evaluate((input: HTMLInputElement) => input.focus());
    await expect(overhead(page)).not.toBeFocused();
    await page.keyboard.type('271828'); // physical keyboard events cannot reach the locked original
    await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
    expect(writes).toEqual([]);
    release.release();
    await expect(overhead(page)).toBeEnabled();
    const activeRow = page.getByRole('row').filter({ has: page.getByText(clone.name, { exact: true }) });
    await expect(activeRow.getByRole('button', { name: 'Активен', exact: true })).toBeVisible();
    await overhead(page).fill('271828');
    await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();
    expect(writes).toEqual([api + '/scenarios/' + clone.id]);
    const updated = await getWorkspace(page, localServer.url, projectId);
    expect(updated.project.activeScenarioId).toBe(clone.id);
    expect(updated.scenarios.find(s => s.id === scenario.id)).toEqual(scenario);
    expect(updated.scenarios.find(s => s.id === clone.id)?.fixedOverhead).toBe('271828');
    expect(await localServer.restart()).not.toBe(localServer.pid);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await nav(page, 'Экономика и сценарии').click();
    await expect(overhead(page)).toHaveValue('271828');
  } finally { release.release(); }
});

test('U02: freeze locks the editor from the initiating click through the delayed real response', async ({ page, localServer }) => {
  const { projectId, scenario } = await openDemo(page, localServer.url);
  const arrived = gate();
  const release = gate();
  const path = api + '/scenarios/' + scenario.id + '/freeze';
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith(api + '/scenarios/')) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await page.route('**' + path, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    arrived.release();
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Зафиксировать', exact: true }).click();
    await arrived.promise;
    const committed = await getWorkspace(page, localServer.url, projectId);
    expect(committed.scenarios.find(s => s.id === scenario.id)?.isFrozen).toBe(true);
    await expect(page.getByText(/Фиксируется сценарий/)).toBeVisible();
    await expect(overhead(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Клонировать сценарий', exact: true })).toBeDisabled();
    await expect(page.getByText('Изменения сохранены', { exact: true })).toHaveCount(0);
    await overhead(page).evaluate((input: HTMLInputElement) => input.focus());
    await expect(overhead(page)).not.toBeFocused();
    await page.keyboard.type('314159');
    expect(writes).toEqual([]);
    await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
    release.release();
    await expect(page.getByText(/Фиксируется сценарий/)).toHaveCount(0);
    await expect(overhead(page)).toBeDisabled();
    await expect(page.getByText(/Сценарий зафиксирован \(неизменяем\)/)).toBeVisible();
    expect(writes).toEqual([]);
    await expect(overhead(page)).toHaveValue(scenario.fixedOverhead);
    expect((await getWorkspace(page, localServer.url, projectId)).scenarios.find(s => s.id === scenario.id)).toEqual(committed.scenarios.find(s => s.id === scenario.id));
  } finally { release.release(); }
});
