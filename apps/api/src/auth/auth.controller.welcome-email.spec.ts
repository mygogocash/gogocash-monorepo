import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import { AuthController } from './auth.controller';

/**
 * #5726 slice 5.6: `POST /auth/link/email-password` starts the welcome email
 * when, and only when, the link is what verified the address.
 *
 * The controller is built with its FULL argument list, welcome service
 * included. The welcome service is an `@Optional()` last argument, so a spec
 * that stopped one short would skip the behaviour without failing.
 */
const MEMBER = new Types.ObjectId().toHexString();
const BODY = {
  idToken: 'pw-token',
  temp_token: 'otp-temp',
  reauth_proof: 'proof-1',
};
const REQ = { user: { sub: MEMBER } } as never;

const LINKED_USER = { _id: MEMBER, email: 'member@example.com' };

function build(opts: {
  link?: jest.Mock;
  welcome?: { sendAfterEmailVerified: jest.Mock } | undefined;
}) {
  const auth = {
    linkEmailPassword:
      opts.link ??
      jest.fn().mockResolvedValue({
        uid: 'password-uid',
        user: LINKED_USER,
        email_newly_verified: true,
      }),
  };
  const controller = new AuthController(
    auth as never,
    {} as never, // otpService
    {} as never, // emailService
    {} as never, // analytics
    {} as never, // notifications
    {} as never, // consentService
    undefined, // users
    undefined, // memberSignIns
    opts.welcome as never, // welcomeEmail
  );
  return { controller, auth };
}

describe('AuthController.linkEmailPassword > the welcome email (#5726 slice 5.6)', () => {
  it('given the link newly verified the address > then the welcome is started for the TOKEN subject', async () => {
    const welcome = {
      sendAfterEmailVerified: jest.fn().mockResolvedValue(undefined),
    };
    const { controller } = build({ welcome });

    await controller.linkEmailPassword(REQ, BODY as never);

    expect(welcome.sendAfterEmailVerified).toHaveBeenCalledTimes(1);
    expect(welcome.sendAfterEmailVerified).toHaveBeenCalledWith(MEMBER);
  });

  it('given the address was already verified > then no welcome is started', async () => {
    const welcome = { sendAfterEmailVerified: jest.fn() };
    const { controller } = build({
      welcome,
      link: jest.fn().mockResolvedValue({
        uid: 'password-uid',
        user: LINKED_USER,
        email_newly_verified: false,
      }),
    });

    await controller.linkEmailPassword(REQ, BODY as never);

    expect(welcome.sendAfterEmailVerified).not.toHaveBeenCalled();
  });

  it('given the service says nothing about it > then no welcome is started (an unknown is not a first verification)', async () => {
    const welcome = { sendAfterEmailVerified: jest.fn() };
    const { controller } = build({
      welcome,
      link: jest
        .fn()
        .mockResolvedValue({ uid: 'password-uid', user: LINKED_USER }),
    });

    await controller.linkEmailPassword(REQ, BODY as never);

    expect(welcome.sendAfterEmailVerified).not.toHaveBeenCalled();
  });

  it('given any link > then the answer on the wire is exactly what it was before: uid and user, no extra field', async () => {
    const welcome = {
      sendAfterEmailVerified: jest.fn().mockResolvedValue(undefined),
    };
    const { controller } = build({ welcome });

    const answer = await controller.linkEmailPassword(REQ, BODY as never);

    expect(answer).toEqual({ uid: 'password-uid', user: LINKED_USER });
    expect(answer).not.toHaveProperty('email_newly_verified');
  });

  it('given the welcome never finishes > then the link still answers (it is started, not awaited)', async () => {
    const welcome = {
      sendAfterEmailVerified: jest.fn(() => new Promise<void>(() => undefined)),
    };
    const { controller } = build({ welcome });

    await expect(
      controller.linkEmailPassword(REQ, BODY as never),
    ).resolves.toMatchObject({ uid: 'password-uid' });
    expect(welcome.sendAfterEmailVerified).toHaveBeenCalledTimes(1);
  });

  it('given the welcome rejects > then the link still answers and nothing is thrown', async () => {
    const welcome = {
      sendAfterEmailVerified: jest
        .fn()
        .mockRejectedValue(new Error('mailer down')),
    };
    const { controller } = build({ welcome });

    await expect(
      controller.linkEmailPassword(REQ, BODY as never),
    ).resolves.toMatchObject({ uid: 'password-uid' });
    // Let the swallowed rejection settle; an unhandled one would fail the run.
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('given no welcome service at all > then the link answers as before', async () => {
    const { controller } = build({ welcome: undefined });

    await expect(
      controller.linkEmailPassword(REQ, BODY as never),
    ).resolves.toEqual({ uid: 'password-uid', user: LINKED_USER });
  });

  it('given the link is refused > then no welcome is started and the refusal reaches the caller', async () => {
    const welcome = { sendAfterEmailVerified: jest.fn() };
    const { controller } = build({
      welcome,
      link: jest.fn().mockRejectedValue(new ConflictException('taken')),
    });

    await expect(
      controller.linkEmailPassword(REQ, BODY as never),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(welcome.sendAfterEmailVerified).not.toHaveBeenCalled();
  });

  it('given a body with no email proof > then it is refused before the link and no welcome is started', async () => {
    const welcome = { sendAfterEmailVerified: jest.fn() };
    const { controller, auth } = build({ welcome });

    await expect(
      controller.linkEmailPassword(REQ, { idToken: 'pw-token' } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(auth.linkEmailPassword).not.toHaveBeenCalled();
    expect(welcome.sendAfterEmailVerified).not.toHaveBeenCalled();
  });
});
