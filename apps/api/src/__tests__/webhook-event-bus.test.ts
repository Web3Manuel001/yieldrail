import { createHmac } from 'node:crypto';

import type { DomainEvent } from '@yieldrail/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { InMemoryEventBus } from '../in-memory-event-bus';
import { WebhookEventBus, createConfiguredEventBus } from '../webhook-event-bus';

const EVENT: DomainEvent = {
  type: 'order.settled',
  occurredAt: '2026-01-01T00:00:00.000Z',
  payload: { orderId: 'order-1', status: 'SETTLED' },
};

const URL = 'https://hooks.example.test/yieldrail';
const SECRET = 'test-secret';

/** fetch stub: one scripted outcome per attempt ('throw' = network error). */
function harness(outcomes: Array<number | 'throw'>): {
  bus: WebhookEventBus;
  calls: Array<{ url: string; init: RequestInit }>;
  logs: Array<Record<string, unknown>>;
  sleeps: number[];
} {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const logs: Array<Record<string, unknown>> = [];
  const sleeps: number[] = [];
  const fetchImpl = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    calls.push({ url: String(input), init: init ?? {} });
    const outcome =
      outcomes[Math.min(calls.length - 1, outcomes.length - 1)] ?? 500;
    if (outcome === 'throw') throw new Error('network down');
    return new Response(JSON.stringify({ ok: true }), { status: outcome });
  }) as typeof fetch;

  const bus = new WebhookEventBus({
    url: URL,
    secret: SECRET,
    fetchImpl,
    sleep: async (ms) => void sleeps.push(ms),
    log: (record) => void logs.push(record),
  });
  return { bus, calls, logs, sleeps };
}

function onlyCall(calls: Array<{ url: string; init: RequestInit }>): {
  url: string;
  init: RequestInit;
} {
  const first = calls[0];
  if (first === undefined) throw new Error('expected exactly one webhook call');
  return first;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('WebhookEventBus', () => {
  it('signs timestamp.body with HMAC-SHA256 (independently recomputed)', async () => {
    const { bus, calls } = harness([200]);

    await bus.publish(EVENT);
    await bus.drain();

    expect(calls).toHaveLength(1);
    const { url, init } = onlyCall(calls);
    expect(url).toBe(URL);
    expect(init.method).toBe('POST');

    const headers = init.headers as Record<string, string>;
    const body = String(init.body);
    expect(headers['content-type']).toBe('application/json');
    expect(headers['x-yieldrail-timestamp']).toMatch(/^\d{10}$/);
    expect(JSON.parse(body)).toEqual(EVENT);

    // The receiver verifies: HMAC-SHA256(secret, `${timestamp}.${body}`).
    const expected = createHmac('sha256', SECRET)
      .update(`${headers['x-yieldrail-timestamp']}.${body}`)
      .digest('hex');
    expect(headers['x-yieldrail-signature']).toBe(`sha256=${expected}`);
  });

  it('retries a 500 with exponential backoff and succeeds', async () => {
    const { bus, calls, logs, sleeps } = harness([500, 500, 200]);

    await bus.publish(EVENT);
    await bus.drain();

    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([250, 500]);
    expect(logs).toHaveLength(0);
  });

  it('dead-letters after the attempt budget instead of retrying forever', async () => {
    const { bus, calls, logs, sleeps } = harness([500]);

    await bus.publish(EVENT);
    await bus.drain();

    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([250, 500]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 'error',
      message: 'webhook.dead-letter',
      event: 'order.settled',
      attempts: 3,
      lastFailure: 'HTTP 500',
      url: URL,
    });
    // The dead-letter record must not leak the payload or the secret.
    expect(JSON.stringify(logs[0])).not.toContain(SECRET);
    expect(JSON.stringify(logs[0])).not.toContain('order-1');
  });

  it('never blocks or fails the use-case when the endpoint is down', async () => {
    const { bus, logs } = harness(['throw']);

    // publish() resolves immediately — the use-case is not awaiting delivery.
    await expect(bus.publish(EVENT)).resolves.toBeUndefined();

    await bus.drain();
    // The failure only reaches the dead-letter log.
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      message: 'webhook.dead-letter',
      attempts: 3,
      lastFailure: 'network down',
    });
  });
});

describe('createConfiguredEventBus', () => {
  it('wires the webhook bus only when URL and secret are both set', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(createConfiguredEventBus({})).toBeInstanceOf(InMemoryEventBus);
    expect(createConfiguredEventBus({ WEBHOOK_URL: '' })).toBeInstanceOf(
      InMemoryEventBus,
    );
    // URL without a secret: warn and fall back rather than send unsigned.
    expect(
      createConfiguredEventBus({ WEBHOOK_URL: URL, WEBHOOK_SECRET: '' }),
    ).toBeInstanceOf(InMemoryEventBus);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(
      createConfiguredEventBus({
        WEBHOOK_URL: URL,
        WEBHOOK_SECRET: SECRET,
      }),
    ).toBeInstanceOf(WebhookEventBus);
  });
});
