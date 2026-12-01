export interface SeedApiResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface SeedApiRequest {
  readonly method: 'GET' | 'POST';
  /** Path plus query, e.g. `/v1/positions?investorId=...`. */
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** Minimal HTTP surface the seed needs from the running API. */
export interface SeedApi {
  request(input: SeedApiRequest): Promise<SeedApiResponse>;
}

/**
 * Talk to the API over HTTP. The seed never imports the API's internals: the
 * API is the composition root, and the seed is just another client of it.
 */
export function createSeedApi(baseUrl: string): SeedApi {
  return {
    async request(input) {
      const url = new URL(input.path, baseUrl);
      let response: Response;
      try {
        response = await fetch(url, {
          method: input.method,
          headers: {
            ...(input.body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
            ...input.headers,
          },
          ...(input.body === undefined
            ? {}
            : { body: JSON.stringify(input.body) }),
        });
      } catch (error) {
        throw new Error(
          `API not reachable at ${baseUrl} — start it with "pnpm dev:api" in another terminal, then re-run "pnpm seed:demo".`,
          { cause: error },
        );
      }

      const text = await response.text();
      let body: unknown = null;
      if (text !== '') {
        try {
          body = JSON.parse(text);
        } catch {
          body = text;
        }
      }
      return { status: response.status, body };
    },
  };
}

/** Render an API error body as an operator-facing message. */
export function describeBody(body: unknown): string {
  if (typeof body === 'object' && body !== null) {
    const record = body as { message?: unknown; error?: unknown };
    if (record.message !== undefined) return String(record.message);
    if (record.error !== undefined) return String(record.error);
    return JSON.stringify(body);
  }
  return String(body);
}

/** Unwrap a 200 JSON object response, or throw with the API's error message. */
export function expectOk(
  response: SeedApiResponse,
  what: string,
): Record<string, unknown> {
  if (response.status !== 200) {
    throw new Error(
      `${what} failed (HTTP ${response.status}): ${describeBody(response.body)}`,
    );
  }
  if (typeof response.body !== 'object' || response.body === null) {
    throw new Error(`${what} failed: unexpected response body`);
  }
  return response.body as Record<string, unknown>;
}
