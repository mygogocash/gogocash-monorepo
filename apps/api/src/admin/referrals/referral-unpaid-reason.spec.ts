import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE,
  ADMIN_V2_REFERRAL_UNPAID_REASONS,
} from '@gogocash/contracts';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  bonusDebtRowFrom,
  classifyBonusDebt,
} from 'src/point/referral-bonus-watch';
import { CONVERSION_CAP_IDENTITY_FIELDS } from 'src/withdraw/conversion-offer-identity.util';
import { PURCHASE_TERMS_NET_FIELDS } from 'src/withdraw/withdraw-conversion-cap';

import { AdminScopeService } from '../scope/admin-scope.service';
import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';

/**
 * #4195 BE-30: the "why not paid" filter on the unpaid referral bonuses
 * (`GET /admin/referral-unpaid?reason=`), as agreed in
 * `packages/contracts/src/admin-v2-money-home.ts`. `reason` keeps one
 * reason's bonuses in `data`, `total`, `totalPages` and `owedTotal`, before
 * the page is cut; `byReason` still splits every owed bonus. Every figure is
 * whole satang divided by 100 once, so the rows, the total and the split
 * reconcile to the satang.
 *
 * The owed bonuses are the admin mock's five valued ones
 * (`apps/admin/src/lib/mockAdminV2MoneyHome.ts`), stored as Mongo holds them,
 * beside purchases that owe nothing. The fakes answer as Mongoose does: a
 * lean read keeps only `_id` and the selected fields, so a field the
 * classifier reads but the projection drops is missing here too.
 */

type Doc = Record<string, unknown>;

