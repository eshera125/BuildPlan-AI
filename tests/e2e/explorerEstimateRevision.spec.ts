import { expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import type {
  EstimateVersion, ProjectRecord, ProjectWorkspaceResponse, ScenarioExploreResponse, ScenarioRecord, WorkbookPreviewResponse,
} from '../../src/shared/mvpContracts';
import { test } from './localServer';

const lineName = 'Монтаж синтетической стойки U02';
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const search = (page: Page) => page.getByRole('button', { name: 'Перебрать варианты', exact: true });
const apply = (page: Page) => page.getByRole('button', { name: 'Применить', exact: true });
const confirmed = (page: Page) => page.getByText('Подтверждён', { exact: true });
const refresh = (page: Page) => page.getByRole('button', { name: 'Пересчитать по текущей смете', exact: true });

async function setup(page: Page, url: string) {
  const api = url + '/api/v1/mvp';
  const created = await page.request.post(api + '/projects', { data: {
    name: 'Синтетика: редакция исходной сметы', code: 'SYN-EST-REV', plannedStartDate: '2027-02-01',
    contractualFinishDate: '2027-05-01', workWeekDays: 5, taxBasis: 'without_vat', defaultSupplyMode: 'works_only',
  } });
  expect(created.status()).toBe(201);
  const { project, scenario } = await created.json() as { project: ProjectRecord; scenario: ScenarioRecord };
  const projectUrl = api + '/projects/' + project.id;
  const scenarioUrl = api + '/scenarios/' + scenario.id;
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Участок');
  sheet.addRow(['Код', 'Наименование', 'Ед. изм.', 'Количество', 'Цена работ', 'Сумма работ']);
  sheet.addRow(['Л-1', lineName, 'м', 200, 50, 10000]);
  const upload = await page.request.post(projectUrl + '/import/upload', { multipart: {
    file: { name: 'synthetic-draft.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await book.xlsx.writeBuffer()) },
  } });
  expect(upload.status()).toBe(201);
  const source = await upload.json() as WorkbookPreviewResponse;
  const imported = await page.request.post(projectUrl + '/import/confirm', { data: {
    sourceFileId: source.sourceFile.id, label: 'Черновая смета U02', taxBasis: 'without_vat',
    defaultSupplyMode: 'works_only', profile: source.sheets[0].suggestedProfile,
  } });
  expect(imported.status()).toBe(201);
  const version = await imported.json() as EstimateVersion;
  expect(version.status).toBe('draft');
  const gen = await page.request.post(scenarioUrl + '/generate-from-estimate', { data: { estimateVersionId: version.id } });
  expect(gen.status()).toBe(200);
  const generated = await gen.json() as ScenarioRecord;
  const pool = generated.resourcePools.find(p => p.name === 'Бригады ЭОМ (сделка)')!;
  const initial = await page.request.put(scenarioUrl, { data: {
    resourcePools: [{ ...pool, availableCrews: 1 }],
    operations: generated.operations.map(o => ({ ...o, resourcePoolId: pool.id, crewSize: 3, assignedCrews: 1,
      normPerShift: '100', normSource: 'confirmed', internalPieceRate: '20', pieceRateSource: 'confirmed', paymentMode: 'piecework' })),
    fixedOverhead: '0', monthlyOverhead: '0', reservePct: '0', targetMarginPct: '20',
  } });
  expect(initial.status()).toBe(200);
  const saved = await initial.json() as ScenarioRecord;
  expect(saved.latestSnapshot?.isComplete).toBe(true);
  const selected = await page.request.put(api + '/settings/active-project', { data: { projectId: project.id } });
  expect(selected.status()).toBe(204);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return { saved, version, scenarioUrl, workspaceUrl: projectUrl + '/workspace', linesUrl: api + '/estimate-versions/' + version.id + '/lines' };
}

async function economics(page: Page) {
  await nav(page, 'Экономика и сценарии').click();
  await page.getByRole('combobox').filter({ has: page.locator('option[value="fixed_budget"]') }).selectOption('fixed_budget');
}

async function run(page: Page, scenarioUrl: string) {
  const [response] = await Promise.all([page.waitForResponse(r => r.url() === scenarioUrl + '/explore'), search(page).click()]);
  expect(response.status()).toBe(200);
  return { query: response.request().postDataJSON(), result: await response.json() as ScenarioExploreResponse & { snapshotId: string } };
}

async function changeRow(page: Page, linesUrl: string, type: 'work' | 'ignored') {
  await nav(page, 'Смета').click();
  const select = page.getByRole('row').filter({ hasText: lineName }).getByRole('combobox').filter({ has: page.locator('option[value="ignored"]') });
  const [response] = await Promise.all([page.waitForResponse(r => r.url() === linesUrl), select.selectOption(type)]);
  expect(response.status()).toBe(200);
  await expect(select).toHaveValue(type);
  return await response.json() as EstimateVersion;
}

async function workspace(page: Page, url: string) {
  const response = await page.request.get(url);
  expect(response.status()).toBe(200);
  return await response.json() as ProjectWorkspaceResponse;
}

test('U02: changing a draft in a second tab retires the confirmed rows and the old candidate cannot write to SQLite', async ({ page, context, localServer }) => {
  const { saved, version, scenarioUrl, workspaceUrl, linesUrl } = await setup(page, localServer.url);
  const other = await context.newPage();
  await other.goto(localServer.url);
  await economics(page);
  const a = await run(page, scenarioUrl);
  expect(a.result.snapshotId).toBe(saved.latestSnapshot!.id);
  await expect(confirmed(page)).toHaveCount(3);
  const p = saved.resourcePools[0];
  const crews = a.result.candidates.find(c => c.poolCrews[p.id] === 2)!.poolCrews[p.id];
  const candidate = { snapshotId: a.result.snapshotId,
    resourcePools: [{ ...p, availableCrews: crews }],
    operations: saved.operations.map(op => ({ ...op, assignedCrews: crews })),
  };
  // Delay only delivery of the authoritative new workspace to the first tab.
  // Its confirmed rows must disappear on the edit notification itself.
  let arrived!: () => void, release!: () => void;
  const received = new Promise<void>(resolve => { arrived = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(workspaceUrl, async route => {
    const real = await route.fetch();
    const body = await real.json() as ProjectWorkspaceResponse;
    if (body.estimateVersions.find(v => v.id === version.id)?.lines.some(l => l.description === lineName && l.rowType === 'ignored')) {
      arrived();
      await hold;
    }
    await route.fulfill({ response: real });
  });
  try {
    const changed = await changeRow(other, linesUrl, 'ignored');
    expect(changed.id).toBe(version.id); // same version ID, different inputs
    expect(changed.reconciliation.computedContractTotal).toBe('0.00');
    await received;
    await expect(page.getByText('Проверяется новая редакция сметы…', { exact: true })).toBeVisible();
    await expect(confirmed(page)).toHaveCount(0);
    await expect(apply(page)).toHaveCount(0);
    await expect(search(page)).toBeDisabled();
  } finally { release(); }
  for (const response of [await page.request.put(scenarioUrl, { data: candidate }),
    await page.request.post(scenarioUrl + '/explore', { data: a.query })]) {
    expect(response.status()).toBe(409);
    expect((await response.json()).code).toBe('ESTIMATE_REVISION_CONFLICT');
  }
  await expect(confirmed(page)).toHaveCount(0);
  await expect(apply(page)).toHaveCount(0);
  await expect(search(page)).toBeDisabled();
  await expect(refresh(page)).toBeEnabled();

  await localServer.restart(); // reopen the real, isolated SQLite, not just the in-process store
  const persisted = await workspace(page, workspaceUrl);
  expect(persisted.scenarios.find(s => s.id === saved.id)).toEqual(saved); // pools, ops, snapshot, updatedAt
  expect(persisted.estimateVersions.find(v => v.id === version.id)?.lines.find(l => l.description === lineName)?.rowType).toBe('ignored');
  const [recalc] = await Promise.all([page.waitForResponse(r => r.url() === scenarioUrl), refresh(page).click()]);
  expect(recalc.status()).toBe(200);
  const b = await recalc.json() as ScenarioRecord;
  expect(b.resourcePools).toEqual(saved.resourcePools);
  expect(b.operations).toEqual(saved.operations);
  expect(b.latestSnapshot!.id).not.toBe(a.result.snapshotId);
  expect(b.latestSnapshot!.isComplete).toBe(false);
  const fresh = await run(page, scenarioUrl);
  expect(fresh.result.snapshotId).toBe(b.latestSnapshot!.id);
  expect(fresh.result.confirmedFeasibleCount).toBe(0);
  expect(fresh.result.preliminaryFeasibleCount).toBe(3);
  await expect(confirmed(page)).toHaveCount(0);
});

test('U02: re-including an estimate line in one tab never confirms a candidate under the old incomplete snapshot', async ({ page, localServer }) => {
  const { saved, version, scenarioUrl, workspaceUrl, linesUrl } = await setup(page, localServer.url);
  await changeRow(page, linesUrl, 'ignored');
  const calc = await page.request.put(scenarioUrl, { data: {} });
  expect(calc.status()).toBe(200);
  const incomplete = await calc.json() as ScenarioRecord;
  expect(incomplete.latestSnapshot!.isComplete).toBe(false);
  await page.reload();
  await economics(page);
  const old = await run(page, scenarioUrl);
  expect(old.result.confirmedFeasibleCount).toBe(0);
  expect(old.query.snapshotId).toBe(incomplete.latestSnapshot!.id);
  expect(old.result.preliminaryFeasibleCount).toBe(3);
  const changed = await changeRow(page, linesUrl, 'work');
  expect(changed.id).toBe(version.id);
  expect(changed.reconciliation.computedContractTotal).toBe('10000.00');
  await economics(page);
  const replay = await page.request.post(scenarioUrl + '/explore', { data: old.query }); // byte-equivalent search inputs
  expect(replay.status()).toBe(409);
  expect((await replay.json()).code).toBe('ESTIMATE_REVISION_CONFLICT');
  await expect(search(page)).toBeDisabled();
  await expect(confirmed(page)).toHaveCount(0);
  await expect(apply(page)).toHaveCount(0);
  await localServer.restart();
  expect((await workspace(page, workspaceUrl)).scenarios.find(s => s.id === saved.id)).toEqual(incomplete);
  await refresh(page).click();
  const next = await run(page, scenarioUrl);
  expect(next.result.snapshotId).not.toBe(old.result.snapshotId);
  expect(next.result.confirmedFeasibleCount).toBe(3);
  await expect(confirmed(page)).toHaveCount(3);
  const identical = await page.request.put(linesUrl, { data: { lines: changed.lines } });
  expect(identical.status()).toBe(200);
  expect((await identical.json() as EstimateVersion).linesRevision).toBe(changed.linesRevision);
  const sameInputs = await page.request.post(scenarioUrl + '/explore', { data: next.query });
  expect(sameInputs.status()).toBe(200);
  expect((await sameInputs.json()).snapshotId).toBe(next.result.snapshotId);
});

test('U02: missed tab notification cannot authorize a candidate, even when the estimate total stays the same', async ({ page, localServer }) => {
  const { saved, version, scenarioUrl, workspaceUrl, linesUrl } = await setup(page, localServer.url);
  await economics(page);
  const a = await run(page, scenarioUrl);
  await expect(confirmed(page)).toHaveCount(3);
  const cand = a.result.candidates.find(c => c.poolCrews[saved.resourcePools[0].id] === 2)!;

  // A separate HTTP client does not send browser notifications. Change an
  // engine input that is NOT part of the normalized export's projected columns.
  const edit = await page.request.put(linesUrl, { data: { lines: version.lines.map(line =>
    line.description === lineName ? { ...line, missingCachedValue: true } : line) } });
  expect(edit.status()).toBe(200);
  expect((await edit.json() as EstimateVersion).reconciliation.computedContractTotal).toBe('10000.00');
  const row = page.getByRole('row').filter({ hasText: cand.poolSummary });
  const [refusal] = await Promise.all([page.waitForResponse(r => r.url() === scenarioUrl && r.request().method() === 'PUT'),
    row.getByRole('button', { name: 'Применить', exact: true }).click()]);
  expect(refusal.status()).toBe(409);
  expect((await refusal.json()).code).toBe('ESTIMATE_REVISION_CONFLICT');
  await expect(page.getByText(/Смета изменилась, вариант не применён/)).toBeVisible();
  await expect(confirmed(page)).toHaveCount(0);
  await expect(apply(page)).toHaveCount(0);
  await localServer.restart();
  expect((await workspace(page, workspaceUrl)).scenarios.find(s => s.id === saved.id)).toEqual(saved);

  // Recalculate with the same crew; the missing cached amount still prevents confirmation.
  await refresh(page).click();
  const b = await run(page, scenarioUrl);
  expect(b.result.snapshotId).not.toBe(a.result.snapshotId);
  expect(b.result.confirmedFeasibleCount).toBe(0);
  expect(b.result.preliminaryFeasibleCount).toBe(3);
  expect((await page.request.put(linesUrl, { data: { lines: version.lines } })).status()).toBe(200);
  const [deniedSearch] = await Promise.all([page.waitForResponse(r => r.url() === scenarioUrl + '/explore'), search(page).click()]);
  expect(deniedSearch.status()).toBe(409);
  await expect(search(page)).toBeDisabled();
  await expect(apply(page)).toHaveCount(0);
  await expect(refresh(page)).toBeEnabled();
  expect((await workspace(page, workspaceUrl)).scenarios.find(s => s.id === saved.id)?.latestSnapshot?.id).toBe(b.result.snapshotId);
});
