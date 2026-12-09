import { BadRequestException } from '@nestjs/common';

import type { SupportInboxService } from './support-inbox.service';
import { SupportWebhookController } from './support-webhook.controller';

describe('SupportWebhookController.verifyFacebook', () => {
  function makeController(challengeReturn: string) {
    const inbox = {
      facebookVerifyChallenge: jest.fn(() => challengeReturn),
    } as unknown as SupportInboxService;
    return new SupportWebhookController(inbox);
  }

  it('returns plain-text safe challenge tokens verbatim with 200 text/plain', () => {
    const controller = makeController('recorded-challenge-1');
    const send = jest.fn();
    const type = jest.fn(() => ({ send }));
    const status = jest.fn(() => ({ type }));

    controller.verifyFacebook(
      'subscribe',
      'verify-me',
      'recorded-challenge-1',
      { status } as never,
    );

    expect(status).toHaveBeenCalledWith(200);
    expect(type).toHaveBeenCalledWith('text/plain');
    expect(send).toHaveBeenCalledWith('recorded-challenge-1');
  });

  it.each([
    '<script>alert(1)</script>',
    '123"><img src=x onerror=alert(1)>',
    'challenge&param=1',
  ])('refuses challenge payload containing HTML/unsafe chars: %s', (bad) => {
    const controller = makeController(bad);
    const send = jest.fn();
    const type = jest.fn(() => ({ send }));
    const status = jest.fn(() => ({ type }));

    expect(() =>
      controller.verifyFacebook('subscribe', 'verify-me', bad, {
        status,
      } as never),
    ).toThrow(BadRequestException);
    expect(send).not.toHaveBeenCalled();
  });
});
