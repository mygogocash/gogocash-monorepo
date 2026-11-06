import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import { WalletsService } from './wallets.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const USER_ID = '507f1f77bcf86cd799439011';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const ADJUST = {
  amount: 10,
  currency: 'THB',
  reason: 'Correction',
  type: 'credit',
} as const;

function leanExec(value: unknown) {
  return {
    lean: () => ({
      exec: async () => value,
    }),
  };
}

describe('WalletsService leftover money-path write geo', () => {
  it('blocks a Vietnam wallet adjust for a Thailand country token', async () => {
    const startSession = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['userModel'] = {
      findById: jest.fn(() => leanExec({ _id: USER_ID, market: 'VN' })),
    };
    stub['connection'] = { startSession };

    await expect(
      service.adjust(USER_ID, ADJUST, ACTOR, 'idem-1', TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(startSession).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from adjusting a wallet', async () => {
    const startSession = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['userModel'] = {
      findById: jest.fn(() => leanExec({ _id: USER_ID, market: 'TH' })),
    };
    stub['connection'] = { startSession };

    await expect(
      service.adjust(USER_ID, ADJUST, ACTOR, 'idem-1', EMPTY_ACCESS),
    ).rejects.toThrow(ForbiddenException);
    expect(startSession).not.toHaveBeenCalled();
  });

  it('blocks a Vietnam extra-cashback resolve for a Thailand country token', async () => {
    const findOneAndUpdate = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['conversionModel'] = {
      findOne: jest.fn(() => ({
        session: () =>
          leanExec({
            conversion_id: 4242,
            offer_name: EXTRA_CASHBACK_OFFER_NAME,
            user_id: USER_ID,
          }),
      })),
      findOneAndUpdate,
      countDocuments: jest.fn(),
    };
    stub['userModel'] = {
      findById: jest.fn(() => ({
        session: () => leanExec({ market: 'VN' }),
      })),
    };
    stub['connection'] = {
      startSession: async () => ({
        withTransaction: async (body: () => Promise<void>) => body(),
        endSession: async () => undefined,
      }),
    };

    await expect(
      service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});

/**
 * #5602: `conversion_id` is not unique, so two "Extra cashback" rows can share
 * one: an earlier resolved request and the pending one being decided. The
 * market check must judge the pending row the approve or reject changes, not
 * whichever row with that id is read first.
 *
 * The fake collection applies each filter to the rows in order, the way an
 * unsorted Mongo read returns the first match, and applies the update's
 * `$set` to the row it matches.
 */
describe('WalletsService extra-cashback resolve scope reads the row it changes (#5602)', () => {
  const TH_MEMBER = '507f1f77bcf86cd799439012';
  const VN_MEMBER = '507f1f77bcf86cd799439013';
  const TH_MEMBER_2 = '507f1f77bcf86cd799439014';
  const MEMBER_MARKET: Record<string, string> = {
    [TH_MEMBER]: 'TH',
    [VN_MEMBER]: 'VN',
    [TH_MEMBER_2]: 'TH',
  };
  type Row = Record<string, unknown>;

  function cashbackRow(userId: string, status: string): Row {
    return {
      _id: `${userId}-${status}`,
      conversion_id: 4242,
      offer_name: EXTRA_CASHBACK_OFFER_NAME,
      conversion_status: status,
      payout: 50,
      currency: 'THB',
      user_id: userId,
    };
  }

  function serviceOverRows(rows: Row[]) {
    const matching = (filter: Row) =>
      rows.filter((row) =>
        Object.entries(filter).every(([key, value]) => row[key] === value),
      );
    const first = (filter: Row) => matching(filter)[0] ?? null;
    const read = (filter: Row) => ({
      session: () => leanExec(first(filter)),
      select: () => ({ session: () => leanExec(first(filter)) }),
    });
    const findOneAndUpdate = jest.fn((filter: Row, update: { $set: Row }) => {
      const row = first(filter);
      if (row) Object.assign(row, update.$set);
      return leanExec(row ? { ...row } : null);
    });
    const lockMember = jest.fn((filter: { _id: unknown }) =>
      leanExec({ _id: filter._id }),
    );
    const appendRequired = jest.fn(async () => undefined);
    const findOne = jest.fn((filter: Row, _projection?: Row) => read(filter));

    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['conversionModel'] = {
      findOne,
      find: jest.fn((filter: Row) => ({
        session: () => leanExec(matching(filter)),
      })),
      findOneAndUpdate,
      countDocuments: jest.fn((filter: Row) => ({
        session: () => ({ exec: async () => matching(filter).length }),
      })),
    };
    stub['userModel'] = {
      findById: jest.fn((id: unknown) => ({
        session: () => leanExec({ market: MEMBER_MARKET[String(id)] }),
      })),
      findOneAndUpdate: lockMember,
    };
    stub['adminActivity'] = { appendRequired };
    stub['connection'] = {
      startSession: async () => ({
        withTransaction: async (body: () => Promise<void>) => body(),
        endSession: async () => undefined,
      }),
    };
    return { service, findOne, findOneAndUpdate, lockMember, appendRequired };
  }

  const RESOLVED_STATUS = { approve: 'approved', reject: 'rejected' } as const;

  it.each(['approve', 'reject'] as const)(
    'refuses to %s an out-of-market pending row although an in-market row shares its id',
    async (action) => {
      const inMarket = cashbackRow(TH_MEMBER, 'rejected');
      const outOfMarket = cashbackRow(VN_MEMBER, 'pending');
      const rows = [inMarket, outOfMarket];
      const snapshot = rows.map((row) => ({ ...row }));
      const { service, findOneAndUpdate, lockMember, appendRequired } =
        serviceOverRows(rows);

      const refusal = await service
        .resolveCashbackRequest('4242', { action }, ACTOR, TH_ACCESS)
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).message).toBe(
        ADMIN_GEO_OUT_OF_SCOPE,
      );
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(lockMember).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(rows).toEqual(snapshot);
    },
  );

  it.each(['approve', 'reject'] as const)(
    'lets a country admin %s an in-market pending row although an out-of-market row shares its id',
    async (action) => {
      const outOfMarket = cashbackRow(VN_MEMBER, 'approved');
      const inMarket = cashbackRow(TH_MEMBER, 'pending');
      const { service, appendRequired } = serviceOverRows([
        outOfMarket,
        inMarket,
      ]);

      const result = await service.resolveCashbackRequest(
        '4242',
        { action },
        ACTOR,
        TH_ACCESS,
      );

      expect(result.user_id).toBe(TH_MEMBER);
      expect(result.conversion_status).toBe(RESOLVED_STATUS[action]);
      expect(inMarket.conversion_status).toBe(RESOLVED_STATUS[action]);
      expect(outOfMarket.conversion_status).toBe('approved');
      expect(appendRequired).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['approve', 'reject'] as const)(
    'lets head office %s the pending row in any market',
    async (action) => {
      const thRow = cashbackRow(TH_MEMBER, 'rejected');
      const vnPending = cashbackRow(VN_MEMBER, 'pending');
      const { service } = serviceOverRows([thRow, vnPending]);

      const result = await service.resolveCashbackRequest(
        '4242',
        { action },
        ACTOR,
      );

      expect(result.user_id).toBe(VN_MEMBER);
      expect(vnPending.conversion_status).toBe(RESOLVED_STATUS[action]);
      expect(thRow.conversion_status).toBe('rejected');
    },
  );

  /**
   * The count fence allows one pending row, so the write would land on the
   * row the market check read anyway. Binding the write, and the member read
   * before it, to that row's `_id` keeps it so if the fence ever changes.
   */
  it.each(['approve', 'reject'] as const)(
    '%s binds the write to the _id of the pending row the market check read',
    async (action) => {
      const other = cashbackRow(VN_MEMBER, 'approved');
      const checked = cashbackRow(TH_MEMBER, 'pending');
      const { service, findOne, findOneAndUpdate } = serviceOverRows([
        other,
        checked,
      ]);

      await service.resolveCashbackRequest(
        '4242',
        { action },
        ACTOR,
        TH_ACCESS,
      );

      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(findOneAndUpdate.mock.calls[0][0]).toEqual({
        conversion_id: 4242,
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        conversion_status: 'pending',
        _id: checked._id,
      });
      if (action === 'approve') {
        const ownerReads = findOne.mock.calls.filter(
          (call) => call[1] !== undefined,
        );
        expect(ownerReads).toHaveLength(1);
        expect(ownerReads[0][0]).toMatchObject({ _id: checked._id });
      }
    },
  );

  /**
   * Several pending rows sharing the id are refused as ambiguous, but only
   * after every one of them passed the market check: an admin outside any
   * of them gets the 403 and never learns that a second pending row exists.
   */
  describe('several pending rows share the id', () => {
    async function outcomeOf(rows: Row[], access?: typeof TH_ACCESS) {
      const { service, findOneAndUpdate, appendRequired } =
        serviceOverRows(rows);
      const outcome = await service
        .resolveCashbackRequest('4242', { action: 'approve' }, ACTOR, access)
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      return outcome as HttpException;
    }

    it.each(['approve', 'reject'] as const)(
      'a country admin outside one of them is refused 403 on %s, not told there are two',
      async (action) => {
        const rows = [
          cashbackRow(TH_MEMBER, 'pending'),
          cashbackRow(VN_MEMBER, 'pending'),
        ];
        const snapshot = rows.map((row) => ({ ...row }));
        const { service, findOneAndUpdate, appendRequired } =
          serviceOverRows(rows);

        const refusal = await service
          .resolveCashbackRequest('4242', { action }, ACTOR, TH_ACCESS)
          .then(
            () => null,
            (error: unknown) => error,
          );

        expect(refusal).toBeInstanceOf(ForbiddenException);
        expect((refusal as ForbiddenException).message).toBe(
          ADMIN_GEO_OUT_OF_SCOPE,
        );
        expect(findOneAndUpdate).not.toHaveBeenCalled();
        expect(appendRequired).not.toHaveBeenCalled();
        expect(rows).toEqual(snapshot);
      },
    );

    it('a country admin whose markets hold all of them still gets the 409', async () => {
      const refusal = await outcomeOf(
        [
          cashbackRow(TH_MEMBER, 'pending'),
          cashbackRow(TH_MEMBER_2, 'pending'),
        ],
        TH_ACCESS,
      );

      expect(refusal).toBeInstanceOf(ConflictException);
      expect(refusal.getResponse()).toMatchObject({ pending_matches: 2 });
    });

    it('head office still gets the 409', async () => {
      const refusal = await outcomeOf([
        cashbackRow(TH_MEMBER, 'pending'),
        cashbackRow(VN_MEMBER, 'pending'),
      ]);

      expect(refusal).toBeInstanceOf(ConflictException);
      expect(refusal.getResponse()).toMatchObject({ pending_matches: 2 });
    });
  });

  it('still refuses a country admin a replay of an out-of-market request, without naming its status', async () => {
    const rows = [cashbackRow(VN_MEMBER, 'approved')];
    const { service, findOneAndUpdate } = serviceOverRows(rows);

    await expect(
      service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  /**
   * An approved row counts toward its `user_id` member and toward the member
   * its legacy `aff_sub1` names (`buildApprovedUserConversionsFilter`), so the
   * market check covers both. The row's own `market` decides only when
   * neither names a member.
   */
  describe('checks every member the row credits', () => {
    function legacyRow(
      affSub1Member: string,
      market: string,
      userId?: string,
    ): Row {
      return {
        _id: `legacy-${affSub1Member}`,
        conversion_id: 4242,
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        conversion_status: 'pending',
        payout: 50,
        currency: 'THB',
        ...(userId ? { user_id: userId } : {}),
        aff_sub1: `user_id:${affSub1Member}`,
        market,
      };
    }

    async function expectOutOfScopeAndNothingWritten(
      rows: Row[],
      action: 'approve' | 'reject',
    ) {
      const snapshot = rows.map((row) => ({ ...row }));
      const { service, findOneAndUpdate, lockMember, appendRequired } =
        serviceOverRows(rows);

      const refusal = await service
        .resolveCashbackRequest('4242', { action }, ACTOR, TH_ACCESS)
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).message).toBe(
        ADMIN_GEO_OUT_OF_SCOPE,
      );
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(lockMember).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(rows).toEqual(snapshot);
    }

    it.each(['approve', 'reject'] as const)(
      'refuses to %s a row whose aff_sub1 names an out-of-market member although the row says TH',
      async (action) => {
        await expectOutOfScopeAndNothingWritten(
          [legacyRow(VN_MEMBER, 'TH')],
          action,
        );
      },
    );

    it.each(['approve', 'reject'] as const)(
      'refuses to %s a row whose user_id is in-market but whose aff_sub1 is not, with the 403 before the two-member 409',
      async (action) => {
        await expectOutOfScopeAndNothingWritten(
          [legacyRow(VN_MEMBER, 'TH', TH_MEMBER)],
          action,
        );
      },
    );

    it('lets a country admin approve a row whose aff_sub1 names an in-market member, whatever the row says', async () => {
      const row = legacyRow(TH_MEMBER, 'VN');
      const { service, lockMember } = serviceOverRows([row]);

      const result = await service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
        TH_ACCESS,
      );

      expect(result.conversion_status).toBe('approved');
      expect(row.conversion_status).toBe('approved');
      expect(String(lockMember.mock.calls[0][0]._id)).toBe(TH_MEMBER);
    });

    it('lets head office approve a row whose aff_sub1 names a member in any market', async () => {
      const row = legacyRow(VN_MEMBER, 'TH');
      const { service } = serviceOverRows([row]);

      const result = await service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
      );

      expect(result.conversion_status).toBe('approved');
      expect(row.conversion_status).toBe('approved');
    });
  });
});
