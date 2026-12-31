import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test as base } from '@playwright/test';

const repo = path.resolve('.');
const entry = path.join(repo, 'dist-server', 'server', 'prodServer.js');
const host = '127.0.0.1';

interface LocalServer {
  url: string;
  pid: number;
  restart(): Promise<number>;
}

async function launch(root: string, port: number) {
  // APP_PORT=0 asks the OS itself for a free port, without a free-port probe/bind race.
  // The config and app root are empty: the production loader cannot load the developer's .env.
  const instance = randomUUID();
  const system: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH']) {
    if (process.env[key]) system[key] = process.env[key];
  }
  const child = spawn(process.execPath, [entry], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...system, NODE_ENV: 'production', APP_RUNTIME_ENV: 'local', APP_HOST: host,
      APP_PORT: String(port), APP_ROOT_DIR: root, APP_INSTANCE_TOKEN: instance,
      APP_DIST_DIR: path.join(repo, 'dist'), APP_DATA_DIR: path.join(root, 'data'),
      APP_CONFIG_DIR: path.join(root, 'config'), APP_BACKUPS_DIR: path.join(root, 'backups'),
      TMP: root, TEMP: root, TMPDIR: root,
    },
  });
  let log = '';
  child.stdout.on('data', chunk => { log = (log + chunk).slice(-4096); });
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-4096); });
  let spawnError: Error | undefined;
  child.once('error', err => { spawnError = err; });
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const killOwnChild = async (p: ChildProcess) => {
    if (p.pid && p.exitCode === null && p.signalCode === null) p.kill('SIGKILL');
    await closed;
  };
  try {
    const deadline = Date.now() + 15_000;
    let url = '';
    while (!url) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null || child.signalCode !== null || Date.now() >= deadline) {
        throw new Error('Production server did not start. Run npm run build:prod first.\n' + log);
      }
      url = log.match(/running at (http:\/\/127\.0\.0\.1:\d+) \(production/)?.[1] ?? '';
      if (!url) await delay(50);
    }
    const actualPort = Number(new URL(url).port);
    if (!actualPort || actualPort === 3000 || (port !== 0 && actualPort !== port)) {
      throw new Error('Unexpected E2E port: ' + actualPort);
    }
    const health = await fetch(url + '/api/v1/health', { signal: AbortSignal.timeout(3_000) });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      app: 'BuildPlan AI', status: 'ok', runtimeEnvironment: 'local', storageMode: 'sqlite', instanceId: instance,
    });
    return {
      url, port: actualPort, pid: child.pid!,
      async stop() {
        try {
          if (child.exitCode !== null || child.signalCode !== null) throw new Error('Server exited unexpectedly');
          const res = await fetch(url + '/api/v1/internal/shutdown', {
            method: 'POST', headers: { 'x-buildplan-instance-token': instance }, signal: AbortSignal.timeout(4_000),
          });
          expect(res.status).toBe(202);
          const aborter = new AbortController();
          try {
            const code = await Promise.race([
              closed, delay(8_000, 'timeout', { signal: aborter.signal }),
            ]);
            expect(code, 'Graceful production-server exit').toBe(0);
          } finally { aborter.abort(); }
        } finally { await killOwnChild(child); }
      },
    };
  } catch (e) {
    await killOwnChild(child);
    throw e;
  }
}

export const test = base.extend<{ localServer: LocalServer }>({
  localServer: async ({ browserName }, provide) => {
    expect(browserName).toBe('chromium');
    const root = await mkdtemp(path.join(tmpdir(), 'buildplan-browser-'));
    let running: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      await mkdir(path.join(root, 'config'));
      running = await launch(root, 0);
      const { pid, url, port } = running;
      await provide({
        pid, url,
        async restart() {
          const previous = running!;
          running = undefined;
          await previous.stop();
          running = await launch(root, port);
          return running.pid;
        },
      });
    } finally {
      try { await running?.stop(); }
      finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    }
  },
});
