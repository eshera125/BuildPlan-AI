import { expect, type Page } from '@playwright/test';
import ExcelJS from 'exceljs';
import type { EstimateVersion, ProjectRecord, ProjectWorkspaceResponse, ScenarioExploreResponse, ScenarioRecord, WorkbookPreviewResponse } from '../../src/shared/mvpContracts';
import { test } from './localServer';

const api = '/api/v1/mvp';
const runButton = (page: Page) => page.getByRole('button', { name: 'Перебрать варианты', exact: true });
const applyButtons = (page: Page) => page.getByRole('button', { name: 'Применить', exact: true });
const confirmed = (page: Page) => page.getByText('Подтверждён', { exact: true });
const overhead = (page: Page) => page.getByText('Накладные фикс., ₽', { exact: true }).locator('..').locator('input');
const margin = (page: Page) => page.getByPlaceholder('Маржа %');
const saved = (page: Page) => page.getByText('Изменения сохранены', { exact: true });

function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

async function setup(page: Page, url: string) {
  const created = await page.request.post(url + api + '/projects', { data: {
    name: 'Синтетический объект подбора', code: 'SYN-EXPLORE',
    plannedStartDate: '2028-01-10', contractualFinishDate: '2028-03-31', workWeekDays: 5,
    taxBasis: 'without_vat', defaultSupplyMode: 'contractor_supplied',
  } });
  expect(created.status()).toBe(201);
  const { project, scenario } = await created.json() as { project: ProjectRecord; scenario: ScenarioRecord };
  const scenarioPath = api + '/scenarios/' + scenario.id;
  const selected = await page.request.put(url + api + '/settings/active-project', { data: { projectId: project.id } });
  expect(selected.status()).toBe(204);
  const initialized = await page.request.put(url + scenarioPath, { data: {
    fronts: [{ id: 'f', code: '1', name: 'Зона 1', releaseDate: null, maxCrews: 3, zone: '1', notes: '' }],
    resourcePools: [{
      id: 'p', name: 'Монтаж', trade: 'Монтажники', crewSize: 2, paymentMode: 'piecework', availableCrews: 1,
      monthlySalaryPerWorker: null, defaultPieceRate: '100', availabilityStart: null, availabilityEnd: null,
      applicableWorkTypeIds: [], notes: '',
    }],
    operations: [{
      id: 'op', code: '1.1', section: 'Монтаж', groupLabel: 'Проверочная группа', label: 'Проверочная операция',
      workTypeId: null, trade: 'Монтажники', frontId: 'f', unit: 'м', volume: '100', allocations: [],
      normPerShift: '20', normSource: 'confirmed', crewSize: 2, shiftHours: '8', efficiencyFactor: '1',
      maxCrewsByFront: 3, resourcePoolId: 'p', assignedCrews: 1, paymentMode: 'piecework',
      internalPieceRate: '100', pieceRateSource: 'confirmed', monthlySalaryPerWorker: null, supplyMode: 'works_only',
      contractWorkTotal: '1000000', contractMaterialTotal: '0', contractCombinedTotal: '0',
      informationalCustomerMaterial: null, internalMaterialPurchaseCost: '0', materialCostSource: 'confirmed',
      milestoneIds: [], notes: '',
    }],
    dependencies: [], milestones: [], fixedOverhead: '100000', monthlyOverhead: '0',
    reservePct: '0', otherDirectCost: '0', targetMarginPct: '20',
  } });
  expect(initialized.status()).toBe(200);
  const revisionA = await initialized.json() as ScenarioRecord;
  expect(revisionA.latestSnapshot?.isComplete).toBe(true);
  expect(revisionA.latestSnapshot?.economics.costTotal).toBe('110000.00');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.getByRole('navigation').getByRole('button', { name: 'Экономика и сценарии', exact: true }).click();
  await page.getByRole('combobox').filter({ has: page.locator('option[value="fixed_budget"]') }).selectOption('fixed_budget');
  await expect(overhead(page)).toHaveValue('100000');
  await expect(margin(page)).toHaveValue('20');
  return { scenarioPath, explorePath: scenarioPath + '/explore', revisionA, projectId: project.id };
}

