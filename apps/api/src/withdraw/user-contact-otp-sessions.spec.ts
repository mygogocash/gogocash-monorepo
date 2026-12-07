import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { UserContactOtpService } from './user-contact-otp.service';
import { MongoUserContactOtpAdapter } from './user-contact-otp.mongo.adapter';

/** The `find().select().lean().exec()` chain the identity read uses. */
const identityQuery = (rows: unknown[]) => ({
  select: jest.fn().mockReturnValue({
    lean: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(rows),
    }),
  }),
});

/**
 * #4430 item 2 (founder decision): an admin save that replaces or clears the
 * member's email signs the member out on every device, before it writes.
 * LINE fixtures keep the old-password-login answer out of play.
 */
describe('admin contact save ends every session on an email change (#4430 item 2)', () => {
  const userId = new Types.ObjectId().toHexString();
  const savedReadPrimary = process.env.USER_IDENTITIES_READ_PRIMARY;
  let otpModel: {
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
    deleteOne: jest.Mock;
  };
  let userModel: {
    findById: jest.Mock;
    findOneAndUpdate: jest.Mock;
    findOne: jest.Mock;
  };
  let notifications: { dispatch: jest.Mock };
  let userService: { incrementSessionVersion: jest.Mock };
  let service: UserContactOtpService;

  const stored = (fields: Record<string, unknown>) => {
    userModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ _id: userId, ...fields }),
    });
  };
  const LINE_MEMBER = {
    email: 'old@example.com',
    id_firebase: 'line_U1',
    verified_phone_e164: '+66811111111',
  };

  beforeEach(() => {
    delete process.env.USER_IDENTITIES_READ_PRIMARY;
    otpModel = {
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      }),
      findOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          verified: true,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      }),
      deleteOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      }),
    };
    userModel = {
      findById: jest.fn(),
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: userId }),
      }),
      findOne: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      }),
    };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    userService = { incrementSessionVersion: jest.fn().mockResolvedValue(7) };
    service = new UserContactOtpService(
      new MongoUserContactOtpAdapter(
        otpModel as never,
        userModel as never,
        { find: jest.fn().mockReturnValue(identityQuery([])) } as never,
      ),
      { sendOtp: jest.fn() } as never,
      notifications as never,
      userService as never,
    );
  });

  afterEach(() => {
    if (savedReadPrimary === undefined)
      delete process.env.USER_IDENTITIES_READ_PRIMARY;
    else process.env.USER_IDENTITIES_READ_PRIMARY = savedReadPrimary;
  });

  it('given the email is cleared > then every session ends once, before the write, with a stamp at or after the save started', async () => {
    stored(LINE_MEMBER);
    const startedAt = Date.now();

    await service.updateWithdrawUser({ userId, emails: [] });

    expect(userService.incrementSessionVersion).toHaveBeenCalledTimes(1);
    const [calledId, endedAt] =
      userService.incrementSessionVersion.mock.calls[0];
    expect(calledId).toEqual(new Types.ObjectId(userId));
    expect(endedAt).toBeInstanceOf(Date);
    expect((endedAt as Date).getTime()).toBeGreaterThanOrEqual(startedAt);
    expect((endedAt as Date).getTime()).toBeLessThanOrEqual(Date.now());
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(
      userService.incrementSessionVersion.mock.invocationCallOrder[0],
    ).toBeLessThan(userModel.findOneAndUpdate.mock.invocationCallOrder[0]);
  });

  it('given an email add or change > then ADMIN_EMAIL_SAVE_DISABLED refuses before ending any session', async () => {
    stored(LINE_MEMBER);

    await expect(
      service.updateWithdrawUser({ userId, emails: ['new@example.com'] }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'ADMIN_EMAIL_SAVE_DISABLED' },
    });
    expect(userService.incrementSessionVersion).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['a profile-only save', LINE_MEMBER, { fullName: 'Ada Lovelace' }],
    ['the same email', LINE_MEMBER, { emails: ['old@example.com'] }],
    [
      'a mobile clear',
      { ...LINE_MEMBER, mobile: '0811111111' },
      { mobiles: [] },
    ],
  ])('PIN: given %s > then no session ends', async (_name, fields, dto) => {
    stored(fields);

    await service.updateWithdrawUser({ userId, ...dto } as never);

    expect(userService.incrementSessionVersion).not.toHaveBeenCalled();
  });

  it('PIN: given the save is refused with 422 LAST_SIGN_IN_METHOD > then no session ends', async () => {
    stored({
      email: 'old@example.com',
      id_firebase: 'pw-signup',
      provider: 'password',
    });

    await expect(
      service.updateWithdrawUser({ userId, emails: [] }),
    ).rejects.toMatchObject({ status: 422 });
    expect(userService.incrementSessionVersion).not.toHaveBeenCalled();
  });

  it('given the account is gone when sessions end > then 404, and nothing is written, spent or sent', async () => {
    stored(LINE_MEMBER);
    userService.incrementSessionVersion.mockResolvedValue(null);

    await expect(
      service.updateWithdrawUser({ userId, emails: [] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(otpModel.deleteOne).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });

  it('given ending the sessions fails > then the save fails closed: nothing written, spent or sent', async () => {
    stored(LINE_MEMBER);
    userService.incrementSessionVersion.mockRejectedValue(
      new Error('database unavailable'),
    );

    await expect(
      service.updateWithdrawUser({ userId, emails: [] }),
    ).rejects.toThrow('database unavailable');
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(otpModel.deleteOne).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });
});
