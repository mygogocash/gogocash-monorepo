import {
  ExpoPushAdapter,
  type ExpoPushClient,
  type ExpoPushMessage,
  type ExpoPushTicket,
} from './expo-push.adapter';
import type { PushTarget } from './push-transport';

const PAYLOAD = { title: 'Paid', body: 'Your withdrawal was paid.' };

function target(n: number, locale: PushTarget['locale'] = 'en'): PushTarget {
  return {
    deviceId: `50000000000000000000000${n}`,
    transport: 'expo',
    token: `ExponentPushToken[device-${n}]`,
    locale,
  };
}

/** Chunks at two messages, so chunk mapping is actually exercised. */
function fakeClient(
  send: (messages: ExpoPushMessage[]) => Promise<ExpoPushTicket[]>,
  receipts: ExpoPushClient['getPushNotificationReceiptsAsync'] = async () => ({}),
): ExpoPushClient {
  return {
    chunkPushNotifications: (messages) => {
      const chunks: ExpoPushMessage[][] = [];
      for (let i = 0; i < messages.length; i += 2) {
        chunks.push(messages.slice(i, i + 2));
      }
      return chunks;
    },
    sendPushNotificationsAsync: send,
    chunkPushNotificationReceiptIds: (ids) => [ids],
    getPushNotificationReceiptsAsync: receipts,
  };
}

function adapterWith(client: ExpoPushClient): ExpoPushAdapter {
  return new ExpoPushAdapter(async () => client);
}

