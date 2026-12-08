import { AppError, type SweepRule } from '@yieldrail/core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import type { ApiContainer } from '../container';
import type { SweepTickSnapshot } from '../sweep-tick-store';
import { sendError } from './http-error';

/** Integer-minor amounts, as strings, exactly like the orders API. */
const minorAmountSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'amount must be an integer minor string')
  .transform((value) => BigInt(value));

const createRuleBodySchema = z
  .object({
    investorId: z.string().trim().min(1),
    productId: z.string().trim().min(1),
    keepIdleMinor: minorAmountSchema.refine(
      (value) => value >= 0n,
      'keepIdleMinor must be >= 0',
    ),
    minSweepMinor: minorAmountSchema
      .refine((value) => value > 0n, 'minSweepMinor must be positive')
      .optional(),
    enabled: z.boolean(),
  })
  .strict();

const listRulesQuerySchema = z
  .object({
    investorId: z.string().trim().min(1),
  })
  .strict();

function toRuleResponse(rule: SweepRule) {
  return {
    id: rule.id,
    investorId: rule.investorId,
    productId: rule.productId,
    keepIdleMinor: rule.keepIdleMinor.toString(),
    minSweepMinor: rule.minSweepMinor.toString(),
    enabled: rule.enabled,
  };
}

/**
 * The queried investor's slice of the last tick. Outcomes are per rule, so
 * other investors' results are dropped; `lastTick` is null until a tick has
 * run (a tick with none of this investor's rules keeps an empty outcome
 * list — it still proves the scheduler ran).
 */
function toLastTickResponse(
  tick: SweepTickSnapshot | null,
  ruleIds: ReadonlySet<string>,
) {
  if (tick === null) return null;
  return {
    runId: tick.runId,
    at: tick.at,
    outcomes: tick.outcomes.filter((outcome) => ruleIds.has(outcome.ruleId)),
  };
}

export function registerSweepRoutes(
  app: FastifyInstance,
  container: ApiContainer,
): void {
  app.post('/v1/sweeps', async (request, reply) => {
    const body = createRuleBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.status(400).send({
        error: 'VALIDATION',
        message: 'Invalid sweep rule request',
        issues: body.error.issues,
      });
    }

    const result = await container.createSweepRule.execute({
      investorId: body.data.investorId,
      productId: body.data.productId,
      keepIdleMinor: body.data.keepIdleMinor,
      enabled: body.data.enabled,
      ...(body.data.minSweepMinor === undefined
        ? {}
        : { minSweepMinor: body.data.minSweepMinor }),
    });
    if (!result.ok) return sendError(reply, result.error);

    return reply.status(200).send({ rule: toRuleResponse(result.value) });
  });

  app.get('/v1/sweeps', async (request, reply) => {
    const query = listRulesQuerySchema.safeParse(request.query);
    if (!query.success) {
      return reply.status(400).send({
        error: 'VALIDATION',
        message: 'Invalid sweep rule query',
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

    const rules = await container.sweepRules.listByInvestor(query.data.investorId);
    if (!rules.ok) return sendError(reply, rules.error);

    return reply.status(200).send({
      rules: rules.value.map(toRuleResponse),
      lastTick: toLastTickResponse(
        container.sweepTicks.last(),
        new Set(rules.value.map((rule) => rule.id)),
      ),
    });
  });
}
