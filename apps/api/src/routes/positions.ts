import { AppError, valueAtNav } from '@yieldrail/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import type { ApiContainer } from '../container';
import { sendError } from './http-error';

const listQuerySchema = z
  .object({
    investorId: z.string().trim().min(1),
  })
  .strict();

interface PositionDto {
  productId: string;
  sharesMinor: string;
  navScaled: string;
  valueMinor: string;
  remainderMinor: string;
}

/**
 * Read-only position valuation: shares from the ledger, priced at the
 * current NAV (`valueMinor = floor(shares * nav / 1e7)`, remainder kept).
 * It reports shares and value only — the investor's net-contributions
 * account is never presented as spendable cash.
 */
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

    const investor = container.investors.findById(query.data.investorId);
    if (!investor.ok) return sendError(reply, investor.error);
    if (investor.value === null) {
      return sendError(
        reply,
        new AppError('NOT_FOUND', `Investor not found: ${query.data.investorId}`),
      );
    }

    const positions: PositionDto[] = [];
    for (const productId of container.products) {
      const shares = container.ledger.getPosition(investor.value.id, productId);
      if (!shares.ok) return sendError(reply, shares.error);

      const nav = container.nav.getNav(productId);
      if (!nav.ok) return sendError(reply, nav.error);

      const { value, remainder } = valueAtNav(shares.value, nav.value);
      positions.push({
        productId,
        sharesMinor: shares.value.toString(),
        navScaled: nav.value.toString(),
        valueMinor: value.toString(),
        remainderMinor: remainder.toString(),
      });
    }

    return reply.status(200).send({
      investorId: investor.value.id,
      positions,
    });
  });
}
