import type { ApiError } from '../api/client';

/**
 * Surfaces an API failure verbatim: the server's error code (VALIDATION,
 * NOT_FOUND, KYC_REJECTED, INSUFFICIENT_FUNDS, NETWORK, ...) in a badge
 * beside the message, so demos fail loudly and legibly.
 */
export function ErrorBanner({
  error,
}: {
  readonly error: ApiError | null;
}) {
  if (error === null) return null;
  return (
    <div
      role="alert"
      className="mb-4 rounded-md border border-red-500/40 bg-red-950/70 px-4 py-3 text-sm text-red-100"
    >
      <span className="mr-2 rounded bg-red-900 px-1.5 py-0.5 font-mono text-xs font-semibold">
        {error.code}
      </span>
      {error.message}
    </div>
  );
}
