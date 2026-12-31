import { expect, type Page } from '@playwright/test';
import type { ProjectRecord, ProjectWorkspaceResponse, ScenarioExploreResponse, ScenarioRecord } from '../../src/shared/mvpContracts';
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

test('U02 explorer: shown A is invalid immediately on editing B; successful save never reactivates A; fresh result applies', async ({ page, localServer }) => {
  const { url } = localServer;
  const { revisionA, projectId, scenarioPath, explorePath } = await setup(page, url);
  const a = await explore(page, explorePath);
  await assertA(page, a.result);

  // Hold real B's response, so assertions cannot accidentally run only after the save.
  const bArrived = gate();
  const bRelease = gate();
  await page.route('**' + scenarioPath, async route => {
    if (route.request().method() !== 'PUT' || route.request().postDataJSON().fixedOverhead !== '950000') {
      return route.continue();
    }
    const real = await route.fetch();
    expect(real.ok()).toBe(true);
    bArrived.release();
    await bRelease.promise;
    await route.fulfill({ response: real });
  });
  try {
    await overhead(page).fill('950000');
    await bArrived.promise;
    await expect(page.getByText('Пересчитывается…', { exact: false }).first()).toBeVisible();
    await assertOldGone(page);
    bRelease.release();
    await expect(saved(page)).toBeVisible();
    const b = await getScenario(page, url, projectId, revisionA.id);
    expect(b.latestSnapshot?.id).not.toBe(revisionA.latestSnapshot?.id);
    expect(b.latestSnapshot?.economics.costTotal).toBe('960000.00');
    await assertOldGone(page);

    const fresh = await explore(page, explorePath);
    expect(fresh.response.request().postDataJSON()).toMatchObject({ snapshotId: b.latestSnapshot?.id });
    expect(fresh.result).toMatchObject({ snapshotId: b.latestSnapshot?.id });
    expect(fresh.result.confirmedFeasibleCount).toBe(0);
    expect(fresh.result.candidates[0].marginPct).toBe('4.00');
    await expect(confirmed(page)).toHaveCount(0);
    await expect(page.getByText('Не подходит', { exact: true }).first()).toBeVisible();

    // A changed target invalidates the parameter-bound result even without a new scenario snapshot.
    await margin(page).fill('1');
    await assertOldGone(page);
    const applicable = await explore(page, explorePath);
    expect(applicable.response.request().postDataJSON()).toMatchObject({ snapshotId: b.latestSnapshot?.id, targetMarginPct: '1' });
    expect(applicable.result.confirmedFeasibleCount).toBe(3);
    await expect(confirmed(page)).toHaveCount(3);
    const candidate = applicable.result.candidates[0];
    expect(candidate.poolCrews.p).not.toBe(b.resourcePools[0].availableCrews);
    await expect(applyButtons(page).first()).toBeEnabled();
    const [application] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === scenarioPath && r.request().method() === 'PUT'),
      applyButtons(page).first().click(),
    ]);
    expect(application.ok()).toBe(true);
    expect(application.request().postDataJSON()).toMatchObject({ snapshotId: b.latestSnapshot?.id });
    await expect(page.getByText(/Применён состав пулов/)).toBeVisible();
    const after = await getScenario(page, url, projectId, revisionA.id);
    expect(after.latestSnapshot?.id).not.toBe(b.latestSnapshot?.id);
    expect(after.resourcePools[0].availableCrews).toBe(candidate.poolCrews.p);
    expect(after.operations[0].assignedCrews).toBe(candidate.poolCrews.p);
    expect(after.fixedOverhead).toBe('950000');
    await assertOldGone(page);
  } finally { bRelease.release(); }
});

