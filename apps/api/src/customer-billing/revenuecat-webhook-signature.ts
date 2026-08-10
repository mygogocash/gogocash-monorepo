import { createHmac, timingSafeEqual } from 'node:crypto';

const DEFAULT_TOLERANCE_SECONDS = 300;

export class RevenueCatWebhookSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RevenueCatWebhookSignatureError';
  }
}

function parseSignatureHeader(value: string): {
  timestamp: number;
  signatures: string[];
} {
  const entries = value.split(',').map((part) => part.trim().split('='));
  const timestampRaw = entries.find(([key]) => key === 't')?.[1];
  const signatures = entries
    .filter(([key, signature]) => key === 'v1' && Boolean(signature))
    .map(([, signature]) => signature.toLowerCase());
  const timestamp = Number(timestampRaw);
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp <= 0 ||
    signatures.length === 0
  ) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook signature header is malformed.',
    );
  }
  return { timestamp, signatures };
}

function constantTimeHexEqual(expected: Buffer, candidate: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(candidate)) return false;
  const actual = Buffer.from(candidate, 'hex');
  return actual.length === expected.length && timingSafeEqual(expected, actual);
}

export function verifyRevenueCatWebhookSignature(input: {
  rawBody: Buffer;
  secret: string;
  signature: string;
  now?: Date;
  toleranceSeconds?: number;
}): void {
  const secret = input.secret.trim();
  if (!secret) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook signing secret is not configured.',
    );
  }
  if (!Buffer.isBuffer(input.rawBody)) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook raw body is unavailable.',
    );
  }
  if (!input.signature?.trim()) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook signature is missing.',
    );
  }

  const parsed = parseSignatureHeader(input.signature);
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1_000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (
    !Number.isFinite(nowSeconds) ||
    Math.abs(nowSeconds - parsed.timestamp) > tolerance
  ) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook signature timestamp is outside the replay window.',
    );
  }

  const expected = createHmac('sha256', secret)
    .update(`${parsed.timestamp}.`)
    .update(input.rawBody)
    .digest();
  if (
    !parsed.signatures.some((candidate) =>
      constantTimeHexEqual(expected, candidate),
    )
  ) {
    throw new RevenueCatWebhookSignatureError(
      'RevenueCat webhook signature does not match.',
    );
  }
}
