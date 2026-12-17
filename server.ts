import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './src/server/app.js';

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
  const app = createApiApp({ dataDir: process.env.APP_DATA_DIR });
  const isProd = process.env.NODE_ENV === 'production';
  const port = resolvePort(isProd);
  const host = parseCliArg('--host') || process.env.APP_HOST || process.env.HOST || '0.0.0.0';

  let viteServer: Awaited<ReturnType<typeof createViteServer>> | null = null;

  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    viteServer = await createViteServer({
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
        html = await viteServer!.transformIndexHtml(req.originalUrl, html);
        res.status(200).set({ 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      } catch (err) {
        viteServer?.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[BuildPlan AI] Unhandled server error:', err);
    res.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'Внутренняя ошибка сервера расчёта.',
    });
  });

  const httpServer = app.listen(port, host, () => {
    console.log(
      `BuildPlan AI (MVP P0–P6) running at http://${host}:${port} (${isProd ? 'production' : 'development'})`,
    );
  });

  const shutdown = () => {
    httpServer.close(() => {
      if (viteServer) {
        void viteServer.close().finally(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start BuildPlan AI server:', err);
  process.exit(1);
});
