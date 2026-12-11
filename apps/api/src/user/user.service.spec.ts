jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { createConnection, Types } from 'mongoose';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { UpdateUserDto } from './dto/update-user.dto';
import {
  PENDING_DELETION_PROJECTION,
  PENDING_DELETION_READ_CAP,
  USER_LIST_PROJECTION,
  UserService,
} from './user.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { User, UserSchema } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { MongoQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.mongo.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { rowMatches } from 'src/test-support/row-matches';

describe('UserService', () => {
  const originalQuestTaskV2Enabled = process.env.QUEST_TASK_V2_ENABLED;
  let service: UserService;
  let findByIdAndUpdate: jest.Mock;
  let findOneAndUpdate: jest.Mock;
  let findById: jest.Mock;
  let find: jest.Mock;
  let countDocuments: jest.Mock;
  let exists: jest.Mock;
  let outboxUpdateOne: jest.Mock;
  let rawOutboxUpdateOne: jest.Mock;
  let visitUpdateMany: jest.Mock;
  let visitModel: Record<string, unknown>;
  let funnelModel: Record<string, unknown>;
  let storedMediaService: {
    replace: jest.Mock;
    getReadableStream: jest.Mock;
    isStoredInFolder: jest.Mock;
  };

  beforeEach(async () => {
    if (originalQuestTaskV2Enabled === undefined) {
      delete process.env.QUEST_TASK_V2_ENABLED;
    } else {
      process.env.QUEST_TASK_V2_ENABLED = originalQuestTaskV2Enabled;
    }
    findByIdAndUpdate = jest.fn().mockResolvedValue({});
    findOneAndUpdate = jest.fn().mockResolvedValue(null);
    findById = jest.fn();
    find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    });
    countDocuments = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });
    exists = jest.fn().mockResolvedValue(null);
    outboxUpdateOne = jest.fn().mockResolvedValue({ upsertedCount: 1 });
    rawOutboxUpdateOne = jest.fn().mockResolvedValue({ upsertedCount: 1 });
    visitUpdateMany = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    visitModel = {
      find: jest.fn().mockReturnValue({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              {
                consent_granted: false,
                device: 'iphone',
                last_seen_at: new Date('2026-09-16T00:00:00.000Z'),
                steps_reached: ['signup_completed'],
              },
            ]),
        }),
      }),
      updateMany: visitUpdateMany,
      updateOne: jest.fn().mockResolvedValue({}),
      findOneAndUpdate: jest.fn().mockResolvedValue(null),
    };
    funnelModel = { updateOne: jest.fn().mockResolvedValue({}) };
    storedMediaService = {
      replace: jest.fn().mockResolvedValue('local-media:avatar.jpg'),
      getReadableStream: jest.fn().mockResolvedValue({
        contentType: 'image/jpeg',
        stream: {},
      }),
      isStoredInFolder: jest.fn().mockReturnValue(true),
    };
    const userModel = {
      findById,
      findByIdAndUpdate,
      findOneAndUpdate,
      find,
      countDocuments,
      exists,
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        USER_ACCOUNT_PORT_PROVIDER,
        { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
        USER_SERVICE_AUX_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        {
          provide: getModelToken(QuestTaskActivity.name),
          useValue: {
            deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
          },
        },
        {
          provide: getModelToken(WithdrawMethod.name),
          useValue: {
            deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
          },
        },
        {
          provide: QuestOutboxPort,
          useValue: new MongoQuestOutboxAdapter({
            updateOne: outboxUpdateOne,
          } as never),
        },
        {
          provide: getModelToken(QuestOutbox.name),
          useValue: { updateOne: rawOutboxUpdateOne },
        },
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: visitModel,
        },
        {
          provide: getModelToken(ReferralFunnelDay.name),
          useValue: funnelModel,
        },
        { provide: StoredMediaService, useValue: storedMediaService },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: { prepareAnonymization: jest.fn() },
        },
      ],
    }).compile();

    service = moduleRef.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('fails closed for direct account creation while task-v2 is enabled', async () => {
    process.env.QUEST_TASK_V2_ENABLED = 'true';
    await expect(
      service.createFromFirebase({ id_firebase: 'bypass' } as never),
    ).rejects.toMatchObject({
      status: 503,
      response: expect.objectContaining({
        code: 'CENTRAL_REGISTRATION_REQUIRED',
      }),
    });
  });

  it.each([undefined, '', 'false', '1'])(
    'with task-v2 off (QUEST_TASK_V2_ENABLED=%p), direct account creation is not refused and saves the account',
    async (value) => {
      if (value === undefined) delete process.env.QUEST_TASK_V2_ENABLED;
      else process.env.QUEST_TASK_V2_ENABLED = value;
      const saved = { id_firebase: 'direct' };
      findOneAndUpdate.mockResolvedValue(saved);
      await expect(
        service.createFromFirebase({ id_firebase: 'direct' } as never),
      ).resolves.toBe(saved);
      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { id_firebase: 'direct' },
        expect.anything(),
        { upsert: true, returnDocument: 'after' },
      );
    },
  );

  describe('incrementSessionVersion', () => {
    it('given sign out everywhere > then the version bump and the revocation time land in one atomic write (SEC-7)', async () => {
      // Firebase ID tokens carry no session_version, so the revocation TIME is
      // what lets the guard refuse a Firebase login that predates it. Writing
      // it separately would leave a window where the version moved but the
      // Firebase half of the revocation had not.
      const revokedAt = new Date('2026-10-17T03:00:00.000Z');
      findByIdAndUpdate.mockReturnValue({
        lean: () => ({
          exec: () => Promise.resolve({ session_version: 2 }),
        }),
      });
      const id = new Types.ObjectId();

      await expect(
        service.incrementSessionVersion(id, revokedAt),
      ).resolves.toBe(2);

      expect(findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $inc: { session_version: 1 },
          $set: { sessions_revoked_at: revokedAt },
        },
        expect.objectContaining({ returnDocument: 'after' }),
      );
    });
  });

  // #5724 review round 1, M1: every write that stores a code-proven address
  // lifts any undeliverable mark in the same document operation.
  const LIFTS_UNDELIVERABLE_MARK = {
    email_undeliverable_at: '',
    email_undeliverable_reason: '',
    email_undeliverable_fingerprint: '',
  };

  describe('claimVerifiedEmail', () => {
    const id = new Types.ObjectId();
    const email = 'member@gogocash.co';

    it('claimVerifiedEmail > given an available email > then atomically persists the verified address', async () => {
      const updated = { _id: id, email, email_verified: true };
      findByIdAndUpdate.mockResolvedValue(updated);

      await expect(
        service.claimVerifiedEmail(id, '  Member@GoGoCash.co '),
      ).resolves.toEqual(updated);
      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $set: {
            email,
            email_verified: true,
            email_linked_at: expect.any(Date),
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('claimVerifiedEmail > given a session-attached email > then stamps email_linked_at with the time passed in (#3670)', async () => {
      const at = new Date('2026-10-28T03:00:00.000Z');
      findByIdAndUpdate.mockResolvedValue({
        _id: id,
        email,
        email_verified: true,
      });

      await service.claimVerifiedEmail(id, email, 'password-uid', at);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $set: {
            email,
            email_verified: true,
            email_linked_at: at,
            id_password: 'password-uid',
            email_undeliverable_cleared_at: at,
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('claimVerifiedEmail > given a Firebase password uid > then persists it beside the verified email', async () => {
      const updated = {
        _id: id,
        email,
        email_verified: true,
        id_password: 'password-uid',
      };
      findByIdAndUpdate.mockResolvedValue(updated);

      await expect(
        service.claimVerifiedEmail(id, email, 'password-uid'),
      ).resolves.toEqual(updated);
      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $set: {
            email,
            email_verified: true,
            id_password: 'password-uid',
            email_linked_at: expect.any(Date),
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // #5724 review round 1, M1: the code to the address (POST
    // /auth/email/verify-otp) runs before the address is on the account, so
    // that clear cannot find it. The write that stores the proven address
    // lifts the mark itself, in the same document operation.
    it('claimVerifiedEmail > given a code-proven address > then the same write lifts any undeliverable mark and stamps the clear time', async () => {
      const at = new Date('2026-11-07T16:00:00.000Z');
      findByIdAndUpdate.mockResolvedValue({ _id: id, email });

      await service.claimVerifiedEmail(id, email, undefined, at);

      expect(findByIdAndUpdate).toHaveBeenCalledTimes(1);
      const [, update] = findByIdAndUpdate.mock.calls[0];
      expect(update.$set).toMatchObject({
        email,
        email_verified: true,
        email_undeliverable_cleared_at: at,
      });
      expect(update.$unset).toEqual({
        email_undeliverable_at: '',
        email_undeliverable_reason: '',
        email_undeliverable_fingerprint: '',
      });
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('claimVerifiedEmail > given a blank email > then refuses before the unique index', async () => {
      await expect(service.claimVerifiedEmail(id, '  ')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('claimVerifiedEmail > given another account owns the email > then returns a safe conflict', async () => {
      findByIdAndUpdate.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key with sensitive data'), {
          code: 11000,
          keyPattern: { email: 1 },
        }),
      );

      await expect(service.claimVerifiedEmail(id, email)).rejects.toEqual(
        expect.objectContaining({
          constructor: ConflictException,
          message:
            'This email is already linked to another account. Sign in with that account or use a different email.',
        }),
      );
    });
  });

  // #3664 — change email swaps the address on the SAME account, and only while
  // the account still holds the address the step-1 proof was issued for.
  describe('replaceVerifiedEmail', () => {
    const id = new Types.ObjectId();
    const current = 'old.address@gogocash.co';
    const next = 'new.address@gogocash.co';

    it('replaceVerifiedEmail > given the account still holds the address > then swaps it and the password login in one compare-and-set', async () => {
      const updated = {
        _id: id,
        email: next,
        email_verified: true,
        id_password: 'pw-new',
      };
      findOneAndUpdate.mockResolvedValue(updated);

      await expect(
        service.replaceVerifiedEmail(
          id,
          current,
          '  New.Address@GoGoCash.co ',
          'pw-new',
        ),
      ).resolves.toEqual(updated);
      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { _id: id, email: current, email_verified: true },
        {
          $set: {
            email: next,
            email_verified: true,
            id_password: 'pw-new',
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('replaceVerifiedEmail > given no password login > then leaves id_password alone', async () => {
      await service.replaceVerifiedEmail(id, current, next);

      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { _id: id, email: current, email_verified: true },
        {
          $set: {
            email: next,
            email_verified: true,
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('replaceVerifiedEmail > given an email change > then its update never sets email_linked_at, so the stamp carries over (#3670)', async () => {
      await service.replaceVerifiedEmail(id, current, next, 'pw-new');

      const [, update] = findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('email_linked_at');
    });

    it('replaceVerifiedEmail > given old password logins > then queues and retires them in the same compare-and-set', async () => {
      await service.replaceVerifiedEmail(id, current, next, 'pw-new', {
        remove: [' pw-old ', 'pw-old', ''],
        retire: ['pw-main'],
      });

      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { _id: id, email: current, email_verified: true },
        {
          $set: {
            email: next,
            email_verified: true,
            id_password: 'pw-new',
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
          $addToSet: {
            firebase_uids_pending_delete: { $each: ['pw-old'] },
            retired_password_uids: { $each: ['pw-main'] },
          },
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('replaceVerifiedEmail > given only a login to queue > then adds only the queue', async () => {
      await service.replaceVerifiedEmail(id, current, next, 'pw-new', {
        remove: ['pw-old'],
        retire: [],
      });

      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { _id: id, email: current, email_verified: true },
        {
          $set: {
            email: next,
            email_verified: true,
            id_password: 'pw-new',
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
          $addToSet: { firebase_uids_pending_delete: { $each: ['pw-old'] } },
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('PIN: replaceVerifiedEmail > given nothing to retire > then writes no $addToSet', async () => {
      await service.replaceVerifiedEmail(id, current, next, undefined, {
        remove: [],
        retire: [],
      });

      expect(findOneAndUpdate).toHaveBeenCalledWith(
        { _id: id, email: current, email_verified: true },
        {
          $set: {
            email: next,
            email_verified: true,
            email_undeliverable_cleared_at: expect.any(Date),
          },
          $unset: LIFTS_UNDELIVERABLE_MARK,
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // #5724 review round 1, M1: changing back to an address that bounced
    // before. The code to it runs while the account still holds the other
    // address, so the clear in verify-otp finds nothing; this compare-and-set
    // lifts the mark in the same write that stores the proven address.
    it('replaceVerifiedEmail > given a code-proven new address > then the same compare-and-set lifts any undeliverable mark, stamped with the change time', async () => {
      const endedAt = new Date('2026-11-07T16:00:00.000Z');

      await service.replaceVerifiedEmail(
        id,
        current,
        next,
        undefined,
        undefined,
        endedAt,
      );

      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update] = findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ _id: id, email: current, email_verified: true });
      expect(update.$set).toMatchObject({
        email: next,
        email_undeliverable_cleared_at: endedAt,
      });
      expect(update.$unset).toEqual({
        email_undeliverable_at: '',
        email_undeliverable_reason: '',
        email_undeliverable_fingerprint: '',
      });
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('replaceVerifiedEmail > given no session end time > then the clear is stamped with the time of the write', async () => {
      const before = Date.now();

      await service.replaceVerifiedEmail(id, current, next);

      const [, update] = findOneAndUpdate.mock.calls[0];
      const clearedAt = update.$set.email_undeliverable_cleared_at as Date;
      expect(clearedAt).toBeInstanceOf(Date);
      expect(clearedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(clearedAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(update.$unset).toHaveProperty('email_undeliverable_fingerprint');
    });

    it('replaceVerifiedEmail > given the address moved on meanwhile > then returns null', async () => {
      findOneAndUpdate.mockResolvedValue(null);

      await expect(
        service.replaceVerifiedEmail(id, current, next),
      ).resolves.toBeNull();
    });

    it('replaceVerifiedEmail > given a blank address > then refuses before the unique index', async () => {
      await expect(
        service.replaceVerifiedEmail(id, current, '  '),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.replaceVerifiedEmail(id, '', next),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('replaceVerifiedEmail > given another account won the address > then returns the coded conflict', async () => {
      findOneAndUpdate.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key with sensitive data'), {
          code: 11000,
          keyPattern: { email: 1 },
        }),
      );

      const error = await service
        .replaceVerifiedEmail(id, current, next)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        code: 'EMAIL_ALREADY_LINKED',
      });
      expect(
        JSON.stringify((error as ConflictException).getResponse()),
      ).not.toContain('E11000');
    });
  });

  describe('claimVerifiedPhone', () => {
    const id = new Types.ObjectId();
    const phoneE164 = '+66812345678';

    it('claimVerifiedPhone > given an available canonical phone > then atomically persists identity and display fields', async () => {
      const updated = {
        _id: id,
        mobile: phoneE164,
        verified_phone_e164: phoneE164,
      };
      findByIdAndUpdate.mockResolvedValue(updated);

      await expect(service.claimVerifiedPhone(id, phoneE164)).resolves.toEqual(
        updated,
      );

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $set: {
            mobile: phoneE164,
            verified_phone_e164: phoneE164,
          },
        },
        { returnDocument: 'after', runValidators: true },
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
      expect(rawOutboxUpdateOne).not.toHaveBeenCalled();
    });

    /*
     * #2803 — the phone check signed in to Firebase as a login of its own,
     * which holds the number at Google. Account erasure can only remove a
     * login whose id we kept, so it is kept in the same write as the number.
     */
    it('claimVerifiedPhone > given the id of the phone login > then keeps it with the number in one write', async () => {
      findByIdAndUpdate.mockResolvedValue({ _id: id });

      await service.claimVerifiedPhone(id, phoneE164, 'phone-login-uid');

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          $set: {
            mobile: phoneE164,
            verified_phone_e164: phoneE164,
          },
          $addToSet: { firebase_phone_uids: 'phone-login-uid' },
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('claimVerifiedPhone > given a blank phone login id > then nothing is added to the list', async () => {
      findByIdAndUpdate.mockResolvedValue({ _id: id });

      await service.claimVerifiedPhone(id, phoneE164, '  ');

      expect(findByIdAndUpdate.mock.calls[0][1]).not.toHaveProperty(
        '$addToSet',
      );
    });

    it('claimVerifiedPhone > given a referred member > then enqueues phone_verified referral recovery outbox (#2345)', async () => {
      const referrerId = new Types.ObjectId();
      const updated = {
        _id: id,
        mobile: phoneE164,
        verified_phone_e164: phoneE164,
        referred_by: referrerId.toHexString(),
      };
      findByIdAndUpdate.mockResolvedValue(updated);

      await expect(service.claimVerifiedPhone(id, phoneE164)).resolves.toEqual(
        updated,
      );

      expect(rawOutboxUpdateOne).not.toHaveBeenCalled();
      expect(outboxUpdateOne).toHaveBeenCalledWith(
        {
          source_type: 'account_registration',
          source_event_id: `account:${id.toHexString()}:phone_verified:v1`,
        },
        {
          $setOnInsert: expect.objectContaining({
            source_type: 'account_registration',
            source_event_id: `account:${id.toHexString()}:phone_verified:v1`,
            event_type: 'phone_verified',
            transition_version: 2,
            payload: {
              user_id: id.toHexString(),
              referrer_id: referrerId.toHexString(),
              base_referral_reconciliation_required: true,
            },
            status: 'pending',
          }),
        },
        { upsert: true },
      );
    });

    /*
     * The forward funnel has to reach past signup or an invitation that
     * produced a dormant account looks identical to one that produced a
     * shopper. Verifying a phone is the first step after signup that decides
     * whether the inviter can ever be paid at all.
     */
    /*
     * #3101 — invitation tracking is always on. The retired
     * REFERRAL_VIEW_TRACKING_ENABLED variable, unset or `false`, must not stop
     * the funnel: a verified phone still advances the invited friend.
     */
    it.each([undefined, 'false'])(
      'claimVerifiedPhone > given REFERRAL_VIEW_TRACKING_ENABLED=%p > then the invited friend still advances to phone_verified',
      async (raw) => {
        const previous = process.env.REFERRAL_VIEW_TRACKING_ENABLED;
        if (raw === undefined)
          delete process.env.REFERRAL_VIEW_TRACKING_ENABLED;
        else process.env.REFERRAL_VIEW_TRACKING_ENABLED = raw;
        try {
          findByIdAndUpdate.mockResolvedValue({
            _id: id,
            mobile: phoneE164,
            verified_phone_e164: phoneE164,
          });

          await service.claimVerifiedPhone(id, phoneE164);

          expect(visitUpdateMany).toHaveBeenCalledWith(
            { converted_user_id: id },
            expect.objectContaining({
              $addToSet: { steps_reached: 'phone_verified' },
            }),
          );
        } finally {
          if (previous === undefined) {
            delete process.env.REFERRAL_VIEW_TRACKING_ENABLED;
          } else {
            process.env.REFERRAL_VIEW_TRACKING_ENABLED = previous;
          }
        }
      },
    );

    it('claimVerifiedPhone > given recovery outbox upsert fails > then still returns the claimed user (#2345)', async () => {
      const referrerId = new Types.ObjectId();
      const updated = {
        _id: id,
        mobile: phoneE164,
        verified_phone_e164: phoneE164,
        referred_by: referrerId.toHexString(),
      };
      findByIdAndUpdate.mockResolvedValue(updated);
      outboxUpdateOne.mockRejectedValue(new Error('mongo unavailable'));

      await expect(service.claimVerifiedPhone(id, phoneE164)).resolves.toEqual(
        updated,
      );
    });

    it('claimVerifiedPhone > given another account owns the canonical phone > then returns a safe conflict', async () => {
      findByIdAndUpdate.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key with sensitive data'), {
          code: 11000,
          keyPattern: { verified_phone_e164: 1 },
        }),
      );

      await expect(service.claimVerifiedPhone(id, phoneE164)).rejects.toEqual(
        expect.objectContaining({
          constructor: ConflictException,
          message:
            'This phone number is already linked to another account. Sign in with that account or use a different phone number.',
        }),
      );
      expect(outboxUpdateOne).not.toHaveBeenCalled();
      expect(rawOutboxUpdateOne).not.toHaveBeenCalled();
    });

    it('claimVerifiedPhone > given an unrelated persistence failure > then preserves the original failure', async () => {
      const failure = new Error('database unavailable');
      findByIdAndUpdate.mockRejectedValue(failure);

      await expect(service.claimVerifiedPhone(id, phoneE164)).rejects.toBe(
        failure,
      );
    });
  });

  /**
   * #2804 — one Firebase login is one login at Google, so it may sit on only
   * one account, in whichever field. The per-field unique indexes cannot see
   * a uid that is `id_firebase` on one account and `id_google` on another.
   */
  describe('firebaseLoginHeldByAnotherAccount', () => {
    const id = new Types.ObjectId();
    const READY = 'RETIRED_PASSWORD_UIDS_INDEX_READY';
    const priorReady = process.env[READY];

    beforeEach(() => {
      delete process.env[READY];
    });

    afterEach(() => {
      if (priorReady === undefined) delete process.env[READY];
      else process.env[READY] = priorReady;
    });

    /**
     * Stands in for the users collection, so these tests judge the rows the
     * check would really match, not whatever filter it happens to send.
     */
    const usersCollection = (rows: Array<Record<string, unknown>>) =>
      exists.mockImplementation(async (filter: Record<string, unknown>) => {
        const row = rows.find((candidate) => rowMatches(candidate, filter));
        return row ? { _id: row._id } : null;
      });

    it.each(['id_firebase', 'id_google', 'id_facebook', 'id_password'])(
      'firebaseLoginHeldByAnotherAccount > given another account holds the uid in %s > then true',
      async (field) => {
        usersCollection([
          { _id: id, id_firebase: 'line_U1' },
          { _id: new Types.ObjectId(), [field]: 'uid-shared' },
        ]);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(true);
      },
    );

    it('firebaseLoginHeldByAnotherAccount > given only the linking account holds it > then false', async () => {
      usersCollection([
        {
          _id: new Types.ObjectId(id.toHexString()),
          id_firebase: 'uid-shared',
          id_password: 'uid-shared',
        },
      ]);

      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
      ).resolves.toBe(false);
    });

    // Sign-in looks these fields up without an `anonymized_at` filter, so an
    // erased row that still holds the uid is what that provider's sign-in finds.
    it('firebaseLoginHeldByAnotherAccount > given only an erased account still holds it > then true', async () => {
      usersCollection([
        {
          _id: new Types.ObjectId(),
          id_firebase: 'deleted:x',
          id_password: 'uid-shared',
          anonymized_at: new Date(),
        },
      ]);

      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
      ).resolves.toBe(true);
    });

    it('firebaseLoginHeldByAnotherAccount > given the uid appears only as a LINE or Telegram id > then false', async () => {
      usersCollection([
        { _id: new Types.ObjectId(), id_line: 'uid-shared' },
        { _id: new Types.ObjectId(), id_telegram: 'uid-shared' },
      ]);

      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
      ).resolves.toBe(false);
    });

    it('firebaseLoginHeldByAnotherAccount > given fields > then only those fields are searched', async () => {
      usersCollection([{ _id: new Types.ObjectId(), id_google: 'uid-shared' }]);

      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared', [
          'id_password',
        ]),
      ).resolves.toBe(false);
      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared', [
          'id_google',
        ]),
      ).resolves.toBe(true);
    });

    // A bare equality cannot use the partial unique indexes on id_google,
    // id_facebook and id_password. Each clause is `$eq` plus `$type`, as in
    // `firebaseLoginClauses`, so the `$or` can use them. The linking account
    // is excluded by `_id`.
    it('firebaseLoginHeldByAnotherAccount > searches the four login fields with $eq and $type, and leaves only the linking account out', async () => {
      await service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared');

      expect(exists).toHaveBeenCalledWith({
        _id: { $ne: id },
        $or: [
          { id_firebase: { $eq: 'uid-shared', $type: 'string' } },
          { id_google: { $eq: 'uid-shared', $type: 'string' } },
          { id_facebook: { $eq: 'uid-shared', $type: 'string' } },
          { id_password: { $eq: 'uid-shared', $type: 'string' } },
        ],
      });
    });

    it('firebaseLoginHeldByAnotherAccount > given the subset the link paths pass > then each clause keeps the $eq and $type shape', async () => {
      await service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared', [
        'id_firebase',
        'id_google',
      ]);

      expect(exists).toHaveBeenCalledWith({
        _id: { $ne: id },
        $or: [
          { id_firebase: { $eq: 'uid-shared', $type: 'string' } },
          { id_google: { $eq: 'uid-shared', $type: 'string' } },
        ],
      });
    });

    it('firebaseLoginHeldByAnotherAccount > given the lookup fails > then it rejects instead of answering "free"', async () => {
      const failure = new Error('mongo timeout');
      exists.mockRejectedValue(failure);

      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
      ).rejects.toBe(failure);
    });

    // #4430 (#4489 review NIT): a uid that is not a non-empty string matches
    // no row and would read as "free", so the shared clause builder refuses it.
    it('firebaseLoginHeldByAnotherAccount > given a null uid > then it rejects before reading users', async () => {
      await expect(
        service.firebaseLoginHeldByAnotherAccount(id, null as never),
      ).rejects.toThrow('A Firebase login lookup needs a non-empty uid.');
      expect(exists).not.toHaveBeenCalled();
    });

    /**
     * #4430: linking Google, Facebook or a password can capture a login that
     * an email change retired and a later unlink left only in
     * `retired_password_uids`. The list is its own hinted query, and only
     * after the live fields miss, so a hint never pins the four-field `$or`.
     * The linking account is left out, so a member can re-link their own
     * retired uid. Until the flag is exactly `true` the list is not asked.
     */
    describe('retired password logins (#4430)', () => {
      let hints: string[] = [];

      beforeEach(() => {
        hints = [];
      });

      const usersCollection = (rows: Array<Record<string, unknown>>) =>
        exists.mockImplementation((filter: Record<string, unknown>) => {
          const row = rows.find((candidate) => rowMatches(candidate, filter));
          const result = Promise.resolve(row ? { _id: row._id } : null);
          return Object.assign(result, {
            hint: (name: string) => {
              hints.push(name);
              return result;
            },
          });
        });

      const retiredOnly = (owner: Types.ObjectId) =>
        usersCollection([
          {
            _id: owner,
            id_firebase: 'line_U3',
            retired_password_uids: ['uid-shared'],
          },
        ]);

      it.each([undefined, 'false', 'TRUE', '1', ' true', 'true '])(
        'firebaseLoginHeldByAnotherAccount > given RETIRED_PASSWORD_UIDS_INDEX_READY is %p and another account keeps the uid only in retired password logins > then false, and the list is not asked',
        async (value) => {
          if (value !== undefined) process.env[READY] = value;
          retiredOnly(new Types.ObjectId());

          await expect(
            service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
          ).resolves.toBe(false);
          expect(exists).toHaveBeenCalledTimes(1);
          expect(hints).toEqual([]);
        },
      );

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and another account keeps the uid only in retired password logins > then true, from its own hinted query that leaves the linking account out', async () => {
        process.env[READY] = 'true';
        retiredOnly(new Types.ObjectId());

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(true);
        expect(exists).toHaveBeenCalledTimes(2);
        expect(exists).toHaveBeenNthCalledWith(2, {
          _id: { $ne: id },
          retired_password_uids: { $eq: 'uid-shared', $type: 'string' },
        });
        expect(hints).toEqual(['user_retired_password_uids_v1']);
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and only the linking account keeps the uid in retired password logins > then false', async () => {
        process.env[READY] = 'true';
        retiredOnly(id);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(false);
        expect(exists).toHaveBeenNthCalledWith(2, {
          _id: { $ne: id },
          retired_password_uids: { $eq: 'uid-shared', $type: 'string' },
        });
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and another account already holds the uid in a sign-in field > then true, and the retired list is not asked', async () => {
        process.env[READY] = 'true';
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_google: 'uid-shared',
            retired_password_uids: ['uid-shared'],
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(true);
        expect(exists).toHaveBeenCalledTimes(1);
        expect(hints).toEqual([]);
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and the link path searches a field subset that misses > then the retired list is still asked', async () => {
        process.env[READY] = 'true';
        usersCollection([
          { _id: new Types.ObjectId(), id_google: 'uid-shared' },
          {
            _id: new Types.ObjectId(),
            id_firebase: 'line_U4',
            retired_password_uids: ['uid-shared'],
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared', [
            'id_password',
          ]),
        ).resolves.toBe(true);
        expect(exists).toHaveBeenCalledTimes(2);
        expect(hints).toEqual(['user_retired_password_uids_v1']);
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and the uid sits only in phone-login history or a LINE id > then false', async () => {
        process.env[READY] = 'true';
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_firebase: 'line_U2',
            firebase_phone_uids: ['uid-shared'],
          },
          { _id: new Types.ObjectId(), id_line: 'uid-shared' },
        ]);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(false);
        expect(hints).toEqual(['user_retired_password_uids_v1']);
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready and only an erased account keeps the uid in retired password logins > then true', async () => {
        process.env[READY] = 'true';
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_firebase: 'deleted:x',
            retired_password_uids: ['uid-shared'],
            anonymized_at: new Date(),
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
        ).resolves.toBe(true);
      });

      it('firebaseLoginHeldByAnotherAccount > given the index is ready but the hinted lookup fails > then it rejects with a fixed message and logs no uid, never answering "free"', async () => {
        process.env[READY] = 'true';
        const logged = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        const refused = Object.assign(
          new Error(
            'error processing query: ns=gogocash.users Tree: retired_password_uids $eq "uid-shared" planner returned error :: caused by :: hint provided does not correspond to an existing index',
          ),
          { name: 'MongoServerError', code: 2 },
        );
        exists.mockImplementation(() =>
          Object.assign(Promise.resolve(null), {
            hint: () => Promise.reject(refused),
          }),
        );

        try {
          await expect(
            service.firebaseLoginHeldByAnotherAccount(id, 'uid-shared'),
          ).rejects.toThrow(
            'The retired password login lookup failed (#4430).',
          );
          expect(logged).toHaveBeenCalledWith(
            'Retired password login lookup failed (MongoServerError) (#4430)',
          );
          expect(JSON.stringify(logged.mock.calls)).not.toContain('uid-shared');
        } finally {
          logged.mockRestore();
        }
      });
    });
  });

  /**
   * #4430: registration must not make a new account on a Firebase login an
   * account already signs in with. Unlike the link-time check above, there is
   * no linking account to leave out.
   */
  describe('firebaseLoginHeldByAnyAccount', () => {
    const READY = 'RETIRED_PASSWORD_UIDS_INDEX_READY';
    const priorReady = process.env[READY];
    /** Every index name the lookups hinted, in order. */
    let hints: string[] = [];

    beforeEach(() => {
      hints = [];
      delete process.env[READY];
    });

    afterEach(() => {
      if (priorReady === undefined) delete process.env[READY];
      else process.env[READY] = priorReady;
    });

    /**
     * `exists` answers from these rows. Like a Mongoose query, what it
     * returns can be awaited as it is or after `.hint(name)`; each hint is
     * recorded in `hints`.
     */
    const usersCollection = (rows: Array<Record<string, unknown>>) =>
      exists.mockImplementation((filter: Record<string, unknown>) => {
        const row = rows.find((candidate) => rowMatches(candidate, filter));
        const result = Promise.resolve(row ? { _id: row._id } : null);
        return Object.assign(result, {
          hint: (name: string) => {
            hints.push(name);
            return result;
          },
        });
      });

    it.each(['id_firebase', 'id_google', 'id_facebook', 'id_password'])(
      'firebaseLoginHeldByAnyAccount > given an account holds the uid in %s > then true',
      async (field) => {
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_firebase: 'line_U1',
            [field]: 'uid-shared',
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnyAccount('uid-shared'),
        ).resolves.toBe(true);
      },
    );

    it.each(['id_firebase', 'id_google', 'id_facebook', 'id_password'])(
      'firebaseLoginHeldByAnyAccount > given the index is ready and an account holds the uid in %s > then true from that field, without asking the retired list',
      async (field) => {
        process.env[READY] = 'true';
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_firebase: 'line_U1',
            [field]: 'uid-shared',
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnyAccount('uid-shared'),
        ).resolves.toBe(true);
        expect(exists).toHaveBeenCalledTimes(1);
        expect(hints).toEqual([]);
      },
    );

    it('firebaseLoginHeldByAnyAccount > given only an erased account still holds it > then true', async () => {
      usersCollection([
        {
          _id: new Types.ObjectId(),
          id_firebase: 'deleted:x',
          id_google: 'uid-shared',
          anonymized_at: new Date(),
        },
      ]);

      await expect(
        service.firebaseLoginHeldByAnyAccount('uid-shared'),
      ).resolves.toBe(true);
    });

    // A phone login moves with its number to whoever holds it now (#2803),
    // and a LINE id is not a Firebase login.
    it('PIN: firebaseLoginHeldByAnyAccount > given the uid sits only in phone-login history or a LINE id > then false, with the retired-uid index ready too', async () => {
      process.env[READY] = 'true';
      usersCollection([
        {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U2',
          firebase_phone_uids: ['uid-shared'],
        },
        { _id: new Types.ObjectId(), id_line: 'uid-shared' },
      ]);

      await expect(
        service.firebaseLoginHeldByAnyAccount('uid-shared'),
      ).resolves.toBe(false);
    });

    // #4430: unlinking Google removes only `id_google`, so a password login an
    // email change retired can be left only in this list.
    it("firebaseLoginHeldByAnyAccount > given the retired-uid index is attested ready and the uid sits only in an account's retired password logins > then true", async () => {
      process.env[READY] = 'true';
      usersCollection([
        {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U3',
          retired_password_uids: ['uid-shared'],
        },
      ]);

      await expect(
        service.firebaseLoginHeldByAnyAccount('uid-shared'),
      ).resolves.toBe(true);
      expect(hints).toEqual(['user_retired_password_uids_v1']);
    });

    it('firebaseLoginHeldByAnyAccount > given the index is ready and no sign-in field holds the uid > then the retired list is its own query, $eq with $type, hinted to its index', async () => {
      process.env[READY] = 'true';
      usersCollection([]);

      await service.firebaseLoginHeldByAnyAccount('uid-shared');

      // Its own query: a hint pins one index for the whole query, and one
      // `$or` branch with no index makes the whole `$or` scan users.
      expect(exists).toHaveBeenCalledTimes(2);
      expect(exists).toHaveBeenNthCalledWith(2, {
        retired_password_uids: { $eq: 'uid-shared', $type: 'string' },
      });
      expect(hints).toEqual(['user_retired_password_uids_v1']);
    });

    it('firebaseLoginHeldByAnyAccount > given the index is ready and a sign-in field already holds the uid > then the retired list is not asked', async () => {
      process.env[READY] = 'true';
      usersCollection([
        {
          _id: new Types.ObjectId(),
          id_google: 'uid-shared',
          retired_password_uids: ['uid-shared'],
        },
      ]);

      await expect(
        service.firebaseLoginHeldByAnyAccount('uid-shared'),
      ).resolves.toBe(true);
      expect(exists).toHaveBeenCalledTimes(1);
      expect(hints).toEqual([]);
    });

    it.each([undefined, 'false', 'TRUE', '1', ' true', 'true '])(
      'firebaseLoginHeldByAnyAccount > given RETIRED_PASSWORD_UIDS_INDEX_READY is %p > then the retired list is not asked, so no registration reads an unindexed field',
      async (value) => {
        if (value !== undefined) process.env[READY] = value;
        usersCollection([
          {
            _id: new Types.ObjectId(),
            id_firebase: 'line_U3',
            retired_password_uids: ['uid-shared'],
          },
        ]);

        await expect(
          service.firebaseLoginHeldByAnyAccount('uid-shared'),
        ).resolves.toBe(false);
        expect(exists).toHaveBeenCalledTimes(1);
        expect(hints).toEqual([]);
      },
    );

    // The hint turns a missing index into an error instead of a scan. That
    // error must refuse the registration, and the driver's message, which can
    // quote the query and so the uid, must not reach the log.
    it('firebaseLoginHeldByAnyAccount > given the index is ready but the hinted lookup fails > then it rejects with a fixed message and logs no uid, never answering "free"', async () => {
      process.env[READY] = 'true';
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const refused = Object.assign(
        new Error(
          'error processing query: ns=gogocash.users Tree: retired_password_uids $eq "uid-shared" planner returned error :: caused by :: hint provided does not correspond to an existing index',
        ),
        { name: 'MongoServerError', code: 2 },
      );
      exists.mockImplementation(() =>
        Object.assign(Promise.resolve(null), {
          hint: () => Promise.reject(refused),
        }),
      );

      try {
        await expect(
          service.firebaseLoginHeldByAnyAccount('uid-shared'),
        ).rejects.toThrow('The retired password login lookup failed (#4430).');
        expect(logged).toHaveBeenCalledWith(
          'Retired password login lookup failed (MongoServerError) (#4430)',
        );
        expect(JSON.stringify(logged.mock.calls)).not.toContain('uid-shared');
      } finally {
        logged.mockRestore();
      }
    });

    it.each([null, undefined, '', '   ', 42])(
      'firebaseLoginHeldByAnyAccount > given the uid %p > then it rejects before reading users, so a missing uid never reads as "free"',
      async (uid) => {
        process.env[READY] = 'true';
        usersCollection([]);

        await expect(
          service.firebaseLoginHeldByAnyAccount(uid as never),
        ).rejects.toThrow('A Firebase login lookup needs a non-empty uid.');
        expect(exists).not.toHaveBeenCalled();
      },
    );

    it('firebaseLoginHeldByAnyAccount > searches the four login fields in one query, with no account left out', async () => {
      usersCollection([]);

      await service.firebaseLoginHeldByAnyAccount('uid-shared');

      // Each clause carries `$type: 'string'`, so it implies its field's partial
      // unique index filter. A bare equality cannot use that index, and one
      // clause that cannot use an index makes the whole `$or` a collection scan.
      expect(exists).toHaveBeenCalledWith({
        $or: [
          { id_firebase: { $eq: 'uid-shared', $type: 'string' } },
          { id_google: { $eq: 'uid-shared', $type: 'string' } },
          { id_facebook: { $eq: 'uid-shared', $type: 'string' } },
          { id_password: { $eq: 'uid-shared', $type: 'string' } },
        ],
      });
    });

    it('firebaseLoginHeldByAnyAccount > given the lookup fails > then it rejects instead of answering "free"', async () => {
      const failure = new Error('mongo timeout');
      exists.mockRejectedValue(failure);

      await expect(
        service.firebaseLoginHeldByAnyAccount('uid-shared'),
      ).rejects.toBe(failure);
    });
  });

  // #2812 — `update()` is the account-linking write auth uses
  // (`email: doc.email || data.email`). If both sides are blank that expression
  // is '', and '' is a real key in production's UNIQUE sparse email_1 /
  // mobile_1 / uniq_user_verified_phone_e164. A blank contact must be removed.
  describe('update (#2812 blank contacts)', () => {
    const id = new Types.ObjectId();

    it("update > given blank email / mobile / verified_phone_e164 > then they are $unset, never written as ''", async () => {
      await service.update(id, {
        email: '',
        mobile: '   ',
        verified_phone_e164: null,
        username: 'alice',
      } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        {
          username: 'alice',
          $unset: { email: '', mobile: '', verified_phone_e164: '' },
        },
        { returnDocument: 'after' },
      );
    });

    it('update > given real contact values > then the update is passed through unchanged', async () => {
      await service.update(id, {
        email: 'a@b.co',
        username: 'alice',
      } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        { email: 'a@b.co', username: 'alice' },
        { returnDocument: 'after' },
      );
    });
  });

  describe('updateProfile', () => {
    const id = new Types.ObjectId();

    // The self-service profile endpoint must never let a user write
    // server-controlled trust/financial fields onto their own document.
    it('updateProfile > given server-controlled fields in the body > then they are stripped before persistence', async () => {
      await service.updateProfile(id, {
        username: 'alice',
        city: 'Bangkok',
        email_verified: true,
        wallet_frozen: false,
        privilege: 'premium',
        credit_tier: 'gold',
        credit_score: 999,
        referred_by: 'attacker-code',
        mobile: '0000000000',
        id_firebase: 'spoofed',
      } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledTimes(1);
      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      for (const field of [
        'email_verified',
        'wallet_frozen',
        'privilege',
        'credit_tier',
        'credit_score',
        'referred_by',
        'mobile',
        'id_firebase',
      ]) {
        expect(persisted).not.toHaveProperty(field);
      }
    });

    // #832 — `email_mcb` is a MyCashback account identifier, not a contact
    // detail. While it was self-editable a customer could point it at a
    // stranger's address; the PDPA export used it as a join key and returned
    // that stranger's MyCashback rows. It is server-controlled now.
    it('updateProfile > given email_mcb in the body > then it is stripped (MyCashback identifier, not self-editable)', async () => {
      await service.updateProfile(id, {
        username: 'alice',
        email_mcb: 'victim@example.com',
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({ username: 'alice' });
      expect(persisted).not.toHaveProperty('email_mcb');
    });

    // #4655: `address` is the crypto payout wallet. While it was self-editable
    // a session alone could point it at any wallet; only a MiniPay SIWE proof
    // writes it now.
    it('updateProfile > given address in the body > then it never reaches the document (#4655)', async () => {
      await service.updateProfile(id, {
        username: 'alice',
        address: `0x${'b'.repeat(40)}`,
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({ username: 'alice' });
      expect(persisted).not.toHaveProperty('address');
    });

    it('updateProfile > given address in the legacy { data } envelope > then it never reaches the document (#4655)', async () => {
      await service.updateProfile(id, {
        data: { city: 'Bangkok', address: `0x${'b'.repeat(40)}` },
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({ city: 'Bangkok' });
      expect(persisted).not.toHaveProperty('address');
    });

    it('updateProfile > given legitimate profile fields > then they are persisted', async () => {
      await service.updateProfile(id, {
        username: 'alice',
        city: 'Bangkok',
        zip: '10110',
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({
        username: 'alice',
        city: 'Bangkok',
        zip: '10110',
      });
    });

    // #5247: the specs above hand updateProfile a plain object. The controller
    // hands it a transformed UpdateUserDto, and swc gives that instance an own
    // `undefined` for every field its class body declares (consent, data,
    // id_card, passport). A presence test reads each of them as "sent".
    describe('given the body as the real ValidationPipe hands it over (#5247)', () => {
      const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
      const asDto = <T extends UpdateUserDto>(
        body: Record<string, unknown>,
        metatype: new () => T,
      ) =>
        pipe.transform(body, {
          type: 'body',
          metatype,
          data: '',
        }) as Promise<T>;
      const persistedUpdate = () =>
        findByIdAndUpdate.mock.calls[0][1] as Record<string, unknown>;

      it('updateProfile > given a body that sends only username > then the update names username alone', async () => {
        await service.updateProfile(
          id,
          await asDto({ username: 'alice' }, UpdateUserDto),
        );

        expect(Object.keys(persistedUpdate())).toEqual(['username']);
      });

      it('updateProfile > given a body that sends consent > then consent is saved with it', async () => {
        const consent = { marketing: true };

        await service.updateProfile(
          id,
          await asDto({ username: 'alice', consent }, UpdateUserDto),
        );

        expect(persistedUpdate()).toEqual({ username: 'alice', consent });
      });

      it.each([
        ['an empty string', ''],
        ['null', null],
      ])(
        'updateProfile > given legal_address sent as %s > then it is still saved, because that is how a member clears it',
        async (_label, cleared) => {
          await service.updateProfile(
            id,
            await asDto({ legal_address: cleared }, UpdateUserDto),
          );

          expect(persistedUpdate()).toEqual({ legal_address: cleared });
        },
      );

      // The trap the presence test sets: validateCanonicalSelfEditableFields
      // 400s a zip that is not a string. Declare zip in the DTO class body
      // instead of inheriting it, and every save that leaves zip out would
      // answer "zip must be a string".
      it('updateProfile > given a DTO that declares zip itself > when the body leaves zip out > then the save goes ahead', async () => {
        class UpdateUserWithOwnZipDto extends UpdateUserDto {
          @IsOptional()
          @IsString()
          zip?: string;
        }

        await service.updateProfile(
          id,
          await asDto({ username: 'alice' }, UpdateUserWithOwnZipDto),
        );

        expect(Object.keys(persistedUpdate())).toEqual(['username']);
      });
    });

    it.each([
      ['zip', '50-000'],
      ['birthdate', '02-05-1990'],
      ['birthdate', '1990-02-31'],
    ])(
      'updateProfile > given non-canonical %s > then it rejects before persistence',
      async (field, value) => {
        await expect(
          service.updateProfile(id, { [field]: value } as never),
        ).rejects.toMatchObject({ status: 400 });
        expect(findByIdAndUpdate).not.toHaveBeenCalled();
      },
    );

    /**
     * Server-side age floor.
     *
     * `birthdate` validation was format-only — a real calendar date, not in the
     * future. The Thai majority rule (>= 20, Civil and Commercial Code; Terms
     * §3.1 and the Privacy Notice both rely on it) lived ONLY in the client, in
     * `apps/app/src/account/ageVerification.ts` `isOver20`. So `PUT
     * /user/profile` accepted `2015-01-01` from any caller that skipped the
     * screen, and `docs/legal/thai-alignment/EPIC.md` locked the decision as
     * "reuse /age-verification + server checks" with only the client half built.
     *
     * A client-side age gate is not an age gate. This is the server half.
     *
     * Dates are computed relative to now rather than hardcoded, so the boundary
     * cases keep testing the boundary as time passes.
     */
    const isoYearsAgo = (years: number, dayOffset = 0): string => {
      const now = new Date();
      const d = new Date(
        Date.UTC(
          now.getUTCFullYear() - years,
          now.getUTCMonth(),
          now.getUTCDate() + dayOffset,
        ),
      );
      return d.toISOString().slice(0, 10);
    };

    it('updateProfile > given a birthdate under the Thai age of majority > then it rejects before persistence', async () => {
      await expect(
        service.updateProfile(id, { birthdate: isoYearsAgo(19) } as never),
      ).rejects.toMatchObject({ status: 400 });
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateProfile > given a birthdate one day short of the 20th birthday > then it still rejects', async () => {
      // +1 day means the 20th birthday has not arrived yet.
      await expect(
        service.updateProfile(id, { birthdate: isoYearsAgo(20, 1) } as never),
      ).rejects.toMatchObject({ status: 400 });
      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateProfile > given a 20th birthday exactly today > then it is accepted', async () => {
      // The floor is `>= 20`, so the birthday itself qualifies. Asserted so a
      // future refactor cannot quietly turn this into `> 20` and lock out
      // someone on the day they become eligible.
      await service.updateProfile(id, {
        birthdate: isoYearsAgo(20),
      } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ birthdate: isoYearsAgo(20) }),
        { returnDocument: 'after' },
      );
    });

    it('updateProfile > given an empty birthdate > then clearing the field is still allowed', async () => {
      // The age floor must not become a trap that prevents correcting a bad
      // value. An empty string clears the field and skips the age check, which
      // is the pre-existing behaviour for every canonical field.
      await service.updateProfile(id, { birthdate: '' } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ birthdate: '' }),
        { returnDocument: 'after' },
      );
    });

    it('updateProfile > given canonical profile formats > then it preserves them', async () => {
      await service.updateProfile(id, {
        birthdate: '1990-05-02',
        zip: '50000',
      } as never);

      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        expect.objectContaining({
          birthdate: '1990-05-02',
          zip: '50000',
        }),
        { returnDocument: 'after' },
      );
    });

    /**
     * Collection of `id_card` and `passport` was withdrawn — see the note in
     * `user.schema.ts`. They are gone from `SELF_EDITABLE_PROFILE_FIELDS`, so the
     * fail-closed allowlist drops them like any other unknown key.
     *
     * Dropped rather than rejected on purpose: an old app build still sending the
     * fields should keep working for everything else on the form, not 400 the
     * member's whole profile save. The values simply do not land.
     */
    it.each(['id_card', 'passport'])(
      'updateProfile > given a withdrawn identity field %s > then it never reaches the document',
      async (field) => {
        await service.updateProfile(id, {
          username: 'alice',
          [field]: '1234567890123',
        } as never);

        const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
          string,
          unknown
        >;
        expect(persisted).not.toHaveProperty(field);
        // The rest of the save still goes through.
        expect(persisted).toMatchObject({ username: 'alice' });
      },
    );

    it('updateProfile > given the legacy { data } envelope > then it is unwrapped and still allowlisted', async () => {
      await service.updateProfile(id, {
        data: { username: 'bob', privilege: 'premium' },
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({ username: 'bob' });
      expect(persisted).not.toHaveProperty('privilege');
    });

    it('updateProfile > given malformed KYC data in the legacy envelope > then it rejects before persistence', async () => {
      await expect(
        service.updateProfile(id, {
          data: { zip: '50-000' },
        } as never),
      ).rejects.toMatchObject({ status: 400 });

      expect(findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('updateProfile > given avatar_url in the body > then it is stripped (upload-only field)', async () => {
      await service.updateProfile(id, {
        username: 'alice',
        avatar_url: 'local-media:spoofed.jpg',
      } as never);

      const persisted = findByIdAndUpdate.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(persisted).toMatchObject({ username: 'alice' });
      expect(persisted).not.toHaveProperty('avatar_url');
    });
  });

  describe('uploadProfileAvatar', () => {
    it('uploadProfileAvatar > given a valid file > then replaces media and persists avatar_url', async () => {
      const id = new Types.ObjectId();
      const file = { mimetype: 'image/jpeg' } as Express.Multer.File;
      findById.mockResolvedValue({ avatar_url: 'local-media:old.jpg' });
      findByIdAndUpdate.mockResolvedValue({
        avatar_url: 'local-media:avatar.jpg',
      });

      await service.uploadProfileAvatar(id, file);

      expect(storedMediaService.isStoredInFolder).toHaveBeenCalledWith(
        'local-media:old.jpg',
        MEDIA_FOLDER.PROFILE_AVATARS,
      );
      expect(storedMediaService.replace).toHaveBeenCalledWith(
        file,
        MEDIA_FOLDER.PROFILE_AVATARS,
        'local-media:old.jpg',
      );
      expect(findByIdAndUpdate).toHaveBeenCalledWith(
        id,
        { avatar_url: 'local-media:avatar.jpg' },
        { returnDocument: 'after' },
      );
    });

    it('uploadProfileAvatar > given a stored avatar_url outside the avatar folder > then uploads without deleting that object', async () => {
      const id = new Types.ObjectId();
      const file = { mimetype: 'image/jpeg' } as Express.Multer.File;
      const foreign =
        'https://media.gogocash.co/withdraw-slips/1700000000000-slip.png';
      findById.mockResolvedValue({ avatar_url: foreign });
      storedMediaService.isStoredInFolder.mockReturnValue(false);
      findByIdAndUpdate.mockResolvedValue({
        avatar_url: 'local-media:avatar.jpg',
      });

      await service.uploadProfileAvatar(id, file);

      expect(storedMediaService.replace).toHaveBeenCalledWith(
        file,
        MEDIA_FOLDER.PROFILE_AVATARS,
        undefined,
      );
    });

    it('uploadProfileAvatar > given missing user > then throws UnauthorizedException', async () => {
      findById.mockResolvedValue(null);

      await expect(
        service.uploadProfileAvatar(
          new Types.ObjectId(),
          {} as Express.Multer.File,
        ),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('streamProfileAvatar', () => {
    it('streamProfileAvatar > given matching ref > then returns the readable stream', async () => {
      const id = new Types.ObjectId();
      const ref = 'local-media:profile-avatars/1700000000000-me.jpg';
      findById.mockResolvedValue({ avatar_url: ref });

      const result = await service.streamProfileAvatar(id, ref);

      expect(storedMediaService.getReadableStream).toHaveBeenCalledWith(ref, {
        folders: [MEDIA_FOLDER.PROFILE_AVATARS],
        legacyDriveIds: false,
      });
      expect(result.contentType).toBe('image/jpeg');
    });

    it('streamProfileAvatar > given mismatched ref > then throws UnauthorizedException', async () => {
      const id = new Types.ObjectId();
      findById.mockResolvedValue({ avatar_url: 'local-media:other.jpg' });

      await expect(
        service.streamProfileAvatar(id, 'local-media:avatar.jpg'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('findAll', () => {
    // #2221 — the list used to return unprojected User documents (birthdate,
    // legal_address, mobile, verified_phone_e164, provider ids, credit fields)
    // to the lowest admin tier. The projection is the fix; these specs are the
    // lock. The allowlist is exactly what the admin surfaces render: the web
    // users table reads _id/username/email/address/market, global search reads
    // _id/username/email, and the PDPA read-audit needs _id.
    it('findAll > projects the list to the admin-rendered allowlist, nothing more', async () => {
      await service.findAll(1, 10, '');

      const chain = find.mock.results[0].value as {
        select: jest.Mock;
      };
      expect(chain.select).toHaveBeenCalledWith(USER_LIST_PROJECTION);
      // Inclusion-style, so a new sensitive field added to the schema stays
      // off this wire by default instead of leaking until someone notices.
      expect(USER_LIST_PROJECTION).toEqual({
        _id: 1,
        username: 1,
        email: 1,
        address: 1,
        market: 1,
      });
    });

    it('findAll > the allowlist carries no identity, contact or credit field', () => {
      for (const field of [
        'id_card',
        'passport',
        'birthdate',
        'legal_address',
        'mobile',
        'verified_phone_e164',
        'id_password',
        'id_google',
        'id_facebook',
        'id_firebase',
        'credit_score',
        'credit_tier',
      ]) {
        expect(USER_LIST_PROJECTION).not.toHaveProperty(field);
      }
    });

    it('findAll > given regex metacharacters > then search input is escaped literally', async () => {
      await service.findAll(1, 10, '  a.*  ');

      expect(find).toHaveBeenCalledWith({
        $or: [
          { username: { $regex: 'a\\.\\*', $options: 'i' } },
          { email: { $regex: 'a\\.\\*', $options: 'i' } },
          { address: { $regex: 'a\\.\\*', $options: 'i' } },
          { mobile: { $regex: 'a\\.\\*', $options: 'i' } },
        ],
      });
      expect(countDocuments).toHaveBeenCalledWith(find.mock.calls[0][0]);
    });

    it('findAll > given an exact 24-hex user ID > then adds an exact ObjectId predicate alongside the escaped text fields', async () => {
      const id = '507f1f77bcf86cd799439011';

      await service.findAll(1, 10, `  ${id}  `);

      expect(find).toHaveBeenCalledWith({
        $or: [
          { username: { $regex: id, $options: 'i' } },
          { email: { $regex: id, $options: 'i' } },
          { address: { $regex: id, $options: 'i' } },
          { mobile: { $regex: id, $options: 'i' } },
          { _id: new Types.ObjectId(id) },
        ],
      });
    });

    it.each([
      '507f1f77bcf86cd79943901z',
      '507f1f77bcf86cd79943901',
      'not-a-user-id',
    ])(
      'findAll > given non-ID search %p > then never adds an _id predicate',
      async (search) => {
        await service.findAll(1, 10, search);

        const query = find.mock.calls[0][0] as {
          $or: Record<string, unknown>[];
        };
        expect(query.$or).toHaveLength(4);
        expect(query.$or.every((predicate) => !('_id' in predicate))).toBe(
          true,
        );
      },
    );

    it.each([undefined, '', '   '])(
      'findAll > given empty search %p > then preserves the unfiltered query',
      async (search) => {
        await service.findAll(1, 10, search);

        expect(find).toHaveBeenCalledWith({});
        expect(countDocuments).toHaveBeenCalledWith({});
      },
    );

    it('findAll > trims search before matching every existing text field', async () => {
      await service.findAll(1, 10, '  alice@example.com  ');

      expect(find).toHaveBeenCalledWith({
        $or: [
          {
            username: { $regex: 'alice@example\\.com', $options: 'i' },
          },
          { email: { $regex: 'alice@example\\.com', $options: 'i' } },
          { address: { $regex: 'alice@example\\.com', $options: 'i' } },
          { mobile: { $regex: 'alice@example\\.com', $options: 'i' } },
        ],
      });
    });

    // #1890 — an operator scoping the console to one launch market.
    describe('market filter', () => {
      it('findAll > given a non-default market > then it filters on exactly that market', async () => {
        await service.findAll(1, 10, undefined, 'VN');

        expect(find).toHaveBeenCalledWith({ market: 'VN' });
        expect(countDocuments).toHaveBeenCalledWith({ market: 'VN' });
      });

      it('findAll > given a lowercase market > then it canonicalises before matching', async () => {
        await service.findAll(1, 10, undefined, '  ph  ');

        expect(find).toHaveBeenCalledWith({ market: 'PH' });
      });

      // Users registered before the `market` prop existed carry no field at
      // all. They are TH by the storage contract, so the home-market view must
      // keep showing them.
      it('findAll > given the default market > then rows with no market still match', async () => {
        await service.findAll(1, 10, undefined, 'TH');

        expect(find).toHaveBeenCalledWith({
          market: { $in: ['TH', null] },
        });
      });

      it('findAll > given a market plus a search term > then both narrow the query', async () => {
        await service.findAll(1, 10, 'alice', 'VN');

        expect(find).toHaveBeenCalledWith({
          market: 'VN',
          $or: [
            { username: { $regex: 'alice', $options: 'i' } },
            { email: { $regex: 'alice', $options: 'i' } },
            { address: { $regex: 'alice', $options: 'i' } },
            { mobile: { $regex: 'alice', $options: 'i' } },
          ],
        });
      });

      // The regression that matters most: adding the parameter must not change
      // a single unfiltered call.
      it.each([undefined, '', '   '])(
        'findAll > given no market %p > then the query is byte-identical to the legacy unfiltered query',
        async (market) => {
          await service.findAll(1, 10, undefined, market);

          expect(find).toHaveBeenCalledWith({});
          expect(countDocuments).toHaveBeenCalledWith({});
        },
      );

      it.each(['SG', 'MY'])(
        'findAll > given ISO-2 %p > then it filters that market, not TH',
        async (market) => {
          await service.findAll(1, 10, undefined, market);

          expect(find).toHaveBeenCalledWith({ market });
        },
      );

      it.each(['SEA', 'not-a-place'])(
        'findAll > given non-ISO-2 %p > then the filter is ignored, not folded to TH',
        async (market) => {
          await service.findAll(1, 10, undefined, market);

          expect(find).toHaveBeenCalledWith({});
        },
      );
    });

    // #4703: GET /user sends each member's email to the viewer tier. The
    // global ValidationPipe hands the service `+value` (`limit=abc` is NaN,
    // `limit=` is 0) and MongoDB reads a limit of 0 as no limit, so the page
    // is held to 1-100 rows inside the service, where every caller passes.
    describe('row cap (#4703)', () => {
      const chainOf = () =>
        find.mock.results[0].value as { skip: jest.Mock; limit: jest.Mock };

      beforeEach(() => {
        countDocuments.mockReturnValue({
          exec: jest.fn().mockResolvedValue(250),
        });
      });

      it.each([
        ['limit=0', 1, 0, { page: 1, limit: 10, skip: 0, totalPages: 25 }],
        [
          'limit=1000000',
          1,
          1_000_000,
          { page: 1, limit: 100, skip: 0, totalPages: 3 },
        ],
        [
          'limit=abc (NaN after the pipe)',
          1,
          Number.NaN,
          { page: 1, limit: 10, skip: 0, totalPages: 25 },
        ],
        ['limit=-5', 1, -5, { page: 1, limit: 1, skip: 0, totalPages: 250 }],
        [
          'limit=Infinity',
          1,
          Number.POSITIVE_INFINITY,
          { page: 1, limit: 100, skip: 0, totalPages: 3 },
        ],
        [
          'limit=12.9',
          1,
          12.9,
          { page: 1, limit: 12, skip: 0, totalPages: 21 },
        ],
        [
          'limit="12" (a string, if the pipe ever stops converting)',
          1,
          '12' as unknown as number,
          { page: 1, limit: 12, skip: 0, totalPages: 21 },
        ],
        ['page=0', 0, 10, { page: 1, limit: 10, skip: 0, totalPages: 25 }],
        ['page=-1', -1, 10, { page: 1, limit: 10, skip: 0, totalPages: 25 }],
        [
          'page=abc (NaN after the pipe)',
          Number.NaN,
          10,
          { page: 1, limit: 10, skip: 0, totalPages: 25 },
        ],
        [
          'page=Infinity',
          Number.POSITIVE_INFINITY,
          10,
          { page: 1, limit: 10, skip: 0, totalPages: 25 },
        ],
        ['page=2.5', 2.5, 10, { page: 2, limit: 10, skip: 10, totalPages: 25 }],
      ])(
        'findAll > given %s > then it reads at most 100 rows from a real page',
        async (_label, page, limit, expected) => {
          const result = await service.findAll(page, limit);

          expect(chainOf().limit).toHaveBeenCalledWith(expected.limit);
          expect(chainOf().skip).toHaveBeenCalledWith(expected.skip);
          expect(result.pagination).toEqual({
            page: expected.page,
            limit: expected.limit,
            total: 250,
            totalPages: expected.totalPages,
          });
          expect(Number.isFinite(result.pagination.totalPages)).toBe(true);
        },
      );

      // PIN: today's screens ask for 12, 10 or 5 rows; the admin MCP sends a
      // page only. Each must still read exactly its rows.
      it.each([
        ['the members table (page 2 of 12 rows)', 2, 12, 12, 12],
        ['the product-access picker (10 rows)', 1, 10, 0, 10],
        ['the dashboard search (5 rows)', 1, 5, 0, 5],
        ['the largest page (100 rows)', 1, 100, 0, 100],
        ['the admin MCP search_users (page only)', 3, undefined, 20, 10],
      ])(
        'findAll > %s > then it reads exactly the rows asked for',
        async (_label, page, limit, skip, rows) => {
          const docs = Array.from({ length: rows }, (_, i) => ({
            _id: `row-${i}`,
          }));
          find.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            skip: jest.fn().mockReturnThis(),
            limit: jest.fn().mockReturnThis(),
            exec: jest.fn().mockResolvedValue(docs),
          });

          const result = await service.findAll(page, limit, 'ann');

          expect(chainOf().limit).toHaveBeenCalledWith(rows);
          expect(chainOf().skip).toHaveBeenCalledWith(skip);
          expect(result.data).toHaveLength(rows);
          expect(result.pagination).toEqual({
            page,
            limit: rows,
            total: 250,
            totalPages: Math.ceil(250 / rows),
          });
        },
      );

      it('findAll > given an empty country assignment and bad paging > then the empty page echoes the paging it would have served', async () => {
        const result = await service.findAll(0, 0, undefined, undefined, {
          scope: { kind: 'region' as const, regionIds: ['missing-region'] },
          countrySet: [] as const,
        });

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(find).not.toHaveBeenCalled();
      });

      // #4703 review 3: an absurd page must not turn into an absurd skip.
      it('findAll > given page=1e300 > then it serves page 1,000,000 and never skips more than 99,999,900 rows', async () => {
        const result = await service.findAll(1e300, 100);

        expect(chainOf().skip).toHaveBeenCalledWith(99_999_900);
        expect(chainOf().limit).toHaveBeenCalledWith(100);
        expect(result.pagination).toEqual({
          page: 1_000_000,
          limit: 100,
          total: 250,
          totalPages: 3,
        });
      });
    });

    describe('geo scope', () => {
      const TH_ACCESS = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'] as const,
      };

      it('findAll > given a TH token and market=VN > then it returns an empty page', async () => {
        const result = await service.findAll(1, 10, undefined, 'VN', TH_ACCESS);

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(find).not.toHaveBeenCalled();
      });

      /**
       * A member with no market is not Thailand. The member hub refuses that
       * row (`marketCodesOf` is empty). The users list uses the same rule, so
       * a TH country admin does not receive a row the hub answers 403.
       * `marketScopeFilter` still folds null for conversions and withdrawals.
       */
      it('findAll > given a TH token and no market param > then a member with no market is excluded', async () => {
        await service.findAll(1, 10, undefined, undefined, TH_ACCESS);

        expect(find).toHaveBeenCalledWith({ market: { $in: ['TH'] } });
      });

      it('findAll > given a TH token and a search > then the market clause does not include null', async () => {
        await service.findAll(1, 10, 'prajuab', undefined, TH_ACCESS);

        const calls = find.mock.calls;
        const [filter] = calls[calls.length - 1] as [Record<string, unknown>];
        expect(filter.market).toEqual({ $in: ['TH'] });
      });

      it('findAll > given a TH token and market=TH > then the dropdown null fold is narrowed away', async () => {
        await service.findAll(1, 10, undefined, 'TH', TH_ACCESS);

        expect(find).toHaveBeenCalledWith({
          $and: [
            { market: { $in: ['TH', null] } },
            { market: { $in: ['TH'] } },
          ],
        });
      });

      // An assignment that resolved to no countries (for example a region
      // scope whose region record is missing) used to read every market here.
      it('findAll > given an empty country assignment > then it returns an empty page', async () => {
        const EMPTY_ACCESS = {
          scope: { kind: 'region' as const, regionIds: ['missing-region'] },
          countrySet: [] as const,
        };

        const result = await service.findAll(
          1,
          10,
          undefined,
          undefined,
          EMPTY_ACCESS,
        );

        expect(result).toEqual({
          data: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        });
        expect(find).not.toHaveBeenCalled();
      });

      it('findAll > given HQ and market=VN > then the HQ filter is unchanged', async () => {
        await service.findAll(1, 10, undefined, 'VN');

        expect(find).toHaveBeenCalledWith({ market: 'VN' });
      });
    });
  });

  // Founder, 10 Dec 2026: one admin list of the members who asked to delete
  // their account, to open and review. "Pending" is the nightly purge's own
  // test without its due date, so a request the purge has not reached yet
  // still shows.
  describe('findPendingDeletions', () => {
    const PENDING = {
      deletion_scheduled_for: { $ne: null },
      anonymized_at: null,
      deletion_follows_user_id: null,
    };
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };
    const EMPTY_PAGE = {
      data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
      truncated: false,
    };
    const chainOf = () =>
      find.mock.results[0].value as {
        select: jest.Mock;
        skip: jest.Mock;
        limit: jest.Mock;
      };
    const answerRows = (rows: Record<string, unknown>[]) =>
      find.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(rows),
      });

    it('findPendingDeletions > given head office > then it reads only scheduled deletions that are not done, capped one past the limit', async () => {
      await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(find).toHaveBeenCalledWith(PENDING);
      expect(chainOf().select).toHaveBeenCalledWith(
        PENDING_DELETION_PROJECTION,
      );
      expect(chainOf().skip).toHaveBeenCalledWith(0);
      expect(chainOf().limit).toHaveBeenCalledWith(
        PENDING_DELETION_READ_CAP + 1,
      );
    });

    it("findPendingDeletions > given a merged account that follows a member's deletion > then it is left out, so a member's cancel never leaves it on the list", async () => {
      await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(find.mock.calls[0][0]).toMatchObject({
        deletion_follows_user_id: null,
      });
    });

    it('findPendingDeletions > given a scope whose halves disagree > then it refuses with the out-of-scope 403 and reads nothing', async () => {
      await expect(
        service.findPendingDeletions(1, 10, undefined, undefined, {
          scope: { kind: 'country' as const, countryCodes: ['TH'] },
          countrySet: 'all',
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(find).not.toHaveBeenCalled();
    });

    it('findPendingDeletions > the projection carries who, where and when, nothing more', () => {
      expect(PENDING_DELETION_PROJECTION).toEqual({
        _id: 1,
        username: 1,
        email: 1,
        market: 1,
        deletion_requested_at: 1,
        deletion_scheduled_for: 1,
      });
      for (const field of [
        'address',
        'mobile',
        'verified_phone_e164',
        'birthdate',
        'legal_address',
        'id_firebase',
        'credit_score',
      ]) {
        expect(PENDING_DELETION_PROJECTION).not.toHaveProperty(field);
      }
    });

    it('findPendingDeletions > given rows in store order > then the soonest deletion comes first and a row with no date comes last', async () => {
      answerRows([
        { _id: 'b', deletion_scheduled_for: new Date('2026-12-20T05:00:00Z') },
        { _id: 'z', deletion_scheduled_for: null },
        { _id: 'c', deletion_scheduled_for: '2026-12-11T05:00:00.000Z' },
        { _id: 'a', deletion_scheduled_for: new Date('2026-12-20T05:00:00Z') },
      ]);

      const result = await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data.map((row) => row._id)).toEqual(['c', 'a', 'b', 'z']);
      expect(result.pagination).toEqual({
        page: 1,
        limit: 10,
        total: 4,
        totalPages: 1,
      });
      expect(result.truncated).toBe(false);
    });

    it('findPendingDeletions > given page 2 of 5 rows > then it serves rows six to ten of the sorted list', async () => {
      answerRows(
        Array.from({ length: 12 }, (_, i) => ({
          _id: `row-${String(i).padStart(2, '0')}`,
          // Store order runs latest first, so a page cut before the sort fails.
          deletion_scheduled_for: new Date(Date.UTC(2026, 11, 30 - i, 5)),
        })),
      );

      const result = await service.findPendingDeletions(
        2,
        5,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.data.map((row) => row._id)).toEqual([
        'row-06',
        'row-05',
        'row-04',
        'row-03',
        'row-02',
      ]);
      expect(result.pagination).toEqual({
        page: 2,
        limit: 5,
        total: 12,
        totalPages: 3,
      });
    });

    it('findPendingDeletions > given more rows than the cap > then it says the list was cut', async () => {
      answerRows(
        Array.from({ length: PENDING_DELETION_READ_CAP + 1 }, (_, i) => ({
          _id: `row-${i}`,
          deletion_scheduled_for: new Date(Date.UTC(2026, 11, 11, 0, i)),
        })),
      );

      const result = await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        HQ_ACCESS,
      );

      expect(result.truncated).toBe(true);
      expect(result.pagination.total).toBe(PENDING_DELETION_READ_CAP);
      expect(result.data).toHaveLength(10);
    });

    it('findPendingDeletions > given a TH country admin > then a member outside Thailand is never read', async () => {
      await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        TH_ACCESS,
      );

      expect(find).toHaveBeenCalledWith({
        market: { $in: ['TH'] },
        ...PENDING,
      });
    });

    it('findPendingDeletions > given a search > then it narrows the pending list, never widens it', async () => {
      await service.findPendingDeletions(1, 10, ' ann ', undefined, HQ_ACCESS);

      expect(find).toHaveBeenCalledWith({
        $or: [
          { username: { $regex: 'ann', $options: 'i' } },
          { email: { $regex: 'ann', $options: 'i' } },
          { address: { $regex: 'ann', $options: 'i' } },
          { mobile: { $regex: 'ann', $options: 'i' } },
        ],
        ...PENDING,
      });
    });

    it('findPendingDeletions > given a TH country admin who asks for VN > then it answers an empty page and reads nothing', async () => {
      const result = await service.findPendingDeletions(
        1,
        10,
        undefined,
        'VN',
        TH_ACCESS,
      );

      expect(result).toEqual(EMPTY_PAGE);
      expect(find).not.toHaveBeenCalled();
    });

    it('findPendingDeletions > given an assignment with no country > then it answers an empty page and reads nothing', async () => {
      const result = await service.findPendingDeletions(
        1,
        10,
        undefined,
        undefined,
        {
          scope: { kind: 'region' as const, regionIds: ['missing-region'] },
          countrySet: [] as const,
        },
      );

      expect(result).toEqual(EMPTY_PAGE);
      expect(find).not.toHaveBeenCalled();
    });
  });

  describe('updateLocale', () => {
    const userId = new Types.ObjectId().toString();

    async function buildLocaleService(
      updated: Record<string, unknown> | null,
    ): Promise<{ service: UserService; findOneAndUpdate: jest.Mock }> {
      const findOneAndUpdate = jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(updated),
        }),
      });
      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          USER_ACCOUNT_PORT_PROVIDER,
          { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
          USER_SERVICE_AUX_PORT_PROVIDER,
          {
            provide: getModelToken(User.name),
            useValue: { findOneAndUpdate, findById, findByIdAndUpdate },
          },
          { provide: getModelToken(UserMyCashback.name), useValue: {} },
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: { deleteMany: jest.fn() },
          },
          {
            provide: getModelToken(WithdrawMethod.name),
            useValue: { deleteMany: jest.fn() },
          },
          { provide: StoredMediaService, useValue: storedMediaService },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
        ],
      }).compile();
      return {
        service: moduleRef.get<UserService>(UserService),
        findOneAndUpdate,
      };
    }

    it('given a supported locale > then it sets ONLY the locale field', async () => {
      const h = await buildLocaleService({ _id: userId, locale: 'th' });

      await expect(h.service.updateLocale(userId, 'th')).resolves.toEqual({
        locale: 'th',
      });

      // A single-field $set: this endpoint must never become a profile write.
      expect(h.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(userId) },
        { $set: { locale: 'th' } },
        { returnDocument: 'after' },
      );
    });

    it('given a region-tagged tag > then it stores the primary subtag', async () => {
      const h = await buildLocaleService({ _id: userId, locale: 'vi' });

      await expect(h.service.updateLocale(userId, 'vi-VN')).resolves.toEqual({
        locale: 'vi',
      });
      expect(h.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(userId) },
        { $set: { locale: 'vi' } },
        { returnDocument: 'after' },
      );
    });

    it('given an unshipped locale > then it degrades to en rather than storing it', async () => {
      // `fil`/`lo`/`id`/`ms` are identity-only packs in the country registry with
      // no translation catalog, so storing one would render a language nothing
      // can display.
      const h = await buildLocaleService({ _id: userId, locale: 'en' });

      await expect(h.service.updateLocale(userId, 'fil')).resolves.toEqual({
        locale: 'en',
      });
      expect(h.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(userId) },
        { $set: { locale: 'en' } },
        { returnDocument: 'after' },
      );
    });

    it('given a document written before User.locale existed > then it reads back as en', async () => {
      // The backward-compatibility guarantee: no backfill is required, because a
      // missing field normalizes to the default rather than throwing.
      const h = await buildLocaleService({ _id: userId });

      await expect(h.service.updateLocale(userId, 'en')).resolves.toEqual({
        locale: 'en',
      });
    });

    it('given a malformed id > then it rejects without touching Mongo', async () => {
      const h = await buildLocaleService({ _id: userId, locale: 'en' });

      await expect(h.service.updateLocale('nope', 'th')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(h.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given an unknown user > then it rejects instead of reporting a write', async () => {
      const h = await buildLocaleService(null);

      await expect(h.service.updateLocale(userId, 'th')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  describe('getBalanceMyCashback', () => {
    const userId = new Types.ObjectId().toString();

    function buildService({
      user,
      myCashbackFind,
    }: {
      user: Record<string, unknown>;
      myCashbackFind: jest.Mock;
    }) {
      const userModel = {
        findOne: jest.fn().mockResolvedValue(user),
        findById,
        findByIdAndUpdate,
      };
      const myCashbackModel = {
        find: myCashbackFind,
      };
      return Test.createTestingModule({
        providers: [
          UserService,
          USER_ACCOUNT_PORT_PROVIDER,
          { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
          USER_SERVICE_AUX_PORT_PROVIDER,
          { provide: getModelToken(User.name), useValue: userModel },
          {
            provide: getModelToken(UserMyCashback.name),
            useValue: myCashbackModel,
          },
          {
            provide: getModelToken(QuestTaskActivity.name),
            useValue: {
              deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
            },
          },
          {
            provide: getModelToken(WithdrawMethod.name),
            useValue: {
              deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
            },
          },
          { provide: StoredMediaService, useValue: storedMediaService },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
        ],
      }).compile();
    }

    // #810 — this surface reads ONLY explicitly linked MyCashback accounts.
    // It used to match `usermycashbacks` by `phoneNumber` (both Thai formats)
    // with a case-insensitive `email` fallback. Thai mobiles are recycled and
    // `UserMyCashback.buyerId` is unique per account, so that heuristic let a
    // customer inherit whichever balance the previous holder of their number
    // left behind — and the withdraw path settled money against the same
    // matching. Every test below therefore asserts the link, never a contact
    // detail: the balance shown here has to be the balance the money path will
    // honour. The `lean()` seam is primed with rows on purpose in the
    // fail-closed cases, so a returning-to-matching regression cannot pass by
    // merely finding nothing.
    it('getBalanceMyCashback > given a linked user > then it reads only the linked ids and sums their balances', async () => {
      const linkedIds = [new Types.ObjectId(), new Types.ObjectId()];
      const myCashbackFind = jest.fn().mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          {
            _id: linkedIds[0],
            balance: [
              { currency: 'THB', amount: 10 },
              { currency: 'USD', amount: 4 },
            ],
          },
          { _id: linkedIds[1], balance: [{ currency: 'THB', amount: 15 }] },
        ]),
      });
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          // The legacy `!email && !mobile` early return still runs first, so a
          // linked fixture keeps one contact detail to reach the link read.
          mobile: '+66812345678',
          mycashback_linked_ids: linkedIds,
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(myCashbackFind).toHaveBeenCalledTimes(1);
      expect(myCashbackFind).toHaveBeenCalledWith({
        _id: { $in: linkedIds },
      });
      expect(result.userMyCashback).toHaveLength(2);
      expect(result.sumBalance).toEqual({
        THB: { currency: 'THB', amount: 25 },
        USD: { currency: 'USD', amount: 4 },
      });
    });

    it('getBalanceMyCashback > given linked rows with a buyer token and withdrawal password > then neither is returned', async () => {
      const linkedId = new Types.ObjectId();
      const myCashbackFind = jest.fn().mockReturnValueOnce({
        lean: jest.fn().mockResolvedValue([
          {
            _id: linkedId,
            phoneNumber: '0812345678',
            buyerToken: 'bt_partner_credential_9876',
            withdrawalPassword: '$2b$10$hash',
            balance: [{ currency: 'THB', amount: 10 }],
          },
        ]),
      });
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mobile: '+66812345678',
          mycashback_linked_ids: [linkedId],
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      const [row] = result.userMyCashback as Record<string, unknown>[];
      expect(row._id).toBe(linkedId);
      expect(row.phoneNumber).toBe('0812345678');
      expect(row).not.toHaveProperty('buyerToken');
      expect(row).not.toHaveProperty('withdrawalPassword');
      expect(row.buyerTokenPreview).toBe('…9876');
    });

    // Successor to the old "anchored escaped email regex" test: the query shape
    // is still what matters, but the only safe shape now is id-only. A linked
    // user still has a `mobile` and an `email` on the document, and neither may
    // leak back into the predicate as a widening `$or`.
    it('getBalanceMyCashback > given a linked user who also carries a mobile and email > then the query stays id-only', async () => {
      const linkedId = new Types.ObjectId();
      const myCashbackFind = jest.fn().mockReturnValueOnce({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: linkedId, balance: [{ currency: 'THB', amount: 50 }] },
          ]),
      });
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          email: 'a+b@x.com',
          mobile: '+66812345678',
          mycashback_linked_ids: [linkedId],
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      await scoped.getBalanceMyCashback(userId);

      const [[query]] = myCashbackFind.mock.calls as unknown as [
        [Record<string, unknown>],
      ];
      expect(query).toEqual({ _id: { $in: [linkedId] } });
      expect(JSON.stringify(query)).not.toContain('phoneNumber');
      expect(JSON.stringify(query)).not.toContain('email');
    });

    // Fails CLOSED. Contact details are not evidence of account ownership, so a
    // user with every contact detail and no link has no balance here. Verifying
    // the phone would not change this: `claimVerifiedPhone` writes `mobile` and
    // `verified_phone_e164` to the same recycled value.
    it('getBalanceMyCashback > given an unlinked user with both mobile and email > then it resolves to null without any lookup', async () => {
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([]),
      }));
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          email: 'user@example.com',
          mobile: '+66812345678',
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(result.userMyCashback).toBeNull();
      // Not "matched nothing" — never asked. No query means no inheritance.
      expect(myCashbackFind).not.toHaveBeenCalled();
    });

    // A phone-OTP customer legitimately has no email. Their unlinked balance is
    // null, but the request must not throw: the both-required guard used to
    // raise a bare Error (=> 500 on GET /user/balance/me/mycashback and on the
    // admin "View info" lookup, which only catches UnauthorizedException).
    it('getBalanceMyCashback > given a phone-only unlinked user > then it resolves to null instead of matching by phone', async () => {
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([
          {
            phoneNumber: '0812345678',
            balance: [{ currency: 'THB', amount: 25 }],
          },
        ]),
      }));
      const moduleRef = await buildService({
        user: { _id: new Types.ObjectId(userId), mobile: '+66812345678' },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(result.userMyCashback).toBeNull();
      expect(result.sumBalance).toBeUndefined();
      // The primed row is the recycled-number case: it would have matched the
      // old `phoneNumber` heuristic in both Thai formats.
      expect(myCashbackFind).not.toHaveBeenCalled();
    });

    it('getBalanceMyCashback > given an email-only unlinked user > then it resolves to null instead of matching by email', async () => {
      const myCashbackFind = jest.fn(() => ({
        lean: jest
          .fn()
          .mockResolvedValue([
            { email: 'ada@x.com', balance: [{ currency: 'THB', amount: 10 }] },
          ]),
      }));
      const moduleRef = await buildService({
        user: { _id: new Types.ObjectId(userId), email: 'ada@x.com' },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(result.userMyCashback).toBeNull();
      expect(result.sumBalance).toBeUndefined();
      expect(myCashbackFind).not.toHaveBeenCalled();
    });

    // Was "excludes an unrelated row from sumBalance", which the deleted
    // `isOwnedMyCashbackRecord` post-filter used to do. Post-filtering is now
    // structurally unnecessary — only linked ids are ever fetched — so the same
    // rows prove the stronger property: an unlinked user cannot see them at
    // all, not even the one whose email happens to be theirs.
    it('getBalanceMyCashback > given an unlinked user whose stored rows would still match > then those rows are never fetched', async () => {
      const myCashbackFind = jest.fn(() => ({
        lean: jest.fn().mockResolvedValue([
          { email: 'xa@b.com', balance: [{ amount: 999, currency: 'THB' }] },
          { email: 'a@b.com', balance: [{ amount: 100, currency: 'THB' }] },
        ]),
      }));
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          email: 'a@b.com',
          mobile: '+66812345678',
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(myCashbackFind).not.toHaveBeenCalled();
      expect(result.userMyCashback).toBeNull();
      expect(result.sumBalance).toBeUndefined();
    });

    it('getBalanceMyCashback > given a linked user whose linked accounts are gone > then it returns the no-match shape', async () => {
      const myCashbackFind = jest
        .fn()
        .mockReturnValueOnce({ lean: jest.fn().mockResolvedValue([]) });
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mobile: '0899999999',
          mycashback_linked_ids: [new Types.ObjectId()],
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      // A dangling link degrades to "no balance", never to a phone/email retry.
      expect(result.userMyCashback).toBeNull();
      expect(result.sumBalance).toBeUndefined();
      expect(myCashbackFind).toHaveBeenCalledTimes(1);
    });

    it('getBalanceMyCashback > given a user with neither email nor mobile > then it returns no match without querying', async () => {
      const myCashbackFind = jest.fn();
      const moduleRef = await buildService({
        user: { _id: new Types.ObjectId(userId) },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      expect(result.userMyCashback).toBeNull();
      expect(myCashbackFind).not.toHaveBeenCalled();
    });

    // One malformed legacy value must not 500 a balance check, and a value
    // repeated as both ObjectId and string must not double-count the same
    // account into `sumBalance`.
    it('getBalanceMyCashback > given duplicated and malformed link ids > then only the valid distinct ids are queried', async () => {
      const linkedId = new Types.ObjectId();
      const myCashbackFind = jest.fn().mockReturnValueOnce({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: linkedId, balance: [{ currency: 'THB', amount: 7 }] },
          ]),
      });
      const moduleRef = await buildService({
        user: {
          _id: new Types.ObjectId(userId),
          mobile: '+66812345678',
          mycashback_linked_ids: [
            linkedId,
            linkedId.toString(),
            'not-an-object-id',
            null,
          ],
        },
        myCashbackFind,
      });
      const scoped = moduleRef.get<UserService>(UserService);

      const result = await scoped.getBalanceMyCashback(userId);

      const [[query]] = myCashbackFind.mock.calls as unknown as [
        [{ _id: { $in: Types.ObjectId[] } }],
      ];
      expect(query._id.$in.map(String)).toEqual([linkedId.toString()]);
      expect(result.sumBalance).toEqual({
        THB: { currency: 'THB', amount: 7 },
      });
    });

    it('getBalanceMyCashback > given a hydrated member with no stored market (defaulted TH) > then a Thai admin is refused 403 while HQ and the member succeed (#6962)', async () => {
      const linkedId = new Types.ObjectId();
      const UserDocumentModel = createConnection().model(User.name, UserSchema);
      const noStoredMarketDoc = UserDocumentModel.hydrate({
        _id: new Types.ObjectId(userId),
        mycashback_linked_ids: [linkedId],
      });
      expect(noStoredMarketDoc.market).toBe('TH');

      const mockFindOneWithLean = (leanRow: Record<string, unknown> | null) =>
        jest.fn().mockImplementation(() => {
          const result = Promise.resolve(noStoredMarketDoc);
          (result as unknown as { select: jest.Mock }).select = jest
            .fn()
            .mockReturnValue({
              lean: jest.fn().mockReturnValue({
                exec: jest.fn().mockResolvedValue(leanRow),
              }),
            });
          return result;
        });

      const myCashbackFind = jest.fn().mockReturnValue({
        lean: jest
          .fn()
          .mockResolvedValue([
            { _id: linkedId, balance: [{ currency: 'THB', amount: 7 }] },
          ]),
      });
      const moduleRef = await buildService({
        user: noStoredMarketDoc as unknown as Record<string, unknown>,
        myCashbackFind,
      });
      const userModel = moduleRef.get(getModelToken(User.name));
      userModel.findOne = mockFindOneWithLean({
        _id: new Types.ObjectId(userId),
      });
      const scoped = moduleRef.get<UserService>(UserService);

      await expect(
        scoped.getBalanceMyCashback(userId, {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(myCashbackFind).not.toHaveBeenCalled();

      await expect(scoped.getBalanceMyCashback(userId)).resolves.toMatchObject({
        sumBalance: { THB: { currency: 'THB', amount: 7 } },
      });

      userModel.findOne = mockFindOneWithLean({
        _id: new Types.ObjectId(userId),
        market: 'TH',
      });
      await expect(
        scoped.getBalanceMyCashback(userId, {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        }),
      ).resolves.toMatchObject({
        sumBalance: { THB: { currency: 'THB', amount: 7 } },
      });
    });
  });
});
