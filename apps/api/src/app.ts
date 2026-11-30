import Fastify, { type FastifyInstance } from 'fastify';

import type { ApiContainer } from './container';
import { registerInvestorRoutes } from './routes/investors';
import { registerNavRoutes } from './routes/nav';
import { registerOrderRoutes } from './routes/orders';
import { registerPositionRoutes } from './routes/positions';
import { registerSweepRoutes } from './routes/sweeps';

export interface BuildAppOptions {
  logger?: boolean;
}

export function buildApp(
  container: ApiContainer,
  options: BuildAppOptions = {},
): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? true });

  app.get('/health', async () => ({ ok: true }));
  registerInvestorRoutes(app, container);
  registerOrderRoutes(app, container);
  registerSweepRoutes(app, container);
  registerNavRoutes(app, container);
  registerPositionRoutes(app, container);

  return app;
}
