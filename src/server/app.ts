import express from 'express';
import { createMvpRouter } from './api/mvpRouter.js';
import { createApiRouter } from './api/router.js';
import { createLocalApiGuardMiddleware } from './security/localApiGuard.js';
import { P0ScenarioStore } from './services/demoService.js';
import { MvpDataStore } from './services/mvpStore.js';
import {
  type MvpStorageAdapter,
  type RuntimeEnvironmentKind,
  StoragePersistenceError,
} from './storage/storageAdapter.js';

export interface AppServerOptions {
  dataDir?: string;
  backupsDir?: string;
  storageAdapter?: MvpStorageAdapter;
  runtimeEnvironment?: RuntimeEnvironmentKind;
  instanceId?: string;
  onGracefulShutdown?: () => void;
}

export interface CreatedApiApp {
  app: express.Express;
  closeStorage: () => void;
}

export function createApiAppWithLifecycle(options?: AppServerOptions): CreatedApiApp {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32mb' }));

  const dataDir = options?.dataDir ?? process.env.APP_DATA_DIR;
  const backupsDir = options?.backupsDir ?? process.env.APP_BACKUPS_DIR;
  const p0Store = new P0ScenarioStore(dataDir);
  const mvpStore = new MvpDataStore(dataDir, {
    adapter: options?.storageAdapter,
    backupsDir,
  });

  // Protect local API from third-party web pages (cross-origin, cross-site, DNS rebinding)
  app.use(
    '/api',
    createLocalApiGuardMiddleware({
      runtimeEnvironment: options?.runtimeEnvironment,
    }),
  );

  app.use(
    '/api/v1',
    createApiRouter(p0Store, mvpStore, {
      instanceId: options?.instanceId,
      onGracefulShutdown: options?.onGracefulShutdown,
    }),
  );
  app.use('/api/v1/mvp', createMvpRouter(mvpStore));

  // Structured error handler for persistence failures (never silently returns HTTP 200!)
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err instanceof StoragePersistenceError) {
        res.status(err.statusCode).json({
          code: err.code,
          message: err.message,
        });
        return;
      }
      next(err);
    },
  );

  return {
    app,
    closeStorage: () => mvpStore.close(),
  };
}

export function createApiApp(options?: AppServerOptions): express.Express {
  return createApiAppWithLifecycle(options).app;
}