async function getScenario(page: Page, url: string, projectId: string, scenarioId: string) {
  const response = await page.request.get(url + api + '/projects/' + projectId + '/workspace');
  expect(response.ok()).toBe(true);
  const workspace = await response.json() as ProjectWorkspaceResponse;
  const current = workspace.scenarios.find(s => s.id === scenarioId);
  expect(current).toBeTruthy();
  return current!;
}

async function assertOldGone(page: Page) {
  await expect(confirmed(page)).toHaveCount(0);
  await expect(applyButtons(page)).toHaveCount(0);
}

// route.fulfill completes at the network boundary; inspect the DOM after the
// browser has also had a chance to dispatch the response and paint React's update.
const nextPaint = (page: Page) => page.evaluate(() => new Promise<void>(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function explore(page: Page, explorePath: string) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === explorePath && r.request().method() === 'POST'),
    runButton(page).click(),
  ]);
  expect(response.ok()).toBe(true);
  const result = await response.json() as ScenarioExploreResponse;
  await expect(runButton(page)).toBeEnabled();
  return { response, result };
}

async function assertA(page: Page, result: ScenarioExploreResponse) {
  expect(result.confirmedFeasibleCount).toBe(3);
  expect(result.candidates[0].costTotal).toBe('110000.00');
  expect(result.candidates[0].marginPct).toBe('89.00');
  await expect(confirmed(page)).toHaveCount(3);
  await expect(applyButtons(page).first()).toBeEnabled();
}

