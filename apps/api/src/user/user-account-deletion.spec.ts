import { Logger, Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import mongoose, { Types } from 'mongoose';
import { actorKeyForUserId } from 'src/analytics/actor-key';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { PosthogPersonDeletionService } from 'src/analytics/posthog-person-deletion.service';
import { UserService } from './user.service';
import { USER_ACCOUNT_PORT_PROVIDER } from './user-account.mongo.adapter';
import { MongoUserErasureAdapter } from './user-erasure.mongo.adapter';
import { UserErasurePort } from './user-erasure.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { UserModule } from './user.module';
import { User, UserSchema } from './schemas/user.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { ReferralPort } from './referral.port';
import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { UserIdentityService } from './user-identity.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { SpendDataErasureService } from './spend-data-erasure.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { SavedItemsMemberDataService } from 'src/saved/saved-items-member-data.service';
import { PlayIntegrityMemberDataService } from 'src/play-integrity/play-integrity-member-data.service';
import { CampaignInboxMemberDataService } from 'src/notification-campaign/campaign-inbox-member-data.service';
import { DailyCheckinMemberDataService } from 'src/daily-checkin/daily-checkin-member-data.service';
import { TrackingTapMemberDataService } from 'src/tracking-tap/tracking-tap-member-data.service';
import { MemberSignInService } from 'src/member-sign-in/member-sign-in.service';
import { SupportInboxService } from 'src/support-inbox/support-inbox.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { rowMatches } from 'src/test-support/row-matches';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
  resolvePrivilegedSecondaryAdminAuth: jest.fn(() => ({ status: 'none' })),
  hasFirebasePrivilegedCredential: jest.fn(() => true),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const {
  getAdminAuth,
  resolvePrivilegedSecondaryAdminAuth,
  hasFirebasePrivilegedCredential,
} = require('src/auth/firebase-admin.provider');

const DAY_MS = 24 * 60 * 60 * 1000;
/** The public base of our own R2 media, as the stored-media mock sees it. */
const MEDIA_BASE = 'https://media-staging.gogocash.co';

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
  // #4336 slice C: reads one account by id (a merge chain). No account
  // unless a test says so.
  let findOne: jest.Mock;
  // Review round 1: raw reads by id (a merge chain, a kept account's state),
  // and the cancel of the accounts merged into the kept one.
  let findById: jest.Mock;
  let updateMany: jest.Mock;
  let updateOne: jest.Mock;
  let exists: jest.Mock;
  let deleteManyQuestActivities: jest.Mock;
  let deleteFirebaseUser: jest.Mock;
  let findFirebaseUserByPhone: jest.Mock;
  let findFirebaseUser: jest.Mock;
  let analytics: { capture: jest.Mock };
  let posthogPersonDeletion: { enqueueDeletion: jest.Mock };
  let goGoPassLifecycle: { prepareAnonymization: jest.Mock };
  let spendDataErasure: { purgeForUser: jest.Mock };
  let pdpaExportRetention: { purgeExportsForUser: jest.Mock };
  let pdpaConsent: { detachUserOnAccountDeletion: jest.Mock };
  let deleteManyWithdrawMethods: jest.Mock;
  let opsAlerts: { dispatch: jest.Mock };
  let playIntegrityData: { purgeForUser: jest.Mock };
  let savedItemsData: { purgeForUser: jest.Mock };
  let campaignInboxData: { purgeForUser: jest.Mock };
  let dailyCheckinData: { purgeForUser: jest.Mock };
  let trackingTapData: { purgeForUser: jest.Mock };
  let memberSignIns: { purgeForUser: jest.Mock };
  let storedMedia: {
    replace: jest.Mock;
    getReadableStream: jest.Mock;
    isStoredInFolder: jest.Mock;
    deleteStoredInFolderStrict: jest.Mock;
  };

  const userId = new Types.ObjectId().toHexString();

  beforeEach(async () => {
    findOneAndUpdate = jest.fn();
    updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    // No account matches unless a test says so.
    find = jest.fn(() => ({ exec: jest.fn().mockResolvedValue([]) }));
    findOne = jest.fn(() => ({ exec: jest.fn().mockResolvedValue(null) }));
    findById = jest.fn(async () => null);
    updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
    exists = jest.fn().mockResolvedValue(null);
    deleteManyQuestActivities = jest
      .fn()
      .mockResolvedValue({ deletedCount: 0 });
    deleteFirebaseUser = jest.fn().mockResolvedValue(undefined);
    // #2803 — no login holds the number unless a test says so.
    findFirebaseUserByPhone = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
    // A login holds no number unless a test says so.
    findFirebaseUser = jest.fn(async (uid: string) => ({ uid }));
    analytics = { capture: jest.fn().mockResolvedValue(undefined) };
    posthogPersonDeletion = {
      enqueueDeletion: jest.fn().mockResolvedValue({ status: 'pending' }),
    };
    goGoPassLifecycle = {
      prepareAnonymization: jest.fn().mockResolvedValue(undefined),
    };
    spendDataErasure = {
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
    playIntegrityData = {
      purgeForUser: jest.fn().mockResolvedValue({ challenges: 0, verdicts: 0 }),
    };
    savedItemsData = {
      purgeForUser: jest.fn().mockResolvedValue({ items: 0 }),
    };
    campaignInboxData = {
      purgeForUser: jest.fn().mockResolvedValue({ items: 0, cursors: 0 }),
    };
    dailyCheckinData = {
      purgeForUser: jest.fn().mockResolvedValue({ checkins: 0 }),
    };
    trackingTapData = {
      purgeForUser: jest.fn().mockResolvedValue({ taps: 0 }),
    };
    memberSignIns = {
      purgeForUser: jest.fn().mockResolvedValue({ signIns: 0 }),
    };
    storedMedia = {
      replace: jest.fn(),
      getReadableStream: jest.fn(),
      // Mirrors the real check: an object of ours inside that folder.
      isStoredInFolder: jest.fn(
        (ref: unknown, folder: string) =>
          typeof ref === 'string' && ref.startsWith(`${MEDIA_BASE}/${folder}/`),
      ),
      deleteStoredInFolderStrict: jest.fn().mockResolvedValue(true),
    };
    // Module-level mocks: without this their call history spans tests.
    (getAdminAuth as jest.Mock).mockClear();
    (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockClear();
    (hasFirebasePrivilegedCredential as jest.Mock).mockClear();
    (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(true);
    (getAdminAuth as jest.Mock).mockReturnValue({
      deleteUser: deleteFirebaseUser,
      getUserByPhoneNumber: findFirebaseUserByPhone,
      getUser: findFirebaseUser,
    });
    // No old (cutover) project unless a test sets one up (#2798 / GGC-774).
    (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
      status: 'none',
    });

    service = await compileService();
  });

  /**
   * The service over this file's mocks. Optional models the module graph
   * supplies but most tests do not need are left out unless `extra` adds them,
   * so the default construction is also the "model absent" one. `leaveOut`
   * drops a provider the default list supplies (#6834: the GoGoSpend erasure).
   */
  async function compileService(
    extra: Provider[] = [],
    leaveOut: unknown[] = [],
  ): Promise<UserService> {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        USER_ACCOUNT_PORT_PROVIDER,
        { provide: UserErasurePort, useClass: MongoUserErasureAdapter },
        USER_SERVICE_AUX_PORT_PROVIDER,
        {
          provide: getModelToken(User.name),
          useValue: {
            findOneAndUpdate,
            find,
            findOne,
            findById,
            updateOne,
            updateMany,
            exists,
          },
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
        { provide: StoredMediaService, useValue: storedMedia },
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
          provide: SpendDataErasureService,
          useValue: spendDataErasure,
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
        {
          provide: PlayIntegrityMemberDataService,
          useValue: playIntegrityData,
        },
        {
          provide: SavedItemsMemberDataService,
          useValue: savedItemsData,
        },
        {
          provide: CampaignInboxMemberDataService,
          useValue: campaignInboxData,
        },
        {
          provide: DailyCheckinMemberDataService,
          useValue: dailyCheckinData,
        },
        {
          provide: TrackingTapMemberDataService,
          useValue: trackingTapData,
        },
        { provide: MemberSignInService, useValue: memberSignIns },
        ...extra,
      ].filter(
        (provider: Provider) =>
          !leaveOut.includes(
            typeof provider === 'object' && 'provide' in provider
              ? provider.provide
              : provider,
          ),
      ),
    }).compile();

    return module.get(UserService);
  }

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

  describe('the account-closure payout (#3113 decision 17)', () => {
    const scheduled = new Date('2026-11-29T00:00:00Z');

    it('requestAccountDeletion > given a first request > then runs the closure payout once for this member, after the schedule is written', async () => {
      const now = new Date('2026-10-30T00:00:00Z');
      findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(userId),
        deletion_requested_at: now,
        deletion_scheduled_for: scheduled,
      });
      const payout = jest.fn().mockResolvedValue({ kind: 'filed' });
      service.setAccountClosurePayout(payout);

      const result = await service.requestAccountDeletion(userId, now);

      expect(result.deletionScheduledFor).toEqual(scheduled);
      expect(payout).toHaveBeenCalledTimes(1);
      expect(payout).toHaveBeenCalledWith(userId);
      expect(findOneAndUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        payout.mock.invocationCallOrder[0],
      );
    });

    it('requestAccountDeletion > given the closure payout throws > then the deletion is still scheduled and the log names no member', async () => {
      const now = new Date('2026-10-30T00:00:00Z');
      findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(userId),
        deletion_requested_at: now,
        deletion_scheduled_for: scheduled,
      });
      const payout = jest
        .fn()
        .mockRejectedValue(new Error(`payout failed for ${userId}`));
      service.setAccountClosurePayout(payout);
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const result = await service.requestAccountDeletion(userId, now);

      expect(result.deletionScheduledFor).toEqual(scheduled);
      expect(payout).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errors.mock.calls);
      expect(logged).toContain('Account closure payout failed');
      expect(logged).not.toContain(userId);
      errors.mockRestore();
    });

    it('requestAccountDeletion > given a repeat request while the deletion is pending > then runs the payout again (it files at most one per account)', async () => {
      findOneAndUpdate.mockResolvedValueOnce(null);
      find.mockReturnValue({
        limit: jest.fn().mockReturnThis(),
        exec: jest
          .fn()
          .mockResolvedValue([{ deletion_scheduled_for: scheduled }]),
      });
      const payout = jest
        .fn()
        .mockResolvedValue({ kind: 'skipped', reason: 'already_filed' });
      service.setAccountClosurePayout(payout);

      const result = await service.requestAccountDeletion(
        userId,
        new Date('2026-11-01T00:00:00Z'),
      );

      expect(result.deletionScheduledFor).toEqual(scheduled);
      expect(payout).toHaveBeenCalledWith(userId);
    });

    it('requestAccountDeletion > given the closure payout fails > then the error log carries userRef, the last 6 characters of the member id, never the full id (#3113 slice 2, review LOW 4)', async () => {
      const now = new Date('2026-10-30T00:00:00Z');
      findOneAndUpdate.mockResolvedValue({
        _id: new Types.ObjectId(userId),
        deletion_requested_at: now,
        deletion_scheduled_for: scheduled,
      });
      service.setAccountClosurePayout(
        jest.fn().mockRejectedValue(new TypeError('boom')),
      );
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const result = await service.requestAccountDeletion(userId, now);

      expect(result.deletionScheduledFor).toEqual(scheduled);
      expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
        `Account closure payout failed: TypeError userRef=${userId.slice(-6)}`,
      );
      expect(JSON.stringify(errors.mock.calls)).not.toContain(userId);
      errors.mockRestore();
    });

    it('cancelAccountDeletion > never files a payout', async () => {
      findOneAndUpdate.mockResolvedValue({ deletion_requested_at: null });
      const payout = jest.fn();
      service.setAccountClosurePayout(payout);

      await service.cancelAccountDeletion(userId);

      expect(payout).not.toHaveBeenCalled();
    });

    // #5862 R-L6: asking to delete and then cancelling used to leave the
    // fee-free closure payout filed. The cancel now hands the member to the
    // closure payout's cancel (it rejects a still-unsent payout), after the
    // deletion is cleared.
    it('#5862: cancelAccountDeletion > runs the closure payout cancel once for this member, after the deletion is cleared', async () => {
      findOneAndUpdate.mockResolvedValue({ deletion_requested_at: null });
      const cancel = jest.fn().mockResolvedValue({ kind: 'rejected' });
      service.setAccountClosurePayoutCancel(cancel);

      await expect(service.cancelAccountDeletion(userId)).resolves.toEqual({
        cancelled: true,
      });

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith(userId);
      expect(findOneAndUpdate.mock.invocationCallOrder[0]).toBeLessThan(
        cancel.mock.invocationCallOrder[0],
      );
    });

    it('#5862: cancelAccountDeletion > given an erased account (nothing to restore) > then the closure payout is not touched', async () => {
      findOneAndUpdate.mockResolvedValue(null);
      const cancel = jest.fn();
      service.setAccountClosurePayoutCancel(cancel);

      await expect(service.cancelAccountDeletion(userId)).resolves.toEqual({
        cancelled: true,
      });

      expect(cancel).not.toHaveBeenCalled();
    });

    it('#5862: cancelAccountDeletion > given the closure payout cancel throws > then the deletion is still cancelled and the log carries userRef only', async () => {
      findOneAndUpdate.mockResolvedValue({ deletion_requested_at: null });
      service.setAccountClosurePayoutCancel(
        jest.fn().mockRejectedValue(new TypeError(`boom for ${userId}`)),
      );
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      await expect(service.cancelAccountDeletion(userId)).resolves.toEqual({
        cancelled: true,
      });

      expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
        `Account closure payout cancel failed: TypeError userRef=${userId.slice(-6)}`,
      );
      expect(JSON.stringify(errors.mock.calls)).not.toContain(userId);
      errors.mockRestore();
    });

    // #5862 review round 1, L-6: a cancel whose reject threw left the
    // closure payout filed with only an error log. The daily deletion run now
    // hands the night to the closure payout's sweep, which takes back every
    // still-unsent closure payout whose deletion was cancelled.
    it('#5862 L-6: given the closure payout cancel throws > then the next daily deletion run runs the closure payout sweep once', async () => {
      findOneAndUpdate.mockResolvedValue({ deletion_requested_at: null });
      service.setAccountClosurePayoutCancel(
        jest.fn().mockRejectedValue(new TypeError('boom')),
      );
      const sweep = jest.fn().mockResolvedValue({ found: 1, rejected: 1 });
      service.setAccountClosurePayoutSweep(sweep);
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      await service.cancelAccountDeletion(userId);
      expect(sweep).not.toHaveBeenCalled();
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([]) });

      await service.purgeDueAccountDeletions(new Date('2026-11-09T03:00:00Z'));

      expect(sweep).toHaveBeenCalledTimes(1);
      errors.mockRestore();
    });

    it('#5862 L-6: given the closure payout sweep throws > then the daily deletion run still erases the due accounts, and the log carries the error class only', async () => {
      service.setAccountClosurePayoutSweep(
        jest.fn().mockRejectedValue(new TypeError(`boom for ${userId}`)),
      );
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-1',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(purged).toBe(1);
      expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
        'Account closure payout sweep failed: TypeError',
      );
      expect(JSON.stringify(errors.mock.calls)).not.toContain(userId);
      errors.mockRestore();
    });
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
      revenuecat_app_user_id: 'rc-member-1',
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
      'rc-member-1',
    );
    expect(spendDataErasure.purgeForUser).toHaveBeenCalledWith(dueUser._id);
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
          email_linked_at: '',
          // #5724 slice 3.2: the undeliverable mark, which names the address
          // by its fingerprint, goes with the address.
          email_undeliverable_at: '',
          email_undeliverable_reason: '',
          email_undeliverable_fingerprint: '',
          email_undeliverable_cleared_at: '',
          mobile: '',
          membership_tier: '',
          revenuecat_app_user_id: '',
          verified_phone_e164: '',
          id_google: '',
          id_facebook: '',
          id_password: '',
          retired_password_uids: '',
          // #2803 — the phone logins' ids. Any not yet removed are queued.
          firebase_phone_uids: '',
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

  // Play Integrity v1 — verdict rows and nonce challenges are keyed to the
  // member. They carry no device identifier, but they are still a record of
  // this person's device checks and must not outlive the account.
  it('purgeDueAccountDeletions > given due accounts > then erases their Play Integrity verdicts and challenges', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-pi',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(playIntegrityData.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      playIntegrityData.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the Play Integrity purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-pi-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    playIntegrityData.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // #6834 step 2: the GoGoSpend routes are gone but its rows stay, so a
  // deleted member's Spend rows and Salt Edge customer are still erased. Which
  // rows go, and the Salt Edge revoke, are pinned by
  // spend-data-erasure.service.spec.ts; these pin that erasure calls it, and
  // that it is never skipped.
  it('purgeDueAccountDeletions > given due accounts > then erases their GoGoSpend rows before anonymizing', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-spend',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(spendDataErasure.purgeForUser).toHaveBeenCalledTimes(1);
    expect(spendDataErasure.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      spendDataErasure.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the GoGoSpend purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-spend-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    spendDataErasure.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
    expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
      `Spend diary purge failed for user ${dueUser._id.toHexString()} \u2014 retrying next run`,
    );
    errors.mockRestore();
  });

  it('purgeDueAccountDeletions > given no GoGoSpend erasure is provided > then the account is retried next run, never erased without it', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-spend-missing',
    };
    service = await compileService([], [SpendDataErasureService]);
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
    expect(errors.mock.calls.map((call) => String(call[0]))).toContain(
      `Spend diary purge failed for user ${dueUser._id.toHexString()} \u2014 retrying next run`,
    );
    expect(JSON.stringify(errors.mock.calls)).toContain(
      'SpendDataErasureService is not provided',
    );
    // The steps after it never ran for this account.
    expect(playIntegrityData.purgeForUser).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  // Saved shops and saved products are keyed to the member and must not
  // outlive the account. Which rows go (all of them) is pinned by
  // saved-items-member-data.service.spec.ts; this pins that erasure calls it.
  it('purgeDueAccountDeletions > given due accounts > then erases their saved shops and products before anonymizing', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-saved',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    savedItemsData.purgeForUser.mockResolvedValue({ items: 4 });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(savedItemsData.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      savedItemsData.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the saved items purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-saved-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    savedItemsData.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // In-app "GoGoCash updates": which updates reached the member and how far
  // they read the feed are keyed to them and must not outlive the account.
  it('purgeDueAccountDeletions > given due accounts > then erases their GoGoCash updates items and read cursor', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-updates',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(campaignInboxData.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      campaignInboxData.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the GoGoCash updates purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-updates-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    campaignInboxData.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // Daily Rewards: the member's check-in rows are keyed to them and must not
  // outlive the account. Which rows go (all of them) is pinned by
  // daily-checkin-member-data.service.spec.ts; this pins that erasure calls it.
  it('purgeDueAccountDeletions > given due accounts > then erases their Daily Rewards check-ins before anonymizing', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-daily-checkin',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    dailyCheckinData.purgeForUser.mockResolvedValue({ checkins: 3 });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(dailyCheckinData.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      dailyCheckinData.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the Daily Rewards purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-daily-checkin-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    dailyCheckinData.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // #2873 — Shop Now tap rows are keyed to the member. Their 90-day expiry is
  // retention, not erasure, so they must go with the account. Which rows go
  // (all of them) is pinned by tracking-tap-member-data.service.spec.ts.
  it('purgeDueAccountDeletions > given due accounts > then erases their tracking taps before anonymizing', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-tracking-tap',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    trackingTapData.purgeForUser.mockResolvedValue({ taps: 5 });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(trackingTapData.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(
      trackingTapData.purgeForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the tracking tap purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-tracking-tap-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    trackingTapData.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // #3478: the sign-in log (time, IP, User-Agent, any app build) expires
  // after 90 days, but expiry is retention, not erasure, so the rows go with
  // the account.
  // Which rows go (all of the member's) is pinned by
  // member-sign-in.service.spec.ts.
  it('purgeDueAccountDeletions > given due accounts > then erases their sign-in log before anonymizing', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-sign-in-log',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    memberSignIns.purgeForUser.mockResolvedValue({ signIns: 3 });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(memberSignIns.purgeForUser).toHaveBeenCalledWith(dueUser._id);
    expect(memberSignIns.purgeForUser.mock.invocationCallOrder[0]).toBeLessThan(
      updateOne.mock.invocationCallOrder[0],
    );
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the sign-in log purge fails > then the account is retried next run, not half-anonymized', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-sign-in-log-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    memberSignIns.purgeForUser.mockRejectedValue(
      new Error('mongo unreachable'),
    );

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(updateOne).not.toHaveBeenCalled();
    expect(purged).toBe(0);
  });

  // #3478 review L4: a sign-in in flight during the erasure can land its row
  // after the first purge, so the log is purged once more after the
  // anonymizing write. Best effort: a failure there undoes nothing.
  it('purgeDueAccountDeletions > given due accounts > then purges the sign-in log again after the anonymizing write', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-sign-in-log-late',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(memberSignIns.purgeForUser).toHaveBeenCalledTimes(2);
    expect(memberSignIns.purgeForUser).toHaveBeenNthCalledWith(2, dueUser._id);
    expect(
      memberSignIns.purgeForUser.mock.invocationCallOrder[1],
    ).toBeGreaterThan(updateOne.mock.invocationCallOrder[0]);
    expect(purged).toBe(1);
  });

  it('purgeDueAccountDeletions > given the second sign-in log purge fails > then the account still counts as erased', async () => {
    const dueUser = {
      _id: new Types.ObjectId(),
      id_firebase: 'firebase-uid-sign-in-log-late-fail',
    };
    find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
    memberSignIns.purgeForUser
      .mockResolvedValueOnce({ signIns: 1 })
      .mockRejectedValueOnce(new Error('mongo blip'));

    const purged = await service.purgeDueAccountDeletions(
      new Date('2026-08-11T00:00:00Z'),
    );

    expect(memberSignIns.purgeForUser).toHaveBeenCalledTimes(2);
    expect(updateOne).toHaveBeenCalled();
    expect(purged).toBe(1);
  });

  // #4273 review round 1, M1: an admin note written while the purge runs
  // can land after the inbox erasure step. The account is anonymized next
  // and never revisited, and the notes routes now refuse it, so the notes
  // are purged once more after the anonymizing write. Best effort, as the
  // second sign-in log purge.
  describe('customer inbox notes (#4273)', () => {
    let supportInbox: {
      deleteForUser: jest.Mock;
      deleteNotesForUser: jest.Mock;
    };

    beforeEach(async () => {
      supportInbox = {
        deleteForUser: jest.fn().mockResolvedValue(undefined),
        deleteNotesForUser: jest.fn().mockResolvedValue(0),
      };
      service = await compileService([
        { provide: SupportInboxService, useValue: supportInbox },
      ]);
    });

    it('purgeDueAccountDeletions > given due accounts > then purges the notes again after the anonymizing write', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-notes-late',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      const hex = dueUser._id.toHexString();
      expect(supportInbox.deleteForUser).toHaveBeenCalledWith(hex);
      expect(supportInbox.deleteNotesForUser).toHaveBeenCalledTimes(1);
      expect(supportInbox.deleteNotesForUser).toHaveBeenCalledWith(hex);
      expect(
        supportInbox.deleteForUser.mock.invocationCallOrder[0],
      ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
      expect(
        supportInbox.deleteNotesForUser.mock.invocationCallOrder[0],
      ).toBeGreaterThan(updateOne.mock.invocationCallOrder[0]);
      expect(purged).toBe(1);
    });

    it('purgeDueAccountDeletions > given the second notes purge fails > then the account still counts as erased', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-notes-late-fail',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      supportInbox.deleteNotesForUser.mockRejectedValueOnce(
        new Error('mongo blip'),
      );

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(supportInbox.deleteNotesForUser).toHaveBeenCalledTimes(1);
      expect(updateOne).toHaveBeenCalled();
      expect(purged).toBe(1);
    });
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

  // The uploaded avatar is a public object in profile-avatars. Blanking
  // avatar_url alone left the photo served at its URL after erasure.
  describe('uploaded avatar', () => {
    const AVATAR = `${MEDIA_BASE}/profile-avatars/1700000000000-me.jpg`;

    it('purgeDueAccountDeletions > given an uploaded avatar > then deletes that object before the anonymizing write', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-avatar',
        avatar_url: AVATAR,
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(storedMedia.deleteStoredInFolderStrict).toHaveBeenCalledTimes(1);
      expect(storedMedia.deleteStoredInFolderStrict).toHaveBeenCalledWith(
        AVATAR,
        'profile-avatars',
      );
      // Only another account pointing at the same object stops the delete.
      expect(exists).toHaveBeenCalledWith({
        _id: { $ne: dueUser._id },
        avatar_url: AVATAR,
      });
      expect(
        storedMedia.deleteStoredInFolderStrict.mock.invocationCallOrder[0],
      ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
      expect(updateOne.mock.calls[0][1].$set.avatar_url).toBe('');
      expect(purged).toBe(1);
    });

    it('purgeDueAccountDeletions > given the avatar delete fails > then the account is retried next run, not half-anonymized', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-avatar-fail',
        avatar_url: AVATAR,
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      storedMedia.deleteStoredInFolderStrict.mockRejectedValue(
        new Error('r2 unreachable'),
      );

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      // An anonymized row is never retried, so blanking avatar_url while the
      // object survives would leave it for good.
      expect(updateOne).not.toHaveBeenCalled();
      expect(purged).toBe(0);
    });

    it('purgeDueAccountDeletions > given an avatar that is not our own profile-avatars object > then nothing is deleted', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-line-avatar',
        // A LINE picture, then a slip of ours outside profile-avatars.
        avatar_url: 'https://profile.line-scdn.net/abc',
      };
      const slipUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-slip-avatar',
        avatar_url: `${MEDIA_BASE}/withdraw-slips/1700000000000-slip.png`,
      };
      find.mockReturnValue({
        exec: jest.fn().mockResolvedValue([dueUser, slipUser]),
      });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(storedMedia.deleteStoredInFolderStrict).not.toHaveBeenCalled();
      expect(purged).toBe(2);
    });

    it('purgeDueAccountDeletions > given another account points at the same avatar > then the object is left in place', async () => {
      // The key carries no owner, and avatar_url once took client-supplied
      // values, so a shared ref is not provably this member's own photo.
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-shared-avatar',
        avatar_url: AVATAR,
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      exists.mockResolvedValue({ _id: new Types.ObjectId() });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(storedMedia.deleteStoredInFolderStrict).not.toHaveBeenCalled();
      expect(updateOne.mock.calls[0][1].$set.avatar_url).toBe('');
      expect(purged).toBe(1);
    });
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

  /**
   * #2819 — conversion takes the ninety-day expiry off an invited friend's
   * visit rows and stamps the member's user id on them, and the forget screen
   * reaches only rows that are NOT converted. So nothing but account erasure
   * can remove a member's converted visits; without it they outlived the
   * account for good, against the notice's "deleted within 90 days of closure".
   */
  describe('purgeDueAccountDeletions > converted referral visits (#2819)', () => {
    let deleteManyReferralVisits: jest.Mock;

    beforeEach(async () => {
      deleteManyReferralVisits = jest
        .fn()
        .mockResolvedValue({ deletedCount: 0 });
      service = await compileService([
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: { deleteMany: deleteManyReferralVisits },
        },
      ]);
    });

    it('given a member with converted visits > then they are deleted by the member id, before the anonymizing write', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-visits',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(deleteManyReferralVisits).toHaveBeenCalledTimes(1);
      expect(deleteManyReferralVisits).toHaveBeenCalledWith({
        converted_user_id: dueUser._id,
      });
      // Stored as an ObjectId (referral-visit.schema.ts); a hex string would
      // match nothing and the rows would quietly survive.
      expect(
        deleteManyReferralVisits.mock.calls[0][0].converted_user_id,
      ).toBeInstanceOf(Types.ObjectId);
      expect(deleteManyReferralVisits.mock.invocationCallOrder[0]).toBeLessThan(
        updateOne.mock.invocationCallOrder[0],
      );
      expect(purged).toBe(1);
    });

    it('given an injected ReferralPort > then the purge goes through it, never the visit model (#6467 Part 7)', async () => {
      const deleteVisitsConvertedBy = jest.fn().mockResolvedValue(3);
      service = await compileService([
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: { deleteMany: deleteManyReferralVisits },
        },
        { provide: ReferralPort, useValue: { deleteVisitsConvertedBy } },
      ]);
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-visits-port',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(deleteVisitsConvertedBy).toHaveBeenCalledTimes(1);
      expect(deleteVisitsConvertedBy).toHaveBeenCalledWith(dueUser._id);
      expect(deleteManyReferralVisits).not.toHaveBeenCalled();
      expect(deleteVisitsConvertedBy.mock.invocationCallOrder[0]).toBeLessThan(
        updateOne.mock.invocationCallOrder[0],
      );
      expect(purged).toBe(1);
    });

    it('given other members and strangers in the collection > then only the visits converted to this member go, and a rerun deletes nothing more', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-visits-mine',
      };
      // A separate instance of the same id, as a read from Mongo would give.
      const mine = {
        view_id: 'view-a',
        converted_user_id: new Types.ObjectId(dueUser._id.toHexString()),
      };
      const mineOnAnotherInvite = {
        view_id: 'view-b',
        converted_user_id: new Types.ObjectId(dueUser._id.toHexString()),
      };
      const someoneElses = {
        view_id: 'view-c',
        converted_user_id: new Types.ObjectId(),
      };
      // Unconverted rows belong to the forget screen and the TTL, not here.
      const stranger = { view_id: 'view-a', expires_at: new Date() };
      let rows: Record<string, unknown>[] = [
        mine,
        mineOnAnotherInvite,
        someoneElses,
        stranger,
      ];
      deleteManyReferralVisits.mockImplementation(
        async (filter: Record<string, unknown>) => {
          const before = rows.length;
          rows = rows.filter((row) => !matchesMongoFilter(filter, row));
          return { deletedCount: before - rows.length };
        },
      );
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const first = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(rows).toEqual([someoneElses, stranger]);
      expect(first).toBe(1);

      // The same account again, as when a later night picks it back up.
      const second = await service.purgeDueAccountDeletions(
        new Date('2026-08-12T00:00:00Z'),
      );

      await expect(
        deleteManyReferralVisits.mock.results[1].value,
      ).resolves.toEqual({ deletedCount: 0 });
      expect(rows).toEqual([someoneElses, stranger]);
      expect(second).toBe(1);
    });

    it('given the visit purge fails > then the account is retried next run, not half-anonymized', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-visits-fail',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      deleteManyReferralVisits.mockRejectedValue(
        new Error('mongo unreachable'),
      );

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(updateOne).not.toHaveBeenCalled();
      expect(purged).toBe(0);
    });

    it('given no visit model is wired > then the rest of the erasure still completes', async () => {
      // The default construction leaves the optional model out.
      service = await compileService();
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-visits-absent',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(deleteManyReferralVisits).not.toHaveBeenCalled();
      expect(updateOne).toHaveBeenCalledTimes(1);
      expect(purged).toBe(1);
    });
  });

  /**
   * P-L2 (#5862): the notification ledger (`notificationdeliveries`) held
   * the member's notice history after erasure: which notices went out and
   * when, the in-app rows' amounts and shop names (`vars`), and keys that
   * can hold an email address (`security.email_changed` is keyed on the new
   * address). The admin Messages tab still listed it. The rows now go with
   * the account, before the anonymizing write, and once more after it.
   */
  describe('purgeDueAccountDeletions > notification ledger (P-L2, #5862)', () => {
    let deleteManyDeliveries: jest.Mock;

    beforeEach(async () => {
      deleteManyDeliveries = jest.fn().mockResolvedValue({ deletedCount: 0 });
      service = await compileService([
        {
          provide: getModelToken(NotificationDelivery.name),
          useValue: { deleteMany: deleteManyDeliveries },
        },
      ]);
    });

    it("given a member's notice rows, other members' rows and the address in a key > then only the member's rows go, before the anonymizing write, and a rerun deletes nothing more", async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-deliveries',
      };
      // Separate instances of the same id, as reads from Mongo would give.
      const emailChange = {
        user_id: new Types.ObjectId(dueUser._id.toHexString()),
        event_key: 'security.email_changed',
        channel: 'email',
        idempotency_key: `security.email_changed:email:email:${dueUser._id.toHexString()}:seeker@example.com`,
        status: 'sent',
      };
      const inApp = {
        user_id: new Types.ObjectId(dueUser._id.toHexString()),
        event_key: 'withdraw.completed',
        channel: 'in_app',
        idempotency_key: 'withdraw.completed:in_app:w-1',
        status: 'sent',
        vars: { amount: '120.00', currency: 'THB', merchant: 'Shop' },
      };
      const someoneElses = {
        user_id: new Types.ObjectId(),
        event_key: 'withdraw.completed',
        channel: 'in_app',
        idempotency_key: 'withdraw.completed:in_app:w-2',
        status: 'sent',
      };
      let rows: Record<string, unknown>[] = [emailChange, inApp, someoneElses];
      deleteManyDeliveries.mockImplementation(
        async (filter: Record<string, unknown>) => {
          const before = rows.length;
          rows = rows.filter((row) => !matchesMongoFilter(filter, row));
          return { deletedCount: before - rows.length };
        },
      );
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const first = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(rows).toEqual([someoneElses]);
      expect(JSON.stringify(rows)).not.toContain('seeker@example.com');
      expect(deleteManyDeliveries).toHaveBeenNthCalledWith(1, {
        user_id: dueUser._id,
      });
      // `user_id` is stored as an ObjectId; a hex string would match nothing
      // (it is a Mixed path, so Mongoose does not cast the filter).
      expect(deleteManyDeliveries.mock.calls[0][0].user_id).toBeInstanceOf(
        Types.ObjectId,
      );
      expect(deleteManyDeliveries.mock.invocationCallOrder[0]).toBeLessThan(
        updateOne.mock.invocationCallOrder[0],
      );
      expect(first).toBe(1);

      // The same account again, as when a later night picks it back up.
      const second = await service.purgeDueAccountDeletions(
        new Date('2026-08-12T00:00:00Z'),
      );
      expect(rows).toEqual([someoneElses]);
      expect(second).toBe(1);
    });

    it('given due accounts > then the ledger is purged again after the anonymizing write, for a notice that landed during the erasure', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-deliveries-late',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(deleteManyDeliveries).toHaveBeenCalledTimes(2);
      expect(deleteManyDeliveries).toHaveBeenNthCalledWith(2, {
        user_id: dueUser._id,
      });
      expect(deleteManyDeliveries.mock.invocationCallOrder[1]).toBeGreaterThan(
        updateOne.mock.invocationCallOrder[0],
      );
      expect(purged).toBe(1);
    });

    it('given the ledger purge fails > then the account is retried next run, not half-anonymized', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-deliveries-fail',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      deleteManyDeliveries.mockRejectedValue(new Error('mongo unreachable'));

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(updateOne).not.toHaveBeenCalled();
      expect(purged).toBe(0);
    });

    it('UserModule registers the ledger model, so the optional injection is never silently empty', () => {
      // By metadata: compiling the real module needs a live Mongo connection.
      const imports =
        (Reflect.getMetadata(MODULE_METADATA.IMPORTS, UserModule) as
          unknown[] | undefined) ?? [];
      const tokens = imports.flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
            (provider) => provider.provide,
          ) ?? [],
      );
      expect(tokens).toContain(getModelToken(NotificationDelivery.name));
    });

    it('given the second ledger purge fails > then the account still counts as erased', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-deliveries-late-fail',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      deleteManyDeliveries
        .mockResolvedValueOnce({ deletedCount: 2 })
        .mockRejectedValueOnce(new Error('mongo blip'));

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(deleteManyDeliveries).toHaveBeenCalledTimes(2);
      expect(updateOne).toHaveBeenCalled();
      expect(purged).toBe(1);
    });
  });

  /**
   * #5862 review round 1. R1-L3: a data export claim left by a crash
   * (`data-export-claim`, `_id` = the member id, the attempt's time) was
   * never deleted, and erasure did not touch it. Follow-up B: the member's
   * push devices (`pushdevices`, the push tokens), notification preferences
   * and pending push retries (`push_outbox`, the rendered notice text) stayed
   * after erasure, so a late notice still reached the devices. All go before
   * the anonymizing write, with the same retry rule as the ledger. R1-L4:
   * the purge log lines name the member by the last 6 characters of the id.
   */
  describe('purgeDueAccountDeletions > export claim and notification channels (#5862 review round 1)', () => {
    type Row = Record<string, unknown>;
    let claims: Row[];
    let devices: Row[];
    let preferences: Row[];
    let outbox: Row[];
    let deleteManyClaims: jest.Mock;
    let deleteManyDevices: jest.Mock;
    let deleteManyPreferences: jest.Mock;
    let deleteManyOutbox: jest.Mock;
    let deleteManyDeliveries: jest.Mock;

    const fakeDeleteMany = (rows: () => Row[], keep: (left: Row[]) => void) =>
      jest.fn(async (filter: Row) => {
        const before = rows();
        const left = before.filter((row) => !mongoFilterMatches(row, filter));
        keep(left);
        return { deletedCount: before.length - left.length };
      });

    beforeEach(async () => {
      claims = [];
      devices = [];
      preferences = [];
      outbox = [];
      deleteManyClaims = fakeDeleteMany(
        () => claims,
        (left) => (claims = left),
      );
      deleteManyDevices = fakeDeleteMany(
        () => devices,
        (left) => (devices = left),
      );
      deleteManyPreferences = fakeDeleteMany(
        () => preferences,
        (left) => (preferences = left),
      );
      deleteManyOutbox = fakeDeleteMany(
        () => outbox,
        (left) => (outbox = left),
      );
      deleteManyDeliveries = jest.fn().mockResolvedValue({ deletedCount: 0 });
      service = await compileService([
        {
          provide: getModelToken(DataExportClaim.name),
          useValue: { deleteMany: deleteManyClaims },
        },
        {
          provide: getModelToken(PushDevice.name),
          useValue: { deleteMany: deleteManyDevices },
        },
        {
          provide: getModelToken(NotificationPreference.name),
          useValue: { deleteMany: deleteManyPreferences },
        },
        {
          provide: getModelToken(PushOutbox.name),
          useValue: { deleteMany: deleteManyOutbox },
        },
        {
          provide: getModelToken(NotificationDelivery.name),
          useValue: { deleteMany: deleteManyDeliveries },
        },
      ]);
    });

    const dueAccount = (label: string) => ({
      _id: new Types.ObjectId(),
      id_firebase: `firebase-uid-${label}`,
    });
    // Separate instances of the same id, as reads from Mongo would give.
    const sameId = (id: Types.ObjectId) => new Types.ObjectId(id.toHexString());

    it("given the member's export claim, push devices, preferences and push retries beside other members' rows > then only the member's claim, devices, preferences and push retries of every status go, each before the anonymizing write, and a rerun deletes nothing more", async () => {
      const dueUser = dueAccount('channels');
      const other = new Types.ObjectId();
      const otherClaim = { _id: other, claimedAt: new Date(), token: 't2' };
      const otherDevice = { user_id: other, token: 'ExponentPushToken[other]' };
      const otherPreference = { user_id: other, push_enabled: true };
      const otherRetry = { user_id: other, status: 'retryable' };
      claims = [
        // Left by a crash 3 days before the erasure.
        {
          _id: sameId(dueUser._id),
          claimedAt: new Date('2026-08-08T00:00:00Z'),
          token: 'crashed',
        },
        otherClaim,
      ];
      devices = [
        { user_id: sameId(dueUser._id), token: 'ExponentPushToken[phone]' },
        { user_id: sameId(dueUser._id), token: 'web-push-endpoint' },
        otherDevice,
      ];
      preferences = [
        {
          user_id: sameId(dueUser._id),
          push_enabled: true,
          line_enabled: true,
        },
        otherPreference,
      ];
      outbox = [
        {
          user_id: sameId(dueUser._id),
          status: 'retryable',
          payload: { title: 'Withdrawal paid', body: '120.00 THB' },
        },
        { user_id: sameId(dueUser._id), status: 'leased' },
        // Settled: would wait out the consumer's 7-day retention.
        {
          user_id: sameId(dueUser._id),
          status: 'completed',
          completed_at: new Date('2026-08-10T00:00:00Z'),
        },
        // Gave up: the consumer never prunes it, and it keeps the notice text.
        {
          user_id: sameId(dueUser._id),
          status: 'quarantined',
          payload: { title: 'Cashback confirmed', body: '45.00 THB at Shop' },
          error_class: 'http_410',
        },
        otherRetry,
      ];
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const first = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(claims).toEqual([otherClaim]);
      expect(devices).toEqual([otherDevice]);
      expect(preferences).toEqual([otherPreference]);
      expect(outbox).toEqual([otherRetry]);
      for (const deleteMany of [
        deleteManyClaims,
        deleteManyDevices,
        deleteManyPreferences,
        deleteManyOutbox,
      ]) {
        // Stored as ObjectIds; a hex string would match nothing.
        const [filter] = deleteMany.mock.calls[0] as [Row];
        expect(filter._id ?? filter.user_id).toBeInstanceOf(Types.ObjectId);
        expect(deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
          updateOne.mock.invocationCallOrder[0],
        );
      }
      // The claim once; the channel rows once more after the write (R2-L2).
      expect(deleteManyClaims).toHaveBeenCalledTimes(1);
      expect(first).toBe(1);

      // The same account again, as when a later night picks it back up.
      const second = await service.purgeDueAccountDeletions(
        new Date('2026-08-12T00:00:00Z'),
      );
      expect(claims).toEqual([otherClaim]);
      expect(devices).toEqual([otherDevice]);
      expect(preferences).toEqual([otherPreference]);
      expect(outbox).toEqual([otherRetry]);
      expect(second).toBe(1);
    });

    it.each([
      ['export claim', () => deleteManyClaims],
      ['push devices', () => deleteManyDevices],
      ['notification preferences', () => deleteManyPreferences],
      ['push retries', () => deleteManyOutbox],
    ])(
      'given the %s delete fails > then the account is retried next run, not half-anonymized',
      async (_label, deleteMany) => {
        find.mockReturnValue({
          exec: jest.fn().mockResolvedValue([dueAccount('fail')]),
        });
        deleteMany().mockRejectedValueOnce(new Error('mongo unreachable'));
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        try {
          const purged = await service.purgeDueAccountDeletions(
            new Date('2026-08-11T00:00:00Z'),
          );
          expect(updateOne).not.toHaveBeenCalled();
          expect(purged).toBe(0);
        } finally {
          errors.mockRestore();
        }
      },
    );

    /**
     * #5862 review round 2, R2-L2: a device registration, a preference save
     * or a push retry from a dispatch that read the member before the
     * anonymizing write can land between the purge above and that write. The
     * account is disabled once written, so one more pass after the write
     * catches the row. Best effort, as the second ledger purge.
     */
    it('given a device, a preference and a push retry land during the erasure > then each is purged again after the anonymizing write', async () => {
      const dueUser = dueAccount('late-channels');
      const other = new Types.ObjectId();
      const otherDevice = { user_id: other, token: 'ExponentPushToken[other]' };
      const otherRetry = { user_id: other, status: 'retryable' };
      devices = [otherDevice];
      outbox = [otherRetry];
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      updateOne.mockImplementationOnce(async () => {
        // After the first purge, while the anonymizing write runs.
        devices.push({
          user_id: sameId(dueUser._id),
          token: 'ExponentPushToken[late]',
        });
        preferences.push({ user_id: sameId(dueUser._id), push_enabled: true });
        outbox.push({
          user_id: sameId(dueUser._id),
          status: 'retryable',
          payload: { title: 'Withdrawal paid', body: '120.00 THB' },
        });
        return { modifiedCount: 1 };
      });

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      expect(devices).toEqual([otherDevice]);
      expect(preferences).toEqual([]);
      expect(outbox).toEqual([otherRetry]);
      for (const deleteMany of [
        deleteManyDevices,
        deleteManyPreferences,
        deleteManyOutbox,
      ]) {
        expect(deleteMany).toHaveBeenCalledTimes(2);
        const [filter] = deleteMany.mock.calls[1] as [Row];
        expect(filter).toEqual({ user_id: dueUser._id });
        expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
        expect(deleteMany.mock.invocationCallOrder[1]).toBeGreaterThan(
          updateOne.mock.invocationCallOrder[0],
        );
      }
      expect(purged).toBe(1);
    });

    it.each([
      ['push device', () => deleteManyDevices],
      ['notification preference', () => deleteManyPreferences],
      ['push retry', () => deleteManyOutbox],
    ] as const)(
      'given the second %s delete fails > then the account still counts as erased, and the other second deletes still run',
      async (_label, failing) => {
        find.mockReturnValue({
          exec: jest.fn().mockResolvedValue([dueAccount('late-fail')]),
        });
        failing()
          .mockResolvedValueOnce({ deletedCount: 0 })
          .mockRejectedValueOnce(new Error('mongo blip'));
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        try {
          const purged = await service.purgeDueAccountDeletions(
            new Date('2026-08-11T00:00:00Z'),
          );
          expect(updateOne).toHaveBeenCalled();
          expect(purged).toBe(1);
          for (const deleteMany of [
            deleteManyDevices,
            deleteManyPreferences,
            deleteManyOutbox,
          ]) {
            expect(deleteMany).toHaveBeenCalledTimes(2);
          }
        } finally {
          errors.mockRestore();
        }
      },
    );

    it('UserModule registers the claim, push device, preference and push retry models, so the optional injections are never silently empty', () => {
      // By metadata: compiling the real module needs a live Mongo connection.
      const imports =
        (Reflect.getMetadata(MODULE_METADATA.IMPORTS, UserModule) as
          unknown[] | undefined) ?? [];
      const tokens = imports.flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
            (provider) => provider.provide,
          ) ?? [],
      );
      for (const name of [
        DataExportClaim.name,
        PushDevice.name,
        NotificationPreference.name,
        PushOutbox.name,
      ]) {
        expect(tokens).toContain(getModelToken(name));
      }
    });

    /** The log lines of the steps #5862 added, by their words. */
    const STEP_LINE =
      /notification ledger|export claim|push device|notification preference|push retr/i;

    it('given rows to purge > then every line those steps log names the member by the last 6 characters of the id, never the whole id (R1-L4)', async () => {
      const dueUser = dueAccount('log-lines');
      const hex = dueUser._id.toHexString();
      claims = [
        { _id: sameId(dueUser._id), claimedAt: new Date(), token: 't' },
      ];
      devices = [{ user_id: sameId(dueUser._id), token: 'device' }];
      preferences = [{ user_id: sameId(dueUser._id), push_enabled: true }];
      outbox = [{ user_id: sameId(dueUser._id), status: 'retryable' }];
      deleteManyDeliveries
        .mockResolvedValueOnce({ deletedCount: 3 })
        .mockResolvedValueOnce({ deletedCount: 1 });
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      const logs = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      let lines: string[];
      try {
        await service.purgeDueAccountDeletions(
          new Date('2026-08-11T00:00:00Z'),
        );
        lines = logs.mock.calls
          .map(([message]) => String(message))
          .filter((message) => STEP_LINE.test(message));
      } finally {
        logs.mockRestore();
      }

      // The ledger twice, the claim, devices, preferences and retries.
      expect(lines).toHaveLength(6);
      for (const line of lines) {
        expect(line).toContain(`userRef=${hex.slice(-6)}`);
        expect(line).not.toContain(hex);
      }
    });

    // Every row names which call fails: jest reads a test function with more
    // parameters than its row has values as one that takes `done`.
    it.each([
      ['the first ledger purge', () => deleteManyDeliveries, 'first'],
      ['the late ledger purge', () => deleteManyDeliveries, 'second'],
      ['the export claim delete', () => deleteManyClaims, 'first'],
      ['the push device delete', () => deleteManyDevices, 'first'],
      ['the preference delete', () => deleteManyPreferences, 'first'],
      ['the push retry delete', () => deleteManyOutbox, 'first'],
      // R2-L2: the deletes repeated after the anonymizing write.
      ['the late push device delete', () => deleteManyDevices, 'second'],
      ['the late preference delete', () => deleteManyPreferences, 'second'],
      ['the late push retry delete', () => deleteManyOutbox, 'second'],
    ] as const)(
      'given %s fails > then its error line names the member by the last 6 characters, never the whole id (R1-L4)',
      async (_label, deleteMany, which) => {
        const dueUser = dueAccount('error-lines');
        const hex = dueUser._id.toHexString();
        if (which === 'second') {
          deleteMany()
            .mockResolvedValueOnce({ deletedCount: 0 })
            .mockRejectedValueOnce(new Error('mongo blip'));
        } else {
          deleteMany().mockRejectedValueOnce(new Error('mongo unreachable'));
        }
        find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        let lines: string[];
        try {
          await service.purgeDueAccountDeletions(
            new Date('2026-08-11T00:00:00Z'),
          );
          lines = errors.mock.calls
            .map(([message]) => String(message))
            .filter((message) => STEP_LINE.test(message));
        } finally {
          errors.mockRestore();
        }

        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain(`userRef=${hex.slice(-6)}`);
        expect(lines[0]).not.toContain(hex);
      },
    );
  });

  describe('purgeDueAccountDeletions > sign-in identities (#4644)', () => {
    let identityRows: Record<string, unknown>[];
    let deleteManyIdentities: jest.Mock;
    let deleteManyReferralVisits: jest.Mock;

    /** Mongo equality: an ObjectId never equals its hex string, or the reverse. */
    const sameValue = (stored: unknown, wanted: unknown) =>
      wanted instanceof Types.ObjectId
        ? stored instanceof Types.ObjectId && stored.equals(wanted)
        : stored === wanted;
    const matchesIdentityFilter = (
      row: Record<string, unknown>,
      filter: Record<string, unknown>,
    ) =>
      Object.entries(filter).every(([key, condition]) =>
        condition !== null &&
        typeof condition === 'object' &&
        !(condition instanceof Types.ObjectId) &&
        '$in' in condition
          ? (condition as { $in: unknown[] }).$in.some((value) =>
              sameValue(row[key], value),
            )
          : sameValue(row[key], condition),
      );

    beforeEach(async () => {
      identityRows = [];
      deleteManyIdentities = jest.fn(
        async (filter: Record<string, unknown>) => {
          const before = identityRows.length;
          identityRows = identityRows.filter(
            (row) => !matchesIdentityFilter(row, filter),
          );
          return { deletedCount: before - identityRows.length };
        },
      );
      deleteManyReferralVisits = jest
        .fn()
        .mockResolvedValue({ deletedCount: 0 });
      service = await compileService([
        {
          provide: UserIdentityService,
          // The real service over a fake model, so its filter is what runs.
          useValue: new UserIdentityService(
            new MongoUserIdentityAdapter({
              deleteMany: deleteManyIdentities,
            } as never),
          ),
        },
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: { deleteMany: deleteManyReferralVisits },
        },
      ]);
    });

    it('given a member with active, released and hex-keyed rows > then every row of theirs is deleted before the anonymizing write, other members keep theirs, and a rerun deletes nothing more', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: `minipay:0x${'a'.repeat(40)}`,
        address: `0x${'a'.repeat(40)}`,
      };
      const someoneElses = {
        user_id: new Types.ObjectId(),
        provider: 'minipay',
        external_user_id: `0x${'c'.repeat(40)}`,
        released: false,
      };
      identityRows = [
        // The wallet the member signed up with: still active, so with the
        // read canary on it signed in to the erased account.
        {
          user_id: new Types.ObjectId(dueUser._id.toHexString()),
          provider: 'minipay',
          external_user_id: `0x${'a'.repeat(40)}`,
          released: false,
        },
        // A wallet the member unlinked earlier: released, but it still names
        // the wallet next to the account.
        {
          user_id: new Types.ObjectId(dueUser._id.toHexString()),
          provider: 'minipay',
          external_user_id: `0x${'b'.repeat(40)}`,
          released: true,
        },
        // user_id is a Mixed path (#2867): a row stored with the hex id.
        {
          user_id: dueUser._id.toHexString(),
          provider: 'line',
          external_user_id: 'U-line-erased',
          released: false,
        },
        someoneElses,
      ];
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });

      const first = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      // On main the erasure never touched user_identities.
      expect(identityRows).toEqual([someoneElses]);
      expect(deleteManyIdentities.mock.invocationCallOrder[0]).toBeLessThan(
        updateOne.mock.invocationCallOrder[0],
      );
      // The purge is the last step before the anonymize: it runs after the
      // referral-visit delete (the step before it), so a sign-in has the
      // shortest window to re-link a row.
      expect(deleteManyReferralVisits.mock.invocationCallOrder[0]).toBeLessThan(
        deleteManyIdentities.mock.invocationCallOrder[0],
      );
      expect(first).toBe(1);

      // The same account again, as when a later night picks it back up.
      const second = await service.purgeDueAccountDeletions(
        new Date('2026-08-12T00:00:00Z'),
      );

      await expect(deleteManyIdentities.mock.results[1].value).resolves.toEqual(
        { deletedCount: 0 },
      );
      expect(identityRows).toEqual([someoneElses]);
      expect(second).toBe(1);
    });

    it('given the sign-in identity purge fails > then the account is retried next run, not half-anonymized', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'firebase-uid-identities-fail',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      deleteManyIdentities.mockRejectedValue(new Error('mongo unreachable'));

      const purged = await service.purgeDueAccountDeletions(
        new Date('2026-08-11T00:00:00Z'),
      );

      // The purge was reached and failed; an earlier step did not stop the run.
      expect(deleteManyIdentities).toHaveBeenCalledTimes(1);
      expect(updateOne).not.toHaveBeenCalled();
      expect(purged).toBe(0);
    });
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
      email_linked_at: '',
      email_undeliverable_at: '',
      email_undeliverable_reason: '',
      email_undeliverable_fingerprint: '',
      email_undeliverable_cleared_at: '',
      mobile: '',
      membership_tier: '',
      revenuecat_app_user_id: '',
      verified_phone_e164: '',
      id_google: '',
      id_facebook: '',
      id_password: '',
      retired_password_uids: '',
      firebase_phone_uids: '',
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

    it('given a live account queued its old password login and signs in with it again > then the retry leaves it and stops queueing it (#3664)', async () => {
      const live = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_U77',
        id_password: 'pw-back',
        firebase_uids_pending_delete: ['pw-back'],
      };
      users({ pending: [live] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(updateOne).toHaveBeenCalledWith(
        { _id: live._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    it('PIN: given a live account queued the old password login of a changed email > then the retry removes it at Google and clears the marker (#3664)', async () => {
      const live = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_U78',
        id_password: 'pw-new',
        firebase_uids_pending_delete: ['pw-old'],
      };
      users({ pending: [live] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).toHaveBeenCalledWith('pw-old');
      expect(deleteFirebaseUser).not.toHaveBeenCalledWith('pw-new');
      expect(updateOne).toHaveBeenCalledWith(
        { _id: live._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
          },
        },
      );
    });

    it('reads the login fields of each queued row, so it can tell its own logins (#3664)', async () => {
      users({});

      await service.purgeDueAccountDeletions(new Date());

      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ $or: expect.any(Array) }),
        expect.objectContaining({
          id_firebase: 1,
          id_google: 1,
          id_facebook: 1,
          id_password: 1,
        }),
      );
    });

    it('given an erasure runs while a login an email change queued is still waiting > then that login stays queued when Google fails (#3664)', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_U79',
        id_password: 'pw-new',
        firebase_uids_pending_delete: ['pw-old'],
      };
      users({ due: [dueUser] });
      deleteFirebaseUser.mockRejectedValue(
        new Error('Could not load the default credentials'),
      );

      await service.purgeDueAccountDeletions(new Date());

      expect(updateOne).toHaveBeenCalledWith(
        { _id: dueUser._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            firebase_uids_pending_delete: ['pw-new', 'pw-old'],
          }),
        }),
        { strict: false },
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
      const oldAuth = {
        deleteUser: oldProjectDelete,
        getUser: jest.fn(async (uid: string) => ({ uid })),
      };
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'ready',
        auth: oldAuth,
      });
      const notInCurrentProject = Object.assign(new Error('no user'), {
        code: 'auth/user-not-found',
      });
      deleteFirebaseUser.mockRejectedValue(notInCurrentProject);
      findFirebaseUser.mockRejectedValue(notInCurrentProject);
      const dueUser = { _id: new Types.ObjectId(), id_firebase: 'uid-old' };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(oldProjectDelete).toHaveBeenCalledWith('uid-old');
      expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
        'firebase_uids_pending_delete',
      );
    });

    it('given the old project cannot remove it either > then the login is queued, not counted as gone', async () => {
      const oldAuth = {
        deleteUser: jest.fn().mockRejectedValue(new Error('no credential')),
        getUser: jest.fn(async (uid: string) => ({ uid })),
      };
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'ready',
        auth: oldAuth,
      });
      const notInCurrentProject = Object.assign(new Error('no user'), {
        code: 'auth/user-not-found',
      });
      deleteFirebaseUser.mockRejectedValue(notInCurrentProject);
      findFirebaseUser.mockRejectedValue(notInCurrentProject);
      const dueUser = { _id: new Types.ObjectId(), id_firebase: 'uid-old' };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(
        updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
      ).toEqual(['uid-old']);
    });

    /**
     * GGC-774: secondary project id is often on the API for token verify, but
     * FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON may be unset on the worker.
     * Primary auth/user-not-found must NOT clear the queue — the login may
     * still live on cutover.
     */
    it('given secondary project configured without key and primary says not-found > then pending stays with secondary_credential_missing', async () => {
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'missing_credential',
      });
      const notFound = Object.assign(new Error('no user'), {
        code: 'auth/user-not-found',
      });
      deleteFirebaseUser.mockRejectedValue(notFound);
      findFirebaseUser.mockRejectedValue(notFound);
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-may-be-on-cutover'],
      };
      users({ pending: [erased] });
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errorSpy.mock.calls);
      errorSpy.mockRestore();
      expect(logged).toContain(String(erased._id));
      expect(logged).toContain('reason=secondary_credential_missing');
      expect(updateOne).not.toHaveBeenCalled();
    });

    /**
     * #6912 fix round 1 (M2): the deferral in removeFirebaseLogin on its own.
     * Both callers ask numberOnLogin first, and it throws when the primary
     * project does not have the login, so the step above is held by that
     * throw before removeFirebaseLogin runs. Here the primary project still
     * has the login when it is checked (it holds no number) and has lost it
     * by the time deleteUser runs, so only the deferral can keep it queued.
     */
    it('given secondary project configured without key, the primary finds the login but deleteUser says not-found > then the deferral keeps the marker', async () => {
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'missing_credential',
      });
      findFirebaseUser.mockResolvedValue({ uid: 'uid-gone-from-primary' });
      deleteFirebaseUser.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-gone-from-primary'],
      };
      users({ pending: [erased] });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      let logged = '';
      try {
        await service.purgeDueAccountDeletions(new Date());
      } finally {
        logged = JSON.stringify(errorSpy.mock.calls);
        errorSpy.mockRestore();
      }

      // The order the step promises: found by getUser, then not found by
      // deleteUser, and the cutover project asked once, by the deferral.
      expect(findFirebaseUser).toHaveBeenCalledWith('uid-gone-from-primary');
      expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-gone-from-primary');
      expect(resolvePrivilegedSecondaryAdminAuth).toHaveBeenCalledTimes(1);
      expect(logged).toMatch(
        /Firebase login removal deferred for user \S+ reason=secondary_credential_missing/,
      );
      expect(logged).not.toContain('Could not check who else uses');
      // The marker stays: the row is never written, so nothing is $unset.
      expect(updateOne).not.toHaveBeenCalled();
      // The login still counts as waiting tonight. No Cause row: only a
      // missing primary key sets one.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch.mock.calls[0][0].vars).toEqual({
        count: '0',
        loginsPending: '1',
        occurredAt: expect.any(String),
      });
    });

    it('given no secondary project at all and primary says not-found > then the pending login is cleared as already gone', async () => {
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'none',
      });
      const notFound = Object.assign(new Error('no user'), {
        code: 'auth/user-not-found',
      });
      deleteFirebaseUser.mockRejectedValue(notFound);
      findFirebaseUser.mockRejectedValue(notFound);
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-already-gone'],
      };
      users({ pending: [erased] });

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

    it('given a pending phone lookup and primary says not-found with no secondary project > then the phone marker is cleared', async () => {
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'none',
      });
      findFirebaseUserByPhone.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      const erased = {
        _id: new Types.ObjectId(),
        firebase_phones_pending_lookup: ['+66812345678'],
      };
      users({ pending: [erased] });

      await service.purgeDueAccountDeletions(new Date());

      expect(updateOne).toHaveBeenCalledWith(
        { _id: erased._id },
        {
          $unset: {
            firebase_uids_pending_delete: '',
            firebase_uid_pending_delete: '',
            firebase_phones_pending_lookup: '',
          },
        },
      );
    });

    it('given the live-account check fails with app/invalid-credential > then the log carries the member id and that reason code', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-cred'],
      };
      users({ pending: [erased] });
      findFirebaseUser.mockRejectedValue(
        Object.assign(new Error('no key'), {
          code: 'app/invalid-credential',
        }),
      );
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errorSpy.mock.calls);
      errorSpy.mockRestore();
      expect(logged).toContain(String(erased._id));
      expect(logged).toContain('reason=app/invalid-credential');
      expect(updateOne).not.toHaveBeenCalled();
    });

    it('given pending removals and the privileged credential is unset > then items stay pending, Firebase is not called, and the alert carries missing_credential', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      const erased = {
        _id: new Types.ObjectId(),
        firebase_uids_pending_delete: ['uid-x'],
      };
      users({ pending: [erased] });
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errorSpy.mock.calls);
      errorSpy.mockRestore();
      expect(logged).toContain('reason=missing_credential');
      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(findFirebaseUser).not.toHaveBeenCalled();
      expect(updateOne).not.toHaveBeenCalled();
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.account.erasure_incomplete',
          vars: expect.objectContaining({ reason: 'missing_credential' }),
        }),
      );
    });

    // #6912 fix round 1 (L1): the soft-skip counts every kind of marker into
    // tonight's alert. A row holding only phone lookups, or only the legacy
    // single marker, is still a login waiting to be removed.
    it.each<[string, Record<string, unknown>, string]>([
      [
        'only phone lookups',
        { firebase_phones_pending_lookup: ['+66812345678', '+66898765432'] },
        '2',
      ],
      [
        'only the legacy single marker',
        { firebase_uid_pending_delete: 'uid-legacy-only' },
        '1',
      ],
    ])(
      'given an erased account with %s pending and the privileged credential is unset > then the alert counts them in loginsPending',
      async (_kind, markers, loginsPending) => {
        (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
        users({ pending: [{ _id: new Types.ObjectId(), ...markers }] });
        const errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);

        try {
          await service.purgeDueAccountDeletions(new Date());
        } finally {
          errorSpy.mockRestore();
        }

        expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(updateOne).not.toHaveBeenCalled();
        expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
        expect(opsAlerts.dispatch.mock.calls[0][0].vars).toEqual({
          count: '0',
          loginsPending,
          occurredAt: expect.any(String),
          reason: 'missing_credential',
        });
      },
    );

    // #6912 fix round 1 (L1): each soft-skip ERROR line needs something to
    // skip. Without a key, a night with nothing pending and nothing due
    // writes no ERROR line and sends no alert.
    it('given nothing pending and nothing due while the privileged credential is unset > then no ERROR line and no alert', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      users({});
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      let logged = '';
      try {
        await service.purgeDueAccountDeletions(new Date());
      } finally {
        logged = JSON.stringify(errorSpy.mock.calls);
        errorSpy.mockRestore();
      }

      expect(logged).not.toContain('Firebase login removal skipped');
      expect(logged).toBe('[]');
      expect(opsAlerts.dispatch).not.toHaveBeenCalled();
    });

    // The other side of the due-path guard: with the key set, a night whose
    // login removal fails reports the failure, never a skip and its Cause.
    it('given a due erasure with the privileged credential set whose login removal fails > then no skip line and no Cause in the alert', async () => {
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-due-keyed',
      };
      users({ due: [dueUser] });
      deleteFirebaseUser.mockRejectedValue(new Error('firebase down'));
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      let logged = '';
      try {
        await service.purgeDueAccountDeletions(new Date());
      } finally {
        logged = JSON.stringify(errorSpy.mock.calls);
        errorSpy.mockRestore();
      }

      expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-due-keyed');
      // The answer first: the alert counts the queued login, with no Cause.
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch.mock.calls[0][0].vars).toEqual({
        count: '0',
        loginsPending: '1',
        occurredAt: expect.any(String),
      });
      expect(logged).toContain('Firebase login removal failed for user');
      expect(logged).not.toContain('Firebase login removal skipped');
    });

    it('given a due erasure soft-skips without a key > then Firebase is not called and the alert Cause is missing_credential', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-due-main',
      };
      users({ due: [dueUser] });
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      const purged = await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errorSpy.mock.calls);
      errorSpy.mockRestore();
      expect(purged).toBe(1);
      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(findFirebaseUser).not.toHaveBeenCalled();
      expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
      expect(logged).toContain('reason=missing_credential');
      expect(updateOne).toHaveBeenCalledWith(
        { _id: dueUser._id },
        expect.objectContaining({
          $set: expect.objectContaining({
            anonymized_at: expect.any(Date),
            firebase_uids_pending_delete: ['uid-due-main'],
          }),
        }),
        { strict: false },
      );
      expect(opsAlerts.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'ops.account.erasure_incomplete',
          vars: expect.objectContaining({ reason: 'missing_credential' }),
        }),
      );
    });

    // #6834 step 2 with this soft-skip: only the Firebase login removal is
    // skipped without the key. The member's GoGoSpend rows and Salt Edge
    // customer are still erased, before the anonymizing write, and the
    // erasure still refuses to run without that step.
    it('given a due erasure soft-skips without a key > then its GoGoSpend rows are still erased before anonymizing', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-due-spend',
      };
      users({ due: [dueUser] });
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const purged = await service.purgeDueAccountDeletions(new Date());

      errors.mockRestore();
      expect(purged).toBe(1);
      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      expect(spendDataErasure.purgeForUser).toHaveBeenCalledTimes(1);
      expect(spendDataErasure.purgeForUser).toHaveBeenCalledWith(dueUser._id);
      expect(
        spendDataErasure.purgeForUser.mock.invocationCallOrder[0],
      ).toBeLessThan(updateOne.mock.invocationCallOrder[0]);
    });

    it('given a due erasure soft-skips without a key and no GoGoSpend erasure is provided > then the account is retried next run, never erased without it', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      service = await compileService([], [SpendDataErasureService]);
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-due-spend-missing',
      };
      users({ due: [dueUser] });
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const purged = await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errors.mock.calls);
      errors.mockRestore();
      expect(purged).toBe(0);
      expect(updateOne).not.toHaveBeenCalled();
      expect(logged).toContain(
        `Spend diary purge failed for user ${dueUser._id.toHexString()}`,
      );
      expect(logged).toContain('SpendDataErasureService is not provided');
      expect(logged).toContain('reason=missing_credential');
      expect(deleteFirebaseUser).not.toHaveBeenCalled();
    });

    it('given a due erasure soft-skips with pre-queued uids and a legacy marker > then all stay queued (#3664)', async () => {
      (hasFirebasePrivilegedCredential as jest.Mock).mockReturnValue(false);
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_Usoft',
        id_password: 'pw-new',
        firebase_uids_pending_delete: ['pw-old-email-change'],
        firebase_uid_pending_delete: 'uid-legacy-marker',
        firebase_phones_pending_lookup: ['+66811112222'],
        verified_phone_e164: '+66899998888',
      };
      users({ due: [dueUser] });

      await service.purgeDueAccountDeletions(new Date());

      expect(deleteFirebaseUser).not.toHaveBeenCalled();
      const queued = updateOne.mock.calls[0][1].$set
        .firebase_uids_pending_delete as string[];
      expect(queued.sort()).toEqual(
        ['pw-new', 'pw-old-email-change', 'uid-legacy-marker'].sort(),
      );
      expect(
        updateOne.mock.calls[0][1].$set.firebase_phones_pending_lookup.sort(),
      ).toEqual(['+66811112222', '+66899998888'].sort());
    });

    it('given a due erasure phone lookup hits secondary_credential_missing > then the number stays pending', async () => {
      (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
        status: 'missing_credential',
      });
      findFirebaseUserByPhone.mockRejectedValue(
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' }),
      );
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'line_Uphone',
        verified_phone_e164: '+66812345678',
        firebase_phones_pending_lookup: ['+66800001111'],
      };
      users({ due: [dueUser] });
      const errorSpy = jest.spyOn(Logger.prototype, 'error');

      await service.purgeDueAccountDeletions(new Date());

      const logged = JSON.stringify(errorSpy.mock.calls);
      errorSpy.mockRestore();
      expect(logged).toContain('reason=secondary_credential_missing');
      expect(
        updateOne.mock.calls[0][1].$set.firebase_phones_pending_lookup.sort(),
      ).toEqual(['+66800001111', '+66812345678'].sort());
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

    /**
     * #2803 — every phone check in the app (Profile, sign-in to an account
     * made with another method) signs in to Firebase as a login of its own,
     * which holds the phone number. Until #2803 none of their ids were kept,
     * and erasure cleared the number, the only way to find them again.
     */
    describe('phone logins (#2803)', () => {
      const phone = '+66812345678';
      const notFound = () =>
        Object.assign(new Error('no user'), { code: 'auth/user-not-found' });

      it('given a phone login kept on the account > then it is removed with the others', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          firebase_phone_uids: ['uid-phone-a', 'uid-phone-b'],
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(
          deleteFirebaseUser.mock.calls.map(([uid]) => uid).sort(),
        ).toEqual(['uid-phone-a', 'uid-phone-b']);
        expect(updateOne.mock.calls[0][1].$unset).toHaveProperty(
          'firebase_phone_uids',
        );
      });

      it('given a verified phone whose login was never kept > then the login is found by the number and removed', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-main',
          verified_phone_e164: phone,
        };
        users({ due: [dueUser] });
        // The account being erased holds the number itself; that must not
        // count as a live account holding it.
        usersCollection([dueUser]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        findFirebaseUser.mockResolvedValue({
          uid: 'uid-phone',
          phoneNumber: phone,
        });

        const purged = await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).toHaveBeenCalledWith(phone);
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-google-main');
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
        const [, update] = updateOne.mock.calls[0];
        expect(update.$set).not.toHaveProperty('firebase_uids_pending_delete');
        expect(update.$set).not.toHaveProperty(
          'firebase_phones_pending_lookup',
        );
        expect(update.$unset).toHaveProperty('verified_phone_e164');
        expect(purged).toBe(1);
      });

      it('given the phone login found by number is the main login > then it is removed once', async () => {
        // An account made by phone sign-in holds that login in id_firebase.
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-phone',
          verified_phone_e164: phone,
        };
        users({ due: [dueUser] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledTimes(1);
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
      });

      /**
       * #2798 — a number checked on an old build has its own login in the old
       * (cutover) project, under a different id.
       */
      it('given the old project also holds a login for the number > then that one is removed from the old project', async () => {
        const oldProjectDelete = jest.fn().mockResolvedValue(undefined);
        const oldProjectFind = jest
          .fn()
          .mockResolvedValue({ uid: 'uid-phone-old' });
        const oldAuth = {
          deleteUser: oldProjectDelete,
          getUserByPhoneNumber: oldProjectFind,
          getUser: jest.fn(async (uid: string) => ({ uid })),
        };
        (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
          status: 'ready',
          auth: oldAuth,
        });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone-new' });
        deleteFirebaseUser.mockImplementation(async (uid: string) => {
          if (uid === 'uid-phone-old') throw notFound();
        });
        findFirebaseUser.mockImplementation(async (uid: string) => {
          if (uid === 'uid-phone-old') throw notFound();
          return { uid };
        });
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          verified_phone_e164: phone,
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(oldProjectFind).toHaveBeenCalledWith(phone);
        // Starting the old project's app first would stop the default app
        // from ever starting in this process.
        expect(
          (getAdminAuth as jest.Mock).mock.invocationCallOrder[0],
        ).toBeLessThan(
          (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mock
            .invocationCallOrder[0],
        );
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone-new');
        expect(oldProjectDelete).toHaveBeenCalledWith('uid-phone-old');
        const [, update] = updateOne.mock.calls[0];
        expect(update.$set).not.toHaveProperty('firebase_uids_pending_delete');
        expect(update.$set).not.toHaveProperty(
          'firebase_phones_pending_lookup',
        );
      });

      it('given Google cannot be asked who holds the number > then our data is still erased and only the number is held for the next run', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          verified_phone_e164: phone,
          mobile: phone,
        };
        users({ due: [dueUser] });
        // An error that carries the number must not carry it into a log.
        findFirebaseUserByPhone.mockRejectedValue(
          Object.assign(new Error(`lookup failed for ${phone}`), {
            code: 'auth/internal-error',
          }),
        );
        const logged = [
          jest.spyOn(Logger.prototype, 'error'),
          jest.spyOn(Logger.prototype, 'warn'),
        ];

        const purged = await service.purgeDueAccountDeletions(new Date());

        for (const spy of logged) {
          expect(JSON.stringify(spy.mock.calls)).not.toContain('812345678');
          spy.mockRestore();
        }
        // Never skipped on Google's account: that is what left every byte of
        // a person's data in place every night before #2781.
        expect(deleteManyWithdrawMethods).toHaveBeenCalledWith({
          user_id: dueUser._id,
        });
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-main');
        const [, update] = updateOne.mock.calls[0];
        expect(update.$set.firebase_phones_pending_lookup).toEqual([phone]);
        expect(update.$set).not.toHaveProperty('firebase_uids_pending_delete');
        expect(update.$unset).toEqual(
          expect.objectContaining({ mobile: '', verified_phone_e164: '' }),
        );
        expect(purged).toBe(1);
      });

      it('given the old project cannot be asked but the current one found a login > then that login is removed and the number is still held', async () => {
        (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
          status: 'ready',
          auth: {
            deleteUser: jest.fn(),
            getUserByPhoneNumber: jest
              .fn()
              .mockRejectedValue(new Error('no credential')),
          },
        });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone-new' });
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          verified_phone_e164: phone,
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone-new');
        expect(
          updateOne.mock.calls[0][1].$set.firebase_phones_pending_lookup,
        ).toEqual([phone]);
      });

      it('given the login found by number cannot be removed > then its id is queued like any other login and the number is not kept', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          verified_phone_e164: phone,
        };
        users({ due: [dueUser] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        deleteFirebaseUser.mockRejectedValue(new Error('firebase down'));

        await service.purgeDueAccountDeletions(new Date());

        const [, update] = updateOne.mock.calls[0];
        expect(update.$set.firebase_uids_pending_delete).toEqual(['uid-phone']);
        expect(update.$set).not.toHaveProperty(
          'firebase_phones_pending_lookup',
        );
      });

      it('given another live account signs in with the phone login > then it is left alone and not queued', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          verified_phone_e164: phone,
        };
        const otherAccount = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-phone',
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, otherAccount]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });

        const purged = await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-main');
        expect(deleteFirebaseUser).not.toHaveBeenCalledWith('uid-phone');
        expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
          'firebase_uids_pending_delete',
        );
        expect(purged).toBe(1);
      });

      /**
       * `firebase_phone_uids` is history, not a sign-in. It only grows, and a
       * number can move to another account, which then gets the same login
       * from Firebase. Another account listing a login says nothing about who
       * uses it now.
       */
      it('given another live account once kept the login but no longer holds its number > then it is still removed', async () => {
        // B verified the number first, then changed it. A verified the freed
        // number and Firebase handed back the same login.
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-a',
          verified_phone_e164: phone,
        };
        const earlierHolder = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-b',
          verified_phone_e164: '+66899999999',
          firebase_phone_uids: ['uid-phone'],
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, earlierHolder]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        findFirebaseUser.mockResolvedValue({
          uid: 'uid-phone',
          phoneNumber: phone,
        });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
        expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
          'firebase_uids_pending_delete',
        );
      });

      it('given an account made by phone sign-in whose login another account once kept > then its main login is still removed', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-phone',
          verified_phone_e164: phone,
        };
        const earlierHolder = {
          _id: new Types.ObjectId(),
          verified_phone_e164: '+66899999999',
          firebase_phone_uids: ['uid-phone'],
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, earlierHolder]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        findFirebaseUser.mockResolvedValue({
          uid: 'uid-phone',
          phoneNumber: phone,
        });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
      });

      it.each(['verified_phone_e164', 'mobile'])(
        'given a kept phone login whose number a live account holds in %s now > then it is left alone and not queued',
        async (field) => {
          // The erased account changed its number, and someone verified the
          // old one since. Firebase keeps one login per number, so that
          // login is how they sign in now.
          const oldNumber = '+66899999999';
          const dueUser = {
            _id: new Types.ObjectId(),
            id_firebase: 'uid-main',
            verified_phone_e164: phone,
            firebase_phone_uids: ['uid-old-number'],
          };
          const newHolder = { _id: new Types.ObjectId(), [field]: oldNumber };
          users({ due: [dueUser] });
          usersCollection([dueUser, newHolder]);
          findFirebaseUser.mockImplementation(async (uid: string) =>
            uid === 'uid-old-number'
              ? { uid, phoneNumber: oldNumber }
              : { uid },
          );

          const purged = await service.purgeDueAccountDeletions(new Date());

          expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-main');
          expect(deleteFirebaseUser).not.toHaveBeenCalledWith('uid-old-number');
          expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
            'firebase_uids_pending_delete',
          );
          expect(purged).toBe(1);
        },
      );

      it('given the login is in the old project and a live account holds its number > then it is left alone', async () => {
        const oldNumber = '+66899999999';
        const oldProjectDelete = jest.fn().mockResolvedValue(undefined);
        const oldAuth = {
          deleteUser: oldProjectDelete,
          getUserByPhoneNumber: jest.fn().mockRejectedValue(notFound()),
          getUser: jest.fn(async (uid: string) => ({
            uid,
            phoneNumber: oldNumber,
          })),
        };
        (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
          status: 'ready',
          auth: oldAuth,
        });
        findFirebaseUser.mockImplementation(async (uid: string) => {
          if (uid === 'uid-old-project') throw notFound();
          return { uid };
        });
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          firebase_phone_uids: ['uid-old-project'],
        };
        const newHolder = {
          _id: new Types.ObjectId(),
          verified_phone_e164: oldNumber,
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, newHolder]);

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(oldProjectDelete).not.toHaveBeenCalled();
      });

      it('given Google cannot say which number a login holds > then it is queued, not removed', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          firebase_phone_uids: ['uid-phone-a'],
        };
        users({ due: [dueUser] });
        findFirebaseUser.mockRejectedValue(new Error('no credential'));

        const purged = await service.purgeDueAccountDeletions(new Date());

        // Never removed on a guess: the retry asks again next run.
        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(
          updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
        ).toEqual(['uid-phone-a']);
        expect(purged).toBe(1);
      });

      /**
       * Before 2026-07-15 (640c3bc16) the Profile check saved the verified
       * number in `mobile` only, and nothing has copied it across since.
       */
      it('given a number verified before verified_phone_e164 existed > then its login is found through mobile and removed', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-main',
          mobile: phone,
        };
        users({ due: [dueUser] });
        usersCollection([dueUser]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).toHaveBeenCalledWith(phone);
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
      });

      it('given only mobile holds the number and Google cannot be asked > then that number is held for the next run', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-main',
          mobile: phone,
        };
        users({ due: [dueUser] });
        findFirebaseUserByPhone.mockRejectedValue(new Error('no credential'));

        await service.purgeDueAccountDeletions(new Date());

        expect(
          updateOne.mock.calls[0][1].$set.firebase_phones_pending_lookup,
        ).toEqual([phone]);
      });

      it('given a verified number and a different mobile > then only the verified number is looked up', async () => {
        // An admin can change `mobile` without any check.
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          verified_phone_e164: phone,
          mobile: '+66899999999',
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).toHaveBeenCalledTimes(1);
        expect(findFirebaseUserByPhone).toHaveBeenCalledWith(phone);
      });

      it('given only a Thai national-format mobile > then its login is found under +66 and removed', async () => {
        // Phone sign-in found older Thai accounts by this form and never
        // rewrote it, so the login holding the number is theirs.
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-google-main',
          mobile: '0812345678',
        };
        users({ due: [dueUser] });
        usersCollection([dueUser]);
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).toHaveBeenCalledWith(phone);
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
      });

      it('given a mobile that is no phone form we know > then Google is not asked', async () => {
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          mobile: '12345',
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
      });

      it('given a kept phone login whose number only an erased account still holds > then it is removed', async () => {
        // Accounts erased before verified_phone_e164 joined the purge still
        // carry it. Nobody live holds the number.
        const oldNumber = '+66899999999';
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'uid-main',
          firebase_phone_uids: ['uid-old-number'],
        };
        const erasedHolder = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          verified_phone_e164: oldNumber,
        };
        users({ due: [dueUser] });
        usersCollection([dueUser, erasedHolder]);
        findFirebaseUser.mockResolvedValue({
          uid: 'uid-old-number',
          phoneNumber: oldNumber,
        });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-old-number');
      });

      it('given the old project cannot say which number its login holds > then the login is queued, not removed', async () => {
        const oldProjectDelete = jest.fn().mockResolvedValue(undefined);
        const oldAuth = {
          deleteUser: oldProjectDelete,
          getUserByPhoneNumber: jest.fn().mockRejectedValue(notFound()),
          getUser: jest.fn().mockRejectedValue(new Error('no credential')),
        };
        (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
          status: 'ready',
          auth: oldAuth,
        });
        findFirebaseUser.mockRejectedValue(notFound());
        deleteFirebaseUser.mockRejectedValue(notFound());
        const dueUser = {
          _id: new Types.ObjectId(),
          id_firebase: 'line_U123',
          firebase_phone_uids: ['uid-old-project'],
        };
        users({ due: [dueUser] });

        await service.purgeDueAccountDeletions(new Date());

        expect(oldProjectDelete).not.toHaveBeenCalled();
        expect(
          updateOne.mock.calls[0][1].$set.firebase_uids_pending_delete,
        ).toEqual(['uid-old-project']);
      });

      it.each([
        ['a national number', '0812345678'],
        ['spaces', '+66 81 234 5678'],
        ['a blank', '  '],
      ])(
        'given a stored number with %s > then Google is not asked and nothing is held',
        async (_kind, stored) => {
          // Firebase holds numbers in E.164 only, so no login can hold this.
          const dueUser = {
            _id: new Types.ObjectId(),
            id_firebase: 'uid-main',
            verified_phone_e164: stored,
          };
          users({ due: [dueUser] });

          await service.purgeDueAccountDeletions(new Date());

          expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
          expect(updateOne.mock.calls[0][1].$set).not.toHaveProperty(
            'firebase_phones_pending_lookup',
          );
        },
      );

      it('given an erased account whose number could not be looked up > then the next run finds its login, removes it and clears the number', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });

        await service.purgeDueAccountDeletions(new Date());

        expect(find).toHaveBeenCalledWith(
          expect.objectContaining({
            $or: expect.arrayContaining([
              { 'firebase_phones_pending_lookup.0': { $exists: true } },
            ]),
          }),
          expect.objectContaining({ firebase_phones_pending_lookup: 1 }),
        );
        expect(findFirebaseUserByPhone).toHaveBeenCalledWith(phone);
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone');
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
      });

      it('given the retry finds no login for the number > then the number is cleared', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
      });

      it('given the retry finds the login but cannot remove it > then its id is queued and the number is cleared', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        deleteFirebaseUser.mockRejectedValue(new Error('firebase down'));

        await service.purgeDueAccountDeletions(new Date());

        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $set: { firebase_uids_pending_delete: ['uid-phone'] },
            $unset: {
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
      });

      it('given Google still cannot be asked > then the number stays for the next run', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockRejectedValue(new Error('no credential'));

        await service.purgeDueAccountDeletions(new Date());

        expect(updateOne).not.toHaveBeenCalled();
      });

      it('given a queued login and a held number where only the login goes > then only the number stays', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_uids_pending_delete: ['uid-queued'],
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockRejectedValue(new Error('no credential'));

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-queued');
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $set: { firebase_phones_pending_lookup: [phone] },
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
            },
          },
        );
        expect(opsAlerts.dispatch.mock.calls[0][0].vars.loginsPending).toBe(
          '1',
        );
      });

      it('given a live account now verifies with that number > then the retry does not ask Google and drops the number', async () => {
        // The number was released by the erasure and someone verified it
        // since. Its login at Google is how they sign in now.
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        const newOwner = {
          _id: new Types.ObjectId(),
          verified_phone_e164: phone,
        };
        users({ pending: [erased] });
        usersCollection([erased, newOwner]);

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
      });

      it('given the retry cannot check who holds the number now > then Google is not asked and the number stays', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        exists.mockRejectedValue(new Error('mongo timeout'));

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
        expect(updateOne).not.toHaveBeenCalled();
      });

      it('given the retry finds a login in the current project but cannot ask the old one > then that login goes and the number stays', async () => {
        (resolvePrivilegedSecondaryAdminAuth as jest.Mock).mockReturnValue({
          status: 'ready',
          auth: {
            deleteUser: jest.fn(),
            getUserByPhoneNumber: jest
              .fn()
              .mockRejectedValue(new Error('no credential')),
          },
        });
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone-new' });

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-phone-new');
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $set: { firebase_phones_pending_lookup: [phone] },
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
            },
          },
        );
      });

      it('given a queued login whose number a live account verifies with now > then the retry leaves it and drops it from the queue', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_uids_pending_delete: ['uid-queued'],
        };
        const newHolder = {
          _id: new Types.ObjectId(),
          verified_phone_e164: phone,
        };
        users({ pending: [erased] });
        usersCollection([erased, newHolder]);
        findFirebaseUser.mockResolvedValue({
          uid: 'uid-queued',
          phoneNumber: phone,
        });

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

      it('given the retry cannot write the row back > then its held number still counts as waiting', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        updateOne.mockRejectedValue(new Error('mongo down'));

        await service.purgeDueAccountDeletions(new Date());

        expect(opsAlerts.dispatch.mock.calls[0][0].vars.loginsPending).toBe(
          '1',
        );
      });

      it('given the retry cannot check one queued login > then that one stays queued and the others are still removed', async () => {
        // The check reads from Google now; one login it cannot read must not
        // hold back the rest of the row.
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_uids_pending_delete: ['uid-unreadable', 'uid-removable'],
        };
        users({ pending: [erased] });
        findFirebaseUser.mockImplementation(async (uid: string) => {
          if (uid === 'uid-unreadable') throw new Error('no credential');
          return { uid };
        });

        await service.purgeDueAccountDeletions(new Date());

        // Never removed on a guess.
        expect(deleteFirebaseUser).not.toHaveBeenCalledWith('uid-unreadable');
        expect(deleteFirebaseUser).toHaveBeenCalledWith('uid-removable');
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $set: { firebase_uids_pending_delete: ['uid-unreadable'] },
            $unset: { firebase_uid_pending_delete: '' },
          },
        );
        expect(opsAlerts.dispatch.mock.calls[0][0].vars.loginsPending).toBe(
          '1',
        );
      });

      it('given the retry finds the login for a held number but cannot check it > then the login is queued and the number dropped', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        users({ pending: [erased] });
        findFirebaseUserByPhone.mockResolvedValue({ uid: 'uid-phone' });
        findFirebaseUser.mockRejectedValue(new Error('no credential'));

        await service.purgeDueAccountDeletions(new Date());

        expect(deleteFirebaseUser).not.toHaveBeenCalled();
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $set: { firebase_uids_pending_delete: ['uid-phone'] },
            $unset: {
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
        expect(opsAlerts.dispatch.mock.calls[0][0].vars.loginsPending).toBe(
          '1',
        );
      });

      it('given a live account holds the number in its Thai national form > then the retry does not ask Google and drops the number', async () => {
        const erased = {
          _id: new Types.ObjectId(),
          anonymized_at: new Date(),
          firebase_phones_pending_lookup: [phone],
        };
        const legacyHolder = {
          _id: new Types.ObjectId(),
          mobile: '0812345678',
        };
        users({ pending: [erased] });
        usersCollection([erased, legacyHolder]);

        await service.purgeDueAccountDeletions(new Date());

        expect(findFirebaseUserByPhone).not.toHaveBeenCalled();
        expect(updateOne).toHaveBeenCalledWith(
          { _id: erased._id },
          {
            $unset: {
              firebase_uids_pending_delete: '',
              firebase_uid_pending_delete: '',
              firebase_phones_pending_lookup: '',
            },
          },
        );
      });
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

    it('given a number Google could not be asked about > then it counts as a login still to remove, and the alert does not carry it', async () => {
      // #2803
      const dueUser = {
        _id: new Types.ObjectId(),
        id_firebase: 'uid-fine',
        verified_phone_e164: '+66812345678',
      };
      find.mockReturnValue({ exec: jest.fn().mockResolvedValue([dueUser]) });
      findFirebaseUserByPhone.mockRejectedValue(new Error('no credential'));

      await service.purgeDueAccountDeletions(night);

      const [alert] = opsAlerts.dispatch.mock.calls[0];
      expect(alert.vars).toEqual(
        expect.objectContaining({ count: '0', loginsPending: '1' }),
      );
      expect(JSON.stringify(alert)).not.toContain('812345678');
    });

    it('given a held number the retry still cannot look up > then it counts as a login still to remove', async () => {
      const erased = {
        _id: new Types.ObjectId(),
        anonymized_at: new Date(),
        firebase_phones_pending_lookup: ['+66812345678'],
      };
      find.mockImplementation((filter: Record<string, unknown>) => ({
        exec: jest
          .fn()
          .mockResolvedValue(
            JSON.stringify(filter).includes('pending_delete') ? [erased] : [],
          ),
      }));
      findFirebaseUserByPhone.mockRejectedValue(new Error('no credential'));

      await service.purgeDueAccountDeletions(night);

      const [alert] = opsAlerts.dispatch.mock.calls[0];
      expect(alert.vars).toEqual(
        expect.objectContaining({ count: '0', loginsPending: '1' }),
      );
      expect(JSON.stringify(alert)).not.toContain('812345678');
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
      // #2803 — present only when Google could not be asked which logins hold
      // the verified number; the retry clears it once they are found.
      firebase_phones_pending_lookup:
        'held only until the phone logins holding the number are found, then cleared',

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
      // #3479: holds the id of the admin who froze the wallet (staff, not
      // the member). The freeze reason is kept only in the admin log.
      wallet_frozen_by: 'admin id of the freeze, not member personal data',
      withdraw_lock_seq: 'concurrency counter',
      quest_task_award_lock_seq: 'concurrency counter',
      session_version: 'session invalidation counter',
      sessions_revoked_at:
        'session invalidation time; the erased account is disabled anyway',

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
      // The Referral bonus switch as it stood the day this account was made
      // (#3101). It decides whether THIS account's purchases earn their inviter
      // a bonus; blanking it would read as "off" and withdraw a bonus the
      // inviter qualified for. A yes/no about the programme, not a person.
      referral_bonus_eligible:
        "decides the INVITER's bonus eligibility, says nothing about this person",
      // #4336: the account this one was merged into (nothing writes it until
      // the merge write ships). It names the KEPT account, not this person;
      // the already-merged refusal and the forwarding of later sign-ins and
      // orders read it, so blanking it would let money for this account land
      // nowhere. The kept account's own erasure handles its personal data.
      merged_into_user_id:
        'names the kept account of a merge, says nothing about this person',
      // #4336 review round 2: on a kept account, the closed accounts merged
      // into it (slice B2 writes it). Erasure finds them by these ids, so the
      // list must outlive this account's own erasure.
      merged_account_ids:
        'names the closed accounts merged into this one, says nothing about this person',
      // #4336 review round 2: the kept account a closed account's deletion
      // follows. Kept with the pointer it mirrors.
      deletion_follows_user_id:
        'names the kept account this deletion followed, says nothing about this person',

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
      // #4066 leftover: RETAINED names email_verified, but a $set/$unset of
      // that key would still green unclassified. The purge must not write it,
      // so an erased member can still read "email verified" with no email.
      expect(cleared.has('email_verified')).toBe(false);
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

  /**
   * #4336 slice C, review round 1 (money M2, L4, L8) and the founder's answer
   * 3 B of 1 Nov 2026: erasing the kept account erases the accounts merged
   * into it, after it and never before it; deleting a closed account erases
   * only it; a cancel on the kept account cancels both; a broken link fails
   * closed.
   */
  describe('purgeDueAccountDeletions > merged accounts (#4336 slice C)', () => {
    type Account = Record<string, unknown> & { _id: Types.ObjectId };
    const NOW = new Date('2026-11-20T03:00:00Z');
    const NEXT_NIGHT = new Date('2026-11-21T03:00:00Z');
    let accounts: Account[];
    /** The night the fake's due read compares against. */
    let NOW_OF_RUN = NOW;
    /** Return full Mongoose documents from the due read, as production. */
    let hydrateDue: boolean;
    const HydratingUserModel = mongoose.model('ErasureSpecUser', UserSchema);

    const byId = (id: unknown) =>
      accounts.find((row) => String(row._id) === String(id)) ?? null;

    /** The conditions these fakes get: ids, `$in`, null and equality. */
    function matches(row: Account, filter: Record<string, unknown>): boolean {
      return Object.entries(filter).every(([key, wanted]) => {
        const value = row[key];
        if (wanted && typeof wanted === 'object' && '$in' in wanted) {
          return (wanted as { $in: unknown[] }).$in.some(
            (id) => String(id) === String(value),
          );
        }
        if (wanted === null) return value === null || value === undefined;
        if (wanted instanceof Types.ObjectId || value instanceof Types.ObjectId)
          return String(value) === String(wanted);
        return value === wanted;
      });
    }

    function apply(
      row: Account,
      update: { $set?: Record<string, unknown>; $unset?: object },
    ) {
      if (update.$set) Object.assign(row, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
    }

    beforeEach(() => {
      accounts = [];
      hydrateDue = false;
      NOW_OF_RUN = NOW;
      find.mockImplementation((filter: Record<string, unknown>) => ({
        exec: jest.fn(async () => {
          if (filter.deletion_scheduled_for) {
            const rows = accounts.filter(
              (row) =>
                row.deletion_scheduled_for instanceof Date &&
                row.deletion_scheduled_for <= NOW_OF_RUN &&
                !row.anonymized_at,
            );
            return hydrateDue
              ? rows.map((row) => HydratingUserModel.hydrate({ ...row }))
              : rows;
          }
          if (filter._id) {
            return accounts
              .filter((row) => matches(row, filter))
              .map((row) => ({ ...row }));
          }
          // The pending-login retry's own read (#2781), unchanged here.
          if (JSON.stringify(filter).includes('pending')) return [];
          // Anything else would be a search of the whole collection.
          throw new Error(`unexpected users scan: ${JSON.stringify(filter)}`);
        }),
      }));
      findById.mockImplementation(async (id: unknown) => {
        const row = byId(id);
        return row ? { ...row } : null;
      });
      updateOne.mockImplementation(
        async (
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown>; $unset?: object },
        ) => {
          const row = accounts.find((candidate) => matches(candidate, filter));
          if (row) apply(row, update);
          return { modifiedCount: row ? 1 : 0 };
        },
      );
      updateMany.mockImplementation(
        async (
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown>; $unset?: object },
        ) => {
          const rows = accounts.filter((row) => matches(row, filter));
          for (const row of rows) apply(row, update);
          return { modifiedCount: rows.length };
        },
      );
      findOneAndUpdate.mockImplementation(
        async (
          filter: Record<string, unknown>,
          update: Record<string, unknown>,
        ) => {
          const row = accounts.find((candidate) => matches(candidate, filter));
          if (row) Object.assign(row, update);
          return row;
        },
      );
    });

    const account = (fields: Record<string, unknown> = {}): Account => {
      const row: Account = {
        _id: new Types.ObjectId(),
        deletion_requested_at: null,
        deletion_scheduled_for: null,
        anonymized_at: null,
        ...fields,
      };
      accounts.push(row);
      return row;
    };

    const due = (fields: Record<string, unknown> = {}) =>
      account({
        deletion_requested_at: new Date('2026-10-21T00:00:00Z'),
        deletion_scheduled_for: new Date('2026-11-20T00:00:00Z'),
        ...fields,
      });

    /** K and the closed C merged into it, listed on K as B2 will write. */
    const keptWithClosed = (
      keptFields: Record<string, unknown> = {},
      closedFields: Record<string, unknown> = {},
    ) => {
      const kept = account(keptFields);
      const closed = account({
        merged_into_user_id: kept._id,
        ...closedFields,
      });
      kept.merged_account_ids = [closed._id];
      return { kept, closed };
    };

    /** The ids the anonymizing write ran for. */
    const anonymized = () =>
      updateOne.mock.calls
        .filter(([, update]) => update?.$set?.anonymized_at instanceof Date)
        .map(([filter]) => String(filter._id));

    /** Fails one account's first erasure step (the quest telemetry wipe). */
    const failStepFor = (...rows: Account[]) => {
      const keys = new Set(
        rows.map((row) => actorKeyForUserId(String(row._id))),
      );
      deleteManyQuestActivities.mockImplementation(
        async (filter: { actor_key: string }) => {
          if (keys.has(filter.actor_key)) throw new Error('outage');
          return { deletedCount: 0 };
        },
      );
    };
    const healSteps = () => {
      deleteManyQuestActivities.mockReset();
      deleteManyQuestActivities.mockResolvedValue({ deletedCount: 0 });
    };

    const silence = (method: 'error' | 'warn' | 'log') =>
      jest.spyOn(Logger.prototype, method).mockImplementation(() => undefined);

    const dueFields = {
      deletion_requested_at: new Date('2026-10-21T00:00:00Z'),
      deletion_scheduled_for: new Date('2026-11-20T00:00:00Z'),
    };

    it('given the kept account is due > then its closed account is stamped as its follower first, and erased in the same run AFTER it', async () => {
      const { kept, closed } = keptWithClosed(dueFields);

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(2);
      expect(anonymized()).toEqual([
        kept._id.toHexString(),
        closed._id.toHexString(),
      ]);
      const stamp = updateOne.mock.calls.find(
        ([filter, update]) =>
          String(filter._id) === closed._id.toHexString() &&
          update?.$set?.deletion_scheduled_for === NOW,
      );
      expect(stamp?.[0]).toEqual({
        _id: closed._id,
        anonymized_at: null,
        deletion_requested_at: null,
      });
      expect(stamp?.[1]).toEqual({
        $set: {
          deletion_requested_at: NOW,
          deletion_scheduled_for: NOW,
          deletion_follows_user_id: kept._id,
        },
      });
      const stampOrder =
        updateOne.mock.invocationCallOrder[
          updateOne.mock.calls.indexOf(stamp!)
        ];
      expect(stampOrder).toBeLessThan(
        Math.min(...deleteManyQuestActivities.mock.invocationCallOrder),
      );
    });

    it('given a chain A into B, then B into the due account C (one pointer stored as a string) > then A and B are erased after C', async () => {
      const c = due();
      const b = account({ merged_into_user_id: c._id.toHexString() });
      const a = account({ merged_into_user_id: b._id });
      c.merged_account_ids = [b._id];
      b.merged_account_ids = [a._id];

      await service.purgeDueAccountDeletions(NOW);

      const order = anonymized();
      expect(order[0]).toBe(c._id.toHexString());
      expect(order.slice(1).sort()).toEqual(
        [a, b].map((row) => row._id.toHexString()).sort(),
      );
    });

    it('given the kept account lists nothing (before B2 writes the lists) > then it is erased alone, and no users scan or id read runs', async () => {
      const kept = due();

      await service.purgeDueAccountDeletions(NOW);

      expect(anonymized()).toEqual([kept._id.toHexString()]);
      // The due read and the one raw read of the due accounts' links, by id.
      const reads = find.mock.calls
        .map(([filter]) => filter)
        .filter((filter) => !JSON.stringify(filter).includes('pending'))
        .map((filter) => Object.keys(filter));
      expect(reads).toEqual([
        expect.arrayContaining(['deletion_scheduled_for']),
        ['_id'],
      ]);
      expect(findById).not.toHaveBeenCalled();
    });

    it('given a merged account was already erased > then it is not erased again, and an account merged into it still is', async () => {
      const kept = due();
      const erased = account({
        merged_into_user_id: kept._id,
        anonymized_at: new Date('2026-11-01T00:00:00Z'),
      });
      const below = account({ merged_into_user_id: erased._id });
      kept.merged_account_ids = [erased._id];
      erased.merged_account_ids = [below._id];

      await service.purgeDueAccountDeletions(NOW);

      expect(anonymized()).toEqual([
        kept._id.toHexString(),
        below._id.toHexString(),
      ]);
    });

    it('given an account listed on the kept one that does not point at it > then it is not erased with it, and the mismatch is logged', async () => {
      const errors = silence('error');
      const kept = due();
      const stranger = account({ merged_into_user_id: new Types.ObjectId() });
      kept.merged_account_ids = [stranger._id];

      await service.purgeDueAccountDeletions(NOW);

      expect(anonymized()).toEqual([kept._id.toHexString()]);
      expect(stranger.deletion_scheduled_for).toBeNull();
      expect(
        errors.mock.calls.some(([message]) =>
          String(message).includes('does not point there'),
        ),
      ).toBe(true);
      errors.mockRestore();
    });

    // Review round 1 money M2, scenario 1.
    it('given the kept account erasure fails tonight > then the closed account is NOT erased, and stays due as its follower', async () => {
      const errors = silence('error');
      const warns = silence('warn');
      const { kept, closed } = keptWithClosed(dueFields);
      failStepFor(kept);

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(closed.anonymized_at).toBeNull();
      expect(closed.deletion_scheduled_for).toEqual(NOW);
      expect(String(closed.deletion_follows_user_id)).toBe(
        kept._id.toHexString(),
      );
      errors.mockRestore();
      warns.mockRestore();
    });

    it('given the kept account failed last night and succeeds tonight > then both are erased, the kept account first', async () => {
      const errors = silence('error');
      const warns = silence('warn');
      const { kept, closed } = keptWithClosed(dueFields);
      failStepFor(kept);
      await service.purgeDueAccountDeletions(NOW);
      updateOne.mockClear();
      healSteps();

      NOW_OF_RUN = NEXT_NIGHT;
      const purged = await service.purgeDueAccountDeletions(NEXT_NIGHT);

      expect(purged).toBe(2);
      expect(anonymized()).toEqual([
        kept._id.toHexString(),
        closed._id.toHexString(),
      ]);
      errors.mockRestore();
      warns.mockRestore();
    });

    // Review round 1 money M2, scenario 2 (the money reviewer's PROBE2), and
    // review round 2 L-a: the cancel needs no cascade.
    it('given both fail tonight and the member cancels on the kept account > then the next run takes the closed account stamp back, erases neither, and starts no new 30-day clock', async () => {
      const errors = silence('error');
      const warns = silence('warn');
      const { kept, closed } = keptWithClosed(dueFields);
      failStepFor(kept, closed);
      await service.purgeDueAccountDeletions(NOW);
      expect(closed.deletion_scheduled_for).toEqual(NOW);

      await service.cancelAccountDeletion(kept._id.toHexString());
      expect(kept.deletion_scheduled_for).toBeNull();

      updateOne.mockClear();
      findOneAndUpdate.mockClear();
      healSteps();
      NOW_OF_RUN = NEXT_NIGHT;
      const purged = await service.purgeDueAccountDeletions(NEXT_NIGHT);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(kept.deletion_scheduled_for).toBeNull();
      expect(closed.deletion_scheduled_for).toBeNull();
      expect(closed.deletion_requested_at).toBeNull();
      expect(closed).not.toHaveProperty('deletion_follows_user_id');
      errors.mockRestore();
      warns.mockRestore();
    });

    it('given the kept account deletion is cancelled while the run stamps its closed account > then the stamp is taken back and neither is erased', async () => {
      const warns = silence('warn');
      const { kept, closed } = keptWithClosed(dueFields);
      // The cancel lands between the due read and the re-check.
      findById.mockImplementation(async (id: unknown) => {
        const row = byId(id);
        if (row === kept) {
          kept.deletion_requested_at = null;
          kept.deletion_scheduled_for = null;
        }
        return row ? { ...row } : null;
      });

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(closed.deletion_scheduled_for).toBeNull();
      expect(closed.deletion_requested_at).toBeNull();
      warns.mockRestore();
    });

    // Review round 2 L-d (mutant ERA4): a follower stamped by an earlier
    // run is due with its kept account, and the kept account's deletion is
    // cancelled during this run. The follower's stamp is taken back too.
    it('given a follower already due with its kept account, and the kept deletion is cancelled during the run > then neither is erased, and the follower stamp is taken back', async () => {
      const warns = silence('warn');
      const kept = due();
      const closed = due({
        merged_into_user_id: kept._id,
        deletion_follows_user_id: kept._id,
      });
      kept.merged_account_ids = [closed._id];
      findById.mockImplementation(async (id: unknown) => {
        const row = byId(id);
        if (row === kept) {
          kept.deletion_requested_at = null;
          kept.deletion_scheduled_for = null;
        }
        return row ? { ...row } : null;
      });
      // A second listed account makes the run re-check the kept account.
      const other = account({ merged_into_user_id: kept._id });
      kept.merged_account_ids = [closed._id, other._id];

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(closed.deletion_scheduled_for).toBeNull();
      expect(closed).not.toHaveProperty('deletion_follows_user_id');
      warns.mockRestore();
    });

    it('given a follower whose kept account deletion is still pending (not due yet) > then it waits, unerased and uncounted', async () => {
      const logs = silence('log');
      const kept = account({
        deletion_requested_at: new Date('2026-11-10T00:00:00Z'),
        deletion_scheduled_for: new Date('2026-12-10T00:00:00Z'),
      });
      const closed = due({
        merged_into_user_id: kept._id,
        deletion_follows_user_id: kept._id,
      });

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(closed.deletion_scheduled_for).toEqual(
        dueFields.deletion_scheduled_for,
      );
      logs.mockRestore();
    });

    it('given a follower whose kept account was already erased > then it is erased', async () => {
      const kept = account({ anonymized_at: new Date('2026-11-19T03:00:00Z') });
      const closed = due({
        merged_into_user_id: kept._id,
        deletion_follows_user_id: kept._id,
      });

      await service.purgeDueAccountDeletions(NOW);

      expect(anonymized()).toEqual([closed._id.toHexString()]);
    });

    // Founder answer 3 B: deleting the closed account erases only it.
    it('given a closed account due on its own (no follow mark) > then only it is erased, and the kept account is never scheduled', async () => {
      const { kept, closed } = keptWithClosed({}, dueFields);

      await service.purgeDueAccountDeletions(NOW);

      expect(anonymized()).toEqual([closed._id.toHexString()]);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(kept.deletion_scheduled_for).toBeNull();
      expect(kept.deletion_requested_at).toBeNull();
    });

    // Review round 2 L-b.
    it('given the closed account has its own pending deletion > then a cancel on the kept account leaves it, and a run that erases the kept account does not overwrite it', async () => {
      const ownRequested = new Date('2026-11-10T00:00:00Z');
      const ownScheduled = new Date('2026-12-10T00:00:00Z');
      const { kept, closed } = keptWithClosed(
        {},
        {
          deletion_requested_at: ownRequested,
          deletion_scheduled_for: ownScheduled,
        },
      );

      await service.cancelAccountDeletion(kept._id.toHexString());
      expect(closed.deletion_requested_at).toEqual(ownRequested);
      expect(closed.deletion_scheduled_for).toEqual(ownScheduled);

      Object.assign(kept, dueFields);
      await service.purgeDueAccountDeletions(NOW);

      // Erasing the kept account erases it too, after it; its own dates are
      // never rewritten into a follower stamp.
      expect(anonymized()).toEqual([
        kept._id.toHexString(),
        closed._id.toHexString(),
      ]);
      expect(
        updateOne.mock.calls.some(
          ([filter, update]) =>
            String(filter._id) === closed._id.toHexString() &&
            update?.$set?.deletion_follows_user_id !== undefined,
        ),
      ).toBe(false);
    });

    // Review round 1 money L4: a malformed pointer fails closed.
    it('given a due merged account holds a malformed pointer > then it is NOT erased, and logged as an error', async () => {
      const errors = silence('error');
      const closed = due({ merged_into_user_id: 'Somchai' });

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(
        errors.mock.calls.some(([message]) =>
          String(message).includes(
            `Merged account ${closed._id.toHexString()} is not erased: its merge link cannot be followed`,
          ),
        ),
      ).toBe(true);
      errors.mockRestore();
    });

    it('given the due read returns full Mongoose documents and a merged account holds a malformed pointer > then it is still refused (the document drops the pointer, the raw read does not)', async () => {
      const errors = silence('error');
      hydrateDue = true;
      const closed = due({ merged_into_user_id: 'Somchai' });
      const doc = HydratingUserModel.hydrate({ ...closed });
      expect(
        (doc as unknown as { merged_into_user_id?: unknown })
          .merged_into_user_id,
      ).toBeUndefined();

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      errors.mockRestore();
    });

    // Review round 3 MR3-1: a kept account whose closed accounts cannot be
    // read is not erased tonight (erasing it would leave them unreachable),
    // is counted in the alert, and next night both are erased.
    it('given the closed-account read fails > then the kept account is NOT erased tonight, the alert counts it, and next night both are erased', async () => {
      const errors = silence('error');
      const { kept, closed } = keptWithClosed(dueFields);
      const table = find.getMockImplementation()!;
      find.mockImplementation((filter: Record<string, unknown>) =>
        (filter._id as { $in?: unknown[] } | undefined)?.$in?.some(
          (id) => String(id) === closed._id.toHexString(),
        )
          ? { exec: jest.fn().mockRejectedValue(new Error('mongo down')) }
          : table(filter),
      );

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(kept.anonymized_at).toBeNull();
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch.mock.calls[0][0].vars.count).toBe('1');

      find.mockImplementation(table);
      updateOne.mockClear();
      opsAlerts.dispatch.mockClear();
      NOW_OF_RUN = NEXT_NIGHT;
      const next = await service.purgeDueAccountDeletions(NEXT_NIGHT);

      expect(next).toBe(2);
      expect(anonymized()).toEqual([
        kept._id.toHexString(),
        closed._id.toHexString(),
      ]);
      errors.mockRestore();
    });

    it('given one of two closed accounts cannot be stamped > then the kept account waits with both, and next night all three are erased', async () => {
      const errors = silence('error');
      const kept = due();
      const c1 = account({ merged_into_user_id: kept._id });
      const c2 = account({ merged_into_user_id: kept._id });
      kept.merged_account_ids = [c1._id, c2._id];
      const write = updateOne.getMockImplementation()!;
      updateOne.mockImplementation(
        async (filter: Record<string, unknown>, update: never) => {
          if (
            String(filter._id) === c2._id.toHexString() &&
            filter.deletion_requested_at === null
          ) {
            throw new Error('write conflict');
          }
          return write(filter, update);
        },
      );

      expect(await service.purgeDueAccountDeletions(NOW)).toBe(0);
      expect(kept.anonymized_at).toBeNull();

      updateOne.mockImplementation(write);
      updateOne.mockClear();
      NOW_OF_RUN = NEXT_NIGHT;
      const next = await service.purgeDueAccountDeletions(NEXT_NIGHT);

      expect(next).toBe(3);
      expect(anonymized()[0]).toBe(kept._id.toHexString());
      expect(anonymized().slice(1).sort()).toEqual(
        [c1, c2].map((row) => row._id.toHexString()).sort(),
      );
      errors.mockRestore();
    });

    // Review round 3 MR3-2: a failed read in the plan never ends the night
    // silently.
    it('given the raw read of the due accounts links fails > then nobody is erased tonight, and the alert counts every due account', async () => {
      const errors = silence('error');
      due();
      due();
      const table = find.getMockImplementation()!;
      find.mockImplementation((filter: Record<string, unknown>) =>
        filter._id
          ? { exec: jest.fn().mockRejectedValue(new Error('mongo down')) }
          : table(filter),
      );

      await expect(service.purgeDueAccountDeletions(NOW)).rejects.toThrow(
        'mongo down',
      );

      expect(anonymized()).toEqual([]);
      expect(opsAlerts.dispatch).toHaveBeenCalledTimes(1);
      expect(opsAlerts.dispatch.mock.calls[0][0].vars.count).toBe('2');
      errors.mockRestore();
    });

    it('given reading the kept account a follower follows fails > then only that follower waits; a never-merged due member is still erased', async () => {
      const errors = silence('error');
      const keptId = new Types.ObjectId();
      const follower = due({
        merged_into_user_id: keptId,
        deletion_follows_user_id: keptId,
      });
      const member1 = due();
      findById.mockImplementation(async (id: unknown) => {
        if (String(id) === keptId.toHexString()) throw new Error('mongo down');
        const row = byId(id);
        return row ? { ...row } : null;
      });

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(1);
      expect(anonymized()).toEqual([member1._id.toHexString()]);
      expect(follower.anonymized_at).toBeNull();
      expect(opsAlerts.dispatch.mock.calls[0][0].vars.count).toBe('1');
      errors.mockRestore();
    });

    it('given the mid-run re-check of the kept account fails > then it and its closed accounts are retried next run, and counted', async () => {
      const errors = silence('error');
      const { kept } = keptWithClosed(dueFields);
      findById.mockImplementation(async (id: unknown) => {
        if (String(id) === kept._id.toHexString())
          throw new Error('mongo down');
        const row = byId(id);
        return row ? { ...row } : null;
      });

      const purged = await service.purgeDueAccountDeletions(NOW);

      expect(purged).toBe(0);
      expect(anonymized()).toEqual([]);
      expect(opsAlerts.dispatch.mock.calls[0][0].vars.count).toBe('1');
      errors.mockRestore();
    });

    // Review round 2 MR2-1: the member cancel is one write, with no scan and
    // nothing that can fail after it.
    describe('cancelAccountDeletion', () => {
      it('given any member > then one write, and no read of other accounts', async () => {
        const { kept } = keptWithClosed(dueFields);

        await expect(
          service.cancelAccountDeletion(kept._id.toHexString()),
        ).resolves.toEqual({ cancelled: true });

        expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(find).not.toHaveBeenCalled();
        expect(findById).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
      });

      it('given every other users read would fail > then the cancel still answers cancelled', async () => {
        const kept = due();
        find.mockImplementation(() => ({
          exec: jest
            .fn()
            .mockRejectedValue(new Error('operation exceeded time limit')),
        }));

        await expect(
          service.cancelAccountDeletion(kept._id.toHexString()),
        ).resolves.toEqual({ cancelled: true });
        expect(kept.deletion_scheduled_for).toBeNull();
      });
    });
  });
});
