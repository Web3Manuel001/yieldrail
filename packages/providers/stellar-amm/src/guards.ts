import { AppError } from '@yieldrail/core';

/** Reject a request from an investor this adapter account does not serve. */
export function investorMismatch(
  investorId: string,
  expected: string,
): AppError | null {
  if (investorId === expected) return null;
  return new AppError(
    'VALIDATION',
    'Investor does not match this provider account',
  );
}

/** Reject a product this provider does not offer. */
export function unknownProduct(
  productId: string,
  expected: string,
): AppError | null {
  if (productId === expected) return null;
  return new AppError('NOT_FOUND', `Unknown product: ${productId}`);
}
