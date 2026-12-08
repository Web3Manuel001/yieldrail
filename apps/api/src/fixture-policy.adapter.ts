import {
  AppError,
  err,
  ok,
  type EligibilityPolicy,
  type PolicyPort,
  type Result,
} from '@yieldrail/core';

/** Demo USTBL policy; production policies would come from config/storage. */
export const DEMO_USTBL_POLICY: EligibilityPolicy = Object.freeze({
  productId: 'USTBL',
  allowedJurisdictions: Object.freeze(['NG', 'GH']),
  minTier: 'retail',
});

/** Product ids the demo catalog offers; `GET /v1/positions` iterates this list. */
export const DEMO_PRODUCT_IDS: readonly string[] = Object.freeze([
  DEMO_USTBL_POLICY.productId,
]);

export function createFixturePolicyPort(
  policies: readonly EligibilityPolicy[] = [DEMO_USTBL_POLICY],
): PolicyPort {
  const byProduct = new Map(
    policies.map((policy) => [policy.productId, policy] as const),
  );

  return {
    async getPolicy(
      productId: string,
    ): Promise<Result<EligibilityPolicy, AppError>> {
      const policy = byProduct.get(productId);
      if (policy === undefined) {
        return err(
          new AppError('NOT_FOUND', `No eligibility policy for ${productId}`),
        );
      }
      return ok(policy);
    },
  };
}
