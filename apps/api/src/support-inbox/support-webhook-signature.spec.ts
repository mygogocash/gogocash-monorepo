import { createHmac } from 'node:crypto';

import {
  SupportWebhookSignatureError,
  verifyFacebookMessengerSignature,
  verifyLineMessagingSignature,
} from './support-webhook-signature';

describe('support webhook signatures', () => {
  const body = Buffer.from('{"events":[]}', 'utf8');

  it('accepts a valid LINE HMAC-SHA256 base64 signature', () => {
    const secret = 'line-secret';
    const signature = createHmac('sha256', secret)
      .update(body)
      .digest('base64');
    expect(() =>
      verifyLineMessagingSignature({ rawBody: body, secret, signature }),
    ).not.toThrow();
  });

  it('rejects a wrong LINE signature', () => {
    expect(() =>
      verifyLineMessagingSignature({
        rawBody: body,
        secret: 'line-secret',
        signature: createHmac('sha256', 'other').update(body).digest('base64'),
      }),
    ).toThrow(SupportWebhookSignatureError);
  });

  it('accepts a valid Facebook sha256= HMAC', () => {
    const secret = 'fb-app-secret';
    const digest = createHmac('sha256', secret).update(body).digest('hex');
    expect(() =>
      verifyFacebookMessengerSignature({
        rawBody: body,
        secret,
        signature: `sha256=${digest}`,
      }),
    ).not.toThrow();
  });

  it('rejects Facebook when the header is missing sha256=', () => {
    expect(() =>
      verifyFacebookMessengerSignature({
        rawBody: body,
        secret: 'fb-app-secret',
        signature: 'deadbeef',
      }),
    ).toThrow(SupportWebhookSignatureError);
  });

  it('rejects an empty provider secret as unconfigured', () => {
    expect(() =>
      verifyLineMessagingSignature({
        rawBody: body,
        secret: '  ',
        signature: 'abc',
      }),
    ).toThrow(/not configured/);
  });
});
