import {
  GA4MeasurementProtocolDestination,
  normalizeGa4EventName,
  sanitizeGa4Params,
} from './ga4-measurement-protocol';

const MEASUREMENT_ID = 'G-TESTPROP';
const API_SECRET = 'test-secret-value';

function configuredEnv() {
  process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED = 'true';
  process.env.GA4_MEASUREMENT_ID = MEASUREMENT_ID;
  process.env.GA4_API_SECRET = API_SECRET;
}

function lastFetchBody(mock: jest.Mock): Record<string, any> {
  return JSON.parse(mock.mock.calls[0][1].body as string);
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

describe('GA4MeasurementProtocolDestination', () => {
  const originalEnv = process.env;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GA4_MEASUREMENT_PROTOCOL_ENABLED;
    delete process.env.GA4_MEASUREMENT_ID;
    delete process.env.GA4_API_SECRET;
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

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'withdraw_requested',
      { amount_band: '500-1000', brand_id: 'shopee' },
    );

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

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'purchase',
      {
        email: 'somchai@example.com',
        phone_e164: '+66812345678',
        amount: 999,
        brand_id: 'shopee',
      },
    );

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

    await new GA4MeasurementProtocolDestination().sendEvent(
      'user_1',
      'purchase',
      {
        client_id: 'ga-client-42',
      },
    );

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

    await expect(
      new GA4MeasurementProtocolDestination().sendEvent('user_1', 'purchase'),
    ).resolves.toBeUndefined();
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

    expect(logged.join('\n')).toContain('network down');
    expect(logged.join('\n')).not.toContain(API_SECRET);
  });
});