const NOW = new Date('2026-10-30T02:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const id = (tail: string) => `665f0c0ffee0000000000${tail}`;
const oid = (tail: string) => new Types.ObjectId(id(tail));

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const ARUN = id('001');
const NOK = id('002');
const KRIT = id('003');
const MINT = id('004');
const PLOY = id('005');
const BEAM = id('006');
const FAH = id('007');
const TOR = id('008');

/** Members as stored; `referred_by` is the inviter's id as text. */
const USERS: Doc[] = [
  { _id: oid('001'), username: 'arun.w' },
  { _id: oid('002'), username: 'nok.p', referred_by: ARUN },
  { _id: oid('003'), username: 'krit.s' },
  { _id: oid('004'), username: 'mint.t', referred_by: KRIT },
  { _id: oid('005'), username: 'ploy.c', referred_by: ARUN },
  { _id: oid('006'), username: 'beam.j' },
  { _id: oid('007'), username: 'fah.s', referred_by: BEAM },
  { _id: oid('008'), username: 'tor.n' },
];

/** A friend's purchase as stored. */
function purchase(tail: string, friendTail: string, fields: Doc): Doc {
  return {
    _id: oid(tail),
    user_id: oid(friendTail),
    createdAt: ago(45 * DAY),
    updatedAt: ago(40 * DAY),
    ...fields,
  };
}

const SETTLED_ZERO = {
  referral_bonus_dispatch_status: 'settled',
  referral_bonus_dispatch_outcome: 'zero_bonus',
};

const STORED: Doc[] = [
  // Owed: eight nights of failures, and the retry stopped.
  purchase('b01', '002', {
    conversion_id: 700101,
    payout: 120.45,
    referral_bonus_dispatch_status: 'exhausted',
  }),
  // Owed: settled as a zero bonus although the friend earned cashback.
  purchase('b02', '004', {
    conversion_id: 700102,
    payout: 6.6,
    ...SETTLED_ZERO,
  }),
  purchase('b03', '005', { conversion_id: 700103, payout: 2, ...SETTLED_ZERO }),
  // Owed: no pass has moved it for four days. A partner refresh wrote the
  // row two hours ago, so only the due time shows that it is stuck.
  purchase('b04', '007', {
    conversion_id: 700104,
    payout: 80.1,
    referral_bonus_dispatch_status: 'failed',
    referral_bonus_dispatch_next_attempt_at: ago(4 * DAY),
    updatedAt: ago(2 * HOUR),
  }),
  purchase('b05', '008', { payout: 0.67, ...SETTLED_ZERO }),
  // Not owed: paid; waiting for the next pass; reversed by the partner; a
  // true zero; and a purchase the payout writer never marked.
  purchase('c01', '002', {
    conversion_id: 700110,
    payout: 900,
    referral_bonus_dispatch_status: 'settled',
    referral_bonus_dispatch_outcome: 'paid',
  }),
  purchase('c02', '004', {
    conversion_id: 700111,
    payout: 50,
    referral_bonus_dispatch_status: 'pending',
    referral_bonus_dispatch_next_attempt_at: new Date(NOW.getTime() + HOUR),
    updatedAt: ago(HOUR),
  }),
  purchase('c03', '005', {
    conversion_id: 700112,
    payout: 300,
    referral_bonus_dispatch_status: 'exhausted',
    conversion_status: 'rejected',
  }),
  purchase('c04', '008', { conversion_id: 700113, payout: 0, ...SETTLED_ZERO }),
  purchase('c05', '007', {
    conversion_id: 700114,
    payout: 500,
    updatedAt: ago(10 * DAY),
  }),
];

const ROW_B01 = {
  _id: id('b01'),
  conversion_id: 700101,
  inviter: { _id: ARUN, username: 'arun.w' },
  friend: { _id: NOK, username: 'nok.p' },
  friend_cashback: 120.45,
  owed: 18.06,
  reason: 'gave_up',
};
const ROW_B04 = {
  _id: id('b04'),
  conversion_id: 700104,
  inviter: { _id: BEAM, username: 'beam.j' },
  friend: { _id: FAH, username: 'fah.s' },
  friend_cashback: 80.1,
  owed: 12.01,
  reason: 'stuck',
};
const ROW_B02 = {
  _id: id('b02'),
  conversion_id: 700102,
  inviter: { _id: KRIT, username: 'krit.s' },
  friend: { _id: MINT, username: 'mint.t' },
  friend_cashback: 6.6,
  owed: 0.99,
  reason: 'rounded_away',
};
const ROW_B03 = {
  _id: id('b03'),
  conversion_id: 700103,
  inviter: { _id: ARUN, username: 'arun.w' },
  friend: { _id: PLOY, username: 'ploy.c' },
  friend_cashback: 2,
  owed: 0.3,
  reason: 'rounded_away',
};
/** No conversion number, and the friend has no inviter on record. */
const ROW_B05 = {
  _id: id('b05'),
  inviter: { _id: '', username: '' },
  friend: { _id: TOR, username: 'tor.n' },
  friend_cashback: 0.67,
  owed: 0.1,
  reason: 'rounded_away',
};

/** Every reason's share: whole satang added, then divided by 100 once. */
const SPLIT = {
  gave_up: { owed: 18.06, count: 1 },
  stuck: { owed: 12.01, count: 1 },
  rounded_away: { owed: 1.39, count: 3 },
};

const EMPTY = {
  data: [],
  meta: {
    total: 0,
    page: 1,
    limit: 20,
    totalPages: 1,
    owedTotal: 0,
    byReason: {},
  },
};

/** `.select('a b')` on a lean read, as Mongoose applies it. */
function projected(doc: Doc, fields: readonly string[]): Doc {
  return Object.fromEntries(
    Object.entries(doc).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

/** The top-level filters these reads use: `$exists`, `$in`, or a value. */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (condition !== null && typeof condition === 'object') {
      if ('$exists' in condition) {
        return key in doc === (condition as { $exists: boolean }).$exists;
      }
      if ('$in' in condition) {
        return (condition as { $in: unknown[] }).$in
          .map(String)
          .includes(String(doc[key]));
      }
    }
    return doc[key] === condition;
  });
}

/** A model whose `find(filter).select(fields).lean().exec()` answers as Mongo would. */
function modelOver(docs: readonly Doc[]) {
  const reads: { filter: Doc; fields: string[] }[] = [];
  const find = jest.fn((filter: Doc) => {
    const read = { filter, fields: [] as string[] };
    reads.push(read);
    const query: Record<string, unknown> = {};
    query.select = (fields: string) => {
      read.fields = fields.split(/\s+/).filter(Boolean);
      return query;
    };
    query.lean = () => query;
    query.exec = async () =>
      docs
        .filter((doc) => matches(doc, filter))
        .map((doc) => projected(doc, read.fields));
    return query;
  });
  return { find, reads };
}

