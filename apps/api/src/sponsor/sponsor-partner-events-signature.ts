import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * OpenQuok / Partner Connect HMAC (#2467).
 * Header shape matches Facebook Messenger: `X-Gogo-Signature: sha256=<hex>`.
 */
export class SponsorPartnerSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SponsorPartnerSignatureError';
  }
}

function requireSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new SponsorPartnerSignatureError(
      'Partner webhook signing secret is not configured.',
    );
  }
  return trimmed;
}

function requireRawBody(rawBody: Buffer): Buffer {
  if (!Buffer.isBuffer(rawBody)) {
    throw new SponsorPartnerSignatureError(
      'Partner webhook raw body is unavailable.',
    );
  }
  return rawBody;
}

function equalBuffers(expected: Buffer, actual: Buffer): boolean {
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** HMAC-SHA256 hex over the exact raw body; header `sha256=<hex>`. */
export function verifySponsorPartnerSignature(input: {
  rawBody: Buffer;
  secret: string;
  signature: string | undefined;
}): void {
  const secret = requireSecret(input.secret);
  const rawBody = requireRawBody(input.rawBody);
  const header = input.signature?.trim() ?? '';
  const match = /^sha256=([a-f0-9]{64})$/i.exec(header);
  if (!match) {
    throw new SponsorPartnerSignatureError(
      'Partner webhook signature is missing or malformed.',
    );
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const actual = Buffer.from(match[1], 'hex');
  if (!equalBuffers(expected, actual)) {
    throw new SponsorPartnerSignatureError(
      'Partner webhook signature is invalid.',
    );
  }
}
