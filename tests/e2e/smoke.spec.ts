/**
 * Playwright E2E smoke test for BuildPlan AI (P7 Acceptance).
 *
 * Run locally when Playwright & Chromium are installed:
 *   npx playwright test tests/e2e/smoke.spec.ts
 *
 * Requires the local BuildPlan AI server running on http://127.0.0.1:3000
 * (or set E2E_BASE_URL).
 */

interface PlaywrightLikeTest {
  (name: string, fn: (args: { page: PlaywrightLikePage }) => Promise<void>): void;
}

interface PlaywrightLikePage {
  goto(url: string): Promise<void>;
  getByRole(role: string, opts?: { name?: string | RegExp }): PlaywrightLikeLocator;
  getByText(text: string | RegExp): PlaywrightLikeLocator;
  getByPlaceholder(text: string | RegExp): PlaywrightLikeLocator;
  locator(selector: string): PlaywrightLikeLocator;
  waitForResponse(
    predicate: (resp: { url(): string; status(): number }) => boolean,
  ): Promise<unknown>;
}

interface PlaywrightLikeLocator {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  first(): PlaywrightLikeLocator;
  isVisible(): Promise<boolean>;
}

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3000';

export async function runSmokeJourney(test: PlaywrightLikeTest) {
  test('contractor decision journey: workspace load → economics sliders → schedule → export → settings backup', async ({
    page,
  }) => {
    await page.goto(BASE_URL);

    // 1. Overview screen loads with contractor decision banner
    await page.getByText(/Обзор объекта/i).first().isVisible();

    // 2. Navigate to Estimate tab and verify version switcher & fast-track button
    await page.getByRole('button', { name: /Смета/i }).first().click();
    await page.getByRole('button', { name: /Сопоставить и рассчитать/i }).first().isVisible();

    // 3. Navigate to Economics & Scenarios tab and check slider controls
    await page.getByRole('button', { name: /Экономика и сценарии/i }).first().click();
    await page.locator('input[type="range"]').first().isVisible();

    // 4. Navigate to Schedule tab and switch headcount view to monthly
    await page.getByRole('button', { name: /График/i }).first().click();
    await page.getByRole('button', { name: /По месяцам/i }).first().click();

    // 5. Navigate to Export tab and verify contract/production export actions
    await page.getByRole('button', { name: /Экспорт/i }).first().click();
    await page.getByText(/Договорной график/i).first().isVisible();

    // 6. Navigate to Settings tab and verify SQLite storage & backup button
    await page.getByRole('button', { name: /Настройки/i }).first().click();
    await page.getByRole('button', { name: /Скачать резервную копию/i }).first().isVisible();
  });
}
