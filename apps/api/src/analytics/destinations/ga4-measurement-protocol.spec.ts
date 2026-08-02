import {
  GA4MeasurementProtocolDestination,
  normalizeGa4EventName,
  resolveGa4BatchWindowMs,
  sanitizeGa4Params,
} from './ga4-measurement-protocol';

const MEASUREMENT_ID = 'G-TESTPROP';
const API_SECRET = 'test-secret-value';

function configuredEnv() {
  process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED = 'true';
  process.env.GA4_MEASUREMENT_ID = MEASUREMENT_ID;
  process.env.GA4_API_SECRET = API_SECRET;
}

/** Batching is on by default, so delivery only happens once the window closes. */
function immediateEnv() {
  configuredEnv();
  process.env.GA4_BATCH_WINDOW_MS = '0';
}

function lastFetchBody(mock: jest.Mock): Record<string, any> {
  return JSON.parse(mock.mock.calls[0][1].body as string);
}

function fetchBodyAt(mock: jest.Mock, index: number): Record<string, any> {
  return JSON.parse(mock.mock.calls[index][1].body as string);
}

describe('sanitizeGa4Params', () => {
  it('sanitizeGa4Params > given direct identifier keys > then strips them', () => {
    expect(
      sanitizeGa4Params({
        email: 'a@b.co',
        phone_e164: '+66812345678',
        full_name: 'Somchai',
        national_id: '1234567890123',
        amount: 500,
        balance: 1200,
        brand_id: 'shopee',
      }),
    ).toEqual({ brand_id: 'shopee' });
  });

  it('sanitizeGa4Params > given a blocked key in different case > then still strips it', () => {
    expect(sanitizeGa4Params({ Email: 'a@b.co', PHONE: '123' })).toEqual({});
  });

  it('sanitizeGa4Params > given non-scalar or nullish values > then drops them', () => {
    expect(
      sanitizeGa4Params({
        nested: { a: 1 },
        list: [1, 2],
        missing: undefined,
        empty: null,
        ok_string: 'x',
        ok_number: 1,
        ok_bool: true,
      }),
    ).toEqual({ ok_string: 'x', ok_number: 1, ok_bool: true });
  });

  it('sanitizeGa4Params > given more params than GA4 allows > then caps the count', () => {
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 40; i += 1) wide[`k${i}`] = i;
    expect(Object.keys(sanitizeGa4Params(wide))).toHaveLength(24);
  });
});

describe('normalizeGa4EventName', () => {
  it('normalizeGa4EventName > given illegal characters > then replaces them', () => {
    expect(normalizeGa4EventName('cashback.withdraw-requested!')).toBe(
      'cashback_withdraw_requested_',
    );
  });

  it('normalizeGa4EventName > given an over-long name > then truncates to 40 chars', () => {
    expect(normalizeGa4EventName('a'.repeat(60))).toHaveLength(40);
  });
});

describe('resolveGa4BatchWindowMs', () => {
  it('resolveGa4BatchWindowMs > given no value > then uses the default window', () => {
    expect(resolveGa4BatchWindowMs(undefined)).toBe(250);
    expect(resolveGa4BatchWindowMs('   ')).toBe(250);
  });

  it('resolveGa4BatchWindowMs > given an explicit zero > then disables batching', () => {
    // The documented kill switch: 0 must survive as 0, not fall back to default.
    expect(resolveGa4BatchWindowMs('0')).toBe(0);
  });

  it('resolveGa4BatchWindowMs > given a valid window > then honours it', () => {
    expect(resolveGa4BatchWindowMs('500')).toBe(500);
    expect(resolveGa4BatchWindowMs('120.9')).toBe(120);
  });

  it('resolveGa4BatchWindowMs > given garbage or a negative > then falls back to the default', () => {
    expect(resolveGa4BatchWindowMs('soon')).toBe(250);
    expect(resolveGa4BatchWindowMs('-1')).toBe(250);
    expect(resolveGa4BatchWindowMs('NaN')).toBe(250);
  });

  it('resolveGa4BatchWindowMs > given an absurd window > then clamps it', () => {
    // A fat-fingered 60000 must not park conversion telemetry for a minute.
    expect(resolveGa4BatchWindowMs('60000')).toBe(2_000);
    expect(resolveGa4BatchWindowMs('Infinity')).toBe(250);
  });
});

