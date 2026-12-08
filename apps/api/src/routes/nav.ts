import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import type { ApiContainer } from '../container';
import { sendError } from './http-error';

const productParamsSchema = z.object({
  productId: z.string().trim().min(1),
});

/** Read-only NAV quote: the scaled price and the instant it was evaluated. */
export function registerNavRoutes(
  app: FastifyInstance,
  container: ApiContainer,
): void {
  app.get('/v1/nav/:productId', async (request, reply) => {
    const params = productParamsSchema.safeParse(request.params);
    if (!params.success) {
      return reply.status(400).send({
        error: 'VALIDATION',
        message: 'Invalid product id',
        issues: params.error.issues,
      });
    }

    const nav = await container.nav.getNav(params.data.productId);
    if (!nav.ok) return sendError(reply, nav.error);

    return reply.status(200).send({
      productId: params.data.productId,
      navScaled: nav.value.toString(),
      effectiveAt: container.clock.now().toISOString(),
    });
  });
}
