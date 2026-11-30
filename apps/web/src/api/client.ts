import type {
  OnboardResponse,
  OrderResponse,
  PositionsResponse,
  ReconciliationDto,
  SweepRuleDto,
  SweepsResponse,
} from './dto';

/**
 * API failure carrying the server's error code (VALIDATION, NOT_FOUND,
 * KYC_REJECTED, INSUFFICIENT_FUNDS, ...) so screens can surface it verbatim.
 * `status` is 0 for client-side validation and network failures.
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

interface ApiErrorBody {
  readonly error?: unknown;
  readonly message?: unknown;
}

async function toApiError(response: Response): Promise<ApiError> {
  const fallback = new ApiError(
    `HTTP_${response.status}`,
    response.statusText === ''
      ? `Request failed with status ${response.status}`
      : response.statusText,
    response.status,
  );
  try {
    const body = (await response.json()) as ApiErrorBody;
    const code = typeof body.error === 'string' ? body.error : fallback.code;
    const message =
      typeof body.message === 'string' ? body.message : fallback.message;
    return new ApiError(code, message, response.status);
  } catch {
    // Non-JSON error body (proxy/HTML): keep the status-derived fallback.
    return fallback;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the YieldRail API', 0);
  }
  if (!response.ok) throw await toApiError(response);
  return (await response.json()) as T;
}

function jsonBody(payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

export interface OnboardInput {
  readonly investorId: string;
  readonly wallet: string;
  readonly jurisdiction: string;
  readonly productId: string;
}

/** Replay-safe: onboarding again returns the same eligibility passport. */
export function onboardInvestor(input: OnboardInput): Promise<OnboardResponse> {
  return request<OnboardResponse>('/v1/investors', jsonBody(input));
}

export function fetchEligibility(
  investorId: string,
  productId: string,
): Promise<OnboardResponse> {
  const query = new URLSearchParams({ productId });
  return request<OnboardResponse>(
    `/v1/investors/${encodeURIComponent(investorId)}/eligibility?${query}`,
  );
}

export function fetchPositions(investorId: string): Promise<PositionsResponse> {
  const query = new URLSearchParams({ investorId });
  return request<PositionsResponse>(`/v1/positions?${query}`);
}

export function fetchSweeps(investorId: string): Promise<SweepsResponse> {
  const query = new URLSearchParams({ investorId });
  return request<SweepsResponse>(`/v1/sweeps?${query}`);
}

export interface CreateSweepRuleInput {
  readonly investorId: string;
  readonly productId: string;
  /** Integer-minor string — callers convert decimal input first. */
  readonly keepIdleMinor: string;
  readonly enabled: boolean;
  readonly minSweepMinor?: string;
}

export function upsertSweepRule(
  input: CreateSweepRuleInput,
): Promise<{ readonly rule: SweepRuleDto }> {
  return request(`/v1/sweeps`, jsonBody(input));
}

export type CreateOrderInput =
  | {
      readonly kind: 'subscribe';
      readonly investorId: string;
      readonly productId: string;
      /** Decimal string; the server parses it (never a float here). */
      readonly usdcAmount: string;
    }
  | {
      readonly kind: 'redeem';
      readonly investorId: string;
      readonly productId: string;
      readonly sharesAmount: string;
    };

/** One order per Idempotency-Key: retries with the same key replay safely. */
export function createOrder(
  input: CreateOrderInput,
  idempotencyKey: string,
): Promise<OrderResponse> {
  return request<OrderResponse>('/v1/orders', {
    ...jsonBody(input),
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
  });
}

export function fetchOrder(orderId: string): Promise<OrderResponse> {
  return request<OrderResponse>(`/v1/orders/${encodeURIComponent(orderId)}`);
}

/**
 * Task 7 will back this with GET /v1/reconcile. Until then the stub returns
 * `available: false` so the panel's fetch -> render wiring is already live.
 */
export async function fetchReconciliation(
  _investorId: string,
): Promise<ReconciliationDto> {
  return {
    available: false,
    note: 'Reconciliation ships in Task 7 (ledger vs on-chain proof).',
  };
}