describe('GA4MeasurementProtocolDestination', () => {
  const originalEnv = process.env;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED;
    delete process.env.GA4_MEASUREMENT_ID;
    delete process.env.GA4_API_SECRET;
    delete process.env.GA4_BATCH_WINDOW_MS;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('sendEvent > given the destination is not explicitly enabled > then sends nothing', async () => {
    process.env.GA4_MEASUREMENT_ID = MEASUREMENT_ID;
    process.env.GA4_API_SECRET = API_SECRET;

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'purchase',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sendEvent > given enabled but no api secret > then sends nothing', async () => {
    process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED = 'true';
    process.env.GA4_MEASUREMENT_ID = MEASUREMENT_ID;

    const destination = new GA4MeasurementProtocolDestination();

    expect(destination.configured).toBe(false);
    await destination.sendEvent('user_1', 'purchase');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sendEvent > given enabled but no measurement id > then sends nothing', async () => {
    process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED = 'true';
    process.env.GA4_API_SECRET = API_SECRET;

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'purchase',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sendEvent > given a configured destination > then posts a GA4 MP payload', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'withdraw_requested', {
      amount_band: '500-1000',
      brand_id: 'shopee',
    });
    await destination.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('https://www.google-analytics.com/mp/collect');
    expect(url).toContain(`measurement_id=${MEASUREMENT_ID}`);
    expect(init.method).toBe('POST');
    expect(init.signal).toBeDefined();

    const body = lastFetchBody(fetchMock);
    expect(body.client_id).toBe('user_1');
    expect(body.user_id).toBe('user_1');
    expect(body.events).toHaveLength(1);
    expect(body.events[0].name).toBe('withdraw_requested');
    expect(body.events[0].params.amount_band).toBe('500-1000');
    expect(body.events[0].params.engagement_time_msec).toBe(100);
  });

  it('sendEvent > given identifier properties > then they never reach the payload', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase', {
      email: 'somchai@example.com',
      phone_e164: '+66812345678',
      amount: 999,
      brand_id: 'shopee',
    });
    await destination.flush();

    const raw = fetchMock.mock.calls[0][1].body as string;
    expect(raw).not.toContain('somchai@example.com');
    expect(raw).not.toContain('+66812345678');
    expect(lastFetchBody(fetchMock).events[0].params).toEqual({
      brand_id: 'shopee',
      engagement_time_msec: 100,
    });
  });

  it('sendEvent > given an explicit client_id property > then it wins over the distinct id', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase', {
      client_id: 'ga-client-42',
    });
    await destination.flush();

    expect(lastFetchBody(fetchMock).client_id).toBe('ga-client-42');
  });

  it('sendEvent > given a distinct id with no usable characters > then drops the event', async () => {
    configuredEnv();

    // A constant fallback would collapse every such caller into one GA4 user.
    await new GA4MeasurementProtocolDestination().sendEvent(
      '!!!@@@',
      'purchase',
    );

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sendEvent > given a non-ok GA4 response > then resolves without throwing', async () => {
    configuredEnv();
    fetchMock.mockResolvedValue({ ok: false, status: 400 });

    const destination = new GA4MeasurementProtocolDestination();

    await expect(
      destination.sendEvent('user_1', 'purchase'),
    ).resolves.toBeUndefined();
    await expect(destination.flush()).resolves.toBeUndefined();
  });

  it('sendEvent > given fetch rejects > then swallows the error and never logs the api secret', async () => {
    configuredEnv();
    fetchMock.mockRejectedValue(new Error('network down'));

    const logged: string[] = [];
    const destination = new GA4MeasurementProtocolDestination();
    const logger = (destination as unknown as { logger: { warn: unknown } })
      .logger;
    (logger as { warn: (m: string) => void }).warn = (m: string) =>
      void logged.push(m);

    await expect(
      destination.sendEvent('user_1', 'purchase'),
    ).resolves.toBeUndefined();
    await expect(destination.flush()).resolves.toBeUndefined();

    expect(logged.join('\n')).toContain('network down');
    expect(logged.join('\n')).not.toContain(API_SECRET);
  });
});

