import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { actorKeyForUserId } from 'src/analytics/actor-key';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { UserService } from './user.service';
import { User, UserSchema } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { SpendImportService } from 'src/spend/spend-import.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { rowMatches } from 'src/test-support/row-matches';

jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  getSecondaryAdminAuth: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  getAdminAuth,
  getSecondaryAdminAuth,
} = require('src/auth/firebase-admin.provider');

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
  let exists: jest.Mock;
  let deleteManyQuestActivities: jest.Mock;
  let deleteFirebaseUser: jest.Mock;
  let analytics: { capture: jest.Mock };
  let posthogPersonDeletion: { enqueueDeletion: jest.Mock };
  let goGoPassLifecycle: { prepareAnonymization: jest.Mock };
  let spendImport: { purgeForUser: jest.Mock };
  let pdpaExportRetention: { purgeExportsForUser: jest.Mock };
  let pdpaConsent: { detachUserOnAccountDeletion: jest.Mock };
  let deleteManyWithdrawMethods: jest.Mock;
  let opsAlerts: { dispatch: jest.Mock };

  const userId = new Types.ObjectId().toHexString();

  beforeEach(async () => {
    findOneAndUpdate = jest.fn();
    updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    find = jest.fn();
    exists = jest.fn().mockResolvedValue(null);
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
    pdpaExportRetention = {
      purgeExportsForUser: jest.fn().mockResolvedValue(0),
    };
    pdpaConsent = {
      detachUserOnAccountDeletion: jest.fn().mockResolvedValue({ detached: 1 }),
    };
    deleteManyWithdrawMethods = jest.fn().mockResolvedValue({
      deletedCount: 0,
    });
    opsAlerts = { dispatch: jest.fn().mockResolvedValue({ status: 'sent' }) };
    (getAdminAuth as jest.Mock).mockReturnValue({
      deleteUser: deleteFirebaseUser,
    });
    // No old (cutover) project unless a test sets one up (#2798).
    (getSecondaryAdminAuth as jest.Mock).mockReturnValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        {
          provide: getModelToken(User.name),
          useValue: { findOneAndUpdate, find, updateOne, exists },
        },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        {
          provide: getModelToken(QuestTaskActivity.name),
          useValue: { deleteMany: deleteManyQuestActivities },
        },
        {
          provide: getModelToken(WithdrawMethod.name),
          useValue: { deleteMany: deleteManyWithdrawMethods },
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
        {
          provide: PdpaExportRetentionService,
          useValue: pdpaExportRetention,
        },
        {
          provide: PdpaConsentService,
          useValue: pdpaConsent,
        },
        { provide: OpsAlertService, useValue: opsAlerts },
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
    // #2227 — erasure must delete the member's PDPA export dossiers from R2
    // immediately, not leave them waiting out the signed-link TTL sweep.
    expect(pdpaExportRetention.purgeExportsForUser).toHaveBeenCalledWith(
      dueUser._id,
    );
    // #2228 — a saved payout destination is a convenience credential, not a
    // financial record; the retained history lives in `withdraws`. Bank
    // account numbers must not survive the person they belong to.
    expect(deleteManyWithdrawMethods).toHaveBeenCalledWith({
      user_id: dueUser._id,
    });
    expect(updateOne).toHaveBeenCalledWith(
      { _id: dueUser._id },
      expect.objectContaining({
        $set: expect.objectContaining({
          disabled: true,
          username: '',
          avatar_url: '',
          id_firebase: `deleted:${dueUser._id.toHexString()}`,
          anonymized_at: expect.any(Date),
        }),
        $unset: {
          // Removed, never blanked: production enforces unique email and
          // phone, and a blank is a value the second erasure collides on.
          email: '',
          mobile: '',
          membership_tier: '',
          revenuecat_app_user_id: '',
          verified_phone_e164: '',
          id_google: '',
          id_facebook: '',
          id_password: '',
          // Withdrawn identity documents — no longer schema fields, so the
          // purge removes the keys instead of blanking them.
          id_card: '',
          passport: '',
        },
      }),
      // Mongoose strict would otherwise drop `$unset.id_card` / `passport`
      // (see identity-document-mongoose-strict.spec.ts).
      { strict: false },
    );
    // The login went, so nothing is left to retry.
    expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
      'firebase_uids_pending_delete',
    );
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the withdraw-method purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-wm',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    deleteManyWithdrawMethods.mockRejectedValue(new Error('mongo unreachable'));

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  it('purgeDueAccountDeletions > given the R2 export purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-r2',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    pdpaExportRetention.purgeExportsForUser.mockRejectedValue(
      new Error('r2 unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    // The anonymizing $set must not run: a user row marked anonymized while
    // the R2 dossier survives would never be retried.
    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  it('purgeDueAccountDeletions > given an account with linked PDPA consent > then detaches the ACCOUNT_LINK mapping (#2292)', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-pdpa-detach',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(pdpaConsent.detachUserOnAccountDeletion).toHaveBeenCalledWith(
      dueUser._id,
    );
    expect(updateOne).toHaveBeenCalled();
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given PDPA consent detachment fails > then the account is retried next run, not half-anonymized (#2292)', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-pdpa-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    pdpaConsent.detachUserOnAccountDeletion.mockRejectedValueOnce(
      new Error('mongo connection dropped'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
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

  it('purgeDueAccountDeletions > given a Firebase delete failure > then still enqueues the PostHog person-deletion job, because the anonymize ran (#2781)', async () => {
    // Before #2781 a failed login removal skipped the whole erasure, so there
    // was no anonymize to follow. The erasure now runs regardless; the login
    // removal is retried on its own.
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-posthog-skip',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    deleteFirebaseUser.mockRejectedValueOnce(new Error('firebase down'));

    await service.purgeDueAccountDeletions(new Date());

    expect(posthogPersonDeletion.enqueueDeletion).toHaveBeenCalledWith({
      distinctId: dueUser._id.toHexString(),
      userId: dueUser._id.toHexString(),
    });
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
    // exactly ONE write, to the user document, and nothing it removes could
    // strip a stamped `mycashback_id` — the `$unset` set is pinned exactly, so a
    // future field added there has to be justified against this. Settled
    // withdrawals therefore stay auditable, still carrying the account set they
    // settled against — which is also why deduction stays correct afterwards:
    // `checkWithdrawMyCashback` scopes the deduction by account, not by user
    // (see `withdraw.mycashback.spec.ts`, "recorded under ANOTHER user_id").
    expect(updateOne).toHaveBeenCalledTimes(1);
    const [filter, update, options] = updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: dueUser._id });
    expect(Object.keys(update)).toEqual(['$set', '$unset']);
    expect(options).toEqual({ strict: false });
    expect(update.$unset).toEqual({
      // #2781 — contact fields removed rather than blanked (unique sparse
      // indexes in production). Neither is a withdraw or MyCashback field.
      email: '',
      mobile: '',
      membership_tier: '',
      revenuecat_app_user_id: '',
      verified_phone_e164: '',
      id_google: '',
      id_facebook: '',
      id_password: '',
      id_card: '',
      passport: '',
    });
  });

  /**
   * #2781 — the login removal is a call to Google, and it was the FIRST step:
   * when it failed (no credential on the worker, every night), the handler
   * skipped the person entirely and left every byte of their data in place.
   * Our own erasure no longer waits on Google. The login is queued and
   * retried on its own until it goes.
   */
  describe('purgeDueAccountDeletions > when the Firebase login cannot be removed (#2781)', () => {
    // Answers the due-accounts query and the pending-logins query separately,
    // by what each one asks for rather than by call order.
    const users = ({
      due = [],
      pending = [],
    }: {
      due?: object[];
      pending?: object[];
    }) =>
      find.mockImplementation((filter: Record<string, unknown>) => ({
        exec: jest
          .fn()
          .mockResolvedValue(
            JSON.stringify(filter).includes('pending_delete') ? pending : due,
          ),
      }));

    it('given the login removal fails > then our data is still erased and the login is queued for retry', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-2',
      };
      users({ due: [dueUser] });
      deleteFirebaseUser.mockRejectedValue(
        new Error('Could not load the default credentials'),
      );

      const purged = await service.purgeDueAccountDeletions(new Date());

      expect(deleteManyWithdrawMethods).toHaveBeenCalledWith({
        user_id: dueUser._id,
      });
      expect(pdpaExportRetention.purgeExportsForUser).toHaveBeenCalledWith(
        dueUser._id,
      );
      expect(updateOne).toHaveBeenCalledWith(
        { _id: dueUser._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            anonymized_at: expect.any(Date),
            firebase_uids_pending_delete: ['firebase-uid-2'],
          }),
          $unset: expect.objectContaining({ mobile: '' }),
        }),
        { strict: false },
      );
      expect(purged).toBe(1);
    });

    it('given an erased account still waiting on its login > then the next run removes the login and clears the marker', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['firebase-uid-9'],
      };
      users({ pending: [erased] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).toHaveBeenCalledWith('firebase-uid-9');
      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    it('given that login is already gone at Google > then the marker is cleared too', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['firebase-uid-gone'],
      };
      users({ pending: [erased] });
      deleteFirebaseUser.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );

      await service.purgeDueAccountDeletions(new Date());

      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    it.each([
      ['LINE', 'line_U1234567890abcdef'],
      ['Telegram', 'telegram_424242'],
      ['a wallet', 'minipay:0xabc0000000000000000000000000000000000def'],
      ['an email code', 'email_jane@example.com'],
    ])(
      'given an account that signed in with %s (no Google login) > then Google is not asked and the stand-in id is not kept',
      async (_kind, standInId) => {
        // These ids are stand-ins minted by our own sign-in code, not Google
        // logins. Queuing one would keep a LINE id, a wallet address or an
        // email address on a row that is meant to be erased.
        const dueUser = { _id: new Types.ObjectId(), id_firebase: standInId };
        users({ due: [dueUser] });
        deleteFirebaseUser.mockRejectedValue(new Error('no credential'));

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
          'firebase_uids_pending_delete',
        );
      },
    );

    it('given the person signed up again with that login while it was waiting > then the retry leaves the login alone and clears the marker', async () => {
      // The login now belongs to a live account. Removing it would lock that
      // account out and orphan its balance.
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['firebase-uid-back'],
      };
      users({ pending: [erased] });
      exists.mockResolvedValue({ _id: new Types.ObjectId() });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    /**
     * #2800 — a member can link Google, Facebook or an email-password login
     * from Profile. Each is a separate login at Google, holding that
     * provider's email, name and photo, and erasure used to remove only the
     * main one.
     */
    it('given linked Google, Facebook and email-password logins > then every one of them is removed', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-main',
        id_google: 'uid-google',
        id_facebook: 'uid-facebook',
        id_password: 'uid-password',
      };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser.mock.calls.map(([uid]) => uid).sort()).toEqual([
        'uid-facebook',
        'uid-google',
        'uid-main',
        'uid-password',
      ]);
      expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'firebase_uids_pending_delete',
      );
    });

    it('given one linked login cannot be removed > then only that one is queued', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_U123',
        id_google: 'uid-google',
        id_facebook: 'uid-facebook',
      };
      users({ due: [dueUser] });
      deleteFirebaseUser.mockImplementation(async (uid: string) => {
        if (uid === 'uid-google') throw new Error('firebase down');
      });

      await service.purgeDueAccountDeletions(new Date());

      // The LINE stand-in is never sent to Google (#2781).
      expect(deleteFirebaseUser).not.toHaveBeenCalledWith('line_U123');
      expect(
        updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
      ).toEqual(['uid-google']);
    });

    /**
     * Stands in for the users collection behind "does a live account sign in
     * with this login?", so these tests judge the rows that check would really
     * match, not whatever filter it happens to send.
     */
    const usersCollection = (rows: Array<Record<string, unknown>>) =>
      exists.mockImplementation(async (filter: Record<string, unknown>) => {
        const row = rows.find((candidate) => rowMatches(candidate, filter));
        return row ? { _id: row._id } : null;
      });

    it('given only the account being erased holds its logins > then every one is removed', async () => {
      // The account is still live while it is being erased, so the check
      // must not count it as "another" owner of its own logins.
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-main',
        id_google: 'uid-google',
      };
      users({ due: [dueUser] });
      usersCollection([dueUser]);

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser.mock.calls.map(([uid]) => uid).sort()).toEqual([
        'uid-google',
        'uid-main',
      ]);
    });

    /**
     * Until #2804, Google/Facebook linking checked only the same field, so a
     * member could link, onto this account, a login their other account signs
     * in with. Those rows still exist, and registration can still make one.
     * Removing the login would lock that other account out and orphan its
     * balance.
     */
    it.each(['id_firebase', 'id_google', 'id_facebook', 'id_password'])(
      'given another live account holds the login in %s > then it is left alone, not queued, and the rest is still erased',
      async (field) => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          id_google: 'uid-shared',
        };
        const otherAccount = {
          _id: new Types.ObjectId(),
          [field]: 'uid-shared',
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, otherAccount]);

        const purged = await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-main');
        expect(deleteFirebaseUser).not.toHaveBeenCalledWith('uid-shared');
        expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
          'firebase_uids_pending_delete',
        );
        expect(purged).toBe(1);
      },
    );

    it('given the other account holding the login is itself already erased > then the login is removed', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_google: 'uid-shared',
      };
      const erasedAccount = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-shared',
        anonymized_at: new Date(),
      };
      users({ due: [dueUser] });
      usersCollection([dueUser, erasedAccount]);

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-shared');
    });

    it('given who else uses a login cannot be checked > then it is queued instead of removed, and the rest is still erased', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-main',
        id_google: 'uid-google',
      };
      users({ due: [dueUser] });
      exists.mockRejectedValue(new Error('mongo timeout'));

      const purged = await service.purgeDueAccountDeletions(new Date());

      // Never removed on a guess: the retry asks again next run.
      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(
        updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
      ).toEqual(['uid-main', 'uid-google']);
      expect(purged).toBe(1);
    });

    /**
     * #2798 — during the cutover window a login may have been minted by the
     * old project. The current project answers "not found" for it, which is
     * not the same as gone.
     */
    it('given a login the current project does not have and the old project is set up > then it is removed from the old project', async () => {
      const oldProjectDelete = jest.fn().mockResolvedValue(undefined);
      (getSecondaryAdminAuth as jest.Mock).mockReturnValue({
        deleteUser: oldProjectDelete,
      });
      deleteFirebaseUser.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      const dueUser = { _id: new Types.ObjectId(), id_firebase: 'uid-old' };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(oldProjectDelete).toHaveBeenCalledWith('uid-old');
      expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'firebase_uids_pending_delete',
      );
    });

    it('given the old project cannot remove it either > then the login is queued, not counted as gone', async () => {
      (getSecondaryAdminAuth as jest.Mock).mockReturnValue({
        deleteUser: jest.fn().mockRejectedValue(new Error('no credential')),
      });
      deleteFirebaseUser.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      const dueUser = { _id: new Types.ObjectId(), id_firebase: 'uid-old' };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(
        updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
      ).toEqual(['uid-old']);
    });

    it('given a login queued by the earlier single marker > then it is still retried and that marker is cleared', async () => {
      // #2799 shipped a one-login marker. Anything it queued before this
      // change must not be forgotten.
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uid_pending_delete: 'uid-legacy',
      };
      users({ pending: [erased] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-legacy');
      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    it('given two queued logins where one goes and one fails > then only the failed one stays queued', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-a', 'uid-b'],
      };
      users({ pending: [erased] });
      deleteFirebaseUser.mockImplementation(async (uid: string) => {
        if (uid === 'uid-b') throw new Error('firebase down');
      });

      await service.purgeDueAccountDeletions(new Date());

      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $set: { firebase_uids_pending_delete: ['uid-b'] },
          $unset: { firebase_uid_pending_delete: '' },
        },
      );
    });

    it('given the login removal fails again > then the marker stays for the next run', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['firebase-uid-still'],
      };
      users({ pending: [erased] });
      deleteFirebaseUser.mockRejectedValue(new Error('firebase down'));

      await service.purgeDueAccountDeletions(new Date());

      expect(updateOne).not.toHaveBeenCalled();
    });
  });

  /**
   * #2781 — the erasure failed every night for weeks and the only trace was a
   * log line nobody reads. A failed night now emails the ops mailbox once,
   * with counts only: never a name, a phone number or a login id.
   */
  describe('purgeDueAccountDeletions > telling ops when an erasure could not finish (#2781)', () => {
    const night = new Date('2026-09-24T03:00:00Z');

    it('given an account whose erasure failed and a login still waiting > then ops gets one alert for the night, with counts only', async () => {
      const stuck = { _id: new Types.ObjectId(), id_firebase: 'uid-stuck' };
      const waiting = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-waiting'],
      };
      find.mockImplementation((filter: Record<string, unknown>) => ({
        exec: jest
          .fn()
          .mockResolvedValue(
            JSON.stringify(filter).includes('pending_delete')
              ? [waiting]
              : [stuck],
          ),
      }));
      deleteFirebaseUser.mockImplementation(async (uid: string) => {
        if (uid === 'uid-waiting') throw new Error('firebase down');
      });
      deleteManyWithdrawMethods.mockRejectedValue(new Error('mongo down'));

      await service.purgeDueAccountDeletions(night);

      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      const [alert] = opsAlerts.dispatch.mock.calls[0];
      expect(alert).toEqual(
        expect.objectContaining({
          event: 'ops.account.erasure_incomplete',
          occurrenceId: 'account-erasure:2026-09-24',
          vars: expect.objectContaining({ count: '1', loginsPending: '1' }),
        }),
      );
      // Counts only. No login id, no user id, nothing that points at a person.
      const payload = JSON.stringify(alert);
      expect(payload).not.toContain('uid-');
      expect(payload).not.toContain(stuck._id.toHexString());
      expect(payload).not.toContain(waiting._id.toHexString());
    });

    it('given the final write fails for one account > then the next account is still erased and ops is told', async () => {
      // Production enforces unique email and phone; before #2781 a blank
      // collided on the second erasure and the throw ended the whole night,
      // alert included. One bad row must cost one account, not everyone.
      const first = { _id: new Types.ObjectId(), id_firebase: 'uid-first' };
      const second = { _id: new Types.ObjectId(), id_firebase: 'uid-second' };
      find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([first, second]),
      });
      updateOne
        .mockRejectedValueOnce(
          Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
        )
        .mockResolvedValue({ modifiedCount: 1 });

      const purged = await service.purgeDueAccountDeletions(night);

      expect(updateOne).toHaveBeenCalledWith(
        { _id: second._id },
        expect.anything(),
        { strict: false },
      );
      expect(purged).toBe(1);
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.account.erasure_incomplete',
          vars: expect.objectContaining({ count: '1' }),
        }),
      );
    });

    it('given every erasure finished > then no alert is sent', async () => {
      const dueUser = { _id: new Types.ObjectId(), id_firebase: 'uid-fine' };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      await service.purgeDueAccountDeletions(night);

      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });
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

  /**
   * Field-drift guard.
   *
   * The anonymize step is a hand-written `$set`, so a field added to the User
   * schema later is silently NOT anonymized — it just never appears in the
   * update. That is how `verified_phone_e164` came to survive an "anonymized"
   * account while `mobile` beside it was blanked: the canonical E.164 phone was
   * added after the purge was written, and nothing failed.
   *
   * So this does not assert a list of PII fields — a list like that rots the
   * same way. It asserts every schema field is *classified*: either the purge
   * clears it, or it is named below as a deliberate survivor with a reason. A
   * new field belongs to neither set and fails here until somebody decides which
   * it is. That decision is exactly the one that was skipped.
   */
  describe('purgeDueAccountDeletions > anonymize coverage', () => {
    /**
     * Fields that deliberately survive anonymization. Every entry needs a reason
     * that would satisfy a PDPA retention question, not just "we need it".
     */
    const RETAINED: Record<string, string> = {
      // The anonymization record itself.
      anonymized_at: 'stamps that anonymization ran',
      disabled: 'set by the purge; the account must stay disabled',
      deletion_requested_at: 'deletion audit trail',
      deletion_scheduled_for: 'deletion audit trail',
      // #2781 — present only while the Firebase login removal is still being
      // retried; the retry clears it the moment the login is gone.
      firebase_uids_pending_delete:
        'held only until each queued login is removed, then cleared',
      firebase_uid_pending_delete:
        'held only until the login removal succeeds, then cleared',

      // Contract evidence. Pseudonymous, and the basis for defending a claim
      // about what the person agreed to. Same rationale the code already
      // documents for `mycashback_linked_at` / `_by`.
      terms_accepted_at: 'contract evidence',
      terms_version_accepted: 'contract evidence',
      terms_content_sha256_accepted: 'contract evidence',
      age_attested_at: 'registration age attestation evidence',
      consent: 'PDPA accountability — record of consent given and withdrawn',
      marketing_communications: 'nested under consent',
      analytics: 'nested under consent',
      b2b_aggregated_insights: 'nested under consent',
      ai_credit_scoring: 'nested under consent',

      // Financial and compliance state. Money moved; a settled withdrawal can
      // still be disputed after the account is gone.
      wallet_frozen: 'financial/compliance state',
      wallet_frozen_at: 'financial/compliance state',
      wallet_frozen_by: 'names an operation, not a person',
      withdraw_lock_seq: 'concurrency counter',
      quest_task_award_lock_seq: 'concurrency counter',
      session_version: 'session invalidation counter',

      // MyCashback provenance — reason documented inline in the purge itself.
      mycashback_linked_at: 'provenance for a grant that moved real money',
      mycashback_linked_by: 'names an operation, not a person',
      mycashback_linked_ids: 'emptied by the purge',
      mycashback_link_released_at: 'set by the purge when a link was released',

      // Referral graph. `referral_code` is other accounts' `referred_by` value,
      // so blanking it damages THEIR provenance rather than protecting this
      // person. Pseudonymous on its own.
      referral_code: "other accounts' referred_by points at this",
      referred_by: 'pseudonymous code, not an identifier of this person',
      // A count of days, stamped at signup, that decides whether THIS account's
      // purchases still earn their inviter a bonus (#2598). Blanking it would
      // silently move the survivor's deadline to the shipped 90 — damaging the
      // inviter's provenance, exactly as blanking `referral_code` would. It
      // describes a deadline, not a person.
      referral_window_days:
        "decides the INVITER's deadline, says nothing about this person",

      // Non-identifying account state.
      country: 'coarse geography, not identifying alone',
      market: 'required for admin market scoping',
      locale: 'language preference',
      privilege: 'account tier',
      provider: 'account origin',
      email_verified: 'boolean state; the address itself is blanked',
    };

    it('given every field on the User schema > then the purge either clears it or it is a documented survivor', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-coverage',
        mycashback_linked_ids: ['mcb-1'],
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      await service.purgeDueAccountDeletions(new Date());

      const [, update] = updateOne.mock.calls[0];
      const cleared = new Set([
        ...Object.keys(update.$set ?? {}),
        ...Object.keys(update.$unset ?? {}),
      ]);

      // Read the field list off the schema rather than hardcoding it, so a new
      // @Prop shows up here automatically.
      // Framework paths, not @Prop fields: `_id`/`__v` are Mongoose internals
      // and `createdAt`/`updatedAt` come from `timestamps: true`.
      const FRAMEWORK_PATHS = new Set(['_id', '__v', 'createdAt', 'updatedAt']);
      const schemaFields = Object.keys(UserSchema.paths).filter(
        (path) => !FRAMEWORK_PATHS.has(path) && !path.includes('.'),
      );

      const unclassified = schemaFields.filter(
        (field) => !cleared.has(field) && RETAINED[field] === undefined,
      );

      expect(unclassified).toEqual([]);
    });

    it('given a direct identifier > then anonymization does not leave a usable phone number behind', async () => {
      // `mobile` was blanked and `verified_phone_e164` was not, so an
      // "anonymized" account still carried the phone number Firebase verified.
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-phone',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      await service.purgeDueAccountDeletions(new Date());

      const [, update] = updateOne.mock.calls[0];
      const cleared = {
        ...(update.$set ?? {}),
        ...(update.$unset ?? {}),
      };

      expect(cleared).toHaveProperty('verified_phone_e164');
      expect(cleared.mobile).toBe('');
    });

    it('given the federated sign-in links > then every provider id is cleared, not just the three that were', async () => {
      // id_line / id_telegram / id_twitter were blanked and id_google /
      // id_facebook / id_password / id_crossmint were not, so the account
      // remained reachable through the providers that were missed.
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-providers',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      await service.purgeDueAccountDeletions(new Date());

      const [, update] = updateOne.mock.calls[0];
      const cleared = {
        ...(update.$set ?? {}),
        ...(update.$unset ?? {}),
      };

      for (const provider of [
        'id_google',
        'id_facebook',
        'id_password',
        'id_crossmint',
        'id_line',
        'id_telegram',
        'id_twitter',
      ]) {
        expect(cleared).toHaveProperty(provider);
      }
    });

    it('given the derived credit profile > then it does not outlive the account', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-credit',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      await service.purgeDueAccountDeletions(new Date());

      const [, update] = updateOne.mock.calls[0];

      expect(update.$set.credit_score).toBe(0);
      expect(update.$set.credit_tier).toBe('none');
    });
  });
});
