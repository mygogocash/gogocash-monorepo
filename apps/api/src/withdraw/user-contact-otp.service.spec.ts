import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createConnection, Types } from 'mongoose';
import { hashOtp } from 'src/common/otp-hash';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { UserContactOtpService } from './user-contact-otp.service';
import { MongoUserContactOtpAdapter } from './user-contact-otp.mongo.adapter';
import { OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE } from 'src/admin/two-person-approval';
import { passwordSignInRetired } from 'src/auth/retired-password-login';

/**
 * #5724 review round 2, F1: a save that clears the email drops the
 * undeliverable mark with it (`MARK_UNSET` in `$unset`).
 */
const MARK_UNSET = {
  email_undeliverable_at: '',
  email_undeliverable_reason: '',
  email_undeliverable_fingerprint: '',
};

/** The `find().select().lean().exec()` chain the identity read uses. */
const identityQuery = (rows: unknown[]) => ({
  select: jest.fn().mockReturnValue({
    lean: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(rows),
    }),
  }),
});

describe('UserContactOtpService (#424)', () => {
  const userId = new Types.ObjectId().toHexString();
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
  let emailService: { sendOtp: jest.Mock };
  let notifications: { dispatch: jest.Mock };
  let identityModel: { find: jest.Mock };
  let userService: { incrementSessionVersion: jest.Mock };
  let service: UserContactOtpService;

  beforeEach(() => {
    otpModel = {
      findOneAndUpdate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      }),
      findOne: jest.fn(),
      deleteOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      }),
    };
    userModel = {
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: userId,
          email: 'old@example.com',
          mobile: '0811111111',
          id_firebase: 'uid-old',
        }),
      }),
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
    emailService = { sendOtp: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    identityModel = { find: jest.fn().mockReturnValue(identityQuery([])) };
    userService = { incrementSessionVersion: jest.fn().mockResolvedValue(1) };
    service = new UserContactOtpService(
      new MongoUserContactOtpAdapter(
        otpModel as never,
        userModel as never,
        identityModel as never,
      ),
      emailService as never,
      notifications as never,
      userService as never,
    );
  });

  it('sendOtp > given email channel > then refuses with ADMIN_EMAIL_SAVE_DISABLED, storing no code and sending no email (#6335)', async () => {
    await expect(
      service.sendOtp({
        userId,
        channel: 'email',
        target: ' New.User@Example.com ',
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'ADMIN_EMAIL_SAVE_DISABLED' },
    });
    expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(emailService.sendOtp).not.toHaveBeenCalled();
  });

  it('sendOtp > given mobile channel > then returns a clear unavailable error (route exists)', async () => {
    await expect(
      service.sendOtp({
        userId,
        channel: 'mobile',
        target: '0812345678',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(emailService.sendOtp).not.toHaveBeenCalled();
  });

  it('sendOtp > given unknown user > then 404', async () => {
    userModel.findById.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    await expect(
      service.sendOtp({
        userId,
        channel: 'email',
        target: 'a@b.co',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sendOtp > given invalid email > then 400', async () => {
    await expect(
      service.sendOtp({
        userId,
        channel: 'email',
        target: 'not-an-email',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('verifyOtp > given matching code > then stores a short-lived proof (does not delete yet)', async () => {
    const otp = '123456';
    const otpHash = await hashOtp(otp);
    const doc = {
      _id: new Types.ObjectId(),
      otpHash,
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      verified: false,
      save: jest.fn().mockResolvedValue(undefined),
    };
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(doc),
    });

    const result = await service.verifyOtp({
      userId,
      channel: 'email',
      target: 'a@b.co',
      otp,
    });

    expect(result).toEqual({ success: true, verified: true });
    expect(doc.verified).toBe(true);
    expect(doc.otpHash).toBe('verified');
    expect(doc.save).toHaveBeenCalled();
    expect(otpModel.deleteOne).not.toHaveBeenCalled();
  });

  it('verifyOtp > given wrong code > then 400 and increments attempts', async () => {
    const doc = {
      _id: new Types.ObjectId(),
      otpHash: await hashOtp('123456'),
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      verified: false,
      save: jest.fn().mockResolvedValue(undefined),
    };
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(doc),
    });

    await expect(
      service.verifyOtp({
        userId,
        channel: 'email',
        target: 'a@b.co',
        otp: '000000',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(doc.attempts).toBe(1);
    expect(doc.save).toHaveBeenCalled();
  });

  it('verifyOtp > given no session > then 400', async () => {
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue(null),
    });
    await expect(
      service.verifyOtp({
        userId,
        channel: 'email',
        target: 'a@b.co',
        otp: '123456',
      }),
    ).rejects.toThrow(/No active OTP/);
  });

  // #4422: once the nightly purge has erased a member (`anonymized_at`), no
  // contact code, code check or save runs for them, so no name, gender, birth
  // date or email is written back. The 30-day grace window is not refused.
  describe('an erased member (#4422)', () => {
    const ERASED_MESSAGE =
      "This member's personal data was removed, so their profile and contacts can't be changed.";
    /** The row as the purge leaves it (UserService.purgeDueAccountDeletions). */
    const erased = (fields: Record<string, unknown> = {}) => ({
      _id: userId,
      market: 'TH',
      deletion_requested_at: new Date('2026-09-01T05:00:00.000Z'),
      deletion_scheduled_for: new Date('2026-10-01T05:00:00.000Z'),
      anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
      disabled: true,
      id_firebase: `deleted:${userId}`,
      username: '',
      gender: '',
      birthdate: '',
      ...fields,
    });
    const storedMember = (member: unknown) =>
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(member),
      });

    it('updateWithdrawUser > given the member was erased > then 409 and no name, gender or birth date is written', async () => {
      storedMember(erased());

      await expect(
        service.updateWithdrawUser({
          userId,
          fullName: 'Ada Lovelace',
          gender: 'female',
          birthdate: '1990-01-01',
        }),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateWithdrawUser > given the member was erased and an OTP-verified new email > then 409, no email is written, no proof is spent and no notice is sent', async () => {
      storedMember(erased());
      otpModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          verified: true,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      });

      await expect(
        service.updateWithdrawUser({ userId, emails: ['new@example.com'] }),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
      // The refusal comes before the save's email and proof reads.
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(otpModel.findOne).not.toHaveBeenCalled();
    });

    it('updateWithdrawUser > given the member was erased and no field changes > then 409', async () => {
      storedMember(erased());

      await expect(
        service.updateWithdrawUser({ userId }),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // The live reads return hydrated documents, and spreading one copies
    // none of its schema paths, so each route must read anonymized_at from
    // the document itself.
    it.each([
      {
        route: 'sendOtp',
        call: () =>
          service.sendOtp({
            userId,
            channel: 'email',
            target: 'new@example.com',
          }),
      },
      {
        route: 'verifyOtp',
        call: () =>
          service.verifyOtp({
            userId,
            channel: 'email',
            target: 'new@example.com',
            otp: '123456',
          }),
      },
      {
        route: 'updateWithdrawUser',
        call: () =>
          service.updateWithdrawUser({ userId, fullName: 'Ada Lovelace' }),
      },
    ])(
      '$route > given the erased member is a hydrated Mongoose document > then anonymized_at is read by name and the call is refused',
      async ({ call }) => {
        const UserDocumentModel = createConnection().model(
          User.name,
          UserSchema,
        );
        storedMember(UserDocumentModel.hydrate(erased()));
        // A live code, so a verify past the refusal would store a proof.
        const code = {
          _id: new Types.ObjectId(),
          otpHash: await hashOtp('123456'),
          expiresAt: new Date(Date.now() + 60_000),
          attempts: 0,
          verified: false,
          save: jest.fn().mockResolvedValue(undefined),
        };
        otpModel.findOne.mockReturnValue({
          exec: jest.fn().mockResolvedValue(code),
        });

        await expect(call()).rejects.toMatchObject({
          status: 409,
          message: ERASED_MESSAGE,
        });
        expect(otpModel.findOne).not.toHaveBeenCalled();
        expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(code.save).not.toHaveBeenCalled();
        expect(emailService.sendOtp).not.toHaveBeenCalled();
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('sendOtp > given the member was erased > then 409, no code is stored and no email is sent', async () => {
      storedMember(erased());

      await expect(
        service.sendOtp({
          userId,
          channel: 'email',
          target: 'new@example.com',
        }),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(emailService.sendOtp).not.toHaveBeenCalled();
    });

    it('verifyOtp > given the member was erased > then 409 and no proof is stored', async () => {
      storedMember(erased());
      const doc = {
        _id: new Types.ObjectId(),
        otpHash: await hashOtp('123456'),
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        verified: false,
        save: jest.fn().mockResolvedValue(undefined),
      };
      otpModel.findOne.mockReturnValue({
        exec: jest.fn().mockResolvedValue(doc),
      });

      await expect(
        service.verifyOtp({
          userId,
          channel: 'email',
          target: 'new@example.com',
          otp: '123456',
        }),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expect(otpModel.findOne).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
      expect(doc.verified).toBe(false);
    });

    it('PIN: updateWithdrawUser > given the deletion is only scheduled (the 30-day grace window) > then the save goes ahead', async () => {
      storedMember({
        _id: userId,
        email: 'old@example.com',
        mobile: '0811111111',
        id_firebase: 'uid-old',
        deletion_requested_at: new Date('2026-10-28T05:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-11-27T05:00:00.000Z'),
        anonymized_at: null,
      });

      await expect(
        service.updateWithdrawUser({ userId, fullName: 'Ada Lovelace' }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $set: { username: 'Ada Lovelace' } },
        { returnDocument: 'after' },
      );
    });
  });

  // #3113 two-person rule: clearing or replacing the email of one's own member
  // account would switch the rule off, so an admin may not edit it here.
  it('updateWithdrawUser > given the admin edits their own member account > then 403 and nothing is written', async () => {
    await expect(
      service.updateWithdrawUser({ userId, emails: [] }, undefined, {
        id: 'admin-1',
        label: 'Old',
        email: 'Old@Example.com',
      }),
    ).rejects.toMatchObject({
      status: 403,
      message: OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE,
    });
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('updateWithdrawUser > given another admin > then the edit goes ahead', async () => {
    await expect(
      service.updateWithdrawUser(
        { userId, fullName: 'Ada Lovelace' },
        undefined,
        { id: 'admin-2', label: 'Support', email: 'support@gogocash.co' },
      ),
    ).resolves.toMatchObject({ success: true });
  });

  it('updateWithdrawUser > given unchanged email > then updates profile without OTP proof', async () => {
    const result = await service.updateWithdrawUser({
      userId,
      emails: ['old@example.com'],
      mobiles: ['0811111111'],
      fullName: 'Ada Lovelace',
      gender: 'female',
      birthdate: '1990-01-01',
    });

    expect(result.success).toBe(true);
    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      {
        $set: expect.objectContaining({
          username: 'Ada Lovelace',
          gender: 'female',
          birthdate: '1990-01-01',
        }),
      },
      { returnDocument: 'after' },
    );
    const setArg = userModel.findOneAndUpdate.mock.calls[0][1].$set;
    expect(setArg.email).toBeUndefined();
    expect(setArg.email_verified).toBeUndefined();
  });

  // #5314: both admin forms sent an empty `fullName` on every save, and it was
  // stored as the username, so a gender-only edit erased the member's name.
  it('updateWithdrawUser > given a blank or whitespace-only fullName > then the username is left as it is (#5314)', async () => {
    for (const fullName of ['', '   ']) {
      userModel.findOneAndUpdate.mockClear();
      const result = await service.updateWithdrawUser({
        userId,
        emails: ['old@example.com'],
        mobiles: ['0811111111'],
        fullName,
        gender: 'female',
      });

      expect(result.success).toBe(true);
      const setArg = userModel.findOneAndUpdate.mock.calls[0][1].$set;
      expect(setArg).not.toHaveProperty('username');
      expect(setArg.gender).toBe('female');
    }
  });

  it('updateWithdrawUser > given only a blank fullName > then nothing is written (#5314)', async () => {
    const result = await service.updateWithdrawUser({ userId, fullName: ' ' });

    expect(result.success).toBe(true);
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('updateWithdrawUser > given a padded username > then it is stored trimmed (#5314)', async () => {
    await service.updateWithdrawUser({ userId, fullName: '  ada.l  ' });

    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      { $set: { username: 'ada.l' } },
      { returnDocument: 'after' },
    );
  });

  it('updateWithdrawUser > given new or changed email (even with OTP proof or taken email) > then refuses FIRST with ADMIN_EMAIL_SAVE_DISABLED (#6335)', async () => {
    otpModel.findOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({
        verified: true,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    });
    userModel.findOne.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
        }),
      }),
    });

    await expect(
      service.updateWithdrawUser({
        userId,
        emails: [' New@Example.com '],
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'ADMIN_EMAIL_SAVE_DISABLED' },
    });
    expect(userModel.findOne).not.toHaveBeenCalled();
    expect(otpModel.findOne).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(otpModel.deleteOne).not.toHaveBeenCalled();
    expect(userService.incrementSessionVersion).not.toHaveBeenCalled();
    expect(notifications.dispatch).not.toHaveBeenCalled();
  });

  // #5724 review round 2, F1: clearing the email removes any undeliverable mark.
  describe('undeliverable mark (#5724 review round 2, F1)', () => {
    const lastUpdate = () =>
      userModel.findOneAndUpdate.mock.lastCall?.[1] as {
        $set?: Record<string, unknown>;
        $unset?: Record<string, unknown>;
      };

    it('given emails: [] > then the mark goes with the address, and no clear time is stamped (no code proved anything)', async () => {
      await service.updateWithdrawUser({ userId, emails: [] });

      const update = lastUpdate();
      expect(update.$unset).toEqual({ email: '', ...MARK_UNSET });
      expect(update.$set).not.toHaveProperty('email_undeliverable_cleared_at');
    });

    it('given the email is left as it is > then no mark field is written', async () => {
      await service.updateWithdrawUser({
        userId,
        emails: ['old@example.com'],
        fullName: 'Ada Lovelace',
      });

      expect(lastUpdate()).toEqual({ $set: { username: 'Ada Lovelace' } });
    });
  });

  // #2812 — production's UNIQUE sparse email_1 / mobile_1 skip only MISSING
  // fields. Writing '' made the first cleared account the holder of '' and
  // every later clear an E11000, so a clear must $unset.
  describe('clearing a contact (#2812)', () => {
    const lastUpdate = () =>
      userModel.findOneAndUpdate.mock.lastCall?.[1] as {
        $set?: Record<string, unknown>;
        $unset?: Record<string, unknown>;
      };

    it('given emails: [] > then it unsets email and keeps email_verified false in $set', async () => {
      await service.updateWithdrawUser({ userId, emails: [] });

      const update = lastUpdate();
      expect(update.$unset).toEqual({ email: '', ...MARK_UNSET });
      expect(update.$set).toEqual({ email_verified: false });
      expect(update.$set).not.toHaveProperty('email');
    });

    it('given mobiles: [] > then it unsets mobile and writes no mobile key', async () => {
      await service.updateWithdrawUser({ userId, mobiles: [] });

      const update = lastUpdate();
      expect(update.$unset).toEqual({ mobile: '' });
      expect(update).not.toHaveProperty('$set');
    });

    it('given whitespace-only entries > then they count as a clear', async () => {
      await service.updateWithdrawUser({
        userId,
        emails: ['   '],
        mobiles: [' \t '],
        fullName: 'Ada',
      });

      const update = lastUpdate();
      expect(update.$unset).toEqual({ email: '', mobile: '', ...MARK_UNSET });
      expect(update.$set).toEqual({ email_verified: false, username: 'Ada' });
    });

    it("given the user already holds a legacy '' > then a clear unsets it too", async () => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: userId,
          email: '',
          mobile: '',
          id_firebase: 'uid-old',
        }),
      });

      await service.updateWithdrawUser({ userId, emails: [], mobiles: [] });

      expect(lastUpdate().$unset).toEqual({
        email: '',
        mobile: '',
        ...MARK_UNSET,
      });
    });

    it('given the user holds whitespace-only contacts > then a clear unsets them too', async () => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: userId,
          email: '   ',
          mobile: '  ',
          id_firebase: 'uid-old',
        }),
      });

      await service.updateWithdrawUser({ userId, emails: [], mobiles: [] });

      expect(lastUpdate().$unset).toEqual({
        email: '',
        mobile: '',
        ...MARK_UNSET,
      });
    });

    it('given the user holds an explicit null > then a clear unsets it (sparse indexes index null too)', async () => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: userId,
          email: null,
          mobile: null,
          id_firebase: 'uid-old',
        }),
      });

      await service.updateWithdrawUser({ userId, emails: [], mobiles: [] });

      const update = lastUpdate();
      expect(update.$unset).toEqual({ email: '', mobile: '', ...MARK_UNSET });
      expect(update.$set).toEqual({ email_verified: false });
    });

    it('given the field is already absent > then nothing is written', async () => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: userId }),
      });

      await service.updateWithdrawUser({ userId, emails: [], mobiles: [] });

      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the write still hits E11000 > then 409, not a raw 500', async () => {
      userModel.findOneAndUpdate.mockReturnValue({
        exec: jest
          .fn()
          .mockRejectedValue(
            Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
          ),
      });

      await expect(
        service.updateWithdrawUser({ userId, fullName: 'Ada' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  // The contact editor may not clear a member's last way to sign in. The rule
  // lives in sign-in-methods.ts; these tests pin how this service applies it.
  describe('last sign-in method guard', () => {
    const savedReadPrimary = process.env.USER_IDENTITIES_READ_PRIMARY;
    const refusal = {
      status: 422,
      response: { code: 'LAST_SIGN_IN_METHOD' },
    };
    const storedMember = (fields: Record<string, unknown>) => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue({ _id: userId, ...fields }),
      });
    };

    beforeEach(() => {
      delete process.env.USER_IDENTITIES_READ_PRIMARY;
    });

    afterEach(() => {
      if (savedReadPrimary === undefined) {
        delete process.env.USER_IDENTITIES_READ_PRIMARY;
      } else {
        process.env.USER_IDENTITIES_READ_PRIMARY = savedReadPrimary;
      }
    });

    it('given the last email of an email-only account > then 422 and nothing is written', async () => {
      storedMember({ email: 'old@example.com', id_firebase: 'email_6f2c' });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).rejects.toMatchObject(refusal);
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the mobile of an account with only a stand-in id_firebase > then 422 and nothing is written', async () => {
      storedMember({ id_firebase: 'email_6f2c', mobile: '0811111111' });

      await expect(
        service.updateWithdrawUser({ userId, mobiles: [] }),
      ).rejects.toMatchObject(refusal);
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the last email of an account with id_google > then the email is unset', async () => {
      storedMember({
        email: 'old@example.com',
        id_firebase: 'email_6f2c',
        id_google: 'google-uid',
      });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ $unset: { email: '', ...MARK_UNSET } }),
        expect.anything(),
      );
    });

    it('given the mobile of an account with verified_phone_e164 > then the mobile is unset', async () => {
      storedMember({
        email: 'old@example.com',
        mobile: '0811111111',
        id_firebase: 'email_6f2c',
        verified_phone_e164: '+66811111111',
      });

      await expect(
        service.updateWithdrawUser({ userId, mobiles: [] }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ $unset: { mobile: '' } }),
        expect.anything(),
      );
    });

    it('given USER_IDENTITIES_READ_PRIMARY is true and a live MiniPay row > then the last email is unset', async () => {
      process.env.USER_IDENTITIES_READ_PRIMARY = 'true';
      identityModel.find.mockReturnValue(
        identityQuery([{ provider: 'minipay' }]),
      );
      storedMember({ email: 'old@example.com', id_firebase: 'email_6f2c' });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).resolves.toMatchObject({ success: true });
      expect(identityModel.find).toHaveBeenCalledWith({
        user_id: new Types.ObjectId(userId),
        released: false,
      });
      expect(userModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given USER_IDENTITIES_READ_PRIMARY is unset and a MiniPay row exists > then the last email is still refused and no identity is read', async () => {
      identityModel.find.mockReturnValue(
        identityQuery([{ provider: 'minipay' }]),
      );
      storedMember({ email: 'old@example.com', id_firebase: 'email_6f2c' });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).rejects.toMatchObject(refusal);
      expect(identityModel.find).not.toHaveBeenCalled();
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a save that clears nothing > then no identity is loaded', async () => {
      process.env.USER_IDENTITIES_READ_PRIMARY = 'true';

      await service.updateWithdrawUser({
        userId,
        emails: ['old@example.com'],
        mobiles: ['0811111111'],
        fullName: 'Ada Lovelace',
      });

      expect(identityModel.find).not.toHaveBeenCalled();
    });

    it('given a blank mobile on an email_ account and the email unchanged > then the save goes ahead and unsets the blank mobile', async () => {
      storedMember({
        email: 'old@example.com',
        mobile: '',
        id_firebase: 'email_6f2c',
      });

      await expect(
        service.updateWithdrawUser({
          userId,
          emails: ['old@example.com'],
          mobiles: [],
        }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $unset: { mobile: '' } },
        { returnDocument: 'after' },
      );
    });

    it('given a blank mobile on an email_ account and the email is left unchanged > then the save goes ahead and unsets the blank mobile', async () => {
      storedMember({
        email: 'old@example.com',
        mobile: '',
        id_firebase: 'email_6f2c',
      });

      await expect(
        service.updateWithdrawUser({
          userId,
          emails: ['old@example.com'],
          mobiles: [],
        }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        { $unset: { mobile: '' } },
        { returnDocument: 'after' },
      );
    });

    it('given the non-blank email of an email_ account is cleared > then 422 and nothing is written', async () => {
      storedMember({
        email: 'old@example.com',
        mobile: '',
        id_firebase: 'email_6f2c',
      });

      await expect(
        service.updateWithdrawUser({ userId, emails: [], mobiles: [] }),
      ).rejects.toMatchObject(refusal);
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the stored member is a hydrated Mongoose document > then its sign-in fields are read by name', async () => {
      const UserDocumentModel = createConnection().model(User.name, UserSchema);
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(
          UserDocumentModel.hydrate({
            _id: userId,
            email: 'old@example.com',
            mobile: '0812345678',
            id_firebase: 'email_6f2c',
          }),
        ),
      });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).resolves.toMatchObject({ success: true });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ $unset: { email: '', ...MARK_UNSET } }),
        expect.anything(),
      );
    });
  });

  it('updateWithdrawUser > given new mobile > then rejects until SMS exists', async () => {
    await expect(
      service.updateWithdrawUser({
        userId,
        mobiles: ['0899999999'],
      }),
    ).rejects.toThrow(/Phone OTP delivery is not available/);
  });

  // Security notification: changing the verified email changes who can recover
  // the account, so the new address gets an unconditional confirmation.
  describe('security notification on email clear / unchanged (#6335)', () => {
    it('given the email is unchanged > then nothing is dispatched', async () => {
      await service.updateWithdrawUser({
        userId,
        emails: ['old@example.com'],
        fullName: 'Ada Lovelace',
      });

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the email is cleared > then nothing is dispatched (no address to reach)', async () => {
      await service.updateWithdrawUser({ userId, emails: [] });

      expect(notifications.dispatch).not.toHaveBeenCalled();
    });
  });

  // #4406: an admin email change, or a clear, takes the old address's
  // password logins with it, by the same rule as a member's own change
  // (#3664, auth/retired-password-login.ts). The admin sets no password for
  // the new address, so the old id_password goes too.
  describe('old password logins on an admin email change (#4406)', () => {
    const savedReadPrimary = process.env.USER_IDENTITIES_READ_PRIMARY;

    beforeEach(() => {
      delete process.env.USER_IDENTITIES_READ_PRIMARY;
    });

    afterEach(() => {
      if (savedReadPrimary === undefined) {
        delete process.env.USER_IDENTITIES_READ_PRIMARY;
      } else {
        process.env.USER_IDENTITIES_READ_PRIMARY = savedReadPrimary;
      }
    });

    type Update = {
      $set?: Record<string, unknown>;
      $unset?: Record<string, unknown>;
      $addToSet?: Record<string, { $each: string[] }>;
    };

    const member = (fields: Record<string, unknown>) => {
      const stored: Record<string, unknown> = {
        _id: userId,
        email: 'old@example.com',
        ...fields,
      };
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(stored),
      });
      return stored;
    };

    /** The one write the save made. */
    const theWrite = (): Update => {
      expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      return userModel.findOneAndUpdate.mock.calls[0][1] as Update;
    };

    /** The member as that write leaves them, applied as MongoDB applies it. */
    const after = (stored: Record<string, unknown>, update: Update) => {
      const next: Record<string, unknown> = {
        ...stored,
        ...(update.$set ?? {}),
      };
      for (const key of Object.keys(update.$unset ?? {})) delete next[key];
      for (const [key, { $each }] of Object.entries(update.$addToSet ?? {})) {
        const current = Array.isArray(next[key]) ? (next[key] as string[]) : [];
        next[key] = [...new Set([...current, ...$each])];
      }
      return next;
    };

    it('given a password login linked from Profile > then clearing email queues it for removal and unsets id_password, in the same write', async () => {
      member({ id_firebase: 'line_U1', id_password: 'pw-old' });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(theWrite()).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', id_password: '', ...MARK_UNSET },
        $addToSet: { firebase_uids_pending_delete: { $each: ['pw-old'] } },
      });
    });

    it('given that login > then after clearing email no sign-in field names it, so its password no longer reaches the account', async () => {
      const stored = member({ id_firebase: 'line_U1', id_password: 'pw-old' });

      await service.updateWithdrawUser({ userId, emails: [] });

      const next = after(stored, theWrite());
      // signInFirebase looks a password token up by id_firebase, the linked
      // Google and Facebook fields, then id_password (auth.service.ts).
      expect([
        next.id_firebase,
        next.id_google,
        next.id_facebook,
        next.id_password,
      ]).not.toContain('pw-old');
      expect(next.firebase_uids_pending_delete).toEqual(['pw-old']);
    });

    it('given a password sign-up with another way in > then its login is retired, and its password sign-ins are refused after clearing email', async () => {
      const stored = member({
        id_firebase: 'pw-signup',
        provider: 'password',
        verified_phone_e164: '+66811111111',
      });
      // Before the change, the old address and password sign in.
      expect(passwordSignInRetired(stored, 'pw-signup', 'password')).toBe(
        false,
      );

      await service.updateWithdrawUser({ userId, emails: [] });

      const update = theWrite();
      expect(update).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', ...MARK_UNSET },
        $addToSet: { retired_password_uids: { $each: ['pw-signup'] } },
      });
      const next = after(stored, update);
      expect(passwordSignInRetired(next, 'pw-signup', 'password')).toBe(true);
      expect(passwordSignInRetired(next, 'pw-signup', 'google.com')).toBe(
        false,
      );
    });

    it('given the same uid is also the linked Google login > then clearing email retires and unsets it, and Google still signs in', async () => {
      const stored = member({
        id_firebase: 'line_U1',
        id_google: 'shared-uid',
        id_password: 'shared-uid',
      });

      await service.updateWithdrawUser({ userId, emails: [] });

      const update = theWrite();
      expect(update).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', id_password: '', ...MARK_UNSET },
        $addToSet: { retired_password_uids: { $each: ['shared-uid'] } },
      });
      const next = after(stored, update);
      expect(passwordSignInRetired(next, 'shared-uid', 'password')).toBe(true);
      expect(passwordSignInRetired(next, 'shared-uid', 'google.com')).toBe(
        false,
      );
    });

    it.each(['password', 'minipay', 'line', 'telegram', 'email'])(
      'given { id_firebase: "pw-signup", provider: %s } with no other way in > then 422 LAST_SIGN_IN_METHOD, and nothing is written, spent or sent (#5169)',
      async (provider) => {
        member({ id_firebase: 'pw-signup', provider });

        await expect(
          service.updateWithdrawUser({ userId, emails: [] }),
        ).rejects.toMatchObject({
          status: 422,
          response: { code: 'LAST_SIGN_IN_METHOD' },
        });
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(otpModel.deleteOne).not.toHaveBeenCalled();
        expect(notifications.dispatch).not.toHaveBeenCalled();
      },
    );

    // The save unsets id_password. The stand-in id_firebase (email_) is not a
    // sign-in, so the linked password login is the only way in, and the guard
    // must refuse the save.
    it('given the linked password login is the only real sign-in > then clearing the email is refused with 422 and nothing is written', async () => {
      member({ id_firebase: 'email_6f2c', id_password: 'pw-old' });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).rejects.toMatchObject({
        status: 422,
        response: { code: 'LAST_SIGN_IN_METHOD' },
      });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the admin clears the email of a member with a password login > then the same rule applies', async () => {
      member({ id_firebase: 'line_U1', id_password: 'pw-old' });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(theWrite()).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', id_password: '', ...MARK_UNSET },
        $addToSet: { firebase_uids_pending_delete: { $each: ['pw-old'] } },
      });
    });

    it('given the stored member is a hydrated Mongoose document > then its password fields are read by name', async () => {
      const UserDocumentModel = createConnection().model(User.name, UserSchema);
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(
          UserDocumentModel.hydrate({
            _id: userId,
            email: 'old@example.com',
            id_firebase: 'line_U1',
            id_password: 'pw-old',
          }),
        ),
      });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(theWrite()).toEqual(
        expect.objectContaining({
          $unset: { email: '', id_password: '', ...MARK_UNSET },
          $addToSet: { firebase_uids_pending_delete: { $each: ['pw-old'] } },
        }),
      );
    });

    it('given a member whose provider reads Google > then clearing email retires that login for password sign-ins and changes nothing else (#4430 item 1)', async () => {
      member({ id_firebase: 'google-uid', provider: 'google.com' });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(theWrite()).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', ...MARK_UNSET },
        $addToSet: { retired_password_uids: { $each: ['google-uid'] } },
      });
    });

    it('given a password sign-up whose last sign-in was Google, with no other way in > then clearing email lands and the old password no longer signs in (#4430 item 1)', async () => {
      const stored = member({
        id_firebase: 'pw-signup',
        provider: 'google.com',
      });

      await service.updateWithdrawUser({ userId, emails: [] });

      const update = theWrite();
      expect(update).toEqual({
        $set: { email_verified: false },
        $unset: { email: '', ...MARK_UNSET },
        $addToSet: { retired_password_uids: { $each: ['pw-signup'] } },
      });
      const next = after(stored, update);
      expect(passwordSignInRetired(next, 'pw-signup', 'password')).toBe(true);
      expect(passwordSignInRetired(next, 'pw-signup', 'google.com')).toBe(
        false,
      );
    });
  });

  // #4430 slice 2: the save writes only while the member still holds every
  // sign-in field it read, and answers 409 when the row changed in between.
  describe('compare-and-set on the save (#4430 slice 2)', () => {
    const NOT_SET = { $exists: false };

    const storedAs = (stored: unknown) => {
      userModel.findById.mockReturnValue({
        exec: jest.fn().mockResolvedValue(stored),
      });
    };

    it('given an email clear > then the write is filtered on _id and every sign-in field as read, a missing one as not set', async () => {
      storedAs({
        _id: userId,
        email: 'old@example.com',
        id_firebase: 'line_U1',
        id_password: 'pw-old',
      });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: new Types.ObjectId(userId),
          email: 'old@example.com',
          mobile: NOT_SET,
          provider: NOT_SET,
          id_firebase: 'line_U1',
          id_google: NOT_SET,
          id_facebook: NOT_SET,
          id_password: 'pw-old',
          verified_phone_e164: NOT_SET,
          id_line: NOT_SET,
          id_telegram: NOT_SET,
        },
        {
          $set: { email_verified: false },
          $unset: { email: '', id_password: '', ...MARK_UNSET },
          $addToSet: { firebase_uids_pending_delete: { $each: ['pw-old'] } },
        },
        { returnDocument: 'after' },
      );
    });

    it('given the member changed between the read and the write > then 409, and nothing is spent or sent', async () => {
      storedAs({
        _id: userId,
        email: 'old@example.com',
        id_firebase: 'line_U1',
        id_password: 'pw-old',
      });
      userModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue(null),
      });

      await expect(
        service.updateWithdrawUser({ userId, emails: [] }),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'MEMBER_CHANGED_DURING_SAVE',
          message:
            "This member's sign-in details changed while you were saving. Reload the member and try again.",
        },
      });
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      expect(notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given a stored null > then the filter matches null', async () => {
      storedAs({
        _id: userId,
        email: null,
        mobile: null,
        id_firebase: 'uid-old',
      });

      await service.updateWithdrawUser({ userId, emails: [], mobiles: [] });

      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: new Types.ObjectId(userId),
          email: null,
          mobile: null,
          id_firebase: 'uid-old',
          provider: NOT_SET,
        }),
        {
          $set: { email_verified: false },
          $unset: { email: '', mobile: '', ...MARK_UNSET },
        },
        { returnDocument: 'after' },
      );
    });

    it('given a padded mixed-case email and an empty mobile > then the filter carries both exactly as stored', async () => {
      storedAs({
        _id: userId,
        email: '  Old@Example.COM ',
        mobile: '',
        id_firebase: 'line_U1',
      });

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: new Types.ObjectId(userId),
          email: '  Old@Example.COM ',
          mobile: '',
        }),
        expect.anything(),
        { returnDocument: 'after' },
      );
    });

    it('given a profile-only save > then it is filtered the same way', async () => {
      await service.updateWithdrawUser({ userId, fullName: 'Ada Lovelace' });

      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: new Types.ObjectId(userId),
          email: 'old@example.com',
          mobile: '0811111111',
          id_firebase: 'uid-old',
          id_password: NOT_SET,
        }),
        { $set: { username: 'Ada Lovelace' } },
        { returnDocument: 'after' },
      );
    });

    it('given the stored member is a hydrated Mongoose document > then the filter reads its fields by name', async () => {
      const UserDocumentModel = createConnection().model(User.name, UserSchema);
      storedAs(
        UserDocumentModel.hydrate({
          _id: userId,
          email: 'old@example.com',
          id_firebase: 'line_U1',
          id_password: 'pw-old',
          provider: 'line',
        }),
      );

      await service.updateWithdrawUser({ userId, emails: [] });

      expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'old@example.com',
          id_firebase: 'line_U1',
          id_password: 'pw-old',
          provider: 'line',
          mobile: NOT_SET,
          id_google: NOT_SET,
        }),
        expect.anything(),
        expect.anything(),
      );
    });
  });
});
