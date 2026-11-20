import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import {
  ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
  type AdminV2GoGoPassSummaryResponse,
} from '@gogocash/contracts';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { MongoAdminGoGoPassAdapter } from './admin-gogopass.mongo.adapter';
import { AdminGoGoPassService } from './admin-gogopass.service';
import {
  FIXTURE_NOW,
  IDS,
  addVietnamMember,
  goGoPassFixture,
  goGoPassModels,
  type GoGoPassFixture,
  type GoGoPassModels,
} from './testing/fake-gogopass-store';

/**
 * #4209 (BE-10): the three GoGoPass admin reads against the in-memory
 * collections. The fixture is the admin mock's five members as the API stores
 * them, so at the mock's clock (1 Nov 2026 04:00 UTC) the numbers must be the
 * mock's: 4 pilot members, 3 waivers, 47.90 THB and 38 points.
 */

const PRODUCTION: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
const country = (...codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});

function setup(edit: (fixture: GoGoPassFixture) => void = () => undefined): {
  service: AdminGoGoPassService;
  models: GoGoPassModels;
} {
  const fixture = goGoPassFixture();
  edit(fixture);
  const models = goGoPassModels(fixture);
  const service = new AdminGoGoPassService(
    new MongoAdminGoGoPassAdapter(
      models.memberships as never,
      models.redemptions as never,
      models.points as never,
    ),
    new MongoUserReadAdapter(models.users as never),
  );
  return { service, models };
}

const BENEFITS = {
  questBoostPercent: 20,
  freeWithdrawalsPerMonth: 2,
  waiverCap: { amount: 20, currency: 'THB' as const },
};

