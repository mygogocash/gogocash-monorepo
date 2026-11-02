import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
  adminV2MemberMergeAlreadyMessage,
  adminV2MemberMergeFrozenMessage,
  type AdminV2MemberMergeAccount,
} from '@gogocash/contracts';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import {
  BALANCE_READ_FX,
  WithdrawService,
} from 'src/withdraw/withdraw.service';
import { Membership } from '../membership/schemas/membership.schema';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MemberMergePreviewService } from './member-merge-preview.service';
import {
  FIXTURE_NOW,
  IDS,
  memberMergeStore,
  userRow,
  type MemberMergeStore,
} from './testing/fake-member-merge-store';

/**
 * #4336 slice A: the compare sheet the merge preview builds, against the
 * contract in `packages/contracts/src/admin-v2-member-merge.ts`. The
 * collections are in memory with their filters evaluated; nothing here
 * writes (the fakes have no write methods).
 */

const ALICE = IDS.alice.toHexString();
const BEN = IDS.ben.toHexString();
const NOK = IDS.nok.toHexString();
const LINH = IDS.linh.toHexString();
const KEPT = IDS.kept.toHexString();

async function makeService(store: MemberMergeStore) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      MemberMergePreviewService,
      { provide: getModelToken(User.name), useValue: store.users },
      { provide: getModelToken(Withdraw.name), useValue: store.withdraws },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: store.withdrawMethods,
      },
      { provide: getModelToken(Conversion.name), useValue: store.conversions },
      { provide: getModelToken(Point.name), useValue: store.points },
      { provide: getModelToken(Membership.name), useValue: store.memberships },
      { provide: getModelToken(MembershipTier.name), useValue: store.tiers },
      { provide: getModelToken(UserAdmin.name), useValue: store.admins },
      { provide: WithdrawService, useValue: store.withdrawService },
    ],
  }).compile();
  return moduleRef.get(MemberMergePreviewService);
}

const SAVED = {
  MEMBER_MERGE_ENABLED: process.env.MEMBER_MERGE_ENABLED,
  REVENUECAT_ACCEPTED_ENVIRONMENT: process.env.REVENUECAT_ACCEPTED_ENVIRONMENT,
};

beforeEach(() => {
  // On, so each block below is the first hit; the switched_off case unsets it.
  process.env.MEMBER_MERGE_ENABLED = '1';
  delete process.env.REVENUECAT_ACCEPTED_ENVIRONMENT;
});