const FEE = { system: 0, referral_bonus_percent: 15 };

/**
 * The fee singleton as a Mongoose query answers it: the list reads
 * `findOne().lean().exec()`, and `resolveReferralBonusPercent` awaits
 * `findOne().lean()` without `exec()`.
 *
 * #4195 L2: pass a fee that is not the code fallbacks (`system` 0,
 * `REFERRAL_BONUS_DEFAULT_PERCENT` 15) so ignoring the stored row fails.
 */
function feeRateModelOf(fee: {
  system: number;
  referral_bonus_percent: number;
}) {
  const query: Record<string, unknown> = {};
  query.lean = () => query;
  query.exec = async () => fee;
  query.then = (
    onFulfilled: (value: typeof fee) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(fee).then(onFulfilled, onRejected);
  return { findOne: jest.fn(() => query) };
}

function feeRateModel() {
  return feeRateModelOf(FEE);
}

function harness(docs: readonly Doc[] = STORED) {
  const conversions = modelOver(docs);
  const service = new ReferralsService(
    modelOver(USERS) as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    conversions as never,
    feeRateModel() as never,
    undefined,
    // No purchase here names a partner shop, so offers are never read.
    { find: jest.fn(() => ({ lean: async () => [] })) } as never,
  );
  return { service, conversions };
}

type UnpaidQuery = { page?: string; limit?: string; reason?: string };

const list = (query: UnpaidQuery = {}, docs: readonly Doc[] = STORED) =>
  harness(docs).service.listUnpaid(query, HQ_ACCESS, NOW);

describe('the unpaid referral bonuses by reason (#4195 BE-30)', () => {
  it('with no reason lists every owed bonus, largest first, and splits every reason in whole satang', async () => {
    await expect(list()).resolves.toEqual({
      data: [ROW_B01, ROW_B04, ROW_B02, ROW_B03, ROW_B05],
      meta: {
        total: 5,
        page: 1,
        limit: 20,
        totalPages: 1,
        owedTotal: 31.46,
        byReason: SPLIT,
      },
    });
  });

  it.each<[string, Doc[], number]>([
    ['gave_up', [ROW_B01], 18.06],
    ['rounded_away', [ROW_B02, ROW_B03, ROW_B05], 1.39],
    ['stuck', [ROW_B04], 12.01],
  ])(
    'with reason %s lists and counts only its bonuses, and byReason still splits every reason',
    async (reason, rows, owedTotal) => {
      await expect(list({ reason })).resolves.toEqual({
        data: rows,
        meta: {
          total: rows.length,
          page: 1,
          limit: 20,
          totalPages: 1,
          owedTotal,
          byReason: SPLIT,
        },
      });
    },
  );

  it.each(ADMIN_V2_REFERRAL_UNPAID_REASONS)(
    'with reason %s the owed total and the count equal its byReason entry exactly',
    async (reason) => {
      const { meta } = await list({ reason });
      expect(meta.owedTotal).toBe(meta.byReason[reason].owed);
      expect(meta.total).toBe(meta.byReason[reason].count);
    },
  );

  it('each listed reason is classifyBonusDebt owed reason, a contract why-not-paid value', async () => {
    const { data } = await list();
    expect(data.length).toBeGreaterThan(0);
    for (const row of data) {
      const doc = STORED.find((stored) => String(stored._id) === row._id);
      expect(doc).toBeDefined();
      const verdict = classifyBonusDebt(
        bonusDebtRowFrom(FEE as never, doc as never, new Map()),
        NOW,
      );
      expect(verdict.verdict).toBe('owed');
      expect(row.reason).toBe(verdict.reason);
      expect(ADMIN_V2_REFERRAL_UNPAID_REASONS).toContain(row.reason);
    }
  });

  it('an owed bonus whose locked cashback is Infinity is listed unvalued: owed null, counted, adds 0', async () => {
    const previous = process.env.CASHBACK_LOCK_ENABLED;
    process.env.CASHBACK_LOCK_ENABLED = '1';
    try {
      const docs = [
        ...STORED,
        purchase('b99', '002', {
          conversion_id: 700199,
          payout: 50,
          // The lock rides with saved terms (`purchaseTermsFieldsOf`); without
          // them a stored Infinity is dropped and the live fee values the row.
          terms_fee_percent: 30,
          locked_cashback: Number.POSITIVE_INFINITY,
          referral_bonus_dispatch_status: 'exhausted',
        }),
      ];
      const { data, meta } = await list({}, docs);
      expect(data).toEqual([
        ROW_B01,
        ROW_B04,
        ROW_B02,
        ROW_B03,
        ROW_B05,
        {
          _id: id('b99'),
          conversion_id: 700199,
          inviter: { _id: ARUN, username: 'arun.w' },
          friend: { _id: NOK, username: 'nok.p' },
          friend_cashback: Number.POSITIVE_INFINITY,
          owed: null,
          reason: 'gave_up',
        },
      ]);
      expect(meta.total).toBe(6);
      expect(meta.owedTotal).toBe(31.46);
      expect(meta.byReason).toEqual({
        ...SPLIT,
        gave_up: { owed: 18.06, count: 2 },
      });
    } finally {
      if (previous === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
      else process.env.CASHBACK_LOCK_ENABLED = previous;
    }
  });

  it('values an owed bonus from the stored fee, not the code fallbacks', async () => {
    const docs = [
      purchase('b10', '002', {
        conversion_id: 700120,
        payout: 100,
        referral_bonus_dispatch_status: 'exhausted',
      }),
    ];
    const service = new ReferralsService(
      modelOver(USERS) as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      modelOver(docs) as never,
      feeRateModelOf({ system: 30, referral_bonus_percent: 10 }) as never,
      undefined,
      { find: jest.fn(() => ({ lean: async () => [] })) } as never,
    );
    await expect(service.listUnpaid({}, HQ_ACCESS, NOW)).resolves.toEqual({
      data: [
        {
          _id: id('b10'),
          conversion_id: 700120,
          inviter: { _id: ARUN, username: 'arun.w' },
          friend: { _id: NOK, username: 'nok.p' },
          friend_cashback: 70,
          owed: 7,
          reason: 'gave_up',
        },
      ],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        owedTotal: 7,
        byReason: { gave_up: { owed: 7, count: 1 } },
      },
    });
  });

  it('reconciles the rows, the owed total and byReason to the satang, whatever the filter', async () => {
    const satang = (thb: number | null) => Math.round((thb ?? 0) * 100);
    const all = await list({ limit: '1000' });
    for (const reason of [undefined, ...ADMIN_V2_REFERRAL_UNPAID_REASONS]) {
      const { data, meta } = await list({ reason, limit: '1000' });
      // The rows add up to the owed total and the count.
      expect(data.reduce((sum, row) => sum + satang(row.owed), 0)).toBe(
        satang(meta.owedTotal),
      );
      expect(data).toHaveLength(meta.total);
      // The split adds up to everything owed, whatever the filter.
      const shares = Object.values(meta.byReason);
      expect(shares.reduce((sum, share) => sum + satang(share.owed), 0)).toBe(
        satang(all.meta.owedTotal),
      );
      expect(shares.reduce((sum, share) => sum + share.count, 0)).toBe(
        all.meta.total,
      );
    }
  });

  it('narrows before the page is cut: the stuck bonus heads page 1 although a larger one gave up', async () => {
    const { data, meta } = await list({ reason: 'stuck', limit: '1' });
    expect(data).toEqual([ROW_B04]);
    expect(meta).toMatchObject({ total: 1, page: 1, limit: 1, totalPages: 1 });
  });

  it('pages the narrowed list: page 2 of rounded_away, two a page', async () => {
    await expect(
      list({ reason: 'rounded_away', page: '2', limit: '2' }),
    ).resolves.toEqual({
      data: [ROW_B05],
      meta: {
        total: 3,
        page: 2,
        limit: 2,
        totalPages: 2,
        owedTotal: 1.39,
        byReason: SPLIT,
      },
    });
  });

  it('answers a reason with nothing owed with no rows, one page, a zero total and the split of what is owed', async () => {
    const withoutStuck = STORED.filter((doc) => String(doc._id) !== id('b04'));
    await expect(list({ reason: 'stuck' }, withoutStuck)).resolves.toEqual({
      data: [],
      meta: {
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 1,
        owedTotal: 0,
        byReason: {
          gave_up: { owed: 18.06, count: 1 },
          rounded_away: { owed: 1.39, count: 3 },
        },
      },
    });
  });

  it.each(['paid', '', 'GAVE_UP'])(
    'refuses the reason %p before any read',
    async (reason) => {
      const { service, conversions } = harness();
      await expect(
        service.listUnpaid({ reason }, HQ_ACCESS, NOW),
      ).rejects.toThrow(
        new BadRequestException('The reason filter you provided is not valid.'),
      );
      expect(conversions.find).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, 'stuck'])(
    'with no conversions model answers an empty list with byReason {} (reason %p)',
    async (reason) => {
      const bare = new ReferralsService({} as never, {} as never, {} as never);
      await expect(
        bare.listUnpaid({ reason }, HQ_ACCESS, NOW),
      ).resolves.toEqual(EMPTY);
    },
  );

  it('still refuses an admin who cannot see Thailand, before any read, when it filters', async () => {
    const { service, conversions } = harness();
    await expect(
      service.listUnpaid({ reason: 'stuck' }, VN_ACCESS, NOW),
    ).rejects.toThrow(new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE));
    expect(conversions.find).not.toHaveBeenCalled();
  });

  it('reads only marked purchases, with every field the reason, the amount and the counts need, and never sends the reason to Mongo', async () => {
    const { service, conversions } = harness();
    await service.listUnpaid({ reason: 'stuck' }, HQ_ACCESS, NOW);
    expect(conversions.reads).toHaveLength(1);
    expect(conversions.reads[0].filter).toEqual({
      referral_bonus_dispatch_status: { $exists: true },
    });
    expect(conversions.reads[0].fields).toEqual(
      expect.arrayContaining([
        // What decides owed and the reason (`classifyBonusDebt`).
        'referral_bonus_dispatch_status',
        'referral_bonus_dispatch_outcome',
        'referral_bonus_dispatch_next_attempt_at',
        'updatedAt',
        'conversion_status',
        // What values the bonus (`bonusDebtRowFrom`, the pinned percent).
        'payout',
        'referral_bonus_dispatch_percent',
        'datetime_conversion',
        'createdAt',
        ...CONVERSION_CAP_IDENTITY_FIELDS,
        ...PURCHASE_TERMS_NET_FIELDS,
        // The row.
        'conversion_id',
        'user_id',
      ]),
    );
  });
});