describe('GA4MeasurementProtocolDestination > batching', () => {
  const originalEnv = process.env;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED;
    delete process.env.GA4_MEASUREMENT_ID;
    delete process.env.GA4_API_SECRET;
    delete process.env.GA4_BATCH_WINDOW_MS;
    fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('given several events for one user inside the window > then sends one request carrying all of them', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'offer_viewed', { brand_id: 'a' });
    await destination.sendEvent('user_1', 'offer_clicked', { brand_id: 'b' });
    await destination.sendEvent('user_1', 'purchase', { brand_id: 'c' });

    // The whole point: three conversions, one egress POST.
    expect(fetchMock).not.toHaveBeenCalled();
    await destination.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const body = lastFetchBody(fetchMock);
    expect(body.events.map((e: { name: string }) => e.name)).toEqual([
      'offer_viewed',
      'offer_clicked',
      'purchase',
    ]);
    expect(body.events[0].params.engagement_time_msec).toBe(100);
  });

  it('given events for different users > then never merges them into one payload', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase');
    await destination.sendEvent('user_2', 'purchase');
    await destination.flush();

    // client_id/user_id sit at the payload root, so a merged batch would bill
    // user_2's conversion to user_1.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const ids = [fetchBodyAt(fetchMock, 0), fetchBodyAt(fetchMock, 1)].map(
      (body) => body.user_id,
    );
    expect(ids.sort()).toEqual(['user_1', 'user_2']);
  });

  it('given the same client_id but different distinct ids > then keeps the batches apart', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase', { client_id: 'shared' });
    await destination.sendEvent('user_2', 'purchase', { client_id: 'shared' });
    await destination.flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('given a caller-supplied client_id containing the buffer separator > then identities still do not collide', async () => {
    configuredEnv();

    // `client_id` is not sanitized, so a forgeable separator would let one caller
    // merge its events into another identity's payload. Under a space separator
    // both of these key to "a b c"; they must stay two payloads.
    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('b c', 'purchase', { client_id: 'a' });
    await destination.sendEvent('c', 'purchase', { client_id: 'a b' });
    await destination.flush();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('given 25 events for one user > then flushes at the GA4 cap without waiting for the window', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    for (let i = 0; i < 25; i += 1) {
      await destination.sendEvent('user_1', `event_${i}`);
    }

    // GA4 rejects a 26th entry, so a full batch has nothing to gain by waiting.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastFetchBody(fetchMock).events).toHaveLength(25);

    await destination.sendEvent('user_1', 'event_25');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await destination.flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchBodyAt(fetchMock, 1).events).toHaveLength(1);
  });

  it('given the batch window elapses > then it flushes without an explicit call', async () => {
    configuredEnv();
    jest.useFakeTimers();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase');
    expect(fetchMock).not.toHaveBeenCalled();

    jest.advanceTimersByTime(250);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastFetchBody(fetchMock).events).toHaveLength(1);
  });

  it('given a pending window > then the timer is unref-ed so it cannot hold the process open', async () => {
    configuredEnv();
    const unref = jest.fn();
    jest
      .spyOn(global, 'setTimeout')
      .mockReturnValue({ unref } as unknown as NodeJS.Timeout);

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'purchase',
    );

    // A live telemetry timer would otherwise stall SIGTERM by the window length.
    expect(unref).toHaveBeenCalledTimes(1);
  });

  it('given batching is disabled by env > then each event posts immediately', async () => {
    immediateEnv();

    const destination = new GA4MeasurementProtocolDestination();
    await destination.sendEvent('user_1', 'purchase');

    // The documented kill switch has to work without any flush call.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastFetchBody(fetchMock).events).toHaveLength(1);
  });

  it('given flush is called with nothing buffered > then it sends nothing and resolves', async () => {
    configuredEnv();

    await expect(
      new GA4MeasurementProtocolDestination().flush(),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('given a send already in flight > then flush waits for it to settle', async () => {
    configuredEnv();
    let release: () => void = () => undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, status: 200 });
        }),
    );

    const destination = new GA4MeasurementProtocolDestination();
    // Hits the 25-event cap, so this post is in flight before flush() is called.
    for (let i = 0; i < 25; i += 1) {
      await destination.sendEvent('user_1', `event_${i}`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    let settled = false;
    const flushed = destination.flush().then(() => {
      settled = true;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    release();
    await flushed;
    // Shutdown must not exit while a conversion POST is still open.
    expect(settled).toBe(true);
  });

  it('given a burst far past the buffer ceiling > then it drains instead of growing unbounded', async () => {
    configuredEnv();

    const destination = new GA4MeasurementProtocolDestination();
    // 500 distinct users, so no group ever reaches the 25-event cap; only the
    // global ceiling can stop the buffer from growing.
    for (let i = 0; i < 500; i += 1) {
      await destination.sendEvent(`user_${i}`, 'purchase');
    }

    expect(fetchMock).toHaveBeenCalledTimes(500);

    const buffer = (destination as unknown as { buffer: Map<string, unknown> })
      .buffer;
    expect(buffer.size).toBe(0);
  });
});
