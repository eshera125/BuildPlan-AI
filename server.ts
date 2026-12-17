import fs from 'node:fs';
import path from 'node:path';
import { createApiAppWithLifecycle } from './src/server/app.js';
import { startProductionServer } from './src/server/prodServer.js';
import {
  detectRuntimeEnvironment,
  StoragePersistenceError,
} from './src/server/storage/storageAdapter.js';
import type express from 'express';

/**
 * Lightweight zero-dependency .env loader for local Windows/macOS/Linux runs.
 * Never overwrites variables already supplied by the OS or AI Studio Secrets.
 */
function loadLocalDotEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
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

function parseCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === flag && i + 1 < args.length) {
      return args[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

function resolvePort(isProd: boolean): number {
  const cliPort = parseCliArg('--port');
  const raw =
    cliPort ||
    process.env.APP_PORT ||
    (!isProd && process.env.PORT === '8080' ? undefined : process.env.PORT) ||
    '3000';
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : 3000;
}

async function startServer(): Promise<void> {
  loadLocalDotEnv();
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.argv.includes('--prod') ||
    process.argv.includes('--production');

  if (isProd) {
    await startProductionServer();
    return;
  }

  const runtimeEnv = detectRuntimeEnvironment();
  const port = resolvePort(false);
  const defaultHost = runtimeEnv === 'cloud_preview' ? '0.0.0.0' : '127.0.0.1';
  const host = parseCliArg('--host') || process.env.APP_HOST || process.env.HOST || defaultHost;

  const { app, closeStorage } = createApiAppWithLifecycle({
    dataDir: process.env.APP_DATA_DIR,
    backupsDir: process.env.APP_BACKUPS_DIR,
    runtimeEnvironment: runtimeEnv,
  });

  const { createServer: createViteServer } = await import('vite');
  const viteServer = await createViteServer({
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
      allowedHosts: true,
    },
    appType: 'custom',
  });

  app.use(viteServer.middlewares);

  app.get('*', async (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    try {
      const indexPath = path.resolve(process.cwd(), 'index.html');
      let html = fs.readFileSync(indexPath, 'utf-8');
      html = await viteServer.transformIndexHtml(req.originalUrl, html);
      res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    } catch (err) {
      viteServer.ssrFixStacktrace(err as Error);
      next(err);
    }
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof StoragePersistenceError) {
      res.status(err.statusCode).json({
        code: err.code,
        message: err.message,
      });
      return;
    }
    console.error('[BuildPlan AI] Unhandled server error:', err);
    res.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'Внутренняя ошибка сервера расчёта.',
    });
  });

  const httpServer = app.listen(port, host, () => {
    console.log(
      `BuildPlan AI (P7.2) running at http://${host}:${port} (development, env=${runtimeEnv}, storage=sqlite)`,
    );
  });

  const shutdown = () => {
    httpServer.close(() => {
      closeStorage();
      void viteServer.close().finally(() => process.exit(0));
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start BuildPlan AI server:', err);
  process.exit(1);
});