describe('ReferralsController.listUnpaid (#4195 BE-30)', () => {
  const req = { user: { sub: 'ab'.repeat(12) } };

  it('reads the scope from this request and gives the service that scope and the query as sent', async () => {
    const service = {
      listUnpaid: jest.fn(async (_query: unknown, _access: unknown) => EMPTY),
    };
    // Answers for the request it is asked about, as the real service does:
    // a request with no signed-in admin reads as head office.
    const adminScope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? TH_ACCESS : HQ_ACCESS,
      ),
    };
    const controller = new ReferralsController(
      service as never,
      { appendRead: jest.fn() } as never,
      adminScope as never,
    );
    const query = { reason: 'stuck', page: '2' };
    await controller.listUnpaid(query as never, req as never);
    expect(adminScope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(adminScope.resolveFromRequest.mock.calls[0][0]).toBe(req);
    expect(service.listUnpaid).toHaveBeenCalledTimes(1);
    expect(service.listUnpaid.mock.calls[0][0]).toBe(query);
    expect(service.listUnpaid.mock.calls[0][1]).toBe(TH_ACCESS);
  });

  it('refuses a Vietnam admin through the real service, before any read, with a reason', async () => {
    const { service, conversions } = harness();
    const adminScope = {
      resolveFromRequest: jest.fn(async (asked: unknown) =>
        asked === req ? VN_ACCESS : HQ_ACCESS,
      ),
    };
    const controller = new ReferralsController(
      service,
      { appendRead: jest.fn() } as never,
      adminScope as never,
    );
    await expect(
      controller.listUnpaid({ reason: 'stuck' } as never, req as never),
    ).rejects.toThrow(new ForbiddenException(ADMIN_V2_OUT_OF_SCOPE_MESSAGE));
    expect(conversions.find).not.toHaveBeenCalled();
  });
});

