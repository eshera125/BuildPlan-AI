import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApiAppWithLifecycle } from '../src/server/app.js';
import { startProductionServer } from '../src/server/prodServer.js';
import { MvpDataStore } from '../src/server/services/mvpStore.js';
import { SqliteMvpStorage } from '../src/server/storage/sqliteStorage.js';
import { StoragePersistenceError } from '../src/server/storage/storageAdapter.js';

describe('P7.2 — Local API Security Guard (blocks third-party web pages, preserves Cloud Preview)', () => {
  it('blocks foreign Origin, cross-site Sec-Fetch-Site, foreign Referer, and DNS-rebinding Host in local mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-guard-'));
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: dir, runtimeEnvironment: 'local' });
      const app = appHandle.app;

      const foreignOrigin = await request(app)
        .get('/api/v1/mvp/bootstrap')
        .set('Host', '127.0.0.1:3000')
        .set('Origin', 'https://evil.example');
      expect(foreignOrigin.status).toBe(403);
      expect(foreignOrigin.body.code).toBe('FORBIDDEN_ORIGIN');
      expect(foreignOrigin.headers['access-control-allow-origin']).toBeUndefined();

      const crossSite = await request(app)
        .get('/api/v1/mvp/bootstrap')
        .set('Host', '127.0.0.1:3000')
        .set('Sec-Fetch-Site', 'cross-site');
      expect(crossSite.status).toBe(403);
      expect(crossSite.body.code).toBe('FORBIDDEN_CROSS_SITE');

      const dnsRebind = await request(app)
        .get('/api/v1/mvp/bootstrap')
        .set('Host', 'attacker.local.evil:3000');
      expect(dnsRebind.status).toBe(403);
      expect(dnsRebind.body.code).toBe('FORBIDDEN_HOST');

      const foreignReferer = await request(app)
        .post('/api/v1/mvp/projects')
        .set('Host', '127.0.0.1:3000')
        .set('Referer', 'https://evil.example/csrf.html')
        .send({ name: 'Should Be Blocked' });
      expect(foreignReferer.status).toBe(403);
      expect(foreignReferer.body.code).toBe('FORBIDDEN_REFERER');

      // Legitimate same-origin loopback request succeeds cleanly
      const sameOrigin = await request(app)
        .get('/api/v1/health')
        .set('Host', '127.0.0.1:3000')
        .set('Origin', 'http://127.0.0.1:3000')
        .set('Sec-Fetch-Site', 'same-origin');
      expect(sameOrigin.status).toBe(200);
      expect(sameOrigin.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3000');
      expect(sameOrigin.headers['x-content-type-options']).toBe('nosniff');
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows proxy hosts in cloud_preview mode so Google AI Studio Preview stays functional', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-preview-'));
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({ dataDir: dir, runtimeEnvironment: 'cloud_preview' });
      const res = await request(appHandle.app)
        .get('/api/v1/health')
        .set('Host', 'ais-dev-preview.run.app')
        .set('Origin', 'https://ais-dev-preview.run.app');
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('P7.2 — Server Identity Verification & Standalone Production Server', () => {
  it('returns launcher instanceId on /health and guards /internal/shutdown with instance token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-ident-'));
    let shutdownTriggered = false;
    let appHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      appHandle = createApiAppWithLifecycle({
        dataDir: dir,
        runtimeEnvironment: 'local',
        instanceId: 'tok_test_identity_999',
        onGracefulShutdown: () => {
          shutdownTriggered = true;
        },
      });
      const app = appHandle.app;

      const health = await request(app).get('/api/v1/health');
      expect(health.status).toBe(200);
      expect(health.body.instanceId).toBe('tok_test_identity_999');
      expect(health.body.storageMode).toBe('sqlite');
      expect(health.body.nodeVersion).toMatch(/^v\d+/);

      const badShutdown = await request(app)
        .post('/api/v1/internal/shutdown')
        .set('X-BuildPlan-Instance-Token', 'wrong_token');
      expect(badShutdown.status).toBe(403);
      expect(shutdownTriggered).toBe(false);

      const okShutdown = await request(app)
        .post('/api/v1/internal/shutdown')
        .set('X-BuildPlan-Instance-Token', 'tok_test_identity_999');
      expect(okShutdown.status).toBe(202);
      await new Promise((r) => setTimeout(r, 80));
      expect(shutdownTriggered).toBe(true);
    } finally {
      appHandle?.closeStorage();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts standalone production server from Cyrillic + spaces paths, refuses 0.0.0.0 in local mode, and fails clearly on missing dist', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-prod-'));
    const distDir = path.join(root, 'Папка Приложения С Пробелами', 'dist');
    const dataDir = path.join(root, 'Данные Пользователя', 'data');
    const backupsDir = path.join(root, 'Данные Пользователя', 'backups');

    try {
      // 1. Missing dist/index.html produces clear Russian error
      await expect(
        startProductionServer({
          host: '127.0.0.1',
          port: 0,
          dataDir,
          backupsDir,
          distDir,
          runtimeEnvironment: 'local',
          registerSignalHandlers: false,
        }),
      ).rejects.toThrow(/Повреждены файлы приложения/i);

      // Create minimal valid dist/index.html
      fs.mkdirSync(distDir, { recursive: true });
      fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>BuildPlan Prod OK</body></html>', 'utf-8');

      // 2. Local mode refuses non-loopback 0.0.0.0 bind
      await expect(
        startProductionServer({
          host: '0.0.0.0',
          port: 0,
          dataDir,
          backupsDir,
          distDir,
          runtimeEnvironment: 'local',
          registerSignalHandlers: false,
        }),
      ).rejects.toThrow(/127\.0\.0\.1/);

      // 3. Valid local startup from Cyrillic + spaces path succeeds
      const handle = await startProductionServer({
        host: '127.0.0.1',
        port: 0,
        dataDir,
        backupsDir,
        distDir,
        instanceId: 'prod_cyrillic_tok',
        runtimeEnvironment: 'local',
        registerSignalHandlers: false,
      });

      try {
        expect(handle.host).toBe('127.0.0.1');
        expect(handle.port).toBeGreaterThan(0);

        const healthRes = await fetch(`http://127.0.0.1:${handle.port}/api/v1/health`);
        expect(healthRes.status).toBe(200);
        const healthJson = (await healthRes.json()) as {
          status: string;
          instanceId: string;
          storageMode: string;
        };
        expect(healthJson.status).toBe('ok');
        expect(healthJson.instanceId).toBe('prod_cyrillic_tok');
        expect(healthJson.storageMode).toBe('sqlite');

        const htmlRes = await fetch(`http://127.0.0.1:${handle.port}/`);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('BuildPlan Prod OK');

        expect(fs.existsSync(path.join(dataDir, 'buildplan.sqlite'))).toBe(true);
      } finally {
        await handle.close();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('P7.2 Section 8 — Strict Full Backup, Atomic DB+File Rollback & Large Multipart Restore (>32 MB)', () => {
  it('refuses to silently omit missing source files during full backup (while allowing database_only)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-missing-file-'));
    let store1: MvpDataStore | null = null;
    let store2: MvpDataStore | null = null;
    try {
      store1 = new MvpDataStore(dir);
      const projectId = store1.getState().projects[0].id;
      const xlsx = Buffer.from('SYNTHETIC_ESTIMATE_XLSX_BYTES_P72');
      const sha = crypto.createHash('sha256').update(xlsx).digest('hex');
      const sf = store1.saveImmutableSourceFile(projectId, 'Смета_объекта.xlsx', xlsx, sha, ['Смета']);
      store1.close();
      store1 = null;

      // Simulate missing file on disk inside uploads/
      fs.rmSync(path.join(dir, 'uploads', sf.storedRelativePath), { force: true });

      store2 = new MvpDataStore(dir);
      expect(() => store2!.exportBackup({ scope: 'full' })).toThrow(StoragePersistenceError);
      expect(() => store2!.exportBackup({ scope: 'full' })).toThrow(/отсутствуют исходные файлы/i);

      // Explicit database_only backup still works cleanly
      const dbOnly = store2.exportBackup({ scope: 'database_only' });
      expect(dbOnly.scope).toBe('database_only');
    } finally {
      store2?.close();
      store1?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rolls back BOTH SQLite database and uploaded files atomically if file commit fails mid-restore', async () => {
    const dirSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-atomic-src-'));
    const dirDst = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-atomic-dst-'));
    let srcStore: MvpDataStore | null = null;
    let dstStore: MvpDataStore | null = null;
    let reopened: MvpDataStore | null = null;
    try {
      // Prepare full archive with 2 uploaded files and a distinct project name
      srcStore = new MvpDataStore(dirSrc);
      const srcProj = srcStore.getState().projects[0];
      srcProj.name = 'ПРОЕКТ ИЗ АРХИВА';
      srcStore.persist();
      const buf1 = Buffer.from('FAKE_XLSX_ONE_11111');
      const buf2 = Buffer.from('FAKE_XLSX_TWO_22222');
      const sf1 = srcStore.saveImmutableSourceFile(
        srcProj.id,
        'file1.xlsx',
        buf1,
        crypto.createHash('sha256').update(buf1).digest('hex'),
        ['Лист1'],
      );
      const sf2 = srcStore.saveImmutableSourceFile(
        srcProj.id,
        'file2.xlsx',
        buf2,
        crypto.createHash('sha256').update(buf2).digest('hex'),
        ['Лист1'],
      );
      const archive = srcStore.exportBackup({ scope: 'full' });
      srcStore.close();
      srcStore = null;

      // Prepare destination store with its own original project and original file
      dstStore = new MvpDataStore(dirDst);
      const dstProj = dstStore.getState().projects[0];
      dstProj.name = 'ИСХОДНЫЙ ПРОЕКТ ПОЛЬЗОВАТЕЛЯ';
      dstStore.persist();
      const origBuf = Buffer.from('ORIGINAL_USER_FILE');
      const origSf = dstStore.saveImmutableSourceFile(
        dstProj.id,
        'orig.xlsx',
        origBuf,
        crypto.createHash('sha256').update(origBuf).digest('hex'),
        ['Лист1'],
      );

      // Inject failure during file commit #1 (after file #0 was moved and SQLite was committed)
      expect(() =>
        dstStore!.importBackupWithStats(archive, { _failFileCommitAtIndex: 1 }),
      ).toThrow(StoragePersistenceError);

      // Verify in-memory AND persisted SQLite were BOTH rolled back!
      expect(dstStore.getState().projects[0].name).toBe('ИСХОДНЫЙ ПРОЕКТ ПОЛЬЗОВАТЕЛЯ');
      dstStore.close();
      dstStore = null;

      reopened = new MvpDataStore(dirDst);
      expect(reopened.getState().projects[0].name).toBe('ИСХОДНЫЙ ПРОЕКТ ПОЛЬЗОВАТЕЛЯ');
      expect(fs.existsSync(path.join(dirDst, 'uploads', origSf.storedRelativePath))).toBe(true);
      // Partial files from failed restore must have been rolled back!
      expect(fs.existsSync(path.join(dirDst, 'uploads', sf1.storedRelativePath))).toBe(false);
      expect(fs.existsSync(path.join(dirDst, 'uploads', sf2.storedRelativePath))).toBe(false);
      // No staging/rollback temp directories left behind
      const leftTmp = fs
        .readdirSync(path.join(dirDst, 'uploads'))
        .filter((n) => n.startsWith('.restore_'));
      expect(leftTmp).toHaveLength(0);
    } finally {
      reopened?.close();
      dstStore?.close();
      srcStore?.close();
      fs.rmSync(dirSrc, { recursive: true, force: true });
      fs.rmSync(dirDst, { recursive: true, force: true });
    }
  });

  it('restores large backup archives (> 32 MB JSON limit) via multipart file upload and supports gzipped archives', async () => {
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-large-a-'));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-large-b-'));
    const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-p72-large-c-'));
    let storeA: MvpDataStore | null = null;
    let appBHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let storeB: MvpDataStore | null = null;
    let appCHandle: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    try {
      // Build a valid full backup whose JSON size exceeds 34 MB (above the 32 MB express.json limit!)
      storeA = new MvpDataStore(dirA);
      storeA.getState().projects[0].name = 'КРУПНЫЙ ОБЪЕКТ > 32 МБ';
      storeA.persist();

      // 26 MB raw binary -> ~34.7 MB base64 inside the backup JSON envelope
      const largeBuf = Buffer.alloc(26 * 1024 * 1024, 0x41);
      const largeSha = crypto.createHash('sha256').update(largeBuf).digest('hex');
      const sf = storeA.saveImmutableSourceFile(
        storeA.getState().projects[0].id,
        'huge_estimate.xlsx',
        largeBuf,
        largeSha,
        ['Смета'],
      );
      const envelope = storeA.exportBackup({ scope: 'full' });
      storeA.close();
      storeA = null;

      const jsonBuf = Buffer.from(JSON.stringify(envelope), 'utf-8');
      expect(jsonBuf.length).toBeGreaterThan(33 * 1024 * 1024);

      // 1. Multipart upload of >33 MB JSON succeeds cleanly!
      appBHandle = createApiAppWithLifecycle({ dataDir: dirB, runtimeEnvironment: 'local' });
      const resB = await request(appBHandle.app)
        .post('/api/v1/mvp/storage/restore')
        .attach('file', jsonBuf, 'large_backup.json');
      expect(resB.status).toBe(200);
      expect(resB.body.status).toBe('restored');
      expect(resB.body.restoredFilesCount).toBe(1);
      appBHandle.closeStorage();
      appBHandle = null;

      storeB = new MvpDataStore(dirB);
      expect(storeB.getState().projects[0].name).toBe('КРУПНЫЙ ОБЪЕКТ > 32 МБ');
      const restoredBuf = storeB.readSourceFileBuffer(sf.id);
      expect(restoredBuf).not.toBeNull();
      expect(crypto.createHash('sha256').update(restoredBuf!).digest('hex')).toBe(largeSha);
      storeB.close();
      storeB = null;

      // 2. Gzipped backup upload also succeeds cleanly!
      const gzBuf = zlib.gzipSync(jsonBuf);
      appCHandle = createApiAppWithLifecycle({ dataDir: dirC, runtimeEnvironment: 'local' });
      const resC = await request(appCHandle.app)
        .post('/api/v1/mvp/storage/restore')
        .attach('file', gzBuf, 'large_backup.json.gz');
      expect(resC.status).toBe(200);
      expect(resC.body.restoredFilesCount).toBe(1);
    } finally {
      appCHandle?.closeStorage();
      storeB?.close();
      appBHandle?.closeStorage();
      storeA?.close();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
      fs.rmSync(dirC, { recursive: true, force: true });
    }
  }, 30_000);

  it('releases SQLite file handles cleanly across create, close, reopen, close, and strict directory removal (Windows EBUSY regression)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-sqlite-lifecycle-'));
    let app1: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let app2: ReturnType<typeof createApiAppWithLifecycle> | null = null;
    let directSqlite: SqliteMvpStorage | null = null;

    try {
      // 1. Create SQLite DB via Express app and persist a new project
      app1 = createApiAppWithLifecycle({ dataDir: dir, runtimeEnvironment: 'local' });
      const created = await request(app1.app).post('/api/v1/mvp/projects').send({
        name: 'Проверка закрытия SQLite',
        code: 'LOCK-01',
        plannedStartDate: '2027-06-01',
      });
      expect(created.status).toBe(201);
      const projectId = created.body.project.id as string;

      // Close first connection (idempotent close must also succeed)
      app1.closeStorage();
      app1.closeStorage();
      app1 = null;

      // 2. Reopen via a second Express app instance and verify persisted project
      app2 = createApiAppWithLifecycle({ dataDir: dir, runtimeEnvironment: 'local' });
      const boot = await request(app2.app).get('/api/v1/mvp/bootstrap');
      expect(boot.status).toBe(200);
      expect(boot.body.projects.some((p: { id: string }) => p.id === projectId)).toBe(true);
      app2.closeStorage();
      app2 = null;

      // 3. Reopen directly via SqliteMvpStorage, read, and close cleanly
      directSqlite = new SqliteMvpStorage(dir);
      const state = directSqlite.load();
      expect(state?.projects.some((p) => p.id === projectId)).toBe(true);
      directSqlite.close();
      directSqlite = null;

      // 4. Delete the temporary directory strictly (force: false) — on Windows this throws EBUSY if any handle leaks!
      expect(fs.existsSync(path.join(dir, 'buildplan.sqlite'))).toBe(true);
      fs.rmSync(dir, { recursive: true, force: false });
      expect(fs.existsSync(dir)).toBe(false);
    } finally {
      directSqlite?.close();
      app2?.closeStorage();
      app1?.closeStorage();
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('P7.2 — Windows Launcher & GitHub Actions Distribution Manifests', () => {
  it('contains valid C#/.NET 10 WinForms launcher project, icon, packager, and GitHub Actions workflow', () => {
    const root = path.resolve(process.cwd());
    const globalJson = JSON.parse(fs.readFileSync(path.join(root, 'global.json'), 'utf-8')) as {
      sdk?: { version?: string; rollForward?: string; allowPrerelease?: boolean };
    };
    expect(globalJson.sdk?.version).toBe('10.0.100');
    expect(globalJson.sdk?.rollForward).toBe('latestFeature');
    expect(globalJson.sdk?.allowPrerelease).toBe(false);

    const csproj = fs.readFileSync(path.join(root, 'launcher/BuildPlan.Launcher.csproj'), 'utf-8');
    expect(csproj).toContain('<TargetFramework>net10.0-windows</TargetFramework>');
    expect(csproj).toContain('<OutputType>WinExe</OutputType>');
    expect(csproj).toContain('<UseWindowsForms>true</UseWindowsForms>');
    expect(csproj).toContain('<AssemblyName>BuildPlan</AssemblyName>');

    const testCsproj = fs.readFileSync(
      path.join(root, 'launcher/BuildPlan.Launcher.Tests/BuildPlan.Launcher.Tests.csproj'),
      'utf-8',
    );
    expect(testCsproj).toContain('<TargetFramework>net10.0-windows</TargetFramework>');

    const ico = fs.readFileSync(path.join(root, 'launcher/Assets/buildplan.ico'));
    // Valid ICO magic header: 00 00 01 00
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);

    const workflow = fs.readFileSync(path.join(root, '.github/workflows/windows-build.yml'), 'utf-8');
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain('- main');
    expect(workflow).toContain("'v*'");
    expect(workflow).toContain('concurrency:');
    expect(workflow).toContain('cancel-in-progress:');
    expect(workflow).toContain('verify-node:');
    expect(workflow).toContain('verify-launcher:');
    expect(workflow).toContain('verify-browser-e2e:');
    expect(workflow).toContain('BUILDPLAN_E2E_BROWSER: chromium');
    expect(workflow).toContain('run: npx playwright install chromium');
    expect(workflow).toContain('run: npm run test:e2e');
    expect(workflow).toContain('package-windows-portable:');
    expect(workflow).toContain('needs: [verify-node, verify-launcher, verify-browser-e2e]');
    expect(workflow).toContain('windows-latest');
    expect(workflow).toContain('node:sqlite');
    expect(workflow).toContain('npm ci');
    expect(workflow).toContain('scripts/verify-platform-deps.mjs');
    expect(workflow).toContain('BuildPlan-AI-Windows-x64-Portable.zip');
    expect(workflow).toContain('actions/upload-artifact@v4');
    expect(workflow).not.toContain('continue-on-error');

    const verifier = fs.readFileSync(path.join(root, 'scripts/verify-platform-deps.mjs'), 'utf-8');
    expect(verifier).toContain('@rollup/rollup-win32-x64-msvc');
    expect(verifier).toContain('@esbuild/win32-x64');
    expect(verifier).toContain('@tailwindcss/oxide-win32-x64-msvc');
    expect(verifier).toContain('lightningcss-win32-x64-msvc');

    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf-8')) as {
      packages?: Record<string, unknown>;
    };
    const lockPkgs = Object.keys(lock.packages ?? {});
    for (const requiredPlatformPkg of [
      'node_modules/@rollup/rollup-win32-x64-msvc',
      'node_modules/@rollup/rollup-linux-x64-gnu',
      'node_modules/@esbuild/win32-x64',
      'node_modules/@esbuild/linux-x64',
      'node_modules/@tailwindcss/oxide-win32-x64-msvc',
      'node_modules/@tailwindcss/oxide-linux-x64-gnu',
      'node_modules/lightningcss-win32-x64-msvc',
      'node_modules/lightningcss-linux-x64-gnu',
    ]) {
      expect(lockPkgs).toContain(requiredPlatformPkg);
    }

    const packager = fs.readFileSync(path.join(root, 'scripts/build-portable-windows.ps1'), 'utf-8');
    expect(packager).toContain('--self-contained true');
    expect(packager).toContain('--omit=dev');
    expect(packager).toContain('BuildPlan-AI-Windows-x64-Portable');
  });
});
