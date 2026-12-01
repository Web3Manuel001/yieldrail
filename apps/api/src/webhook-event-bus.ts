import { createHmac } from 'node:crypto';

import type { DomainEvent, EventBusPort } from '@yieldrail/core';

import { InMemoryEventBus } from './in-memory-event-bus';

const DEFAULT_MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 250;

export interface WebhookEventBusOptions {
  readonly url: string;
  readonly secret: string;
  /** Delivery attempts before dead-lettering. Default 3. */
  readonly maxAttempts?: number;
  /** Injected for tests; defaults to a setTimeout sleep. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly fetchImpl?: typeof fetch;
  /** Structured sink for the dead-letter record; defaults to console JSON. */
  readonly log?: (record: Record<string, unknown>) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * POSTs each domain event to the configured URL with an HMAC-SHA256
 * signature: header `x-yieldrail-signature: sha256=<hex>` over
 * `${timestamp}.${body}`, plus `x-yieldrail-timestamp` (unix seconds) so the
 * receiver can reject stale replays.
 *
 * Delivery is fire-and-forget: `publish()` resolves immediately and never
 * rejects, so a dead endpoint cannot block or fail the use-case. Failures
 * retry with exponential backoff (250 ms, 500 ms); after `maxAttempts` the
 * event is dead-lettered to the structured log — event type, attempts and
 * last failure only, never the secret or the body.
 */
export class WebhookEventBus implements EventBusPort {
  private readonly url: string;
  private readonly secret: string;
  private readonly maxAttempts: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly log: (record: Record<string, unknown>) => void;
  private readonly inflight = new Set<Promise<void>>();

  constructor(options: WebhookEventBusOptions) {
    this.url = options.url;
    this.secret = options.secret;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.sleep = options.sleep ?? defaultSleep;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.log = options.log ?? ((record) => console.error(JSON.stringify(record)));
  }

  publish(event: DomainEvent): Promise<void> {
    const delivery = this.deliver(event).finally(() => {
      this.inflight.delete(delivery);
    });
    this.inflight.add(delivery);
    return Promise.resolve();
  }

  /** Test/shutdown hook: settles once every in-flight delivery finishes. */
  async drain(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  private async deliver(event: DomainEvent): Promise<void> {
    const body = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = `sha256=${createHmac('sha256', this.secret)
      .update(`${timestamp}.${body}`)
      .digest('hex')}`;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      let failure: string;
      try {
        const response = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-yieldrail-timestamp': timestamp,
            'x-yieldrail-signature': signature,
          },
          body,
        });
        if (response.status >= 200 && response.status < 300) return;
        failure = `HTTP ${response.status}`;
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }

      if (attempt < this.maxAttempts) {
        await this.sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
      } else {
        this.log({
          level: 'error',
          message: 'webhook.dead-letter',
          url: this.url,
          event: event.type,
          attempts: attempt,
          lastFailure: failure,
        });
      }
    }
  }
}

/**
 * Composition helper: `WEBHOOK_URL` + `WEBHOOK_SECRET` → signed webhook bus;
 * otherwise the in-memory bus. A URL without a secret logs a warning and
 * falls back (an unsigned webhook would be worthless to the receiver).
 */
export function createConfiguredEventBus(
  env: Readonly<Record<string, string | undefined>>,
): EventBusPort {
  const url = env.WEBHOOK_URL?.trim() ?? '';
  if (url === '') return new InMemoryEventBus();

  const secret = env.WEBHOOK_SECRET?.trim() ?? '';
  if (secret === '') {
    console.error(
      JSON.stringify({
        level: 'warn',
        message:
          'WEBHOOK_URL is set but WEBHOOK_SECRET is empty — webhooks disabled, using the in-memory bus',
      }),
    );
    return new InMemoryEventBus();
  }
  return new WebhookEventBus({ url, secret });
}