async function setupLinked(page: Page, url: string) {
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
  sheet.addRow(['Л-1', 'Монтаж синтетической стойки U02', 'м', 200, 50, 10000]);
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


// Native browser focus can be omitted in a headless run; explicitly dispatch
// the same event on which the application's background revision check relies.
const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')));

for (const delayed of [false, true]) {
  test(`U02 workspace sync: unlinked scenario saved in another tab retires ${delayed ? 'delayed A' : 'shown A'} during refresh`, async ({ page, context, browser, localServer }) => {
    const { url } = localServer;
    const { revisionA, projectId, scenarioPath, explorePath } = await setup(page, url);
    expect(revisionA.estimateVersionId).toBeNull();
    const workspacePath = api + '/projects/' + projectId + '/workspace';
    // Different browser contexts cannot exchange BroadcastChannel messages.
    // The second order must rely on returning focus, not on notifications.
    const otherContext = delayed ? await browser.newContext() : context;
    const aArrived = gate(), aRelease = gate(), aFinished = gate();
    const bArrived = gate(), bRelease = gate();
    try {
      const other = await otherContext.newPage();
      await other.goto(url);
      await other.getByRole('navigation').getByRole('button', { name: 'Экономика и сценарии', exact: true }).click();
      await expect(overhead(other)).toHaveValue('100000');
      await page.bringToFront();

      let realA: ScenarioExploreResponse | undefined;
      if (delayed) {
        await page.route('**' + explorePath, async route => {
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          realA = await response.json() as ScenarioExploreResponse;
          aArrived.release();
          await aRelease.promise;
          try { await route.fulfill({ response }); }
          catch { /* An obsolete browser request may already have been aborted. */ }
          finally { aFinished.release(); }
        });
      }
      if (delayed) {
        await runButton(page).click();
        await aArrived.promise;
        expect(realA?.confirmedFeasibleCount).toBe(3);
        expect(realA).toMatchObject({ snapshotId: revisionA.latestSnapshot?.id });
      } else {
        const a = await explore(page, explorePath);
        await assertA(page, a.result);
      }

      // Hold only the delivery of the authentic workspace B. Its contents
      // must remain server-calculated; no response or solver is fabricated.
      await page.route(url + workspacePath, async route => {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const ws = await response.json() as ProjectWorkspaceResponse;
        if (ws.scenarios.find(s => s.id === revisionA.id)?.fixedOverhead === '950000') {
          bArrived.release();
          await bRelease.promise;
        }
        try { await route.fulfill({ response }); }
        catch { /* A newer focus refresh may replace this request. */ }
      });
      await other.bringToFront();
      const [save] = await Promise.all([
        other.waitForResponse(r => new URL(r.url()).pathname === scenarioPath && r.request().method() === 'PUT'),
        overhead(other).fill('950000'),
      ]);
      expect(save.status()).toBe(200);
      await expect(saved(other)).toBeVisible();
      const b = await getScenario(other, url, projectId, revisionA.id);
      expect(b.latestSnapshot?.id).not.toBe(revisionA.latestSnapshot?.id);
      expect(b.latestSnapshot?.economics.costTotal).toBe('960000.00');

      if (delayed) {
        await page.bringToFront();
        await focus(page);
        await bArrived.promise;
        aRelease.release();
        await aFinished.promise;
        await nextPaint(page);
      } else {
        // Do not focus the original tab: only the ordinary save notification
        // from the second tab can initiate this workspace B read.
        await bArrived.promise;
      }
      // The app knows its cached revision is uncertain even while the genuine
      // workspace B response is delayed. No old rows are confirmed/applicable.
      await expect(runButton(page)).toBeDisabled();
      await assertOldGone(page);

      bRelease.release();
      await expect(overhead(page)).toHaveValue('950000');
      await expect(runButton(page)).toBeEnabled();
      await assertOldGone(page);
      await page.unroute('**' + explorePath);
      const fresh = await explore(page, explorePath);
      expect(fresh.response.request().postDataJSON()).toMatchObject({ snapshotId: b.latestSnapshot?.id });
      expect(fresh.result).toMatchObject({ snapshotId: b.latestSnapshot?.id });
      expect(fresh.result.confirmedFeasibleCount).toBe(0);
      expect(fresh.result.candidates[0].costTotal).toBe('960000.00');
      await expect(page.getByText('Не подходит', { exact: true }).first()).toBeVisible();
      await expect(confirmed(page)).toHaveCount(0);
      expect(await getScenario(other, url, projectId, revisionA.id)).toEqual(b);
    } finally {
      aRelease.release(); bRelease.release();
      if (delayed) await otherContext.close();
    }
  });
}

for (const secondNotice of [false, true]) {
  test(`U02 baseline approval: a delayed workspace cannot acknowledge ${secondNotice ? 'two consecutive notifications' : 'a single notification'}`, async ({ page, context, localServer }, info) => {
    const { url } = localServer;
    const { projectId, scenarioPath, explorePath, revisionA } = await setup(page, url);
    const scenarioId = revisionA.id, aId = revisionA.latestSnapshot!.id;
    const projectUrl = url + api + '/projects/' + projectId;
    const other = await context.newPage();
    await other.goto(url);
    await other.getByRole('navigation').getByRole('button', { name: 'Экономика и сценарии', exact: true }).click();
    await expect(overhead(other)).toHaveValue('100000');
    await page.bringToFront();
    const a = await explore(page, explorePath);
    await assertA(page, a.result);

    // Observe the real notification in the first tab; don't create one or use
    // artificial focus events as a substitute for the ordinary save.
    const notices = await page.evaluateHandle(({ projectId, scenarioId }) => {
      const ids: string[] = [];
      const channel = new BroadcastChannel('buildplan-estimate-lines');
      channel.onmessage = ({ data }) => {
        if (data.projectId === projectId && data.scenarioId === scenarioId) ids.push(data.snapshotId);
      };
      return { channel, ids };
    }, { projectId, scenarioId });
    const saveElsewhere = async (value: string) => {
      const [put] = await Promise.all([
        other.waitForResponse(r => r.url() === url + scenarioPath && r.request().method() === 'PUT'),
        overhead(other).fill(value),
      ]);
      expect(put.status()).toBe(200);
      const revision = await put.json() as ScenarioRecord;
      expect(revision.fixedOverhead).toBe(value);
      await expect.poll(() => notices.evaluate(n => n.ids)).toContain(revision.latestSnapshot!.id);
      return revision;
    };

    const received: string[] = [];
    const gates = new Map(['100000', '950000', '970000'].map(value => [value, gate()]));
    await page.route(projectUrl + '/workspace', async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const ws = await response.json() as ProjectWorkspaceResponse;
      // Only delay delivery to this UI, and only after the actual A approval.
      if (ws.baselines.some(b => b.scenarioId === scenarioId && b.snapshot.id === aId)) {
        const current = ws.scenarios.find(s => s.id === scenarioId)!;
        received.push(current.latestSnapshot!.id);
        await gates.get(current.fixedOverhead)?.promise;
      }
      await route.fulfill({ response });
    });
    try {
      const [approval] = await Promise.all([
        page.waitForResponse(r => r.url() === projectUrl + '/baselines' && r.request().method() === 'POST'),
        page.getByRole('button', { name: 'Зафиксировать базовый план', exact: true }).click(),
      ]);
      expect(approval.status()).toBe(201);
      expect(await approval.json()).toMatchObject({ scenarioId, snapshot: { id: aId } });
      await expect.poll(() => received).toContain(aId);
      let latest = await saveElsewhere('950000');
      expect(latest.latestSnapshot!.id).not.toBe(aId);
      // Record both the moment of notification and the result of releasing A.
      await expect.soft(confirmed(page)).toHaveCount(0);
      gates.get('100000')!.release();
      await expect.poll(() => received).toContain(latest.latestSnapshot!.id);
      await assertOldGone(page);
      await expect(runButton(page)).toBeDisabled();
      if (secondNotice) {
        const bId = latest.latestSnapshot!.id;
        latest = await saveElsewhere('970000');
        expect(latest.latestSnapshot!.id).not.toBe(bId);
        gates.get('950000')!.release();
        await expect.poll(() => received).toContain(latest.latestSnapshot!.id);
        await assertOldGone(page);
        await expect(runButton(page)).toBeDisabled();
      }
      gates.get(latest.fixedOverhead)!.release();
      await expect(overhead(page)).toHaveValue(latest.fixedOverhead);
      await expect(runButton(page)).toBeEnabled();
      await assertOldGone(page);
      const fresh = await explore(page, explorePath);
      expect(fresh.response.request().postDataJSON()).toEqual({ ...a.response.request().postDataJSON(), snapshotId: latest.latestSnapshot!.id });
      expect(fresh.result).toMatchObject({ snapshotId: latest.latestSnapshot!.id, confirmedFeasibleCount: 0 });
      expect(fresh.result.candidates[0]).toMatchObject({ costTotal: secondNotice ? '980000.00' : '960000.00', marginPct: secondNotice ? '2.00' : '4.00' });
      await expect(confirmed(page)).toHaveCount(0);
      const ws = await (await page.request.get(projectUrl + '/workspace')).json() as ProjectWorkspaceResponse;
      expect(ws.baselines).toHaveLength(1);
      expect(ws.baselines[0].snapshot).toEqual(revisionA.latestSnapshot);
      expect(ws.scenarios.find(s => s.id === scenarioId)).toEqual(latest);
    } finally {
      for (const hold of gates.values()) hold.release();
      await info.attach('revision-sequence', { body: JSON.stringify({ notices: await notices.evaluate(n => n.ids), received }), contentType: 'application/json' });
      await notices.evaluate(n => n.channel.close());
    }
  });
}

