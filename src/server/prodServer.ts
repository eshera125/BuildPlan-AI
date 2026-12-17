import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApiAppWithLifecycle } from './app.js';
import { isLoopbackBindHost } from './security/localApiGuard.js';
import {
  detectRuntimeEnvironment,
  StoragePersistenceError,
} from './storage/storageAdapter.js';

/**
 * Loads optional .env file from config directory or app root without ever overwriting
 * variables already provided by the OS/launcher, and never logs values.
 */
function loadDotEnvFile(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  try {
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      if (!/^[A-Z0-9_]+$/i.test(key)) continue;
      if (process.env[key] !== undefined && process.env[key] !== '') continue;
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {
    // Non-fatal if .env is unreadable
  }
}

function parseCliArg(flag: string, argv: string[] = process.argv.slice(2)): string | undefined {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === flag && i + 1 < argv.length) {
      return argv[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

export function resolveDistDir(explicitDistDir?: string): string {
  if (explicitDistDir?.trim()) {
    return path.resolve(explicitDistDir.trim());
  }
  if (process.env.APP_DIST_DIR?.trim()) {
    return path.resolve(process.env.APP_DIST_DIR.trim());
  }
  if (process.env.APP_ROOT_DIR?.trim()) {
    return path.resolve(process.env.APP_ROOT_DIR.trim(), 'dist');
  }

  const candidates: string[] = [];

  // Relative to this compiled module:
  // - compiled: <appRoot>/dist-server/server/prodServer.js -> ../../.. -> <appRoot>/dist
  // - tsx source: <appRoot>/src/server/prodServer.ts -> ../../.. -> <appRoot>/dist
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  candidates.push(path.resolve(moduleDir, '..', '..', '..', 'dist'));
  candidates.push(path.resolve(moduleDir, '..', '..', 'dist'));
  candidates.push(path.resolve(process.cwd(), 'dist'));

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

export interface ProductionServerHandle {
  server: http.Server;
  host: string;
  port: number;
  distDir: string;
  close: () => Promise<void>;
}

export interface StartProductionServerOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  backupsDir?: string;
  configDir?: string;
  distDir?: string;
  instanceId?: string;
  runtimeEnvironment?: 'local' | 'cloud_preview';
  registerSignalHandlers?: boolean;
}

/**
 * Starts the standalone production BuildPlan AI server (Express + static React build).
 * Requires ZERO devDependencies (no Vite, no tsx, no TypeScript compiler) and works
 * independently of current working directory, including paths with spaces and Cyrillic.
 */
export async function startProductionServer(
  options?: StartProductionServerOptions,
): Promise<ProductionServerHandle> {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const inferredAppRoot = process.env.APP_ROOT_DIR?.trim()
    ? path.resolve(process.env.APP_ROOT_DIR.trim())
    : path.resolve(moduleDir, '..', '..', '..');

  const configDir = options?.configDir ?? process.env.APP_CONFIG_DIR?.trim();
  if (configDir) {
    loadDotEnvFile(path.join(path.resolve(configDir), '.env'));
  }
  loadDotEnvFile(path.join(inferredAppRoot, '.env'));

  const runtimeEnv = options?.runtimeEnvironment ?? detectRuntimeEnvironment();

  const defaultHost = runtimeEnv === 'cloud_preview' ? '0.0.0.0' : '127.0.0.1';
  const host = (
    options?.host ??
    parseCliArg('--host') ??
    process.env.APP_HOST ??
    defaultHost
  ).trim();

  if (runtimeEnv === 'local' && !isLoopbackBindHost(host) && process.env.ALLOW_REMOTE_BIND !== '1') {
    throw new Error(
      `Запуск в локальном режиме на внешнем интерфейсе «${host}» запрещён из соображений безопасности. Используйте 127.0.0.1.`,
    );
  }

  const rawPort = options?.port ?? Number(parseCliArg('--port') ?? process.env.APP_PORT ?? '3000');
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 3000;

  const distDir = resolveDistDir(options?.distDir ?? parseCliArg('--dist-dir'));
  const indexHtmlPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(
      `Повреждены файлы приложения: не найден клиентский интерфейс (${indexHtmlPath}). Выполните сборку или переустановите дистрибутив.`,
    );
  }

  const dataDir = options?.dataDir ?? parseCliArg('--data-dir') ?? process.env.APP_DATA_DIR;
  const backupsDir = options?.backupsDir ?? process.env.APP_BACKUPS_DIR;
  const instanceId = options?.instanceId ?? process.env.APP_INSTANCE_TOKEN?.trim() ?? undefined;

  let httpServer: http.Server | null = null;
  let closing = false;
  let closeFn: () => Promise<void> = async () => {};

  const { app, closeStorage } = createApiAppWithLifecycle({
    dataDir,
    backupsDir,
    runtimeEnvironment: runtimeEnv,
    instanceId,
    onGracefulShutdown: () => {
      void closeFn().finally(() => {
        if (options?.registerSignalHandlers !== false) {
          process.exit(0);
        }
      });
    },
  });

  app.use(
    express.static(distDir, {
      index: 'index.html',
      setHeaders: (res) => {
        if (runtimeEnv === 'local') {
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Referrer-Policy', 'no-referrer');
        }
      },
    }),
  );

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(indexHtmlPath);
  });

  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err instanceof StoragePersistenceError) {
        res.status(err.statusCode).json({
          code: err.code,
          message: err.message,
        });
        return;
      }
      console.error('[BuildPlan AI] Unhandled production server error:', err);
      res.status(500).json({
        code: 'INTERNAL_ERROR',
        message: 'Внутренняя ошибка сервера расчёта.',
      });
    },
  );

  httpServer = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(port, host, () => resolve(srv));
    srv.once('error', (err) => {
      closeStorage();
      reject(err);
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;

  closeFn = async () => {
    if (closing) return;
    closing = true;
    await new Promise<void>((resolve) => {
      if (!httpServer) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
      // Force-close idle keep-alive connections so shutdown is prompt
      if (typeof httpServer.closeAllConnections === 'function') {
        httpServer.closeAllConnections();
      }
    });
    closeStorage();
  };

  if (options?.registerSignalHandlers !== false) {
    const onSignal = () => {
      void closeFn().finally(() => process.exit(0));
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    process.once('exit', () => {
      closeStorage();
    });
  }

  console.log(
    `BuildPlan AI (P7.2) running at http://${host}:${actualPort} (production, env=${runtimeEnv}, storage=sqlite, node=${process.version})`,
  );

  return {
    server: httpServer,
    host,
    port: actualPort,
    distDir,
    close: closeFn,
  };
}

// Run immediately only when executed as the main script (never on test imports).
// Compare case-insensitively on Windows where drive letter casing may differ.
function normalizeEntryPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  normalizeEntryPath(process.argv[1]) === normalizeEntryPath(fileURLToPath(import.meta.url));

if (isEntryPoint) {
  startProductionServer().catch((err) => {
    console.error('[BuildPlan AI] Fatal startup error:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
