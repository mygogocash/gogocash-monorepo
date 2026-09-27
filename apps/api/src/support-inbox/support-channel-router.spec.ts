import { SUPPORT_CHANNELS } from '@gogocash/contracts';

import {
  assertStaffReplyAllowed,
  deliverStaffReply,
} from './support-channel-router';

/**
 * S4 G2 / T2 — the router is an exhaustive switch over SUPPORT_CHANNELS. An
 * `in_app` thread must never reach a paid provider (LINE Push) or Messenger.
 */
describe('support channel router (S4 G2)', () => {
  const env = { lineChannelToken: 'line-token', facebookPageAccessToken: 'pt' };
  const now = new Date('2026-09-27T00:00:00.000Z');

  function providers() {
    return {
      pushLineText: jest.fn(async () => undefined),
      sendMessengerText: jest.fn(async () => undefined),
    };
  }

  it('covers every contract channel', () => {
    expect([...SUPPORT_CHANNELS].sort()).toEqual(
      ['in_app', 'line_oa', 'messenger'].sort(),
    );
  });

  it('refuses in_app before anything is written (409 IN_APP_DISABLED)', () => {
    expect(() =>
      assertStaffReplyAllowed(
        { channel: 'in_app', channel_user_id: 'u1', last_inbound_at: now },
        now,
      ),
    ).toThrow(
      expect.objectContaining({
        status: 409,
        response: expect.objectContaining({ code: 'IN_APP_DISABLED' }),
      }),
    );
  });

  it('never calls pushLineText or sendMessengerText for in_app', async () => {
    const p = providers();
    const post = jest.fn();
    await expect(
      deliverStaffReply(
        {
          target: {
            channel: 'in_app',
            channel_user_id: 'u1',
            last_inbound_at: now,
          },
          text: 'hi',
          env,
          post,
        },
        p,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'IN_APP_DISABLED' },
    });
    expect(p.pushLineText).not.toHaveBeenCalled();
    expect(p.sendMessengerText).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it('routes line_oa to LINE Push and reports line_push', async () => {
    const p = providers();
    const target = {
      channel: 'line_oa' as const,
      channel_user_id: 'U1',
      last_inbound_at: now,
    };
    expect(assertStaffReplyAllowed(target, now)).toBe('line_push');
    await expect(
      deliverStaffReply({ target, text: 'hi', env }, p),
    ).resolves.toBe('line_push');
    expect(p.pushLineText).toHaveBeenCalledWith(
      expect.objectContaining({ channelToken: 'line-token', to: 'U1' }),
    );
    expect(p.sendMessengerText).not.toHaveBeenCalled();
  });

  it('routes messenger to the Send API inside the 24h window', async () => {
    const p = providers();
    const target = {
      channel: 'messenger' as const,
      channel_user_id: 'PSID',
      last_inbound_at: new Date(now.getTime() - 60_000),
    };
    expect(assertStaffReplyAllowed(target, now)).toBe('messenger_send');
    await expect(
      deliverStaffReply({ target, text: 'hi', env }, p),
    ).resolves.toBe('messenger_send');
    expect(p.sendMessengerText).toHaveBeenCalledWith(
      expect.objectContaining({ pageAccessToken: 'pt', recipientId: 'PSID' }),
    );
    expect(p.pushLineText).not.toHaveBeenCalled();
  });

  it('keeps the Messenger 24-hour refusal unchanged', () => {
    expect(() =>
      assertStaffReplyAllowed(
        {
          channel: 'messenger',
          channel_user_id: 'PSID',
          last_inbound_at: new Date(now.getTime() - 25 * 60 * 60 * 1000),
        },
        now,
      ),
    ).toThrow('Messenger 24-hour window has closed.');
  });

  it('refuses an unknown channel value instead of guessing a provider', async () => {
    const p = providers();
    const target = {
      channel: 'sms' as never,
      channel_user_id: 'x',
      last_inbound_at: now,
    };
    expect(() => assertStaffReplyAllowed(target, now)).toThrow(
      'Unsupported support channel.',
    );
    await expect(
      deliverStaffReply({ target, text: 'hi', env }, p),
    ).rejects.toThrow('Unsupported support channel.');
    expect(p.pushLineText).not.toHaveBeenCalled();
    expect(p.sendMessengerText).not.toHaveBeenCalled();
  });
});
