import {
  SaltEdgeClient,
  importableSaltEdgeTransaction,
  saltEdgeConfigured,
} from './salt-edge.client';

describe('saltEdgeConfigured', () => {
  const previousId = process.env.SALT_EDGE_APP_ID;
  const previousSecret = process.env.SALT_EDGE_SECRET;

  afterEach(() => {
    if (previousId === undefined) delete process.env.SALT_EDGE_APP_ID;
    else process.env.SALT_EDGE_APP_ID = previousId;
    if (previousSecret === undefined) delete process.env.SALT_EDGE_SECRET;
    else process.env.SALT_EDGE_SECRET = previousSecret;
  });

  it('is false when keys are missing', () => {
    delete process.env.SALT_EDGE_APP_ID;
    delete process.env.SALT_EDGE_SECRET;
    expect(saltEdgeConfigured()).toBe(false);
  });

  it('is true only when both App-id and Secret are set', () => {
    process.env.SALT_EDGE_APP_ID = 'app';
    process.env.SALT_EDGE_SECRET = 'secret';
    expect(saltEdgeConfigured()).toBe(true);
  });

  it('does not send a body on GET connection', async () => {
    process.env.SALT_EDGE_APP_ID = 'app';
    process.env.SALT_EDGE_SECRET = 'secret';
    const previousFetch = globalThis.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: { id: 'c1', customer_id: 'u1', status: 'active' },
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = new SaltEdgeClient();
      await expect(client.getConnection('c1')).resolves.toMatchObject({
        id: 'c1',
        customer_id: 'u1',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const init = fetchMock.mock.calls[0][1] as RequestInit;
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it('pages transactions until next_id is empty', async () => {
    process.env.SALT_EDGE_APP_ID = 'app';
    process.env.SALT_EDGE_SECRET = 'secret';
    const previousFetch = globalThis.fetch;
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ id: '1', amount: -10 }],
          meta: { next_id: '2' },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ id: '2', amount: -20 }],
          meta: { next_id: null },
        }),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = new SaltEdgeClient();
      await expect(client.listTransactions('c1')).resolves.toEqual([
        { id: '1', amount: -10 },
        { id: '2', amount: -20 },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1][0])).toContain('from_id=2');
    } finally {
      globalThis.fetch = previousFetch;
    }
  });
});

describe('importableSaltEdgeTransaction', () => {
  it('keeps posted THB rows and drops pending, duplicated, or foreign currency', () => {
    expect(
      importableSaltEdgeTransaction({
        id: '1',
        amount: -99,
        currency_code: 'THB',
        status: 'posted',
      }),
    ).toBe(true);
    expect(
      importableSaltEdgeTransaction({
        id: '2',
        amount: -99,
        currency_code: 'USD',
        status: 'posted',
      }),
    ).toBe(false);
    expect(
      importableSaltEdgeTransaction({
        id: '3',
        amount: -99,
        status: 'pending',
      }),
    ).toBe(false);
    expect(
      importableSaltEdgeTransaction({
        id: '4',
        amount: -99,
        duplicated: true,
      }),
    ).toBe(false);
  });
});