describe('AdminGoGoPassService summary (#4209)', () => {
  it('matches the admin mock at its clock: 4 members, 3 waivers, 47.90 THB, 38 points', async () => {
    const { service } = setup();

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(summary).toEqual<AdminV2GoGoPassSummaryResponse>({
      entitlementId: 'gogopass',
      pilotMembers: 4,
      pilotCap: 100,
      freeWithdrawalsUsed: 3,
      feesWaived: { amount: 47.9, currency: 'THB' },
      extraQuestPoints: 38,
      benefits: BENEFITS,
      renewalsRecorded: false,
    });
  });

  it('reads one membership set: RevenueCat, gogopass, this environment, a contract status, not erased', async () => {
    const { service, models } = setup();

    await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    const pipeline = models.memberships.pipelines[0];
    expect(pipeline[0]).toEqual({
      $match: {
        source: 'revenuecat',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_status: {
          $in: [
            'active',
            'billing_issue',
            'cancelled',
            'expired',
            'grace_period',
          ],
        },
      },
    });
    expect(JSON.stringify(pipeline)).toContain('"anonymized_at":null');
    expect(models.memberships.maxTimes.length).toBeGreaterThan(0);
  });

  it.each([
    ['the legacy admin membership', 'adminSource'],
    ['another entitlement', 'otherEntitlement'],
    ['a sandbox row in production', 'sandbox'],
    ['a status outside the contract', 'unknownStatus'],
    ['an erased account', 'anonymized'],
  ] as const)(
    'leaves out %s, with its waivers and points',
    async (_label, key) => {
      // Each excluded member is an active one with a 20 THB waiver and 100
      // points; moving it into the set would change every number.
      const { service } = setup((fixture) => {
        fixture.memberships = fixture.memberships.filter(
          (row) => String(row.user_id) !== String(IDS[key]),
        );
      });
      const without = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);
      const { service: withRow } = setup();
      const withIt = await withRow.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);
      expect(withIt).toEqual(without);
    },
  );

  it('takes sandbox rows instead when this process is not production and asks for sandbox', async () => {
    const { service } = setup();

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, {
      NODE_ENV: 'test',
      REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
    });

    // Only the sandbox row: its month [1 Nov, 1 Dec) holds one 20 THB waiver.
    expect(summary).toMatchObject({
      pilotMembers: 1,
      freeWithdrawalsUsed: 1,
      feesWaived: { amount: 20, currency: 'THB' },
      extraQuestPoints: 100,
    });
  });

  it('keeps production in production even when sandbox is asked for', async () => {
    const { service, models } = setup();

    await service.summary(HQ_ACCESS, FIXTURE_NOW, {
      NODE_ENV: 'production',
      REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
    });

    expect(models.memberships.pipelines[0][0]).toMatchObject({
      $match: { provider_environment: 'production' },
    });
  });

  it('counts a waiver only when its period_start is this benefit month’s start exactly', async () => {
    const { service, models } = setup();

    await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    // u1's month is [15 Oct, 15 Nov); u2 has no original purchase, so its
    // month falls back to start_date: [1 Nov, 1 Dec). u8 is expired.
    const filter = models.redemptions.filters[0];
    expect(filter).toEqual({
      $or: expect.arrayContaining([
        {
          user_id: IDS.u1,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-10-15T00:00:00.000Z'),
        },
        {
          user_id: IDS.u2,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-11-01T00:00:00.000Z'),
        },
      ]),
      slot: { $in: [1, 2] },
    });
    // Pilot members only: u1, u2, u4, u7.
    expect((filter.$or as unknown[]).length).toBe(4);
  });

  it('anchors the month on original_purchase_at before start_date', async () => {
    const { service } = setup((fixture) => {
      const u7 = fixture.memberships.find(
        (row) => String(row.user_id) === String(IDS.u7),
      )!;
      // Bought 20 Jul, joined the pilot 1 Aug: the month is [20 Oct, 20 Nov).
      u7.original_purchase_at = new Date('2026-07-20T00:00:00.000Z');
      fixture.redemptions.push(
        {
          user_id: IDS.u7,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-10-20T00:00:00.000Z'),
          slot: 1,
          discount_amount: 0.1,
        },
        {
          user_id: IDS.u7,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-11-01T00:00:00.000Z'),
          slot: 2,
          discount_amount: 0.2,
        },
      );
    });

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(summary.freeWithdrawalsUsed).toBe(4);
    expect(summary.feesWaived).toEqual({ amount: 48, currency: 'THB' });
  });

  it('gives 0 for a member whose anchor is after now, without failing the read', async () => {
    const { service } = setup((fixture) => {
      const u1 = fixture.memberships.find(
        (row) => String(row.user_id) === String(IDS.u1),
      )!;
      u1.original_purchase_at = new Date('2026-11-02T00:00:00.000Z');
    });

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(summary.pilotMembers).toBe(4);
    expect(summary.freeWithdrawalsUsed).toBe(2);
    expect(summary.feesWaived).toEqual({ amount: 32.4, currency: 'THB' });
  });

  it('adds the fees in whole satang, so binary dust never reaches the total', async () => {
    const { service } = setup((fixture) => {
      fixture.redemptions = fixture.redemptions.filter(
        (row) => String(row.user_id) !== String(IDS.u2),
      );
      fixture.redemptions.push(
        {
          user_id: IDS.u2,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-11-01T00:00:00.000Z'),
          slot: 1,
          discount_amount: 0.1,
        },
        {
          user_id: IDS.u2,
          benefit_key: 'withdraw_fee_waiver_v1',
          period_start: new Date('2026-11-01T00:00:00.000Z'),
          slot: 2,
          discount_amount: 0.2,
        },
      );
    });

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    // 15.50 + 0.10 + 0.20, never 15.799999999999999.
    expect(summary.feesWaived).toEqual({ amount: 15.8, currency: 'THB' });
  });

  it('nets each member’s bonus rows at 0 or more, expired members included', async () => {
    const { service, models } = setup();

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    // u1 40 - 10 = 30, u2 8, u4 1 - 3 floors at 0, u8 5 - 5 = 0.
    expect(summary.extraQuestPoints).toBe(38);
    expect(models.points.filters[0]).toEqual({
      user_id: { $in: expect.arrayContaining([IDS.u1, IDS.u8]) },
      type: { $in: ['add', 'remove'] },
      action: 'quest_task_v2_gogopass_bonus',
    });
    expect(
      (models.points.filters[0].user_id as { $in: unknown[] }).$in,
    ).toHaveLength(5);
  });

  it.each([
    ['1', true],
    ['true', false],
    ['01', false],
    [' 1', false],
    [undefined, false],
  ])(
    'renewalsRecorded is %p -> %p (only the literal "1")',
    async (value, expected) => {
      const { service } = setup();
      const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
      if (value !== undefined) env.GOGOPASS_BILLING_LEDGER_ENABLED = value;

      const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, env);

      expect(summary.renewalsRecorded).toBe(expected);
    },
  );

  it('answers zeros with the benefits and the cap when nobody is a member (board 1D)', async () => {
    const { service, models } = setup((fixture) => {
      fixture.memberships = [];
    });

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(summary).toEqual({
      entitlementId: 'gogopass',
      pilotMembers: 0,
      pilotCap: 100,
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: 'THB' },
      extraQuestPoints: 0,
      benefits: BENEFITS,
      renewalsRecorded: false,
    });
    // Nothing to look up when there are no members.
    expect(models.redemptions.calls).toEqual([]);
    expect(models.points.calls).toEqual([]);
  });

  it('counts only in-market members for a country admin', async () => {
    const { service: hq } = setup(addVietnamMember);
    const { service: thailand } = setup(addVietnamMember);
    const { service: vietnam } = setup(addVietnamMember);

    const all = await hq.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);
    const th = await thailand.summary(country('TH'), FIXTURE_NOW, PRODUCTION);
    const vn = await vietnam.summary(country('VN'), FIXTURE_NOW, PRODUCTION);

    expect(all).toMatchObject({
      pilotMembers: 5,
      freeWithdrawalsUsed: 4,
      feesWaived: { amount: 52.9, currency: 'THB' },
      extraQuestPoints: 45,
    });
    // u4 has no market stored: a legacy home-market account, so Thailand.
    expect(th).toMatchObject({
      pilotMembers: 4,
      freeWithdrawalsUsed: 3,
      feesWaived: { amount: 47.9, currency: 'THB' },
      extraQuestPoints: 38,
    });
    expect(vn).toMatchObject({
      pilotMembers: 1,
      freeWithdrawalsUsed: 1,
      feesWaived: { amount: 5, currency: 'THB' },
      extraQuestPoints: 7,
    });
  });

  it('gives an admin with no country assigned zeros, without reading', async () => {
    const { service, models } = setup(addVietnamMember);

    const summary = await service.summary(country(), FIXTURE_NOW, PRODUCTION);

    expect(summary).toMatchObject({
      pilotMembers: 0,
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: 'THB' },
      extraQuestPoints: 0,
      benefits: BENEFITS,
      pilotCap: 100,
    });
    expect(models.memberships.calls).toEqual([]);
  });
});

