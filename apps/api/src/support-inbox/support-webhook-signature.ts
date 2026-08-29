import { createHmac, timingSafeEqual } from 'node:crypto';

export class SupportWebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupportWebhookSignatureError';
  }
}

function requireSecret(secret: string, provider: string): string {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new SupportWebhookSignatureError(
      `${provider} webhook signing secret is not configured.`,
    );
  }
  return trimmed;
}

function requireRawBody(rawBody: Buffer, provider: string): Buffer {
  if (!Buffer.isBuffer(rawBody)) {
    throw new SupportWebhookSignatureError(
      `${provider} webhook raw body is unavailable.`,
    );
  }
  return rawBody;
}

function equalBuffers(expected: Buffer, actual: Buffer): boolean {
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** LINE Messaging API: HMAC-SHA256 of the raw body, Base64, X-Line-Signature. */
export function verifyLineMessagingSignature(input: {
  rawBody: Buffer;
  secret: string;
  signature: string;
}): void {
  const secret = requireSecret(input.secret, 'LINE Messaging');
  const rawBody = requireRawBody(input.rawBody, 'LINE Messaging');
  const header = input.signature?.trim();
  if (!header) {
    throw new SupportWebhookSignatureError(
      'LINE Messaging webhook signature is missing.',
    );
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(header, 'base64');
  } catch {
    throw new SupportWebhookSignatureError(
      'LINE Messaging webhook signature is malformed.',
    );
  }
  if (!equalBuffers(expected, actual)) {
    throw new SupportWebhookSignatureError(
      'LINE Messaging webhook signature is invalid.',
    );
  }
}

/** Facebook Messenger: HMAC-SHA256 hex, header `sha256=<hex>`. */
export function verifyFacebookMessengerSignature(input: {
  rawBody: Buffer;
  secret: string;
  signature: string;
}): void {
  const secret = requireSecret(input.secret, 'Facebook Messenger');
  const rawBody = requireRawBody(input.rawBody, 'Facebook Messenger');
  const header = input.signature?.trim() ?? '';
  const match = /^sha256=([a-f0-9]{64})$/i.exec(header);
  if (!match) {
    throw new SupportWebhookSignatureError(
      'Facebook Messenger webhook signature is missing or malformed.',
    );
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(match[1], 'hex');
  if (!equalBuffers(expected, actual)) {
    throw new SupportWebhookSignatureError(
      'Facebook Messenger webhook signature is invalid.',
    );
  }
}
