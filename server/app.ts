import type Database from 'better-sqlite3';
import express from 'express';
import {
  apiErrorHandler,
  buildApiRateLimiter,
  buildCompressionMiddleware,
  buildCorsMiddleware,
  buildHelmetMiddleware,
} from './middleware/security.ts';
import { createAgentsRouter } from './routes/agentsRoutes.ts';
import { createEventsRouter } from './routes/eventsRoutes.ts';
import { createExportRouter } from './routes/exportRoutes.ts';
import { createOperationsRouter } from './routes/operationsRoutes.ts';
import { createProgramRouter } from './routes/programRoutes.ts';
import { getProviderStatus } from './services/aiProvider.ts';

export function createApp(db: Database.Database): express.Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(buildHelmetMiddleware());
  app.use(buildCorsMiddleware());
  app.use(buildCompressionMiddleware());
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', buildApiRateLimiter());

  // Health & Provider status (no secrets exposed)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.get('/api/provider-status', (_req, res) => {
    res.json(getProviderStatus());
  });

  app.use('/api', createEventsRouter(db));
  app.use('/api', createAgentsRouter(db));
  app.use('/api', createProgramRouter(db));
  app.use('/api', createOperationsRouter(db));
  app.use('/api', createExportRouter(db));

  app.use(apiErrorHandler);

  return app;
}
