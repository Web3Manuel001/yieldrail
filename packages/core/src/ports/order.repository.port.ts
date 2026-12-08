import type { Stroops } from '../money/money';
import type { Order, OrderKind, OrderStatus } from '../flow/orders/order';
import type { AppError } from '../shared/errors';
import type { Result } from '../shared/result';

/** Everything needed to reserve a new order; id and timestamps are generated. */
export interface ReserveOrderInput {
  readonly kind: OrderKind;
  readonly investorId: string;
  readonly productId: string;
  readonly usdcAmountMinor: Stroops;
  readonly sharesMinor: Stroops;
  readonly navScaled: bigint;
  readonly remainderMinor: bigint;
}

export interface ReservedOrder {
  readonly order: Order;
  /** False when the idempotency key already reserved an order. */
  readonly created: boolean;
}

export interface UpdateOrderStatusPatch {
  readonly collectTxHash?: string;
  readonly mintTxHash?: string;
  readonly refundTxHash?: string;
  readonly burnTxHash?: string;
  readonly payoutTxHash?: string;
}

/** Persistence boundary for order orchestration. */
export interface OrderRepositoryPort {
  /**
   * Atomically create a PENDING order. A repeated idempotency key returns the
   * original order with `created: false`; reusing a key for a different
   * investor/product/kind/amount is a CONFLICT.
   */
  reserve(
    idempotencyKey: string,
    input: ReserveOrderInput,
  ): Promise<Result<ReservedOrder, AppError>>;

  /**
   * Advance the order through the state machine, optionally recording hashes.
   * Repeating the current status patches hashes without a transition. When
   * `expectedStatus` is provided, only the runner holding that status may
   * update the order; a concurrent advance returns CONFLICT.
   */
  updateStatus(
    id: string,
    status: OrderStatus,
    patch?: UpdateOrderStatusPatch,
    expectedStatus?: OrderStatus,
  ): Promise<Result<Order, AppError>>;

  findById(id: string): Promise<Result<Order | null, AppError>>;

  findByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<Result<Order | null, AppError>>;
}