afterAll(() => {
  for (const [key, value] of Object.entries(SAVED)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('MemberMergePreviewService (#4336 slice A)', () => {
  let store: MemberMergeStore;
  let service: MemberMergePreviewService;
  const preview = (
    userId: unknown,
    otherUserId: unknown,
    access: AdminGeoAccess = HQ_ACCESS,
  ) => service.preview(userId, otherUserId, access, FIXTURE_NOW);

  beforeEach(async () => {
    store = memberMergeStore();
    service = await makeService(store);
  });

  it('builds both sheets field for field from the stored rows', async () => {
    const sheet = await preview(ALICE, BEN);
    const alice: AdminV2MemberMergeAccount = {
      userId: ALICE,
      name: 'Alice Smith',
      email: 'alice.merge@example.com',
      phone: '+66812345001',
      signInMethods: ['email', 'phone', 'google'],
      memberSince: '2021-03-25T17:00:00.587Z',
      lastLogin: null,
      walletBalance: 1375.5,
      conversions: 4,
      friendsInvited: 2,
      withdrawals: 1,
      pendingWithdrawals: 0,
      questPoints: 120,
      payoutMethods: 1,
      membership: 'GoGoPass',
      creditScore: 200,
      walletFrozen: false,
      walletFrozenBy: null,
      walletFrozenAt: null,
      gogopass: {
        entitlementId: 'gogopass',
        active: true,
        renews: true,
        renewsAt: '2027-01-15T00:00:00.000Z',
        store: 'app_store',
      },
      mergedInto: null,
      deletion: 'none',
    };
    const ben: AdminV2MemberMergeAccount = {
      userId: BEN,
      name: 'Ben Lee',
      email: 'ben.merge@example.com',
      phone: '0812345004',
      signInMethods: ['phone', 'line'],
      memberSince: '2024-06-01T03:00:00.000Z',
      lastLogin: null,
      walletBalance: 10.23,
      // user_id, a string user id (#2867) and an aff_sub1-only legacy row.
      conversions: 3,
      friendsInvited: 3,
      withdrawals: 3,
      // ' Pending ' on a string user id: unfinished, read tolerantly.
      pendingWithdrawals: 1,
      // 15.9 points this Bangkok month, whole points only.
      questPoints: 15,
      payoutMethods: 2,
      membership: 'Basic',
      creditScore: 480,
      walletFrozen: false,
      walletFrozenBy: null,
      walletFrozenAt: null,
      gogopass: null,
      mergedInto: null,
      deletion: 'none',
    };
    expect(sheet).toEqual({
      member: alice,
      other: ben,
      same: ['lastLogin', 'walletFrozen'],
      blocked: null,
      readAction: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
    });
  });

  it('reads each wallet as its signed raw THB total, cut once, never the clamped figure', async () => {
    store.balances.set(BEN, -50.257);
    const sheet = await preview(ALICE, BEN);
    expect(sheet.other.walletBalance).toBe(-50.25);
    expect(sheet.member.walletBalance).toBe(1375.5);
    expect(store.withdrawService.checkWithdraw).toHaveBeenCalledWith(
      BEN,
      HQ_ACCESS,
      BALANCE_READ_FX,
    );
  });

  it('accepts an id in upper case and answers it in lower case', async () => {
    const sheet = await preview(ALICE.toUpperCase(), BEN);
    expect(sheet.member.userId).toBe(ALICE);
  });

  describe('blocks, in the contract order', () => {
    it('switched_off while MEMBER_MERGE_ENABLED is not the literal 1, with every fact still drawn', async () => {
      for (const value of [undefined, '0', 'true', ' 1', '1 ']) {
        if (value === undefined) delete process.env.MEMBER_MERGE_ENABLED;
        else process.env.MEMBER_MERGE_ENABLED = value;
        const sheet = await preview(ALICE, BEN);
        expect(sheet.blocked).toEqual({
          code: 'switched_off',
          message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
          userId: null,
        });
        expect(sheet.member.walletBalance).toBe(1375.5);
      }
    });

    it('erased, naming the erased account, before a scheduled deletion', async () => {
      userRow(store, IDS.ben).anonymized_at = new Date('2026-10-02T03:00:00Z');
      userRow(store, IDS.alice).deletion_scheduled_for = new Date(
        '2026-11-27T05:00:00Z',
      );
      const sheet = await preview(ALICE, BEN);
      expect(sheet.blocked).toEqual({
        code: 'erased',
        message: ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
        userId: BEN,
      });
      expect(sheet.other.deletion).toBe('erased');
      expect(sheet.other.name).toBe('Deleted member');
      expect(sheet.member.deletion).toBe('scheduled');
    });

    it('deletion_scheduled for a deletion asked for or scheduled', async () => {
      userRow(store, IDS.alice).deletion_requested_at = new Date(
        '2026-10-28T05:00:00Z',
      );
      expect((await preview(ALICE, BEN)).blocked).toEqual({
        code: 'deletion_scheduled',
        message: ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
        userId: ALICE,
      });
    });

    it('already_merged, with the kept account it went into', async () => {
      userRow(store, IDS.ben).merged_into_user_id = IDS.kept;
      const sheet = await preview(ALICE, BEN);
      expect(sheet.other.mergedInto).toEqual({
        userId: KEPT,
        name: 'Kept Account',
      });
      expect(sheet.blocked).toEqual({
        code: 'already_merged',
        message: adminV2MemberMergeAlreadyMessage('Kept Account'),
        userId: BEN,
      });
    });

    it('wallet_frozen, with the admin who froze it by name and when', async () => {
      const sheet = await preview(ALICE, NOK);
      expect(sheet.other.walletFrozen).toBe(true);
      expect(sheet.other.walletFrozenBy).toBe('krit.n');
      expect(sheet.other.walletFrozenAt).toBe('2026-10-11T04:00:00.000Z');
      expect(sheet.blocked).toEqual({
        code: 'wallet_frozen',
        message: adminV2MemberMergeFrozenMessage('Nok P.'),
        userId: NOK,
      });
    });

    it('both_gogopass while both passes still renew (decision A)', async () => {
      store.memberships.rows.push({
        user_id: IDS.linh,
        source: 'revenuecat',
        status: 'active',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_status: 'active',
        provider_store: 'play_store',
        will_renew: true,
        end_date: new Date('2027-06-01T00:00:00.000Z'),
      });
      // Linh is also outside Thailand; both passes come first.
      expect((await preview(ALICE, LINH)).blocked).toEqual({
        code: 'both_gogopass',
        message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
        userId: null,
      });
    });

    it('market_not_supported for an account outside Thailand (answer 1 A)', async () => {
      const sheet = await preview(ALICE, LINH);
      expect(sheet.blocked).toEqual({
        code: 'market_not_supported',
        message: ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
        userId: LINH,
      });
      expect(sheet.other.signInMethods).toEqual(['phone', 'apple']);
      expect((await preview(LINH, ALICE)).blocked?.userId).toBe(LINH);
    });

    it('market_not_supported for a market Thailand cannot be read from, not only a known one', async () => {
      userRow(store, IDS.ben).market = 'Thailand';
      expect((await preview(ALICE, BEN)).blocked?.code).toBe(
        'market_not_supported',
      );
      userRow(store, IDS.ben).market = ' th ';
      expect((await preview(ALICE, BEN)).blocked).toBeNull();
    });

    it('withdrawal_in_progress when both accounts have an unfinished withdrawal (answer 2 A)', async () => {
      store.withdraws.rows.push({
        user_id: IDS.alice,
        status: 'awaiting_payout_details',
      });
      const sheet = await preview(ALICE, BEN);
      expect(sheet.member.pendingWithdrawals).toBe(1);
      expect(sheet.blocked).toEqual({
        code: 'withdrawal_in_progress',
        message: ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
        userId: null,
      });
    });

    it('no block when only one account has a withdrawal in progress', async () => {
      expect((await preview(ALICE, BEN)).blocked).toBeNull();
    });
  });

  describe('GoGoPass and membership', () => {
    it('drops a pass whose period ended, and reads a cancelled one as not renewing', async () => {
      const pass = store.memberships.rows[0];
      pass.will_renew = false;
      pass.provider_status = 'cancelled';
      let sheet = await preview(ALICE, BEN);
      expect(sheet.member.gogopass).toMatchObject({
        renews: false,
        renewsAt: '2027-01-15T00:00:00.000Z',
      });
      pass.end_date = new Date('2026-10-31T00:00:00.000Z');
      sheet = await preview(ALICE, BEN);
      expect(sheet.member.gogopass).toBeNull();
      expect(sheet.member.membership).toBe('none');
    });

    it('ignores a sandbox pass on an API that honours production benefits', async () => {
      store.memberships.rows[0].provider_environment = 'sandbox';
      const sheet = await preview(ALICE, BEN);
      expect(sheet.member.gogopass).toBeNull();
      expect(sheet.member.membership).toBe('none');
    });
  });

  describe('refusals before any fact is read', () => {
    it.each([
      ['not hex', 'nope'],
      ['too short', ALICE.slice(1)],
      ['repeated', [ALICE, BEN]],
      ['missing', undefined],
    ])('400 for an id that is %s', async (_name, bad) => {
      await expect(preview(bad, BEN)).rejects.toThrow(
        new BadRequestException(ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE),
      );
      await expect(preview(ALICE, bad)).rejects.toThrow(
        ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
      );
      expect(store.calls).toEqual([]);
    });

    it('400 for the same account twice, case ignored', async () => {
      await expect(preview(ALICE, ALICE.toUpperCase())).rejects.toThrow(
        new BadRequestException(ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE),
      );
      expect(store.calls).toEqual([]);
    });

    it('404 when either member is unknown, before any fact is read', async () => {
      const missing = IDS.missing.toHexString();
      await expect(preview(ALICE, missing)).rejects.toThrow(
        new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE),
      );
      await expect(preview(missing, ALICE)).rejects.toThrow(NotFoundException);
      expect(new Set(store.calls.map((call) => call.model))).toEqual(
        new Set(['users']),
      );
      expect(store.withdrawService.checkWithdraw).not.toHaveBeenCalled();
    });

    it('403 when either member is outside the admin markets, before any fact is read', async () => {
      const vietnam: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      };
      await expect(preview(ALICE, LINH, vietnam)).rejects.toThrow(
        ForbiddenException,
      );
      const none: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: [] },
        countrySet: [],
      };
      await expect(preview(ALICE, BEN, none)).rejects.toThrow(
        ForbiddenException,
      );
      expect(store.withdrawService.checkWithdraw).not.toHaveBeenCalled();
      const thailand: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      expect((await preview(ALICE, NOK, thailand)).other.userId).toBe(NOK);
    });
  });

  it('only reads: every call is a find, a count or a lookup by id', async () => {
    await preview(ALICE, BEN);
    await preview(ALICE, NOK);
    const methods = new Set(store.calls.map((call) => call.method));
    expect([...methods].sort()).toEqual(
      expect.arrayContaining(['countDocuments', 'find', 'findOne']),
    );
    for (const method of methods) {
      expect(['find', 'findOne', 'findById', 'countDocuments']).toContain(
        method,
      );
    }
  });

  it('matches both stored forms of a Mixed user id (#2867) on every per-member read', async () => {
    await preview(ALICE, BEN);
    const mixed = ['withdraws', 'withdrawmethods', 'conversions', 'points'];
    const benReads = store.calls.filter(
      (call) =>
        [...mixed, 'memberships'].includes(call.model) &&
        JSON.stringify(call.filter).includes(BEN),
    );
    expect(new Set(benReads.map((call) => call.model))).toEqual(
      new Set([...mixed, 'memberships']),
    );
    for (const call of benReads) {
      const clause = (call.filter.user_id ??
        (call.filter.$or as Record<string, unknown>[])[0].user_id) as {
        $in: unknown[];
      };
      expect({ model: call.model, forms: clause.$in }).toEqual({
        model: call.model,
        forms: [new Types.ObjectId(BEN), BEN],
      });
    }
  });
});
