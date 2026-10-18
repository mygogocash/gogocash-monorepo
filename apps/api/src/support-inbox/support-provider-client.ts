import { ServiceUnavailableException } from '@nestjs/common';

export const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';
export const LINE_REPLY_URL = 'https://api.line.me/v2/bot/message/reply';
/** The reply-ack runs inside the webhook request, so it may never hold it long. */
export const LINE_REPLY_TIMEOUT_MS = 2_000;
export const FACEBOOK_MESSAGES_URL =
  'https://graph.facebook.com/v21.0/me/messages';

const MESSENGER_WINDOW_MS = 24 * 60 * 60 * 1000;

export function messengerWindowEndsAt(lastInboundAt: Date): Date {
  return new Date(lastInboundAt.getTime() + MESSENGER_WINDOW_MS);
}

export function isMessengerWindowOpen(
  lastInboundAt: Date,
  now: Date = new Date(),
): boolean {
  return now.getTime() < messengerWindowEndsAt(lastInboundAt).getTime();
}

export type SupportHttpPost = (
  url: string,
  init: { headers: Record<string, string>; body: string; timeoutMs?: number },
) => Promise<{ ok: boolean; status: number }>;

const defaultPost: SupportHttpPost = async (url, init) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: init.headers,
    body: init.body,
    ...(init.timeoutMs ? { signal: AbortSignal.timeout(init.timeoutMs) } : {}),
  });
  return { ok: response.ok, status: response.status };
};

/**
 * One paid LINE Push.
 *
 * `retryKey` (a UUID) goes in `X-Line-Retry-Key`: LINE processes a push with
 * the same key at most once within 24 hours and answers a repeat with 409
 * (plus `x-line-accepted-request-id`). A 409 for a request that carried a key
 * therefore means "already delivered", not a failure — which is what makes
 * retrying a claim after an ambiguous error (timeout, 5xx) safe to bill.
 */
export async function pushLineText(input: {
  channelToken: string;
  to: string;
  text: string;
  retryKey?: string;
  /**
   * Abort after this long. Optional so the support inbox keeps its current
   * behaviour; member notifications pass one because they run behind money
   * transitions and must not wait on LINE indefinitely.
   */
  timeoutMs?: number;
  post?: SupportHttpPost;
}): Promise<void> {
  const token = input.channelToken.trim();
  if (!token) {
    throw new ServiceUnavailableException('LINE Messaging is not configured.');
  }
  const post = input.post ?? defaultPost;
  const result = await post(LINE_PUSH_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(input.retryKey ? { 'X-Line-Retry-Key': input.retryKey } : {}),
    },
    body: JSON.stringify({
      to: input.to,
      messages: [{ type: 'text', text: input.text }],
    }),
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
  });
  if (!result.ok && !(result.status === 409 && input.retryKey)) {
    throw new ServiceUnavailableException('LINE Push failed.');
  }
}

/**
 * Flat on purpose: the API compiles without `strictNullChecks`, where a union
 * discriminated on a boolean does not narrow.
 */
export type LineReplyResult = {
  ok: boolean;
  /** Null when `ok`. */
  reason: 'not_configured' | 'http_error' | 'timeout' | 'network' | null;
  /** HTTP status when LINE answered; null for no answer or no call. */
  status: number | null;
};

/**
 * One free LINE Reply (plan §8.1). Reply messages do not count toward the
 * monthly message quota; Push does.
 *
 * A reply token is single-use and valid for about one minute after the
 * webhook, so there is no retry and no `X-Line-Retry-Key` (the Reply API does
 * not take one). Never throws: the caller is the webhook, which must answer
 * 200 whatever happens here. The result carries a reason and an HTTP status
 * only — never the token, the text or the transport's error message.
 */
export async function replyLineText(input: {
  channelToken: string;
  replyToken: string;
  text: string;
  post?: SupportHttpPost;
}): Promise<LineReplyResult> {
  const token = input.channelToken.trim();
  if (!token) return { ok: false, reason: 'not_configured', status: null };
  const post = input.post ?? defaultPost;
  try {
    const result = await post(LINE_REPLY_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        replyToken: input.replyToken,
        messages: [{ type: 'text', text: input.text }],
      }),
      timeoutMs: LINE_REPLY_TIMEOUT_MS,
    });
    return {
      ok: result.ok,
      reason: result.ok ? null : 'http_error',
      status: result.status,
    };
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    return {
      ok: false,
      reason: timedOut ? 'timeout' : 'network',
      status: null,
    };
  }
}

/**
 * Messenger Send API. `metadata` is echoed back verbatim in the page's
 * `message_echoes` webhook, which is how our own staff replies are recognised
 * there and not stored a second time. Never put member data in it.
 */
export async function sendMessengerText(input: {
  pageAccessToken: string;
  recipientId: string;
  text: string;
  metadata?: string;
  post?: SupportHttpPost;
}): Promise<void> {
  const token = input.pageAccessToken.trim();
  if (!token) {
    throw new ServiceUnavailableException(
      'Facebook Messenger is not configured.',
    );
  }
  const post = input.post ?? defaultPost;
  const url = `${FACEBOOK_MESSAGES_URL}?access_token=${encodeURIComponent(token)}`;
  const result = await post(url, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: input.recipientId },
      message: {
        text: input.text,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    }),
  });
  if (!result.ok) {
    throw new ServiceUnavailableException('Messenger Send failed.');
  }
}
