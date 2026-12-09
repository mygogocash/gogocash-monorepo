jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { UserService } from './user.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { UserController } from './user.controller';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { User } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { ReferralCodeEntry } from './schemas/referral-code-entry.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { UserModule } from './user.module';

/**
 * #3101 — the invite-code answer ("{name} will get a bonus when you shop.").
 *
 * Whether the member's purchases pay their inviter is decided by the stamp
 * saved on the member's own account at sign-up (`referral_bonus_eligible`),
 * not by the live admin switch, and is held while `referral_bonus_paused` is
 * on. The named answer of `POST /user/referral-inviter` now carries that, so
 * the app stops promising from the live switch:
 *
 *  - `bonus_eligible: true` only for a stamp of exactly `true` while payouts
 *    are not on hold;
 *  - `false` for a `false` stamp, a missing stamp, a hold, and any failed read;
 *  - read from the caller's own record only, the one the bearer names;
 *  - refusals keep the reply they had, with no field and no extra read.
 *
 * The real service runs behind the controller, so the reply is the one the
 * app receives. Payouts are not touched here.
 */
describe('POST /user/referral-inviter > the member own bonus eligibility', () => {
  const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801222');
  const FRIEND_HEX = FRIEND.toHexString();
  const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801115');
  const INVITER_CODE = 'ABC234';
  const req = { user: { sub: FRIEND_HEX } } as unknown as Request;

  let controller: UserController;
  /** What the friend's own row holds; the key is left out for "missing". */
  let friendRow: Record<string, unknown>;
  /** The programme singleton, or null when none was ever saved. */
  let programmeRow: Record<string, unknown> | null;
  let programmeError: Error | null;
  let stampReadError: Error | null;
  let userModel: {
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let programmeModel: { findOne: jest.Mock };
  /** Each `findById` call on the user model, with the fields it selected. */
  let reads: { id: string; fields: unknown }[];

  function chain(result: () => unknown, onSelect?: (fields: unknown) => void) {
    const query = {
      exec: jest.fn(() => {
        try {
          return Promise.resolve(result());
        } catch (error) {
          return Promise.reject(error as Error);
        }
      }),
      lean: jest.fn(),
      select: jest.fn((fields: unknown) => {
        onSelect?.(fields);
        return query;
      }),
    };
    query.lean.mockReturnValue(query);
    return query;
  }

  beforeEach(async () => {
    friendRow = { createdAt: new Date(Date.now() - 3 * 86_400_000) };
    programmeRow = {};
    programmeError = null;
    stampReadError = null;
    reads = [];
    userModel = {
      findById: jest.fn((id: unknown) => {
        const hex = String(id);
        const read = { fields: undefined as unknown, id: hex };
        reads.push(read);
        return chain(
          () => {
            if (hex !== FRIEND_HEX) return { _id: hex, referred_by: '' };
            if (stampReadError && read.fields === 'referral_bonus_eligible') {
              throw stampReadError;
            }
            return friendRow;
          },
          (fields) => {
            read.fields = fields;
          },
        );
      }),
      findOne: jest.fn(() => Promise.resolve({ _id: INVITER })),
      updateOne: jest.fn(() => Promise.resolve({ modifiedCount: 1 })),
    };
    programmeModel = {
      findOne: jest.fn(() =>
        chain(() => {
          if (programmeError) throw programmeError;
          return programmeRow;
        }),
      ),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [UserController],
      providers: [
        UserService,
        USER_ACCOUNT_PORT_PROVIDER,
        { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
        USER_SERVICE_AUX_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        {
          provide: getModelToken(QuestOutbox.name),
          useValue: {
            updateOne: jest.fn(() => Promise.resolve({ upsertedCount: 1 })),
          },
        },
        {
          provide: getModelToken(ReferralClaim.name),
          useValue: {
            create: jest.fn(() => Promise.resolve({})),
            exists: jest.fn(() => Promise.resolve(null)),
            find: jest.fn(() => chain(() => [])),
          },
        },
        {
          provide: getModelToken(ReferralCodeEntry.name),
          useValue: { create: jest.fn(() => Promise.resolve({})) },
        },
        {
          provide: getModelToken(ReferralProgramme.name),
          useValue: programmeModel,
        },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        { provide: MyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AuthAdminGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(UserController);
    const service = moduleRef.get(UserService);
    jest
      .spyOn(
        (service as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
  });

  const name = () => controller.nameMyInviter({ code: INVITER_CODE }, req);

  it('given the member was stamped eligible and payouts run > then the answer says so', async () => {
    friendRow.referral_bonus_eligible = true;
    programmeRow = { referral_bonus_paused: false };

    await expect(name()).resolves.toEqual({
      bonus_eligible: true,
      named: true,
      reason: null,
    });
  });

  it('given eligible and no programme saved yet > then nothing holds payouts and it is true', async () => {
    friendRow.referral_bonus_eligible = true;
    programmeRow = null;

    await expect(name()).resolves.toMatchObject({
      bonus_eligible: true,
      named: true,
    });
  });

  it('given the member was stamped not eligible (switch off at sign-up) > then false', async () => {
    friendRow.referral_bonus_eligible = false;

    await expect(name()).resolves.toEqual({
      bonus_eligible: false,
      named: true,
      reason: null,
    });
  });

  it('given no stamp (an account from before stamps) > then false: unknown is never promised', async () => {
    await expect(name()).resolves.toEqual({
      bonus_eligible: false,
      named: true,
      reason: null,
    });
  });

  it.each([
    ['the string "true"', 'true'],
    ['1', 1],
    ['null', null],
  ])(
    'given a stamp of %s, not the literal true > then false',
    async (_label, stamp) => {
      friendRow.referral_bonus_eligible = stamp;

      await expect(name()).resolves.toMatchObject({ bonus_eligible: false });
    },
  );

  it('given eligible but payouts are on hold > then false', async () => {
    friendRow.referral_bonus_eligible = true;
    programmeRow = { referral_bonus_paused: true };

    await expect(name()).resolves.toEqual({
      bonus_eligible: false,
      named: true,
      reason: null,
    });
  });

  it('given the hold cannot be read > then false, and the inviter stays named', async () => {
    friendRow.referral_bonus_eligible = true;
    programmeError = new Error('mongo down');

    await expect(name()).resolves.toEqual({
      bonus_eligible: false,
      named: true,
      reason: null,
    });
  });

  it('given the stamp cannot be read > then false, and the inviter stays named', async () => {
    friendRow.referral_bonus_eligible = true;
    stampReadError = new Error('mongo down');

    await expect(name()).resolves.toEqual({
      bonus_eligible: false,
      named: true,
      reason: null,
    });
  });

  it('reads the stamp from the caller own record only, and only the stamp', async () => {
    friendRow.referral_bonus_eligible = true;

    await name();

    const stampReads = reads.filter(
      (read) => read.fields === 'referral_bonus_eligible',
    );
    expect(stampReads).toEqual([
      { fields: 'referral_bonus_eligible', id: FRIEND_HEX },
    ]);
  });

  it('given a refusal > then the reply is unchanged and nothing more is read', async () => {
    friendRow.referral_bonus_eligible = true;
    // The member already has an inviter.
    friendRow.referred_by = INVITER.toHexString();

    await expect(name()).resolves.toEqual({
      named: false,
      reason: 'already_referred',
    });
    expect(
      reads.some((read) => read.fields === 'referral_bonus_eligible'),
    ).toBe(false);
    expect(programmeModel.findOne).not.toHaveBeenCalled();
  });
});

/*
 * The programme model is injected with @Optional(), so a module that forgot
 * to register it would answer `false` to every member without failing. Pinned
 * by metadata (compiling the real module needs a live Mongo connection).
 */
describe('UserModule wiring for the payout hold (#3101)', () => {
  it('registers the ReferralProgramme model the service reads the hold from', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, UserModule) as
        { providers?: { provide?: unknown }[] }[] | undefined) ?? [];
    const tokens = imports.flatMap(
      (imported) => imported?.providers?.map((p) => p.provide) ?? [],
    );
    expect(tokens).toContain(getModelToken(ReferralProgramme.name));
  });
});