test('U02 workspace sync: transient background refresh failure preserves the linked scenario draft and allows retry without reloading', async ({ page, context, localServer }) => {
  const { saved: revisionA, scenarioUrl, workspaceUrl } = await setupLinked(page, localServer.url);
  await page.getByRole('navigation').getByRole('button', { name: 'Экономика и сценарии', exact: true }).click();
  await page.getByRole('combobox').filter({ has: page.locator('option[value="fixed_budget"]') }).selectOption('fixed_budget');
  const a = await explore(page, new URL(scenarioUrl).pathname + '/explore');
  expect(a.result.confirmedFeasibleCount).toBe(3);
  await expect(confirmed(page)).toHaveCount(3);
  const retry = page.getByRole('button', { name: 'Повторить сохранение' });
  await context.setOffline(true);
  try {
    await overhead(page).fill('950000');
    await expect(retry).toBeEnabled();
    await assertOldGone(page);
    const failed = page.waitForEvent('requestfailed', { predicate: r => r.url() === workspaceUrl });
    await focus(page);
    await failed;
    await nextPaint(page);
    await expect(overhead(page)).toHaveValue('950000');
    await expect(retry).toBeEnabled();
    await expect(runButton(page)).toBeDisabled();
    await assertOldGone(page);
  } finally { await context.setOffline(false); }

  const restored = page.waitForResponse(r => r.url() === workspaceUrl && r.status() === 200);
  await focus(page);
  await (await restored).finished();
  await nextPaint(page);
  await expect(overhead(page)).toHaveValue('950000');
  await expect(retry).toBeEnabled();
  await expect(runButton(page)).toBeDisabled();
  await assertOldGone(page);
  const before = await page.request.get(workspaceUrl);
  expect(before.status()).toBe(200);
  expect((await before.json() as ProjectWorkspaceResponse).scenarios.find(s => s.id === revisionA.id)).toEqual(revisionA);

  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === scenarioUrl && r.request().method() === 'PUT'),
    retry.click(),
  ]);
  expect(response.status()).toBe(200);
  const b = await response.json() as ScenarioRecord;
  expect(b.fixedOverhead).toBe('950000');
  expect(b.latestSnapshot?.id).not.toBe(revisionA.latestSnapshot?.id);
  await expect(saved(page)).toBeVisible();
  await expect(overhead(page)).toHaveValue('950000');
  await expect(retry).toHaveCount(0);
  await assertOldGone(page);
  const persisted = await page.request.get(workspaceUrl);
  expect(persisted.status()).toBe(200);
  expect((await persisted.json() as ProjectWorkspaceResponse).scenarios.find(s => s.id === revisionA.id)).toEqual(b);
  await expect(runButton(page)).toBeEnabled();
  const fresh = await explore(page, new URL(scenarioUrl).pathname + '/explore');
  expect(fresh.result).toMatchObject({ snapshotId: b.latestSnapshot?.id });
  expect(fresh.result.confirmedFeasibleCount).toBe(0);
  await expect(confirmed(page)).toHaveCount(0);
});
test('U02 workspace sync: a failed read-only check hides A until an explicit retry verifies the same revision', async ({ page, localServer }) => {
  const { url } = localServer;
  const { revisionA, projectId, explorePath } = await setup(page, url);
  const a = await explore(page, explorePath);
  await assertA(page, a.result);
  const workspaceUrl = url + api + '/projects/' + projectId + '/workspace';
  const retryCheck = page.getByRole('button', { name: 'Повторить проверку', exact: true });
  let extraSearches = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === explorePath && request.method() === 'POST') extraSearches++;
  });
  // This is a transport failure only. The retry reaches the genuine server;
  // no workspace content is mocked and no offline/online event is generated.
  await page.route(workspaceUrl, route => route.abort('failed'), { times: 1 });
  const failed = page.waitForEvent('requestfailed', { predicate: r => r.url() === workspaceUrl });
  await focus(page);
  await failed;
  await expect(retryCheck).toBeEnabled();
  await expect(overhead(page)).toHaveValue('100000');
  await expect(runButton(page)).toBeDisabled();
  await assertOldGone(page);

  const [restored] = await Promise.all([
    page.waitForResponse(r => r.url() === workspaceUrl && r.status() === 200),
    retryCheck.click(),
  ]);
  const ws = await restored.json() as ProjectWorkspaceResponse;
  expect(ws.scenarios.find(s => s.id === revisionA.id)).toEqual(revisionA);
  await expect(runButton(page)).toBeEnabled();
  await expect(overhead(page)).toHaveValue('100000');
  await assertA(page, a.result);
  expect(extraSearches).toBe(0);
});