describe('ExpoPushAdapter', () => {
  beforeEach(() => {
    process.env.EXPO_ACCESS_TOKEN = 'test-access-token';
  });

  afterEach(() => {
    delete process.env.EXPO_ACCESS_TOKEN;
  });

  it('reports itself unconfigured without an access token', () => {
    expect(new ExpoPushAdapter().isConfigured({})).toBe(false);
    expect(
      new ExpoPushAdapter().isConfigured({ EXPO_ACCESS_TOKEN: 'tok' }),
    ).toBe(true);
  });

  it('given no access token > then every device is permanent, never retried', async () => {
    delete process.env.EXPO_ACCESS_TOKEN;
    const send = jest.fn();

    const results = await adapterWith(fakeClient(send)).send(
      [target(1)],
      PAYLOAD,
    );

    // A missing secret cannot be fixed by trying again, so queueing a retry
    // would only build a backlog no member ever benefits from.
    expect(results).toEqual([
      {
        deviceId: target(1).deviceId,
        transport: 'expo',
        outcome: 'permanent',
        reason: 'expo_not_configured',
      },
    ]);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends in chunks and maps each ticket back to its own device', async () => {
    const sent: ExpoPushMessage[][] = [];
    const client = fakeClient(async (messages) => {
      sent.push(messages);
      return messages.map((_, index) => ({
        status: 'ok' as const,
        id: `receipt-${sent.length}-${index}`,
      }));
    });

    const results = await adapterWith(client).send(
      [target(1), target(2), target(3)],
      PAYLOAD,
    );

    expect(sent).toHaveLength(2);
    expect(sent[0]).toHaveLength(2);
    expect(sent[1]).toHaveLength(1);
    expect(sent[0][0]).toMatchObject({
      to: 'ExponentPushToken[device-1]',
      title: 'Paid',
      body: 'Your withdrawal was paid.',
      priority: 'high',
    });
    expect(results.map((r) => r.outcome)).toEqual(['sent', 'sent', 'sent']);
    expect(results.map((r) => r.receiptId)).toEqual([
      'receipt-1-0',
      'receipt-1-1',
      'receipt-2-0',
    ]);
  });

  it('keeps duplicate-token targets mapped to their exact message objects', async () => {
    const first = target(1);
    const second = { ...target(2), token: first.token };
    const client = fakeClient(async () => [
      { status: 'ok', id: 'receipt-first' },
      { status: 'ok', id: 'receipt-second' },
    ]);

    const results = await adapterWith(client).send([first, second], PAYLOAD);

    expect(results).toEqual([
      {
        deviceId: first.deviceId,
        transport: 'expo',
        outcome: 'sent',
        receiptId: 'receipt-first',
      },
      {
        deviceId: second.deviceId,
        transport: 'expo',
        outcome: 'sent',
        receiptId: 'receipt-second',
      },
    ]);
  });

  it('does not shift ticket positions when a chunk message has no target mapping', async () => {
    const client: ExpoPushClient = {
      ...fakeClient(async () => [
        {
          status: 'error',
          details: { error: 'DeviceNotRegistered' },
        },
        { status: 'ok', id: 'receipt-second' },
      ]),
      chunkPushNotifications: (messages) => [
        [{ ...messages[0], to: 'ExponentPushToken[unknown]' }, messages[1]],
      ],
    };

    const results = await adapterWith(client).send(
      [target(1), target(2)],
      PAYLOAD,
    );

    expect(results).toEqual([
      {
        deviceId: target(2).deviceId,
        transport: 'expo',
        outcome: 'sent',
        receiptId: 'receipt-second',
      },
    ]);
  });

  it('carries the in-app path through as notification data', async () => {
    const sent: ExpoPushMessage[] = [];
    const client = fakeClient(async (messages) => {
      sent.push(...messages);
      return messages.map(() => ({ status: 'ok' as const, id: 'r' }));
    });

    await adapterWith(client).send([target(1)], {
      ...PAYLOAD,
      path: '/wallet',
      data: { reference: 'wd_1' },
    });

    expect(sent[0].data).toEqual({ path: '/wallet', reference: 'wd_1' });
  });

  it('given DeviceNotRegistered > then that device prunes and the others still send', async () => {
    const client = fakeClient(async (messages) =>
      messages.map((message) =>
        message.to === 'ExponentPushToken[device-1]'
          ? {
              status: 'error' as const,
              message: 'gone',
              details: { error: 'DeviceNotRegistered' as const },
            }
          : { status: 'ok' as const, id: 'receipt-ok' },
      ),
    );

    const results = await adapterWith(client).send(
      [target(1), target(2)],
      PAYLOAD,
    );

    // Partial failure is the normal case for a member with several devices.
    expect(results).toEqual([
      {
        deviceId: target(1).deviceId,
        transport: 'expo',
        outcome: 'prune',
        reason: 'DeviceNotRegistered',
      },
      {
        deviceId: target(2).deviceId,
        transport: 'expo',
        outcome: 'sent',
        receiptId: 'receipt-ok',
      },
    ]);
  });

  it.each([
    ['MessageRateExceeded', 'retryable'],
    ['ProviderError', 'retryable'],
    ['ExpoError', 'retryable'],
    ['MessageTooBig', 'permanent'],
    ['DeveloperError', 'permanent'],
    ['InvalidCredentials', 'permanent'],
  ] as const)(
    'classifies %s as %s and never prunes it',
    async (code, outcome) => {
      const client = fakeClient(async () => [
        { status: 'error', message: 'nope', details: { error: code } },
      ]);

      const results = await adapterWith(client).send([target(1)], PAYLOAD);

      expect(results[0]).toEqual({
        deviceId: target(1).deviceId,
        transport: 'expo',
        outcome,
        reason: code,
      });
    },
  );

  it('treats an unknown error code as transient rather than deleting a device', async () => {
    const client = fakeClient(async () => [
      {
        status: 'error',
        message: 'new failure mode',
        // Expo can add codes; the fail-safe answer is "try later", not "delete".
        details: { error: 'SomeFutureCode' as never },
      },
    ]);

    const results = await adapterWith(client).send([target(1)], PAYLOAD);

    expect(results[0].outcome).toBe('retryable');
    expect(results[0].reason).toBe('SomeFutureCode');
  });

  it('given a whole chunk rejected > then only that chunk is retryable', async () => {
    let call = 0;
    const client = fakeClient(async (messages) => {
      call += 1;
      if (call === 1) throw new Error('ECONNRESET');
      return messages.map(() => ({ status: 'ok' as const, id: 'receipt-ok' }));
    });

    const results = await adapterWith(client).send(
      [target(1), target(2), target(3)],
      PAYLOAD,
    );

    expect(results.map((r) => r.outcome)).toEqual([
      'retryable',
      'retryable',
      'sent',
    ]);
    expect(results[0].reason).toBe('expo_chunk_rejected');
  });

  it('never throws, even when the whole client is unusable', async () => {
    const adapter = new ExpoPushAdapter(async () => {
      throw new Error('cannot load sdk');
    });

    await expect(adapter.send([target(1)], PAYLOAD)).resolves.toEqual([
      {
        deviceId: target(1).deviceId,
        transport: 'expo',
        outcome: 'retryable',
        reason: 'expo_client_unavailable',
      },
    ]);
  });

  it('treats a short ticket list as transient rather than assuming delivery', async () => {
    const client = fakeClient(async () => []);

    const results = await adapterWith(client).send([target(1)], PAYLOAD);

    expect(results[0]).toMatchObject({
      outcome: 'retryable',
      reason: 'expo_ticket_missing',
    });
  });

  describe('readReceipts', () => {
    it('classifies a DeviceNotRegistered receipt as a prune', async () => {
      const client = fakeClient(
        async () => [],
        async () => ({
          'receipt-1': { status: 'ok' as const },
          'receipt-2': {
            status: 'error' as const,
            details: { error: 'DeviceNotRegistered' as const },
          },
          'receipt-3': {
            status: 'error' as const,
            details: { error: 'MessageTooBig' as const },
          },
        }),
      );

      const outcomes = await adapterWith(client).readReceipts([
        'receipt-1',
        'receipt-2',
        'receipt-3',
      ]);

      expect(outcomes).toEqual([
        { receiptId: 'receipt-1', outcome: 'sent' },
        {
          receiptId: 'receipt-2',
          outcome: 'prune',
          reason: 'DeviceNotRegistered',
        },
        // By receipt time the request is long gone, so a permanent request error
        // is not actionable as anything but "nothing to do".
        {
          receiptId: 'receipt-3',
          outcome: 'retryable',
          reason: 'MessageTooBig',
        },
      ]);
    });

    it('returns nothing rather than guessing when the read fails', async () => {
      const client = fakeClient(
        async () => [],
        async () => {
          throw new Error('503');
        },
      );

      await expect(
        adapterWith(client).readReceipts(['receipt-1']),
      ).resolves.toEqual([]);
    });

    it('makes no call at all for an empty or unconfigured read', async () => {
      const receipts = jest.fn();
      const client = fakeClient(async () => [], receipts);

      await expect(adapterWith(client).readReceipts([])).resolves.toEqual([]);
      delete process.env.EXPO_ACCESS_TOKEN;
      await expect(adapterWith(client).readReceipts(['r'])).resolves.toEqual(
        [],
      );
      expect(receipts).not.toHaveBeenCalled();
    });
  });

  it('bounds stalled sends below the outbox lease and marks them retryable (#6640)', async () => {
    const client = fakeClient(() => new Promise<ExpoPushTicket[]>(() => {}));
    const adapter = new ExpoPushAdapter(async () => client, 15);

    const results = await adapter.send([target(1)], PAYLOAD);

    expect(results).toEqual([
      {
        deviceId: target(1).deviceId,
        transport: 'expo',
        outcome: 'retryable',
        reason: 'expo_timeout',
      },
    ]);
  });
});
