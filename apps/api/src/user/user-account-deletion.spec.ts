import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { actorKeyForUserId } from 'src/analytics/actor-key';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { UserService } from './user.service';
import { User } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { SpendImportService } from 'src/spend/spend-import.service';

jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getAdminAuth } = require('src/auth/firebase-admin.provider');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Google Play account-deletion policy (launch blocker, 2026-07-11): users who
 * can create an account must be able to delete it. Semantics chosen by the
 * founder: 30-day SOFT delete — the request schedules an anonymizing purge
 * 30 days out, cancellable in the grace window; the purge deletes the
 * Firebase credential and strips PII while financial records stay (Thai
 * PDPA / financial retention).
 */
describe('UserService account deletion', () => {
  let service: UserService;
  let findOneAndUpdate: jest.Mock;
  let find: jest.Mock;
  let updateOne: jest.Mock;
  let deleteManyQuestActivities: jest.Mock;
  let deleteFirebaseUser: jest.Mock;
  let analytics: { capture: jest.Mock };
  let posthogPersonDeletion: { enqueueDeletion: jest.Mock };
  let goGoPassLifecycle: { prepareAnonymization: jest.Mock };
  let spendImport: { purgeForUser: jest.Mock };

  const userId = new Types.ObjectId().toHexString();

  beforeEach(async () => {
    findOneAndUpdate = jest.fn();
    updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    find = jest.fn();
    deleteManyQuestActivities = jest
      .fn()
      .mockResolvedValue({ deletedCount: 0 });
    deleteFirebaseUser = jest.fn().mockResolvedValue(undefined);
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    posthogPersonDeletion = {
      enqueueDeletion: jest.fn().mockResolvedValue({ status: 'pending' }),
    };
    goGoPassLifecycle = {
      prepareAnonymization: jest.fn().mockResolvedValue(undefined),
    };
    spendImport = {
      purgeForUser: jest.fn().mockResolvedValue(undefined),
    };
    (getAdminAuth as jest.Mock).mockReturnValue({
      deleteUser: deleteFirebaseUser,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getModelToken(User.name),
          useValue: { findOneAndUpdate, find, updateOne },
        },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        {
          provide: getModelToken(QuestTaskActivity.name),
          useValue: { deleteMany: deleteManyQuestActivities },
        },
        {
          provide: StoredMediaService,
          useValue: { replace: jest.fn(), getReadableStream: jest.fn() },
        },
        { provide: AnalyticsService, useValue: analytics },
        {
          provide: PosthogPersonDeletionService,
          useValue: posthogPersonDeletion,
        },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: goGoPassLifecycle,
        },
        {
          provide: SpendImportService,
          useValue: spendImport,
        },
      ],
    }).compile();

    service = module.get(UserService);
  });

  it('requestAccountDeletion > given a first request > then schedules the anonymizing purge 30 days out', async () => {
    const now = new Date('2026-07-11T00:00:00Z');
    findOneAndUpdate.mockResolvedValue({
      _id: new Types.ObjectId(userId),
      deletion_requested_at: now,
      deletion_scheduled_for: new Date(now.getTime() + 30 * DAY_MS),
    });

    const result = await service.requestAccountDeletion(userId, now);

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      // Only untouched accounts transition — repeat requests keep the original clock.
      expect.objectContaining({ deletion_requested_at: null }),
      expect.objectContaining({
        deletion_requested_at: now,
        deletion_scheduled_for: new Date('2026-08-10T00:00:00Z'),
      }),
      expect.anything(),
    );
    expect(result.deletionScheduledFor).toEqual(
      new Date('2026-08-10T00:00:00Z'),
    );
    expect(analytics.capture).toHaveBeenCalledWith(
      'data_deletion_requested',
      expect.objectContaining({
        userId,
        distinctId: userId,
        platform: 'api',
      }),
      expect.objectContaining({
        request_id: userId,
        scope: 'account',
      }),
    );
  });

  it('requestAccountDeletion > given an already-pending request > then returns the existing schedule unchanged', async () => {
    const originalSchedule = new Date('2026-08-01T00:00:00Z');
    // The guarded update matches nothing (request already pending)…
    findOneAndUpdate
      .mockResolvedValueOnce(null)
      // …and the fallback read returns the pending user.
      .mockResolvedValueOnce(null);
    find.mockReturnValue({
      limit: jest.fn().mockReturnThis(),
      exec: jest
        .fn()
        .mockResolvedValue([{ deletion_scheduled_for: originalSchedule }]),
    });

    const result = await service.requestAccountDeletion(
      userId,
      new Date('2026-07-15T00:00:00Z'),
    );

    expect(result.deletionScheduledFor).toEqual(originalSchedule);
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('cancelAccountDeletion > given the grace window > then clears the scheduled purge', async () => {
    findOneAndUpdate.mockResolvedValue({ deletion_requested_at: null });

    const result = await service.cancelAccountDeletion(userId);

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ anonymized_at: null }),
      expect.objectContaining({
        deletion_requested_at: null,
        deletion_scheduled_for: null,
      }),
      expect.anything(),
    );
    expect(result.cancelled).toBe(true);
  });

  it('purgeDueAccountDeletions > given due accounts > then deletes the Firebase user and anonymizes PII', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-1',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(deleteFirebaseUser).toHaveBeenCalledWith('firebase-uid-1');
    expect(deleteManyQuestActivities).toHaveBeenCalledWith({
      actor_key: actorKeyForUserId(dueUser._id.toHexString()),
    });
    expect(goGoPassLifecycle.prepareAnonymization).toHaveBeenCalledWith(
      dueUser._id,
      new Date('2026-08-11T00:00:00Z'),
    );
    expect(spendImport.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: dueUser._id },
      expect.objectContaining({
        $set: expect.objectContaining({
          disabled: true,
          email: '',
          mobile: '',
          username: '',
          id_card: '',
          passport: '',
          avatar_url: '',
          id_firebase: `deleted:${dueUser._id.toHexString()}`,
          anonymized_at: expect.any(Date),
        }),
        $unset: {
          membership_tier: '',
          revenuecat_app_user_id: '',
        },
      }),
    );
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > retries later when GoGoPass cleanup cannot fence entitlement', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-gogopass-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    goGoPassLifecycle.prepareAnonymization.mockRejectedValueOnce(
      new Error('mongo down'),
    );

    await expect(service.purgeDueAccountDeletions(new Date())).resolves.toBe(0);
    expect(updateOne).not.toHaveBeenCalled();
    expect(posthogPersonDeletion.enqueueDeletion).not.toHaveBeenCalled();
  });

  it('purgeDueAccountDeletions > given a successful anonymize > then enqueues a PostHog person-deletion job for that user (PH-1.3)', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-posthog',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    const userIdHex = dueUser._id.toHexString();

    await service.purgeDueAccountDeletions(new Date());

    expect(posthogPersonDeletion.enqueueDeletion).toHaveBeenCalledWith({
      distinctId: userIdHex,
      userId: userIdHex,
    });
  });

  it('purgeDueAccountDeletions > given a Firebase delete failure > then never enqueues a PostHog person-deletion job (anonymize never ran)', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-posthog-skip',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    deleteFirebaseUser.mockRejectedValueOnce(new Error('firebase down'));

    await service.purgeDueAccountDeletions(new Date());

    expect(posthogPersonDeletion.enqueueDeletion).not.toHaveBeenCalled();
  });

  it('purgeDueAccountDeletions > given the PostHog enqueue throws > then still counts the anonymize as purged (already committed)', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-posthog-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    posthogPersonDeletion.enqueueDeletion.mockRejectedValueOnce(
      new Error('mongo down'),
    );

    const purged = await service.purgeDueAccountDeletions(new Date());

    expect(updateOne).toHaveBeenCalled();
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given quest activity wipe failure > then skips anonymize so the next run retries', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-wipe-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    deleteManyQuestActivities.mockRejectedValueOnce(new Error('mongo down'));

    const purged = await service.purgeDueAccountDeletions(new Date());

    expect(deleteFirebaseUser).toHaveBeenCalledWith('firebase-uid-wipe-fail');
    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  /**
   * #810 follow-up. `mycashback_linked_ids` is the ONLY thing authorising a
   * MyCashback deduction, and `uniq_user_mycashback_linked_id` is GLOBAL — one
   * account, at most one user. There is no unlink flow anywhere in the monorepo
   * (the audited backfill is the sole writer), so a purged document that keeps
   * its grant squats that MyCashback account forever: the genuine owner can
   * never be linked without DB surgery, and the PDPA export would still resolve
   * the account's rows from an anonymized user.
   */
  it('purgeDueAccountDeletions > given a linked MyCashback account > then releases the link and stamps the release', async () => {
    const linkedA = new Types.ObjectId();
    const linkedB = new Types.ObjectId();
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-linked',
      mycashback_linked_ids: [linkedA, linkedB],
      mycashback_linked_at: new Date('2026-07-25T00:00:00Z'),
      mycashback_linked_by: 'backfill:unambiguous-phone',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    const now = new Date('2026-08-11T00:00:00Z');

    await service.purgeDueAccountDeletions(now);

    const [, update] = updateOne.mock.calls[0];
    // Empty array, not unset: the unique index keys on `mycashback_linked_ids.0`,
    // so `[]` drops out of the index and frees the account.
    expect(update.$set.mycashback_linked_ids).toEqual([]);
    expect(update.$set.mycashback_link_released_at).toEqual(now);
    // Grant provenance survives the revocation — a settled withdrawal can still
    // be disputed after the account is gone, and neither field identifies the
    // data subject.
    expect(update.$set).not.toHaveProperty('mycashback_linked_at');
    expect(update.$set).not.toHaveProperty('mycashback_linked_by');
  });

  it('purgeDueAccountDeletions > given no MyCashback link > then still empties the field but records no release', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-unlinked',
      mycashback_linked_ids: [],
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    await service.purgeDueAccountDeletions(new Date());

    const [, update] = updateOne.mock.calls[0];
    expect(update.$set.mycashback_linked_ids).toEqual([]);
    // Present only when a grant actually existed, so it distinguishes
    // "granted then released" from "never linked".
    expect(update.$set).not.toHaveProperty('mycashback_link_released_at');
  });

  it('purgeDueAccountDeletions > given a linked MyCashback account > then leaves withdraw history untouched', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-history',
      mycashback_linked_ids: [new Types.ObjectId()],
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    await service.purgeDueAccountDeletions(new Date());

    // Releasing the grant must not touch what already moved. The purge issues
    // exactly ONE write, to the user document, and it is additive (`$set` only —
    // no `$unset`/`$pull` that could strip a stamped `mycashback_id`). Settled
    // withdrawals therefore stay auditable, still carrying the account set they
    // settled against — which is also why deduction stays correct afterwards:
    // `checkWithdrawMyCashback` scopes the deduction by account, not by user
    // (see `withdraw.mycashback.spec.ts`, "recorded under ANOTHER user_id").
    expect(updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: dueUser._id });
    expect(Object.keys(update)).toEqual(['$set', '$unset']);
    expect(update.$unset).toEqual({
      membership_tier: '',
      revenuecat_app_user_id: '',
    });
  });

  it('purgeDueAccountDeletions > given a Firebase delete failure > then skips that user for the next run', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-2',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    deleteFirebaseUser.mockRejectedValue(new Error('firebase down'));

    const purged = await service.purgeDueAccountDeletions(new Date());

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  it('purgeDueAccountDeletionsCron > given CRON_ENABLED=false > then never starts the purge', async () => {
    const originalCronEnabled = process.env.CRON_ENABLED;
    process.env.CRON_ENABLED = 'false';
    try {
      const purge = jest
        .spyOn(service, 'purgeDueAccountDeletions')
        .mockResolvedValue(0);

      await service.purgeDueAccountDeletionsCron();

      expect(purge).not.toHaveBeenCalled();
    } finally {
      if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = originalCronEnabled;
    }
  });

  it('purgeDueAccountDeletions > given an already-deleted Firebase user > then still anonymizes', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-3',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    const gone = Object.assign(new Error('no user'), {
      code: 'auth/user-not-found',
    });
    deleteFirebaseUser.mockRejectedValue(gone);

    const purged = await service.purgeDueAccountDeletions(new Date());

    expect(updateOne).toHaveBeenCalled();
    expect(purged).toBe(1);
  });
});
