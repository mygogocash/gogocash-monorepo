import { SaltEdgeClient, saltEdgeConfigured } from './salt-edge.client';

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
});
