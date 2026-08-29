import { ServiceUnavailableException } from '@nestjs/common';

export const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';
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
  init: { headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number }>;

const defaultPost: SupportHttpPost = async (url, init) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: init.headers,
    body: init.body,
  });
  return { ok: response.ok, status: response.status };
};

export async function pushLineText(input: {
  channelToken: string;
  to: string;
  text: string;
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
    },
    body: JSON.stringify({
      to: input.to,
      messages: [{ type: 'text', text: input.text }],
    }),
  });
  if (!result.ok) {
    throw new ServiceUnavailableException('LINE Push failed.');
  }
}

export async function sendMessengerText(input: {
  pageAccessToken: string;
  recipientId: string;
  text: string;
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
      message: { text: input.text },
    }),
  });
  if (!result.ok) {
    throw new ServiceUnavailableException('Messenger Send failed.');
  }
}