/**
 * #5140 L3: the waiver read and the points read are independent, so they run
 * together. The waiver read is held open here; the points read must already
 * have started, and the numbers must be the sequential ones.
 */
describe('AdminGoGoPassService reads run in parallel (#5140 L3)', () => {
  function holdWaivers(models: GoGoPassModels) {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const find = models.redemptions.find.bind(models.redemptions);
    models.redemptions.find = ((filter: Record<string, unknown>) => {
      const query = find(filter);
      const exec = query.exec.bind(query);
      query.exec = () => gate.then(() => exec());
      return query;
    }) as typeof models.redemptions.find;
    return release;
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it('summary starts the points read while the waiver read is still open', async () => {
    const { service, models } = setup();
    const release = holdWaivers(models);

    const pending = service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);
    await settle();
    expect(models.points.calls).toContain('find');
    release();

    await expect(pending).resolves.toMatchObject({
      pilotMembers: 4,
      freeWithdrawalsUsed: 3,
      feesWaived: { amount: 47.9, currency: 'THB' },
      extraQuestPoints: 38,
    });
  });

  it('member starts the points read while the waiver read is still open', async () => {
    const { service, models } = setup();
    const release = holdWaivers(models);

    const pending = service.member(
      String(IDS.u1),
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );
    await settle();
    expect(models.points.calls).toContain('find');
    release();

    await expect(pending).resolves.toMatchObject({
      freeWithdrawalsUsed: 1,
      feesWaived: { amount: 15.5, currency: 'THB' },
      extraQuestPoints: 30,
    });
  });
});

/**
 * #5140 L5: the scope sits inside the `$lookup`, and the fake store keeps
 * Mongo's rule that an ObjectId and its hex string are different values.
 */
