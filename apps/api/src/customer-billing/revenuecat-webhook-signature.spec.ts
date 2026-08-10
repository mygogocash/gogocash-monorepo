import { createHmac } from 'node:crypto';
import {
  RevenueCatWebhookSignatureError,
  verifyRevenueCatWebhookSignature,
} from './revenuecat-webhook-signature';

describe('verifyRevenueCatWebhookSignature', () => {
  const secret = 'rc_whsec_unit_test_only';
  const timestamp = 1_775_996_400;
  const now = new Date(timestamp * 1_000);
  const rawBody = Buffer.from('{"event":{"id":"event-1"}}');

  function signature(body = rawBody, at = timestamp) {
    const digest = createHmac('sha256', secret)
      .update(`${at}.`)
      .update(body)
      .digest('hex');
    return `t=${at},v1=${digest}`;
  }

  it('accepts the exact raw bytes with a current HMAC', () => {
    expect(
      verifyRevenueCatWebhookSignature({
        rawBody,
        secret,
        signature: signature(),
        now,
      }),
    ).toBeUndefined();
  });

  it('rejects reserialized bytes, stale timestamps, and missing configuration', () => {
    expect(() =>
      verifyRevenueCatWebhookSignature({
        rawBody: Buffer.from('{ "event": { "id": "event-1" } }'),
        secret,
        signature: signature(),
        now,
      }),
    ).toThrow(RevenueCatWebhookSignatureError);

    expect(() =>
      verifyRevenueCatWebhookSignature({
        rawBody,
        secret,
        signature: signature(rawBody, timestamp - 301),
        now,
      }),
    ).toThrow('timestamp');

    expect(() =>
      verifyRevenueCatWebhookSignature({
        rawBody,
        secret: '',
        signature: signature(),
        now,
      }),
    ).toThrow('configured');
  });
});
