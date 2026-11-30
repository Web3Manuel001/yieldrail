/**
 * Mirror of the API's demo catalog (apps/api fixture policy). The API
 * exposes no product-list endpoint yet, so the dashboard offers the same
 * demo product; the server still validates every productId it receives.
 */
export const DEMO_PRODUCTS = ['USTBL'] as const;

export const DEFAULT_PRODUCT = 'USTBL';

/** Jurisdictions the demo fixture policy allows (2-letter codes). */
export const DEMO_JURISDICTIONS = ['NG', 'GH'] as const;