for (const failFirst of [false, true]) {
  test(`U02 explorer: delayed real A after B ${failFirst ? 'error and retry' : 'success'} is never displayed or applicable`, async ({ page, localServer }) => {
    const { url } = localServer;
    const { revisionA, projectId, scenarioPath, explorePath } = await setup(page, url);
    const aArrived = gate();
    const aRelease = gate();
    const aFinished = gate();
    let realA: ScenarioExploreResponse | undefined;
    let first = true;
    await page.route('**' + explorePath, async route => {
      // Real solver result, delayed only at the delivery boundary.
      const real = await route.fetch();
      expect(real.ok()).toBe(true);
      if (!first) return route.fulfill({ response: real });
      first = false;
      realA = await real.json() as ScenarioExploreResponse;
      aArrived.release();
      await aRelease.promise;
      try { await route.fulfill({ response: real }); }
      catch { /* Invalidating a request may abort it before the delayed delivery. */ }
      finally { aFinished.release(); }
    });
    if (failFirst) {
      let reject = true;
      await page.route('**' + scenarioPath, async route => {
        if (route.request().method() === 'PUT' && reject) {
          reject = false;
          // Synthetic transport outage before reaching SQLite, not a mocked solver or successful save.
          return route.fulfill({ status: 503, json: { code: 'SYNTHETIC_OFFLINE', message: 'Проверочный отказ записи' } });
        }
        return route.continue();
      });
    }
    try {
      await runButton(page).click();
      await aArrived.promise;
      expect(realA?.confirmedFeasibleCount).toBe(3);
      expect(realA?.candidates[0].marginPct).toBe('89.00');
      await overhead(page).fill('950000');
      if (failFirst) {
        await expect(page.getByText(/Не сохранено: Проверочный отказ записи/)).toBeVisible();
        aRelease.release();
        await aFinished.promise;
        await nextPaint(page);
        await assertOldGone(page);
        await page.getByRole('button', { name: 'Повторить сохранение' }).click();
      }
      await expect(saved(page)).toBeVisible();
      const b = await getScenario(page, url, projectId, revisionA.id);
      expect(b.latestSnapshot?.id).not.toBe(revisionA.latestSnapshot?.id);
      expect(b.latestSnapshot?.economics.costTotal).toBe('960000.00');
      await assertOldGone(page);
      // On success let B's own genuine answer finish before delivering A.
      // A must neither overwrite B nor clear its newer rows.
      const fresh = await explore(page, explorePath);
      await expect(page.getByText('Не подходит', { exact: true }).first()).toBeVisible();
      aRelease.release();
      await aFinished.promise;
      await nextPaint(page);
      expect(fresh.response.request().postDataJSON()).toMatchObject({ snapshotId: b.latestSnapshot?.id });
      expect(fresh.result).toMatchObject({ snapshotId: b.latestSnapshot?.id });
      expect(fresh.result.confirmedFeasibleCount).toBe(0);
      expect(fresh.result.candidates[0].costTotal).toBe('960000.00');
      await expect(confirmed(page)).toHaveCount(0);
      await expect(page.getByText('Не подходит', { exact: true }).first()).toBeVisible();
    } finally { aRelease.release(); }
  });
}

test('U02 explorer: changing search parameters and returning to A cannot revive a delayed real A', async ({ page, localServer }) => {
  const { explorePath } = await setup(page, localServer.url);
  const arrived = gate();
  const release = gate();
  const finished = gate();
  await page.route('**' + explorePath, async route => {
    const real = await route.fetch();
    expect(real.ok()).toBe(true);
    const result = await real.json() as ScenarioExploreResponse;
    expect(result.confirmedFeasibleCount).toBe(3);
    arrived.release();
    await release.promise;
    try { await route.fulfill({ response: real }); }
    catch { /* Browser may abort the obsolete response. */ }
    finally { finished.release(); }
  });
  try {
    await runButton(page).click();
    await arrived.promise;
    await margin(page).fill('95');
    await margin(page).fill('20'); // same values again, but the original request is no longer current
    release.release();
    await finished.promise;
    await nextPaint(page);
    await expect(runButton(page)).toBeEnabled();
    await assertOldGone(page);
    await page.unroute('**' + explorePath);
    await margin(page).fill('95');
    const fresh = await explore(page, explorePath);
    expect(fresh.result.confirmedFeasibleCount).toBe(0);
    await expect(page.getByText('Не подходит', { exact: true }).first()).toBeVisible();
  } finally { release.release(); }
});
