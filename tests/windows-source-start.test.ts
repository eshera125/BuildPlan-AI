import { execFile, type ExecFileException } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

// Test the PowerShell wrapper, including the caller's environment after it returns.
// The fixture skips bundling; the backend and its .env/SQLite handling are real.
const script = fileURLToPath(new URL('../scripts/start.ps1', import.meta.url));
const backend = new URL('../src/server/prodServer.ts', import.meta.url).href;
const tsxApi = createRequire(import.meta.url).resolve('tsx/esm/api');
const execFileAsync = promisify(execFile);

it.runIf(process.platform === 'win32').each(['default', 'explicit', 'failed-start'])(
  'start.ps1 -Prod resolves the source .env and restores APP_ROOT_DIR: %s',
  async (mode) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-start-env-'));
    try {
      const proj = path.join(tmp, 'source copy');
      const alternate = path.join(tmp, 'alternate root');
      const expected = mode === 'explicit' ? alternate : proj;
      const dist = path.join(tmp, 'dist');
      for (const dir of [alternate, dist, path.join(proj, 'scripts'), path.join(proj, 'node_modules')]) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.copyFileSync(script, path.join(proj, 'scripts', 'start.ps1'));
      for (const dir of [proj, alternate]) {
        fs.writeFileSync(path.join(dir, '.env'), 'APP_BACKUPS_DIR=' + path.join(dir, 'selected backups') + '\n');
      }
      fs.writeFileSync(path.join(dist, 'index.html'), 'synthetic');
      fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ scripts: {
        'build:prod': 'node -e "process.exit(0)"', 'start:prod': 'node probe.cjs',
      } }));
      fs.writeFileSync(path.join(proj, 'probe.cjs'), `
        const fs = require('node:fs');
        const path = require('node:path');
        (async () => {
          // PowerShell can expand an 8.3 TEMP path. Check directory identity, not its spelling,
          // before letting the backend read configuration. Missing or unrelated roots still fail.
          const actual = process.env.APP_ROOT_DIR;
          if (!actual || !path.isAbsolute(actual) ||
              fs.realpathSync.native(actual) !== fs.realpathSync.native(process.env.BP_EXPECTED)) {
            throw Error('Wrong source root');
          }
          fs.writeFileSync('root-observed', actual);
          const { tsImport } = require(process.env.BP_TSX_API);
          const { startProductionServer } = await tsImport(process.env.BP_BACKEND, __filename);
          const server = await startProductionServer({port: 0, registerSignalHandlers: false});
          try {
            const base = 'http://127.0.0.1:' + server.port + '/api/v1';
            const h = await fetch(base + '/health');
            if (!h.ok || (await h.json()).storageMode !== 'sqlite') throw Error('No healthy SQLite server');
            // Startup is lazy. Exercise the real .env-selected directory when a safety copy is mandatory.
            if (fs.existsSync(path.join(process.env.BP_EXPECTED, 'selected backups'))) throw Error('Eager backup directory');
            const backup = await fetch(base + '/mvp/storage/backup?scope=database_only');
            if (!backup.ok) throw Error('Synthetic backup failed');
            const restore = await fetch(base + '/mvp/storage/restore', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: await backup.text()
            });
            if (!restore.ok || (await restore.json()).status !== 'restored') throw Error('Synthetic restore failed');
          } finally { await server.close(); }
        })().catch(e => {
          if (process.env.BP_MODE === 'failed-start' &&
              e.message.includes(path.join(process.env.APP_DIST_DIR, 'index.html'))) {
            fs.writeFileSync('missing-client-observed', 'yes');
          }
          console.error(e.message); process.exitCode = 1;
        });
      `);
      // The script is deliberately invoked from outside the source directory.
      const wrapper = path.join(tmp, 'caller.ps1');
      fs.writeFileSync(wrapper, `
        $before = $env:APP_ROOT_DIR
        $here = (Get-Location).Path
        $failed = $false
        try { & "$env:BP_PROJECT\\scripts\\start.ps1" -Prod } catch { $failed = $true }
        if ($env:APP_ROOT_DIR -cne $before -or (Get-Location).Path -cne $here) { exit 91 }
        if ($failed -ne ($env:BP_MODE -eq 'failed-start')) { exit 92 }
        exit 0
      `);
      const root = process.env.SystemRoot!;
      const shell = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const env: NodeJS.ProcessEnv = {
        SystemRoot: root, ComSpec: path.join(root, 'System32', 'cmd.exe'),
        PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, TEMP: tmp, TMP: tmp, USERPROFILE: tmp,
        APPDATA: tmp, LOCALAPPDATA: tmp, npm_config_cache: path.join(tmp, 'npm-cache'),
        npm_config_userconfig: path.join(tmp, 'user.npmrc'), npm_config_globalconfig: path.join(tmp, 'global.npmrc'),
        npm_config_offline: 'true', npm_config_update_notifier: 'false',
        APP_HOST: '127.0.0.1', APP_PORT: '0', APP_RUNTIME_ENV: 'local',
        APP_DATA_DIR: path.join(tmp, 'data'), APP_CONFIG_DIR: path.join(tmp, 'config'),
        APP_DIST_DIR: mode === 'failed-start' ? path.join(tmp, 'missing-dist') : dist,
        BP_PROJECT: proj, BP_EXPECTED: expected, BP_BACKEND: backend, BP_TSX_API: tsxApi, BP_MODE: mode,
      };
      if (mode === 'explicit') env.APP_ROOT_DIR = alternate;
      // Keep the worker responsive to Vitest RPC while PowerShell and npm run on a slow host.
      await execFileAsync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', wrapper],
        { cwd: tmp, env, encoding: 'utf8', windowsHide: true, timeout: 45_000 }).catch((error: ExecFileException) => {
        throw new Error(`PowerShell wrapper failed (${error.code ?? error.signal ?? error.message}):\n${error.stdout ?? ''}${error.stderr ?? ''}`, { cause: error });
      });
      const observed = fs.readFileSync(path.join(proj, 'root-observed'), 'utf8');
      expect(fs.realpathSync.native(observed)).toBe(fs.realpathSync.native(expected));
      if (mode === 'explicit') expect(observed).toBe(alternate);
      expect(fs.existsSync(path.join(proj, 'missing-client-observed'))).toBe(mode === 'failed-start');
      expect(fs.existsSync(path.join(expected, 'selected backups'))).toBe(mode !== 'failed-start');
      if (mode !== 'failed-start') {
        expect(fs.readdirSync(path.join(expected, 'selected backups'))).toEqual([expect.stringMatching(/^pre_restore_.*\.json$/)]);
      }
      expect(fs.existsSync(path.join(expected === proj ? alternate : proj, 'selected backups'))).toBe(false);
      expect(fs.existsSync(path.join(tmp, 'data', 'backups'))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 50_000,
);