describe('GET /admin/referral-unpaid HTTP boundary (#4195 BE-30)', () => {
  const UNPAID = '/admin/referral-unpaid';
  let app: INestApplication;
  const service = {
    listUnpaid: jest.fn(async (_query: unknown, _access: unknown) => EMPTY),
    listPayouts: jest.fn(async (_query: unknown, _access: unknown) => EMPTY),
  };
  // Answers by the signed-in admin on the request, as the real service does.
  const scope = {
    resolveFromRequest: jest.fn(async (asked: { user?: { sub?: string } }) =>
      asked.user?.sub === 'admin-1' ? TH_ACCESS : HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          email: 'ops@gogocash.co',
        };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [ReferralsController],
      providers: [
        Reflector,
        { provide: ReferralsService, useValue: service },
        { provide: AdminActivityService, useValue: { appendRead: jest.fn() } },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  it('lists with no reason, in the scope of the signed-in admin', async () => {
    await request(app.getHttpServer()).get(UNPAID).expect(200);
    expect(scope.resolveFromRequest).toHaveBeenCalledTimes(1);
    expect(service.listUnpaid).toHaveBeenCalledTimes(1);
    const [query, access] = service.listUnpaid.mock.calls[0];
    expect((query as { reason?: string }).reason).toBeUndefined();
    expect(access).toEqual(TH_ACCESS);
  });

  it.each(ADMIN_V2_REFERRAL_UNPAID_REASONS)(
    'passes the reason %s to the service, in the scope of the signed-in admin',
    async (reason) => {
      await request(app.getHttpServer())
        .get(UNPAID)
        .query({ reason })
        .expect(200);
      expect(service.listUnpaid).toHaveBeenCalledWith(
        expect.objectContaining({ reason }),
        TH_ACCESS,
      );
    },
  );

  it.each(['paid', '', 'GAVE_UP', 'gave_up '])(
    'refuses the reason %p in the contract words, before the service',
    async (reason) => {
      const res = await request(app.getHttpServer())
        .get(UNPAID)
        .query({ reason })
        .expect(400);
      expect(res.body.message).toEqual([
        ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE,
      ]);
      expect(service.listUnpaid).not.toHaveBeenCalled();
    },
  );

  it('refuses a repeated reason in the contract words', async () => {
    const res = await request(app.getHttpServer())
      .get(`${UNPAID}?reason=gave_up&reason=stuck`)
      .expect(400);
    expect(res.body.message).toEqual([ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE]);
    expect(service.listUnpaid).not.toHaveBeenCalled();
  });

  it('takes page and limit beside a reason', async () => {
    await request(app.getHttpServer())
      .get(UNPAID)
      .query({ page: '2', limit: '2', reason: 'rounded_away' })
      .expect(200);
    expect(service.listUnpaid).toHaveBeenCalledWith(
      expect.objectContaining({
        page: '2',
        limit: '2',
        reason: 'rounded_away',
      }),
      expect.anything(),
    );
  });

  it('reports a bad reason before a bad page and limit, the own key of the DTO first', async () => {
    const res = await request(app.getHttpServer())
      .get(UNPAID)
      .query({ page: 'x', limit: 'y', reason: 'z' })
      .expect(400);
    expect(res.body.message).toEqual([
      ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE,
      'page must be a number string',
      'limit must be a number string',
    ]);
  });

  it('the payout ledger still refuses reason', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/referral-payouts')
      .query({ reason: 'stuck' })
      .expect(400);
    expect(res.body.message).toEqual(['property reason should not exist']);
    expect(service.listPayouts).not.toHaveBeenCalled();
  });

  // #4195 BE-30b: `state` belongs to the payout ledger and its summary only.
  it("refuses the payout ledger's state", async () => {
    const res = await request(app.getHttpServer())
      .get(UNPAID)
      .query({ state: 'paid' })
      .expect(400);
    expect(res.body.message).toEqual(['property state should not exist']);
    expect(service.listUnpaid).not.toHaveBeenCalled();
  });
});
