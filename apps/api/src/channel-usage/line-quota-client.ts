/**
 * Read-only client for LINE's two free usage endpoints (Messaging API
 * reference, operationIds `getMessageQuota` / `getMessageQuotaConsumption`):
 *
 * - `GET /v2/bot/message/quota` -> `{ type: 'none' | 'limited', value? }`,
 *   the *target limit* for this month (`value` only when `limited`).
 * - `GET /v2/bot/message/quota/consumption` -> `{ totalUsage }`, messages
 *   sent this month.
 *
 * Neither call sends a message or costs anything. The channel token travels
 * only in the Authorization header. No error raised here carries the token,
 * the URL's response body or the transport's own error text — callers may log
 * `reason` and `status` and nothing else.
 */

export const LINE_QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
export const LINE_QUOTA_CONSUMPTION_URL =
  'https://api.line.me/v2/bot/message/quota/consumption';
export const LINE_QUOTA_TIMEOUT_MS = 5_000;

export type LineQuotaHttpGet = (
  url: string,
  init: { headers: Record<string, string>; timeoutMs: number },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

const defaultLineQuotaGet: LineQuotaHttpGet = async (url, init) => {
  const response = await fetch(url, {
    method: 'GET',
    headers: init.headers,
    signal: AbortSignal.timeout(init.timeoutMs),
  });
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json() as Promise<unknown>,
  };
};

export type LineQuotaErrorReason =
  'not_configured' | 'http_error' | 'timeout' | 'network' | 'bad_response';

export class LineQuotaError extends Error {
  constructor(
    readonly reason: LineQuotaErrorReason,
    readonly status: number | null = null,
  ) {
    // Fixed text only: never interpolate a transport error, body or header.
    super(
      status === null
        ? `LINE quota request failed: ${reason}`
        : `LINE quota request failed: ${reason} status=${status}`,
    );
    this.name = 'LineQuotaError';
  }
}

export type LineQuota = {
  quota_type: 'none' | 'limited';
  quota_value: number | null;
  total_usage: number;
};

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

async function getJson(
  get: LineQuotaHttpGet,
  url: string,
  token: string,
): Promise<unknown> {
  let response: Awaited<ReturnType<LineQuotaHttpGet>>;
  try {
    response = await get(url, {
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: LINE_QUOTA_TIMEOUT_MS,
    });
  } catch (error) {
    throw new LineQuotaError(isTimeout(error) ? 'timeout' : 'network');
  }
  if (!response.ok) throw new LineQuotaError('http_error', response.status);
  try {
    return await response.json();
  } catch {
    throw new LineQuotaError('bad_response', response.status);
  }
}

export async function fetchLineQuota(input: {
  channelToken: string;
  get?: LineQuotaHttpGet;
}): Promise<LineQuota> {
  const token = input.channelToken.trim();
  if (!token) throw new LineQuotaError('not_configured');
  const get = input.get ?? defaultLineQuotaGet;

  const [quota, consumption] = await Promise.all([
    getJson(get, LINE_QUOTA_URL, token),
    getJson(get, LINE_QUOTA_CONSUMPTION_URL, token),
  ]);

  const quotaBody = (quota ?? {}) as { type?: unknown; value?: unknown };
  const usageBody = (consumption ?? {}) as { totalUsage?: unknown };

  if (!isNonNegativeInteger(usageBody.totalUsage)) {
    throw new LineQuotaError('bad_response');
  }
  if (quotaBody.type === 'none') {
    return {
      quota_type: 'none',
      quota_value: null,
      total_usage: usageBody.totalUsage,
    };
  }
  if (quotaBody.type === 'limited' && isNonNegativeInteger(quotaBody.value)) {
    return {
      quota_type: 'limited',
      quota_value: quotaBody.value,
      total_usage: usageBody.totalUsage,
    };
  }
  throw new LineQuotaError('bad_response');
}
