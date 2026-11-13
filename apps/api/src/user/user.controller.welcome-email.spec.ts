import { UnauthorizedException } from '@nestjs/common';
import { Types } from 'mongoose';

import { UserController } from './user.controller';

/**
 * #5726 slice 5.6: `PATCH /user/locale` is where the server first learns a new
 * member's language (the app syncs it at every sign-in; a registration carries
 * none), so it is the moment a freshly verified new account gets its welcome,
 * in that language.
 *
 * The controller is built with its FULL argument list, the welcome service
 * included. It is an `@Optional()` last argument, so a spec that stopped one
 * short would skip the behaviour without failing.
 */
const MEMBER = new Types.ObjectId().toHexString();
const REQ = { user: { sub: MEMBER } } as never;
const DTO = { locale: 'th' } as never;

type Welcome = { sendToFreshMember: jest.Mock };

function build(welcome: Welcome | undefined, updateLocale?: jest.Mock) {
  const userService = {
    updateLocale: updateLocale ?? jest.fn().mockResolvedValue({ locale: 'th' }),
  };
  const controller = new UserController(
    userService as never,
    {} as never, // myCashbackClaimService
    {} as never, // adminActivity
    undefined, // adminScope
    welcome as never, // welcomeEmail
  );
  return { controller, userService };
}

describe('UserController.updateLocale > the welcome email (#5726 slice 5.6)', () => {
  it('given a language sync > then the welcome is asked for the TOKEN subject, after the language is written', async () => {
    const welcome = {
      sendToFreshMember: jest.fn().mockResolvedValue(undefined),
    };
    const { controller, userService } = build(welcome);

    await controller.updateLocale(REQ, DTO);

    expect(welcome.sendToFreshMember).toHaveBeenCalledTimes(1);
    expect(welcome.sendToFreshMember).toHaveBeenCalledWith(MEMBER);
    // The email renders from the stored language, so the write comes first.
    expect(userService.updateLocale.mock.invocationCallOrder[0]).toBeLessThan(
      welcome.sendToFreshMember.mock.invocationCallOrder[0],
    );
  });

  it('given any sync > then the answer is exactly the language, as before', async () => {
    const welcome = {
      sendToFreshMember: jest.fn().mockResolvedValue(undefined),
    };
    const { controller } = build(welcome);

    await expect(controller.updateLocale(REQ, DTO)).resolves.toEqual({
      locale: 'th',
    });
  });

  it('given the welcome never finishes > then the sync still answers (it is started, not awaited)', async () => {
    const welcome = {
      sendToFreshMember: jest.fn(() => new Promise<void>(() => undefined)),
    };
    const { controller } = build(welcome);

    await expect(controller.updateLocale(REQ, DTO)).resolves.toEqual({
      locale: 'th',
    });
    expect(welcome.sendToFreshMember).toHaveBeenCalledTimes(1);
  });

  it('given the welcome rejects > then the sync still answers and nothing is thrown', async () => {
    const welcome = {
      sendToFreshMember: jest.fn().mockRejectedValue(new Error('mailer down')),
    };
    const { controller } = build(welcome);

    await expect(controller.updateLocale(REQ, DTO)).resolves.toEqual({
      locale: 'th',
    });
    // Let the swallowed rejection settle; an unhandled one would fail the run.
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('given no welcome service at all > then the sync answers as before', async () => {
    const { controller } = build(undefined);

    await expect(controller.updateLocale(REQ, DTO)).resolves.toEqual({
      locale: 'th',
    });
  });

  it('given the write is refused > then no welcome is asked for and the refusal reaches the caller', async () => {
    const welcome = { sendToFreshMember: jest.fn() };
    const { controller } = build(
      welcome,
      jest.fn().mockRejectedValue(new UnauthorizedException('User not found')),
    );

    await expect(controller.updateLocale(REQ, DTO)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    expect(welcome.sendToFreshMember).not.toHaveBeenCalled();
  });

  it('given no token subject > then no welcome is asked for', async () => {
    const welcome = { sendToFreshMember: jest.fn() };
    const { controller } = build(welcome);

    await controller.updateLocale({ user: undefined } as never, DTO);

    expect(welcome.sendToFreshMember).not.toHaveBeenCalled();
  });
});
