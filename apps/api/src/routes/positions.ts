import { AppError, readPositions } from '@yieldrail/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import type { ApiContainer } from '../container';
import { sendError } from './http-error';

const listQuerySchema = z
  .object({
    investorId: z.string().trim().min(1),
  })
  .strict();

export function registerPositionRoutes(
  app: FastifyInstance,
  container: ApiContainer,
): void {
  app.get('/v1/positions', async (request, reply) => {
    const query = listQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.status(400).send({
        error: 'VALIDATION',
        message: 'Invalid position query',
        issues: query.error.issues,
      });
    }

    const investor = await container.investors.findById(query.data.investorId);
    if (!investor.ok) return sendError(reply, investor.error);
    if (investor.value === null) {
      return sendError(
        reply,
        new AppError('NOT_FOUND', `Investor not found: ${query.data.investorId}`),
      );
    }

    const positions = await readPositions(
      {
        ledger: container.ledger,
        nav: container.nav,
        products: container.products,
      },
      investor.value.id,
    );
    if (!positions.ok) return sendError(reply, positions.error);

    return reply.status(200).send({
      investorId: investor.value.id,
      positions: positions.value,
    });
  });
}
