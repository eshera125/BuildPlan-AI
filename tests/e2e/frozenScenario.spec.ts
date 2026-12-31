import { expect, type Page } from '@playwright/test';
import type { MvpBootstrapResponse, ProjectWorkspaceResponse } from '../../src/shared/mvpContracts';
import { test } from './localServer';

const api = '/api/v1/mvp';
const nav = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name, exact: true });

async function getWorkspace(page: Page, url: string, projectId: string) {
  const response = await page.request.get(`${url}${api}/projects/${projectId}/workspace`);
  expect(response.ok()).toBe(true);
  return await response.json() as ProjectWorkspaceResponse;
}

// Real Edge/Chromium, real SQLite and server. No mocked save or freeze responses.
test('U02: freezing a saved scenario disables every operation, connection, front and milestone editor, but a copy remains editable', async ({ page, localServer }) => {
  const url = localServer.url;
  const [bootstrap] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === `${api}/bootstrap`),
    page.goto(url, { waitUntil: 'domcontentloaded' }),
  ]);
  const boot = await bootstrap.json() as MvpBootstrapResponse;
  expect(boot).toMatchObject({ storageMode: 'sqlite', openRouterSettings: { apiKeyConfigured: false } });
  const projectId = boot.activeProjectId!;
  const initial = await getWorkspace(page, url, projectId);
  const scenario = initial.scenarios.find(s => s.id === initial.project.activeScenarioId)!;
  expect(scenario.isFrozen).toBe(false);
  expect(scenario.operations.length).toBeGreaterThan(0);
  expect(scenario.fronts.length).toBeGreaterThan(0);
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith(`${api}/scenarios/`)) {
      writes.push(new URL(request.url()).pathname);
    }
  });

  await nav(page, 'Экономика и сценарии').click();
  const overhead = page.getByText('Накладные фикс., ₽', { exact: true }).locator('..').locator('input');
  await overhead.fill('198765.43');
  await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();
  expect(writes).toEqual([`${api}/scenarios/${scenario.id}`]);
  const [freezeResponse] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === `${api}/scenarios/${scenario.id}/freeze`),
    page.getByRole('button', { name: 'Зафиксировать', exact: true }).click(),
  ]);
  expect(freezeResponse.ok()).toBe(true);
  await expect(overhead).toBeDisabled();
  await expect(page.getByText('Изменения сохранены', { exact: true })).toHaveCount(0);
  const frozen = (await getWorkspace(page, url, projectId)).scenarios.find(s => s.id === scenario.id)!;
  expect(frozen).toMatchObject({ isFrozen: true, fixedOverhead: '198765.43' });

  await nav(page, 'Работы').click();
  await expect(page.getByText('Сценарий зафиксирован (только чтение).', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Клонировать сценарий', exact: true })).toBeEnabled();
  const editor = page.locator('fieldset[aria-label="Редактирование работ"]');
  const assertAllDisabled = async () => {
    const controls = editor.locator('button, input, select, textarea');
    expect(await controls.count()).toBeGreaterThan(0);
    for (const control of await controls.all()) await expect(control).toBeDisabled();
  };
  await expect(page.getByRole('button', { name: 'Добавить операцию', exact: true })).toBeDisabled();
  await assertAllDisabled();
  await page.getByRole('button', { name: /Зависимости FS/ }).click();
  await assertAllDisabled();
  await page.getByRole('button', { name: /Фронты и вехи/ }).click();
  await expect(page.getByRole('heading', { name: /Фронты работ/ })).toBeVisible();
  await expect(page.getByText(frozen.fronts[0].name, { exact: false }).first()).toBeVisible();
  await expect(page.getByPlaceholder('Новый фронт…')).toBeDisabled();
  await expect(page.getByPlaceholder('Название вехи…')).toBeDisabled();
  await assertAllDisabled();
  // The actual browser cannot enter another front or trigger the add button: keyboard
  // focus skips disabled inputs, and even DOM click respects the native fieldset.
  const addFront = page.getByRole('button', { name: 'Добавить', exact: true }).first();
  await addFront.evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.getByPlaceholder('Новый фронт…')).toHaveValue('');
  await expect(page.getByText('Изменения сохранены', { exact: true })).toHaveCount(0);
  expect(writes).toEqual([`${api}/scenarios/${scenario.id}`]);
  expect((await getWorkspace(page, url, projectId)).scenarios.find(s => s.id === scenario.id)).toEqual(frozen);

  // The suggested copy is a working route out of read-only mode, not a dead instruction.
  await page.getByRole('button', { name: 'Клонировать сценарий', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Добавить операцию', exact: true })).toBeEnabled();
  const copied = await getWorkspace(page, url, projectId);
  const clone = copied.scenarios.find(s => s.id === copied.project.activeScenarioId)!;
  expect(clone.id).not.toBe(frozen.id);
  expect(clone).toMatchObject({ isFrozen: false, fixedOverhead: frozen.fixedOverhead });
  expect(clone.operations).toEqual(frozen.operations);
  await page.getByRole('button', { name: /Фронты и вехи/ }).click();
  await page.getByPlaceholder('Новый фронт…').fill('Новый синтетический фронт');
  await page.getByRole('button', { name: 'Добавить', exact: true }).first().click();
  await expect(page.getByText('Изменения сохранены', { exact: true })).toBeVisible();
  expect(writes).toEqual([`${api}/scenarios/${scenario.id}`, `${api}/scenarios/${clone.id}`]);
  const after = await getWorkspace(page, url, projectId);
  expect(after.scenarios.find(s => s.id === scenario.id)).toEqual(frozen);
  expect(after.scenarios.find(s => s.id === clone.id)?.fronts).toEqual([...clone.fronts, expect.objectContaining({ name: 'Новый синтетический фронт' })]);
});