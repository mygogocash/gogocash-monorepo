import { Logger } from '@nestjs/common';

import type { PushTarget } from './push-transport';
import { WebPushAdapter, type WebPushSender } from './web-push.adapter';

const PAYLOAD = { title: 'Paid', body: 'Your withdrawal was paid.' };

function target(n: number): PushTarget {
  return {
    deviceId: `60000000000000000000000${n}`,
    transport: 'web',
    token: `https://fcm.googleapis.com/fcm/send/endpoint-${n}`,
    subscription: {
      endpoint: `https://fcm.googleapis.com/fcm/send/endpoint-${n}`,
      keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` },
    },
    locale: 'en',
  };
}

function httpError(statusCode: number): Error & { statusCode: number } {
  return Object.assign(new Error(`push service said ${statusCode}`), {
    statusCode,
  });
}

describe('WebPushAdapter', () => {
  const VAPID = {
    VAPID_SUBJECT: 'mailto:ops@gogocash.co',
    VAPID_PUBLIC_KEY: 'pub',
    VAPID_PRIVATE_KEY: 'priv',
  };

  beforeEach(() => {
    Object.assign(process.env, VAPID);
  });

  afterEach(() => {
    for (const key of Object.keys(VAPID)) delete process.env[key];
  });

  it('is unconfigured on a partial VAPID triple', () => {
    const adapter = new WebPushAdapter();

    expect(adapter.isConfigured(VAPID)).toBe(true);
    expect(adapter.isConfigured({ VAPID_SUBJECT: 'mailto:a@b.co' })).toBe(
      false,
    );
  });

  it('given no VAPID keys > then every device is permanent, never retried', async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const sendOne = jest.fn();

    const results = await new WebPushAdapter(sendOne).send(
      [target(1)],
      PAYLOAD,
    );

    expect(results[0]).toMatchObject({
      outcome: 'permanent',
      reason: 'vapid_not_configured',
    });
    expect(sendOne).not.toHaveBeenCalled();
  });

  it('encrypts to the stored subscription and passes VAPID per call', async () => {
    const calls: Parameters<WebPushSender>[0][] = [];
    const adapter = new WebPushAdapter(async (args) => {
      calls.push(args);
    });

    const results = await adapter.send([target(1)], {
      ...PAYLOAD,
      tag: 'gogocash-deadbeef',
      path: '/wallet',
      data: { reference: 'wd_1' },
    });

    expect(results).toEqual([
      { deviceId: target(1).deviceId, transport: 'web', outcome: 'sent' },
    ]);
    expect(calls[0].subscription).toEqual({
      endpoint: target(1).subscription?.endpoint,
      keys: { p256dh: 'p256dh-1', auth: 'auth-1' },
    });
    expect(JSON.parse(calls[0].payload)).toEqual({
      title: 'Paid',
      body: 'Your withdrawal was paid.',
      tag: 'gogocash-deadbeef',
      path: '/wallet',
      data: { reference: 'wd_1' },
    });
    // Per-call rather than module-level `setVapidDetails`, so the private key
    // does not outlive the send.
    expect(calls[0].credentials.privateKey).toBe('priv');
  });

  it.each([
    [404, 'prune'],
    [410, 'prune'],
    [429, 'retryable'],
    [500, 'retryable'],
    [503, 'retryable'],
    [400, 'permanent'],
    [401, 'permanent'],
    [403, 'permanent'],
    [413, 'permanent'],
  ] as const)('maps HTTP %s to %s', async (status, outcome) => {
    const adapter = new WebPushAdapter(async () => {
      throw httpError(status);
    });

    const results = await adapter.send([target(1)], PAYLOAD);

    expect(results[0].outcome).toBe(outcome);
  });

  it('treats a bare network failure as transient, not as a dead subscription', async () => {
    const adapter = new WebPushAdapter(async () => {
      throw new Error('ETIMEDOUT');
    });

    const results = await adapter.send([target(1)], PAYLOAD);

    expect(results[0]).toMatchObject({
      outcome: 'retryable',
      reason: 'network_error',
    });
  });

  it('given one gone subscription > then the other browsers still receive it', async () => {
    const adapter = new WebPushAdapter(async ({ subscription }) => {
      if (subscription.endpoint.endsWith('endpoint-1')) throw httpError(410);
    });

    const results = await adapter.send(
      [target(1), target(2), target(3)],
      PAYLOAD,
    );

    // Web Push has no batch endpoint, and Promise.all would have abandoned
    // devices 2 and 3 on the first rejection.
    expect(results.map((r) => r.outcome)).toEqual(['prune', 'sent', 'sent']);
  });

  it('prunes a web row that carries no usable key pair', async () => {
    const sendOne = jest.fn();
    const adapter = new WebPushAdapter(sendOne);

    const results = await adapter.send(
      [{ ...target(1), subscription: undefined }],
      PAYLOAD,
    );

    // Unusable by construction: nothing can be encrypted for it, so retrying
    // forever would be pointless and re-registration is the only path back.
    expect(results[0]).toMatchObject({
      outcome: 'prune',
      reason: 'subscription_incomplete',
    });
    expect(sendOne).not.toHaveBeenCalled();
  });

  /*
   * #5862 W-5: a row stored before the host rule (or written another way) is
   * never posted to. It is kept, not deleted, and never retried.
   */
  it.each([
    ['an IPv4 literal', 'https://169.254.169.254/latest/meta-data'],
    ['localhost', 'https://localhost:8443/push'],
    ['any other host', 'https://attacker.example/push'],
    ['an allowed host on another port', 'https://fcm.googleapis.com:8443/x'],
    ['an allowed host over plain http', 'http://fcm.googleapis.com/fcm/send/x'],
  ])(
    'skips a stored row whose endpoint is %s: not posted, permanent, kept',
    async (_label, endpoint) => {
      const sendOne = jest.fn();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const results = await new WebPushAdapter(sendOne).send(
        [
          {
            ...target(1),
            token: endpoint,
            subscription: { ...target(1).subscription!, endpoint },
          },
          target(2),
        ],
        PAYLOAD,
      );

      expect(results[0]).toMatchObject({
        outcome: 'permanent',
        reason: 'endpoint_not_allowed',
      });
      expect(results[1]).toMatchObject({ outcome: 'sent' });
      expect(sendOne).toHaveBeenCalledTimes(1);
      expect(sendOne.mock.calls[0][0].subscription.endpoint).toBe(
        target(2).subscription!.endpoint,
      );
      // #5862 L5: nothing is logged per send; the dispatcher marks the row
      // and logs once, so a stored row cannot flood the logs on every send.
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    },
  );

  it('never throws', async () => {
    const adapter = new WebPushAdapter(async () => {
      throw httpError(500);
    });

    await expect(adapter.send([target(1)], PAYLOAD)).resolves.toHaveLength(1);
    await expect(adapter.send([], PAYLOAD)).resolves.toEqual([]);
  });

  it('bounds stalled sends below the outbox lease and marks them retryable (#6640)', async () => {
    const adapter = new WebPushAdapter(() => new Promise<void>(() => {}), 15);

    const results = await adapter.send([target(1)], PAYLOAD);

    expect(results).toEqual([
      {
        deviceId: target(1).deviceId,
        transport: 'web',
        outcome: 'retryable',
        reason: 'web_push_timeout',
      },
    ]);
  });
});
