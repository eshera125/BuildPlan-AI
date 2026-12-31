import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, defineConfig } from '@playwright/test';

function chooseBrowser(): 'chromium' | 'msedge' {
  const requested = process.env.BUILDPLAN_E2E_BROWSER;
  if (requested === 'chromium' || requested === 'msedge') return requested;
  if (requested) throw new Error('BUILDPLAN_E2E_BROWSER must be chromium or msedge');

  // Use the exact bundled revision when installed, not an arbitrary older cached browser.
  // Windows can also run the same journey in Edge without downloading anything or using a personal profile.
  if (process.platform === 'win32' && !existsSync(chromium.executablePath())) {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];
    if (roots.some(root => root && existsSync(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')))) return 'msedge';
  }
  return 'chromium';
}

const channel = chooseBrowser();

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  forbidOnly: true,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 7_000 },
  metadata: { gitSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), browserChannel: channel },
  reporter: [['list', { printSteps: true }], ['json', { outputFile: 'playwright-report/results.json' }]],
  outputDir: 'test-results',
  use: {
    browserName: 'chromium',
    channel,
    headless: true,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // The per-test fixture owns the actual server process, OS-assigned port and private SQLite.
  // Never reuse a user's running server; a test can restart its own process on the same port.
});