describe('AdminGoGoPassService $lookup scope (#5140 L5)', () => {
  it('joins users with the market scope and the erased filter inside the join', async () => {
    const { service, models } = setup();

    await service.summary(country('TH'), FIXTURE_NOW, PRODUCTION);

    expect(models.memberships.pipelines[0][1]).toEqual({
      $lookup: {
        from: 'users',
        localField: 'user_id',
        foreignField: '_id',
        pipeline: [
          { $match: mergeMarketScope({ anonymized_at: null }, ['TH']) },
          { $project: { username: 1 } },
        ],
        as: 'user',
      },
    });
  });

  it('does not match an ObjectId against its hex string, as Mongo does not', async () => {
    const { service } = setup((fixture) => {
      // A string user_id on the membership would never join a user _id.
      fixture.memberships = fixture.memberships.map((row) => ({
        ...row,
        user_id: String(row.user_id),
      }));
    });

    const summary = await service.summary(HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(summary.pilotMembers).toBe(0);
  });
});

describe('AdminGoGoPassService members (#4209)', () => {
  it('lists newest joined first, then user id, page 1 of 20 by default, in the contract shape', async () => {
    const { service } = setup();

    const page = await service.members({}, HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(page.meta).toEqual({ total: 5, page: 1, limit: 20, totalPages: 1 });
    expect(page.data).toEqual([
      {
        userId: String(IDS.u7),
        memberName: { displayName: 'pim.ws', source: 'username' },
        joinedAt: '2026-08-01T00:00:00.000Z',
        store: 'play_store',
        status: 'grace_period',
        freeWithdrawalsUsed: 0,
      },
      {
        userId: String(IDS.u4),
        memberName: { displayName: null, source: null },
        joinedAt: '2026-06-01T00:00:00.000Z',
        store: 'app_store',
        status: 'billing_issue',
        freeWithdrawalsUsed: 0,
      },
      {
        userId: String(IDS.u2),
        memberName: { displayName: 'Nok_Thai', source: 'username' },
        joinedAt: '2026-03-01T00:00:00.000Z',
        store: 'play_store',
        status: 'cancelled',
        freeWithdrawalsUsed: 2,
      },
      {
        userId: String(IDS.u1),
        memberName: { displayName: 'somchai.k', source: 'username' },
        joinedAt: '2026-01-15T00:00:00.000Z',
        store: 'app_store',
        status: 'active',
        freeWithdrawalsUsed: 1,
      },
      // Expired: outside the pilot, so its waiver is not this month's.
      {
        userId: String(IDS.u8),
        memberName: { displayName: 'ex.member', source: 'username' },
        joinedAt: '2025-12-01T00:00:00.000Z',
        store: 'app_store',
        status: 'expired',
        freeWithdrawalsUsed: 0,
      },
    ]);
  });

  it('breaks a joined-date tie by user id, ascending', async () => {
    const { service } = setup((fixture) => {
      for (const row of fixture.memberships) {
        if ([String(IDS.u7), String(IDS.u4)].includes(String(row.user_id))) {
          row.start_date = new Date('2026-09-01T00:00:00.000Z');
        }
      }
    });

    const page = await service.members({}, HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    expect(page.data.slice(0, 2).map((row) => row.userId)).toEqual([
      String(IDS.u4),
      String(IDS.u7),
    ]);
  });

  it('sends contract keys only: no email, phone, market or provider ids', async () => {
    const { service } = setup();

    const page = await service.members({}, HQ_ACCESS, FIXTURE_NOW, PRODUCTION);

    for (const row of page.data) {
      expect(Object.keys(row).sort()).toEqual([
        'freeWithdrawalsUsed',
        'joinedAt',
        'memberName',
        'status',
        'store',
        'userId',
      ]);
    }
    const text = JSON.stringify(page);
    expect(text).not.toContain('@example.com');
    expect(text).not.toContain('+668');
    expect(text).not.toContain('rc-');
    expect(text).not.toContain('gogopass_monthly');
  });

  it('pages with skip and limit and reports the total', async () => {
    const { service } = setup();

    const page = await service.members(
      { page: 2, limit: 2 },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.meta).toEqual({ total: 5, page: 2, limit: 2, totalPages: 3 });
    expect(page.data.map((row) => row.userId)).toEqual([
      String(IDS.u2),
      String(IDS.u1),
    ]);
  });

  it('filters by status', async () => {
    const { service } = setup();

    const page = await service.members(
      { status: 'cancelled' },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.data.map((row) => row.userId)).toEqual([String(IDS.u2)]);
    expect(page.meta.total).toBe(1);
  });

  it('matches a username by part, case ignored', async () => {
    const { service } = setup();

    const page = await service.members(
      { q: 'NOK_' },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.data.map((row) => row.userId)).toEqual([String(IDS.u2)]);
  });

  it('matches a member id exactly, case ignored', async () => {
    const { service } = setup();

    const page = await service.members(
      { q: String(IDS.u8).toUpperCase() },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.data.map((row) => row.userId)).toEqual([String(IDS.u8)]);
  });

  it.each(['.*', '%', '*', 's.mchai'])(
    'reads %p as ordinary characters',
    async (q) => {
      const { service } = setup();

      const page = await service.members(
        { q },
        HQ_ACCESS,
        FIXTURE_NOW,
        PRODUCTION,
      );

      expect(page.data).toEqual([]);
      expect(page.meta.total).toBe(0);
    },
  );

  it('treats an empty search as no search', async () => {
    const { service } = setup();

    const page = await service.members(
      { q: '' },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.meta.total).toBe(5);
  });

  it('calls an unknown or missing store "unknown"', async () => {
    const { service } = setup((fixture) => {
      for (const row of fixture.memberships) {
        if (String(row.user_id) === String(IDS.u7))
          row.provider_store = 'weird';
        if (String(row.user_id) === String(IDS.u8)) delete row.provider_store;
        if (String(row.user_id) === String(IDS.u1)) {
          row.provider_store = 'APP_STORE';
        }
      }
    });

    const page = await service.members({}, HQ_ACCESS, FIXTURE_NOW, PRODUCTION);
    const storeOf = (id: unknown) =>
      page.data.find((row) => row.userId === String(id))?.store;

    expect(storeOf(IDS.u7)).toBe('unknown');
    expect(storeOf(IDS.u8)).toBe('unknown');
    expect(storeOf(IDS.u1)).toBe('app_store');
  });

  it('leaves out-of-market members out of the rows and the total', async () => {
    const { service } = setup(addVietnamMember);

    const page = await service.members(
      {},
      country('TH'),
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page.meta.total).toBe(5);
    expect(page.data.map((row) => row.userId)).not.toContain(
      String(IDS.vietnam),
    );
  });

  it('even a whole member id does not find an out-of-market member', async () => {
    const { service } = setup(addVietnamMember);

    const page = await service.members(
      { q: String(IDS.vietnam) },
      country('TH'),
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
  });

  it('gives an admin with no country assigned an empty page, without reading', async () => {
    const { service, models } = setup();

    const page = await service.members(
      { page: 3, limit: 10 },
      country(),
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(page).toEqual({
      data: [],
      meta: { total: 0, page: 3, limit: 10, totalPages: 0 },
    });
    expect(models.memberships.calls).toEqual([]);
  });

  it('looks up waivers only for the pilot members on the page', async () => {
    const { service, models } = setup();

    await service.members(
      { page: 1, limit: 2 },
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    // Page 1 of 2 is u7 and u4; both are in the pilot.
    const clauses = models.redemptions.filters[0].$or as Record<
      string,
      unknown
    >[];
    expect(clauses.map((clause) => String(clause.user_id)).sort()).toEqual(
      [String(IDS.u4), String(IDS.u7)].sort(),
    );
  });
});

describe('AdminGoGoPassService member (#4209)', () => {
  it('answers one member in the contract shape', async () => {
    const { service } = setup();

    const member = await service.member(
      String(IDS.u1),
      HQ_ACCESS,
      FIXTURE_NOW,
      { NODE_ENV: 'test', GOGOPASS_BILLING_LEDGER_ENABLED: '1' },
    );

    expect(member).toEqual({
      userId: String(IDS.u1),
      memberName: { displayName: 'somchai.k', source: 'username' },
      joinedAt: '2026-01-15T00:00:00.000Z',
      store: 'app_store',
      status: 'active',
      freeWithdrawalsUsed: 1,
      renewsAt: '2027-01-15T00:00:00.000Z',
      renewalsRecorded: true,
      feesWaived: { amount: 15.5, currency: 'THB' },
      extraQuestPoints: 30,
    });
  });

  it('gives renewsAt null while renewals are not recorded, even when it will renew', async () => {
    const { service } = setup();

    const member = await service.member(
      String(IDS.u1),
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(member.renewalsRecorded).toBe(false);
    expect(member.renewsAt).toBeNull();
  });

  it.each([
    ['false', false],
    ['missing', undefined],
    ['null', null],
  ])(
    'gives renewsAt null when will_renew is %s, even while recorded',
    async (_label, value) => {
      const { service } = setup((fixture) => {
        const u1 = fixture.memberships.find(
          (row) => String(row.user_id) === String(IDS.u1),
        )!;
        if (value === undefined) delete u1.will_renew;
        else u1.will_renew = value;
      });

      const member = await service.member(
        String(IDS.u1),
        HQ_ACCESS,
        FIXTURE_NOW,
        { NODE_ENV: 'test', GOGOPASS_BILLING_LEDGER_ENABLED: '1' },
      );

      expect(member.renewalsRecorded).toBe(true);
      expect(member.renewsAt).toBeNull();
    },
  );

  it('covers this benefit month: both of u2’s waivers, 32.40 THB', async () => {
    const { service } = setup();

    const member = await service.member(
      String(IDS.u2),
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(member).toMatchObject({
      freeWithdrawalsUsed: 2,
      feesWaived: { amount: 32.4, currency: 'THB' },
      extraQuestPoints: 8,
    });
  });

  it('gives 0 waivers outside the pilot, and still the net points', async () => {
    const { service, models } = setup();

    const member = await service.member(
      String(IDS.u8),
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(member).toMatchObject({
      status: 'expired',
      freeWithdrawalsUsed: 0,
      feesWaived: { amount: 0, currency: 'THB' },
      extraQuestPoints: 0,
    });
    expect(models.redemptions.calls).toEqual([]);
  });

  it('names a member with no username with a null display name', async () => {
    const { service } = setup();

    const member = await service.member(
      String(IDS.u4),
      HQ_ACCESS,
      FIXTURE_NOW,
      PRODUCTION,
    );

    expect(member.memberName).toEqual({ displayName: null, source: null });
    expect(member.extraQuestPoints).toBe(0);
  });

  it.each(['abc', '665f0c0ffee0000000000a0', `${String(IDS.u1)}0`, ''])(
    'answers 400 "User not found" for the id %p, before any read',
    async (userId) => {
      const { service, models } = setup();

      const error = await service
        .member(userId, HQ_ACCESS, FIXTURE_NOW, PRODUCTION)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toEqual({
        message: 'User not found',
      });
      expect(models.users.calls).toEqual([]);
      expect(models.memberships.calls).toEqual([]);
    },
  );

  it.each([
    ['an unknown member', '665f0c0ffee0000000000dd1'],
    ['an erased member', String(IDS.anonymized)],
  ])('answers 404 "User not found" for %s', async (_label, userId) => {
    const { service, models } = setup();

    const error = await service
      .member(userId, HQ_ACCESS, FIXTURE_NOW, PRODUCTION)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toEqual({
      message: 'User not found',
    });
    expect(models.memberships.calls).toEqual([]);
  });

  it('answers 403 for an out-of-market member before the membership is read', async () => {
    const { service, models } = setup(addVietnamMember);

    const error = await service
      .member(String(IDS.vietnam), country('TH'), FIXTURE_NOW, PRODUCTION)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
    expect(models.memberships.calls).toEqual([]);
    expect(models.redemptions.calls).toEqual([]);
    expect(models.points.calls).toEqual([]);
  });

  it('answers 403 to an admin with no country assigned', async () => {
    const { service, models } = setup();

    await expect(
      service.member(String(IDS.u1), country(), FIXTURE_NOW, PRODUCTION),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(models.memberships.calls).toEqual([]);
  });

  it('refuses a country admin a member with no market stored, as every member page does', async () => {
    const { service, models } = setup();

    // The list folds a missing market into Thailand; the one-member read does
    // not (marketCodesOf reads no market as none). Spec risk, existing
    // behaviour on every member page.
    await expect(
      service.member(String(IDS.u4), country('TH'), FIXTURE_NOW, PRODUCTION),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(models.memberships.calls).toEqual([]);
  });

  it.each([
    ['no membership row at all', 'noMembership'],
    ['a legacy admin membership', 'adminSource'],
    ['a sandbox row in production', 'sandbox'],
    ['a status outside the contract', 'unknownStatus'],
  ] as const)(
    'answers 404 with the no-membership words for %s',
    async (_label, key) => {
      const { service } = setup();

      const error = await service
        .member(String(IDS[key]), HQ_ACCESS, FIXTURE_NOW, PRODUCTION)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(NotFoundException);
      expect((error as NotFoundException).getResponse()).toEqual({
        message: ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
      });
    },
  );
});
