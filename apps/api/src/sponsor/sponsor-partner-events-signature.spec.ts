import { createHmac } from 'node:crypto';

import {
  SponsorPartnerSignatureError,
  verifySponsorPartnerSignature,
} from './sponsor-partner-events-signature';

describe('verifySponsorPartnerSignature', () => {
  const secret = 'partner-secret';
  const body = Buffer.from('{"event":"activated"}');

  it('accepts a valid sha256= HMAC hex header', () => {
    const digest = createHmac('sha256', secret).update(body).digest('hex');
    expect(() =>
      verifySponsorPartnerSignature({
        rawBody: body,
        secret,
        signature: `sha256=${digest}`,
      }),
    ).not.toThrow();
  });

  it('rejects missing sha256= prefix', () => {
    expect(() =>
      verifySponsorPartnerSignature({
        rawBody: body,
        secret,
        signature: createHmac('sha256', secret).update(body).digest('hex'),
      }),
    ).toThrow(SponsorPartnerSignatureError);
  });

  it('rejects a tampered body', () => {
    const digest = createHmac('sha256', secret).update(body).digest('hex');
    expect(() =>
      verifySponsorPartnerSignature({
        rawBody: Buffer.from('{"event":"trial_started"}'),
        secret,
        signature: `sha256=${digest}`,
      }),
    ).toThrow(SponsorPartnerSignatureError);
  });
});
