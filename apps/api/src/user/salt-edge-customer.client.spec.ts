import { SaltEdgeCustomerClient } from './salt-edge-customer.client';

const previousId = process.env.SALT_EDGE_APP_ID;
const previousSecret = process.env.SALT_EDGE_SECRET;

function restoreEnv(): void {
  if (previousId === undefined) delete process.env.SALT_EDGE_APP_ID;
  else process.env.SALT_EDGE_APP_ID = previousId;
  if (previousSecret === undefined) delete process.env.SALT_EDGE_SECRET;
  else process.env.SALT_EDGE_SECRET = previousSecret;
}

describe('SaltEdgeCustomerClient.isConfigured', () => {
  afterEach(restoreEnv);

  it('is false when keys are missing', () => {
    delete process.env.SALT_EDGE_APP_ID;
    delete process.env.SALT_EDGE_SECRET;
    expect(new SaltEdgeCustomerClient().isConfigured()).toBe(false);
  });

  it('is false with only one of the two keys, or a blank one', () => {
    process.env.SALT_EDGE_APP_ID = 'app';
    delete process.env.SALT_EDGE_SECRET;
    expect(new SaltEdgeCustomerClient().isConfigured()).toBe(false);
    process.env.SALT_EDGE_SECRET = '   ';
    expect(new SaltEdgeCustomerClient().isConfigured()).toBe(false);
  });

  it('is true only when both App-id and Secret are set', () => {
    process.env.SALT_EDGE_APP_ID = 'app';
    process.env.SALT_EDGE_SECRET = 'secret';
    expect(new SaltEdgeCustomerClient().isConfigured()).toBe(true);
  });
});

/**
 * PDPA s.33 erasure (#2232 gap 1): account deletion must revoke the Salt Edge
 * customer, not just our local copy of the imported rows.
 */
describe('SaltEdgeCustomerClient.deleteCustomer', () => {
  let previousFetch: typeof globalThis.fetch;

  beforeEach(() => {
    process.env.SALT_EDGE_APP_ID = 'app';
    process.env.SALT_EDGE_SECRET = 'secret';
    previousFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = previousFetch;
    restoreEnv();
  });

  it('sends DELETE /customers/{id} with no body and reports the deletion', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { customer_id: 'cus-1', deleted: true } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('cus-1'),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://www.saltedge.com/api/v6/customers/cus-1');
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
  });

  it('sends the App-id and Secret headers, and no Content-Type', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { customer_id: 'cus-1', deleted: true } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SaltEdgeCustomerClient().deleteCustomer('cus-1');

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.headers).toEqual({
      Accept: 'application/json',
      'App-id': 'app',
      Secret: 'secret',
    });
  });

  it('reports false when Salt Edge answers deleted: false', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { customer_id: 'cus-1', deleted: false } }),
    }) as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('cus-1'),
    ).resolves.toBe(false);
  });

  it('percent-encodes the customer id into the path', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { customer_id: 'a/b', deleted: true } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SaltEdgeCustomerClient().deleteCustomer('a/b');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://www.saltedge.com/api/v6/customers/a%2Fb',
    );
  });

  /**
   * CustomerNotFound means the erasure outcome we wanted already holds, so a
   * retry of a partially-completed purge must not be turned into a failure.
   */
  it('treats 404 CustomerNotFound as already erased', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    }) as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('gone'),
    ).resolves.toBe(false);
  });

  /** 406 CustomerLocked needs a human in the Salt Edge dashboard: surface it. */
  it('throws on 406 CustomerLocked', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 406,
      json: async () => ({}),
    }) as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('locked'),
    ).rejects.toThrow('saltedge_406');
  });

  it('does not call Salt Edge at all when credentials are absent', async () => {
    delete process.env.SALT_EDGE_APP_ID;
    delete process.env.SALT_EDGE_SECRET;
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('cus-1'),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not call Salt Edge for a blank customer id', async () => {
    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      new SaltEdgeCustomerClient().deleteCustomer('   '),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /*
   * The erasure sweep calls Salt Edge once per stored customer. A request with
   * no deadline holds the sweep open for as long as the far side stays
   * silent, so every call carries an abort signal.
   */
  it('gives the request an abort signal so a silent Salt Edge cannot hang it', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { customer_id: 'cus-1', deleted: true } }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SaltEdgeCustomerClient().deleteCustomer('cus-1');

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it('aborts a Salt Edge request that never answers, and throws', async () => {
    // Stands in for a far side that accepts the connection and then goes quiet:
    // settles only if the caller's own signal fires.
    const fetchMock = jest.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new Error('aborted')),
          );
        }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const client = new SaltEdgeCustomerClient(undefined, undefined, 25);
    await expect(client.deleteCustomer('cus-1')).rejects.toThrow('aborted');
  });
});
