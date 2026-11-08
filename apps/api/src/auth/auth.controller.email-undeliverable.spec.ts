import { Logger, UnauthorizedException } from '@nestjs/common';

import { AuthController } from './auth.controller';

/**
 * #5724 slice 3.2: a code to an address, entered correctly, proves the
 * address receives mail again, so POST /auth/email/verify-otp clears the
 * undeliverable mark on that address (the member verifying the same address
 * again, or a new one). The code email itself is never held back by a mark:
 * an OTP to a newly typed address, or to a marked one, still sends.
 */

const ADDRESS = 'bounced.member@example.com';

function build(
  options: {
    valid?: boolean;
    clear?: jest.Mock;
    withUsers?: boolean;
  } = {},
) {
  const otpService = {
    createOtp: jest.fn().mockResolvedValue('123456'),
    verifyOtp: jest.fn().mockResolvedValue(options.valid ?? true),
  };
  const emailService = { sendOtp: jest.fn().mockResolvedValue(undefined) };
  const auth = { generateTempToken: jest.fn().mockResolvedValue('temp-1') };
  const users = {
    clearEmailUndeliverable: options.clear ?? jest.fn().mockResolvedValue(1),
  };
  const controller = new AuthController(
    auth as never,
    otpService as never,
    emailService as never,
    {} as never,
    {} as never,
    {} as never,
    options.withUsers === false ? undefined : (users as never),
  );
  return { controller, otpService, emailService, auth, users };
}

describe('POST /auth/email/verify-otp clears the undeliverable mark (#5724 slice 3.2)', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const method of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, method)
        .mockImplementation((...args: unknown[]) => {
          logged.push(args.map(String).join(' '));
        });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a correct code > clears the mark on that address, then issues the temp token', async () => {
    const h = build();

    await expect(
      h.controller.verifyOtp({ email: ADDRESS, otp: '123456' } as never),
    ).resolves.toMatchObject({ verified: true, temp_token: 'temp-1' });

    expect(h.users.clearEmailUndeliverable).toHaveBeenCalledTimes(1);
    expect(h.users.clearEmailUndeliverable).toHaveBeenCalledWith(ADDRESS);
  });

  it('a wrong code > 401 and nothing is cleared', async () => {
    const h = build({ valid: false });

    await expect(
      h.controller.verifyOtp({ email: ADDRESS, otp: '000000' } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(h.users.clearEmailUndeliverable).not.toHaveBeenCalled();
  });

  it('the clear fails > the member still gets the temp token, and the log names no address', async () => {
    const h = build({
      clear: jest.fn().mockRejectedValue(
        Object.assign(new Error(`write failed for ${ADDRESS}`), {
          name: 'MongoNetworkError',
        }),
      ),
    });

    await expect(
      h.controller.verifyOtp({ email: ADDRESS, otp: '123456' } as never),
    ).resolves.toMatchObject({ verified: true, temp_token: 'temp-1' });
    expect(logged.join('\n')).toContain('MongoNetworkError');
    expect(logged.join('\n')).not.toContain(ADDRESS);
  });

  it('no user service wired > the code still verifies', async () => {
    const h = build({ withUsers: false });

    await expect(
      h.controller.verifyOtp({ email: ADDRESS, otp: '123456' } as never),
    ).resolves.toMatchObject({ verified: true });
  });

  it('an OTP to a newly typed address, or to a marked one, still sends: the code request never reads the mark', async () => {
    const h = build();

    await h.controller.requestOtp({ email: ADDRESS } as never);
    await h.controller.requestOtp({
      email: 'new.address@example.com',
    } as never);

    expect(h.emailService.sendOtp).toHaveBeenCalledTimes(2);
    expect(h.emailService.sendOtp.mock.calls.map(([to]) => to)).toEqual([
      ADDRESS,
      'new.address@example.com',
    ]);
    expect(h.users.clearEmailUndeliverable).not.toHaveBeenCalled();
  });
});
