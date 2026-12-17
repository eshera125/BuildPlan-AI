import express from 'express';
import { createMvpRouter } from './api/mvpRouter.js';
import { createApiRouter } from './api/router.js';
import { P0ScenarioStore } from './services/demoService.js';
import { MvpDataStore } from './services/mvpStore.js';

export interface AppServerOptions {
  dataDir?: string;
}

export function createApiApp(options?: AppServerOptions): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  const dataDir = options?.dataDir ?? process.env.APP_DATA_DIR;
  const p0Store = new P0ScenarioStore(dataDir);
  const mvpStore = new MvpDataStore(dataDir);

  app.use('/api/v1', createApiRouter(p0Store));
  app.use('/api/v1/mvp', createMvpRouter(mvpStore));

  return app;
}
