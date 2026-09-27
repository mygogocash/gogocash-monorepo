import {
  LINE_QUOTA_CONSUMPTION_URL,
  LINE_QUOTA_TIMEOUT_MS,
  LINE_QUOTA_URL,
  LineQuotaError,
  fetchLineQuota,
  type LineQuotaHttpGet,
} from './line-quota-client';

const TOKEN = 'test-line-channel-token-value';

function respond(
  byUrl: Record<string, { ok?: boolean; status?: number; body?: unknown }>,
): jest.MockedFunction<LineQuotaHttpGet> {
  return jest.fn<ReturnType<LineQuotaHttpGet>, Parameters<LineQuotaHttpGet>>(
    async (url) => {
      const hit = byUrl[url];
      if (!hit) throw new Error(`unexpected url ${url}`);
      return {
        ok: hit.ok ?? true,
        status: hit.status ?? 200,
        json: async () => hit.body,
      };
    },
  );
}

describe('fetchLineQuota', () => {
  it('calls the two free LINE quota GET endpoints with a bearer token and a 5s timeout', async () => {
    const get = respond({
      [LINE_QUOTA_URL]: { body: { type: 'limited', value: 15000 } },
      [LINE_QUOTA_CONSUMPTION_URL]: { body: { totalUsage: 1234 } },
    });

    const result = await fetchLineQuota({ channelToken: TOKEN, get });

    expect(result).toEqual({
      quota_type: 'limited',
      quota_value: 15000,
      total_usage: 1234,
    });
    expect(LINE_QUOTA_URL).toBe('https://api.line.me/v2/bot/message/quota');
    expect(LINE_QUOTA_CONSUMPTION_URL).toBe(
      'https://api.line.me/v2/bot/message/quota/consumption',
    );
    expect(LINE_QUOTA_TIMEOUT_MS).toBe(5_000);
    expect(get).toHaveBeenCalledTimes(2);
    for (const [, init] of get.mock.calls) {
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      expect(init.timeoutMs).toBe(5_000);
    }
  });

  it('maps type none to a null quota value', async () => {
    const get = respond({
      [LINE_QUOTA_URL]: { body: { type: 'none' } },
      [LINE_QUOTA_CONSUMPTION_URL]: { body: { totalUsage: 0 } },
    });
    await expect(fetchLineQuota({ channelToken: TOKEN, get })).resolves.toEqual(
      { quota_type: 'none', quota_value: null, total_usage: 0 },
    );
  });

  it('refuses a blank token without calling LINE', async () => {
    const get = respond({});
    const error = await fetchLineQuota({ channelToken: '  ', get }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(LineQuotaError);
    expect((error as LineQuotaError).reason).toBe('not_configured');
    expect(get).not.toHaveBeenCalled();
  });

  it('reports the HTTP status only, never the token, on a LINE error', async () => {
    const get = respond({
      [LINE_QUOTA_URL]: { ok: false, status: 401, body: { message: 'bad' } },
      [LINE_QUOTA_CONSUMPTION_URL]: { body: { totalUsage: 1 } },
    });
    const error = (await fetchLineQuota({ channelToken: TOKEN, get }).catch(
      (e: unknown) => e,
    )) as LineQuotaError;

    expect(error).toBeInstanceOf(LineQuotaError);
    expect(error.reason).toBe('http_error');
    expect(error.status).toBe(401);
    expect(`${error.message} ${error.stack ?? ''}`).not.toContain(TOKEN);
  });

  it('classifies a timeout without leaking the underlying error text', async () => {
    const get: LineQuotaHttpGet = jest.fn(async () => {
      const abort = new Error(`aborted Bearer ${TOKEN}`);
      abort.name = 'TimeoutError';
      throw abort;
    });
    const error = (await fetchLineQuota({ channelToken: TOKEN, get }).catch(
      (e: unknown) => e,
    )) as LineQuotaError;
    expect(error.reason).toBe('timeout');
    expect(error.status).toBeNull();
    expect(`${error.message} ${error.stack ?? ''}`).not.toContain(TOKEN);
  });

  it('classifies other transport failures as network', async () => {
    const get: LineQuotaHttpGet = jest.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const error = (await fetchLineQuota({ channelToken: TOKEN, get }).catch(
      (e: unknown) => e,
    )) as LineQuotaError;
    expect(error.reason).toBe('network');
  });

  it.each([
    [{ type: 'limited' }, { totalUsage: 1 }],
    [{ type: 'limited', value: -1 }, { totalUsage: 1 }],
    [{ type: 'weird' }, { totalUsage: 1 }],
    [{ type: 'none' }, { totalUsage: '12' }],
    [{ type: 'none' }, { totalUsage: 1.5 }],
    [null, { totalUsage: 1 }],
  ])('rejects a malformed LINE response %j / %j', async (quota, usage) => {
    const get = respond({
      [LINE_QUOTA_URL]: { body: quota },
      [LINE_QUOTA_CONSUMPTION_URL]: { body: usage },
    });
    const error = (await fetchLineQuota({ channelToken: TOKEN, get }).catch(
      (e: unknown) => e,
    )) as LineQuotaError;
    expect(error).toBeInstanceOf(LineQuotaError);
    expect(error.reason).toBe('bad_response');
  });
});
