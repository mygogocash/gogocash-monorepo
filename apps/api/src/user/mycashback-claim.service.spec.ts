import {
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { verifyOtpHash } from 'src/common/otp-hash';
import type { EmailService } from 'src/email/email.service';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { fakeAdminMyCashbackClaimStore } from 'src/admin/mycashback-claim/testing/fake-admin-mycashback-claim-store';
import { heldSends, otpRowStore } from 'src/test-support/otp-row-store';
import {
  codeInEmail,
  emailServiceWithFakeResend,
  settleOnFakeClock,
} from 'src/email/testing/fake-resend';
import { MongoMyCashbackClaimAdapter } from './mycashback-claim.mongo.adapter';
import { Types } from 'mongoose';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import type { UserReadPort } from './user-read.port';

jest.mock('src/auth/firebase-admin.provider', () => ({
  verifyFirebaseIdToken: jest.fn(),
}));

describe('MyCashbackClaimService transition cutoff', () => {
  const otpModel = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    deleteOne: jest.fn(),
  };
  const userModel = {
    exists: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
  };
  const myCashbackModel = {
    find: jest.fn(),
  };
  const emailService = {
    sendOtp: jest.fn(),
  };

  let service: MyCashbackClaimService;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.MYCASHBACK_CLAIM_ENABLED = 'true';
    service = new MyCashbackClaimService(
      new MongoMyCashbackClaimAdapter(
        otpModel as never,
        userModel as never,
        myCashbackModel as never,
      ),
      new MongoUserReadAdapter(userModel as never),
      emailService as never,
    );
  });

  afterEach(() => {
    delete process.env.MYCASHBACK_CLAIM_ENABLED;
  });

  it.each([
    {
      name: 'email claim request',
      invoke: () => service.requestEmailClaim('not-an-object-id', 'bad-email'),
    },
    {
      name: 'email claim verification',
      invoke: () =>
        service.verifyEmailClaim('not-an-object-id', 'bad-email', 'bad-code'),
    },
    {
      name: 'verified-phone claim',
      invoke: () => service.claimByPhoneToken('not-an-object-id', ''),
    },
  ])(
    'refuses a new $name with 403 before any side effect, even when the stale flag is true',
    async ({ invoke }) => {
      await expect(invoke()).rejects.toEqual(
        expect.objectContaining({
          constructor: ForbiddenException,
          response: expect.objectContaining({
            statusCode: 403,
            message:
              'New MyCashBack account linking is closed from 2 August 2026.',
          }),
        }),
      );

      expect(userModel.exists).not.toHaveBeenCalled();
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(myCashbackModel.find).not.toHaveBeenCalled();
      expect(otpModel.findOne).not.toHaveBeenCalled();
      expect(otpModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      expect(emailService.sendOtp).not.toHaveBeenCalled();
      expect(verifyFirebaseIdToken).not.toHaveBeenCalled();
    },
  );

  it('checks the member through UserReadPort', async () => {
    const existsById = jest.fn().mockResolvedValue(true);
    const users = {
      existsById,
      findMarketById: jest.fn(),
      findEmailVerifiedById: jest.fn(),
    } as unknown as UserReadPort;
    const direct = new MyCashbackClaimService(
      new MongoMyCashbackClaimAdapter(
        otpModel as never,
        userModel as never,
        myCashbackModel as never,
      ),
      users,
      emailService as never,
    );
    jest
      .spyOn(
        direct as unknown as { assertNewLinkingClosed: () => void },
        'assertNewLinkingClosed',
      )
      .mockImplementation(() => undefined);
    myCashbackModel.find.mockReturnValue({
      select: () => ({
        limit: () => ({
          lean: () => ({ exec: async () => [] }),
        }),
      }),
    });

    await direct.requestEmailClaim(
      '507f1f77bcf86cd799439011',
      'owner@example.com',
    );

    expect(existsById).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
    expect(userModel.exists).not.toHaveBeenCalled();
  });

  /**
   * #5722 slice 1.1 (audit row M2): the claim code lives 10 minutes, and the
   * shared verification email said 5. Linking is closed today, so the gate is
   * lifted for this one test only, to reach the send behind it.
   */
  it('email claim request > given the closed gate were lifted > then the code email states the minutes the stored code lives', async () => {
    jest
      .spyOn(
        service as unknown as { assertNewLinkingClosed: () => void },
        'assertNewLinkingClosed',
      )
      .mockImplementation(() => undefined);
    userModel.exists.mockResolvedValue({ _id: 'u' });
    myCashbackModel.find.mockReturnValue({
      select: () => ({
        limit: () => ({
          lean: () => ({
            exec: async () => [{ _id: 'mcb-1', email: 'owner@example.com' }],
          }),
        }),
      }),
    });
    otpModel.findOneAndUpdate.mockReturnValue({ exec: async () => ({}) });
    emailService.sendOtp.mockResolvedValue(undefined);

    const before = Date.now();
    await service.requestEmailClaim(
      '507f1f77bcf86cd799439011',
      'owner@example.com',
    );

    expect(emailService.sendOtp).toHaveBeenCalledWith(
      'owner@example.com',
      expect.stringMatching(/^\d{6}$/),
      10,
    );
    // The stated minutes and the stored expiry come from one constant.
    const update = otpModel.findOneAndUpdate.mock.calls[0][1] as {
      $set: { expiresAt: Date };
    };
    const livesMs = update.$set.expiresAt.getTime() - before;
    expect(livesMs).toBeGreaterThan(9 * 60_000);
    expect(livesMs).toBeLessThanOrEqual(10 * 60_000 + 1_000);
  });

  /**
   * #5722 slice 1.3b (#5747 review L3): Resend took the code email, but its
   * answer did not come back inside the send's time limit. The member most
   * likely has the email, so the code must keep working. Linking is closed
   * today; the gate is lifted for these tests only, to reach the send.
   */
  describe('email claim request > through the real EmailService and a fake Resend', () => {
    const claimServiceSendingWith = (real: EmailService) => {
      const claims = new MyCashbackClaimService(
        new MongoMyCashbackClaimAdapter(
          otpModel as never,
          userModel as never,
          myCashbackModel as never,
        ),
        new MongoUserReadAdapter(userModel as never),
        real,
      );
      jest
        .spyOn(
          claims as unknown as { assertNewLinkingClosed: () => void },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
      return claims;
    };

    beforeEach(() => {
      userModel.exists.mockResolvedValue({ _id: 'u' });
      myCashbackModel.find.mockReturnValue({
        select: () => ({
          limit: () => ({
            lean: () => ({
              exec: async () => [{ _id: 'mcb-1', email: 'owner@example.com' }],
            }),
          }),
        }),
      });
      otpModel.findOneAndUpdate.mockReturnValue({ exec: async () => ({}) });
      otpModel.deleteOne.mockReturnValue({
        exec: async () => ({ deletedCount: 1 }),
      });
    });

    it('given Resend accepts the email and then times out > then the code is kept, still works, and the answer says to check the inbox', async () => {
      const { emailService: real, requests } = emailServiceWithFakeResend(
        'accepts-then-times-out',
      );
      const claims = claimServiceSendingWith(real);

      const outcome = await settleOnFakeClock(() =>
        claims.requestEmailClaim(
          '507f1f77bcf86cd799439011',
          'owner@example.com',
        ),
      );

      expect(requests.length).toBeGreaterThan(0);
      expect(otpModel.deleteOne).not.toHaveBeenCalled();
      const storedHash = (
        otpModel.findOneAndUpdate.mock.calls[0][1] as {
          $set: { otpHash: string };
        }
      ).$set.otpHash;
      await expect(
        verifyOtpHash(codeInEmail(requests[0]), storedHash),
      ).resolves.toBe(true);
      expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
      expect((outcome.error as Error).message).toBe(
        'We could not confirm that the code email was sent. Check your inbox and spam folder: if it arrived, the code works for 10 minutes. If it has not arrived, try again shortly.',
      );
    });

    it('given a 400 refusal (the email was certainly not sent) > then the code is deleted and the answer is the usual 503', async () => {
      const { emailService: real } = emailServiceWithFakeResend({
        refuses: { statusCode: 400, name: 'validation_error' },
      });
      const claims = claimServiceSendingWith(real);

      const outcome = await settleOnFakeClock(() =>
        claims.requestEmailClaim(
          '507f1f77bcf86cd799439011',
          'owner@example.com',
        ),
      );

      expect(otpModel.deleteOne).toHaveBeenCalledTimes(1);
      // #5722 (#5765 review L3): only the code this request wrote.
      const storedHash = (
        otpModel.findOneAndUpdate.mock.calls[0][1] as {
          $set: { otpHash: string };
        }
      ).$set.otpHash;
      expect(otpModel.deleteOne).toHaveBeenCalledWith({
        userId: expect.anything(),
        channel: 'email',
        target: 'owner@example.com',
        otpHash: storedHash,
      });
      expect((outcome.error as Error).message).toBe(
        'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
      );
    });
  });

  /**
   * #5722 (#5765 review L3): a double submit. The first request's send is
   * still waiting on Resend when the second request replaces the code and
   * its email goes out. The first send then fails for certain, and its clean
   * up must not delete the newer code the member is holding. Linking is
   * closed today; the gate is lifted for these tests only, to reach the send.
   */
  describe('email claim request > a double submit', () => {
    const claimServiceWith = (
      store: ReturnType<typeof otpRowStore>,
      sends: ReturnType<typeof heldSends>,
    ) => {
      const claims = new MyCashbackClaimService(
        new MongoMyCashbackClaimAdapter(
          store as never,
          userModel as never,
          myCashbackModel as never,
        ),
        new MongoUserReadAdapter(userModel as never),
        {
          sendOtp: jest.fn((_to: string, code: string) => sends.hold(code)),
        } as never,
      );
      jest
        .spyOn(
          claims as unknown as { assertNewLinkingClosed: () => void },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
      return claims;
    };

    beforeEach(() => {
      userModel.exists.mockResolvedValue({ _id: 'u' });
      myCashbackModel.find.mockReturnValue({
        select: () => ({
          limit: () => ({
            lean: () => ({
              exec: async () => [{ _id: 'mcb-1', email: 'owner@example.com' }],
            }),
          }),
        }),
      });
    });

    it('given the first send certainly failed after the second code was sent > then only the first code is given up, and the second code still works', async () => {
      const store = otpRowStore();
      const sends = heldSends();
      const claims = claimServiceWith(store, sends);
      const request = () =>
        claims.requestEmailClaim(
          '507f1f77bcf86cd799439011',
          'owner@example.com',
        );

      const first = request();
      await sends.waitFor(1);
      const second = request();
      await sends.waitFor(2);
      sends.held[1].deliver();
      await expect(second).resolves.toMatchObject({ success: true });
      sends.held[0].fail(new EmailDeliveryError('rejected'));
      await expect(first).rejects.toBeInstanceOf(EmailDeliveryError);

      expect(store.rows).toHaveLength(1);
      expect(store.rows[0].otpHash).toBe(store.writes[1].otpHash);
      await expect(
        verifyOtpHash(sends.held[1].code, store.rows[0].otpHash as string),
      ).resolves.toBe(true);
    });

    it('given a single request whose send certainly failed > then its code is deleted', async () => {
      const store = otpRowStore();
      const sends = heldSends();
      const claims = claimServiceWith(store, sends);

      const only = claims.requestEmailClaim(
        '507f1f77bcf86cd799439011',
        'owner@example.com',
      );
      await sends.waitFor(1);
      sends.held[0].fail(new EmailDeliveryError('rejected'));
      await expect(only).rejects.toBeInstanceOf(EmailDeliveryError);

      expect(store.rows).toHaveLength(0);
    });
  });
});

/**
 * #7943 review L3: which list a linked account lands in, on the in-memory
 * stand-in for the claim's models (the one the port's contract runs on in
 * CI), through the verified-phone claim. Linking is closed today; the gate is
 * lifted for these tests only, to reach the links.
 */
describe('MyCashbackClaimService links > on the stand-in store', () => {
  const PHONE = '+66800000201';
  const MEMBER = '6399b1000000000000000001';
  const OTHER_MEMBER = '6399b1000000000000000002';
  const ACCOUNT = '6399ac000000000000000001';
  const OTHER_ACCOUNT = '6399ac000000000000000002';
  const oid = (hex: string) => new Types.ObjectId(hex);

  const store = fakeAdminMyCashbackClaimStore();
  let adapter: MongoMyCashbackClaimAdapter;
  let claims: MyCashbackClaimService;

  beforeEach(() => {
    store.clear();
    store.insertAccounts([
      { _id: oid(ACCOUNT), phoneNumber: PHONE },
      { _id: oid(OTHER_ACCOUNT), phoneNumber: '0800000201' },
    ]);
    jest.mocked(verifyFirebaseIdToken).mockResolvedValue({
      firebase: { sign_in_provider: 'phone' },
      phone_number: PHONE,
    } as never);
    adapter = new MongoMyCashbackClaimAdapter(
      store.otpModel as never,
      store.userModel as never,
      store.myCashbackModel as never,
    );
    const users = {
      existsById: jest.fn().mockResolvedValue(true),
    } as unknown as UserReadPort;
    claims = new MyCashbackClaimService(adapter, users, {} as never);
    jest
      .spyOn(
        claims as unknown as { assertNewLinkingClosed: () => void },
        'assertNewLinkingClosed',
      )
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reports an account the member already holds in alreadyLinked, and one another member holds in conflicted', async () => {
    store.insertMembers([
      { _id: oid(MEMBER), mycashback_linked_ids: [oid(ACCOUNT)] },
      { _id: oid(OTHER_MEMBER), mycashback_linked_ids: [oid(OTHER_ACCOUNT)] },
    ]);

    await expect(
      claims.claimByPhoneToken(MEMBER, 'synthetic-id-token'),
    ).resolves.toStrictEqual({
      success: true,
      linked: [],
      conflicted: [OTHER_ACCOUNT],
      alreadyLinked: [ACCOUNT],
    });
  });

  it('knows its own account when the member id comes in upper case', async () => {
    store.insertMembers([
      { _id: oid(MEMBER), mycashback_linked_ids: [oid(ACCOUNT)] },
    ]);

    await expect(
      claims.claimByPhoneToken(MEMBER.toUpperCase(), 'synthetic-id-token'),
    ).resolves.toStrictEqual({
      success: true,
      linked: [OTHER_ACCOUNT],
      conflicted: [],
      alreadyLinked: [ACCOUNT],
    });
  });

  it("reports in conflicted, not in linked, an account whose link write answers 'held' because another member took it after the holder read", async () => {
    store.insertMembers([{ _id: oid(MEMBER), mycashback_linked_ids: [] }]);
    const findLinkHolder = adapter.findLinkHolder.bind(adapter);
    jest
      .spyOn(adapter, 'findLinkHolder')
      .mockImplementation(async (accountId) => {
        const holder = await findLinkHolder(accountId);
        if (accountId === ACCOUNT) {
          store.insertMembers([
            { _id: oid(OTHER_MEMBER), mycashback_linked_ids: [oid(ACCOUNT)] },
          ]);
        }
        return holder;
      });

    await expect(
      claims.claimByPhoneToken(MEMBER, 'synthetic-id-token'),
    ).resolves.toStrictEqual({
      success: true,
      linked: [OTHER_ACCOUNT],
      conflicted: [ACCOUNT],
      alreadyLinked: [],
    });
    expect(store.storedMembers()).toStrictEqual([
      {
        _id: oid(MEMBER),
        mycashback_linked_ids: [oid(OTHER_ACCOUNT)],
        updatedAt: expect.any(Date),
      },
      { _id: oid(OTHER_MEMBER), mycashback_linked_ids: [oid(ACCOUNT)] },
    ]);
  });
});
