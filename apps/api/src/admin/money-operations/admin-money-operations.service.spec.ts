import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createConnection, Types } from 'mongoose';

import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { MongoConversionIngestAdapter } from 'src/involve/conversion-ingest.mongo.adapter';
import {
  applyPostbackIntegrityQuarantine,
  OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
} from 'src/involve/postback-attribution';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { MongoWithdrawCronjobAdapter } from 'src/withdraw/cronjob/withdraw-cronjob.mongo.adapter';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  AdminMoneyOperationsService,
  MONEY_OPERATIONS_HQ_ONLY,
} from './admin-money-operations.service';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';

/**
 * #2889 — the safety properties of the admin money operations, proven against
 * fakes that enforce the two unique indexes the real collection declares
 * (`idempotency_key`, and `lock_key` while `running`). Mongo-backed specs are
 * skipped in lean CI, so these fakes are what keeps the duplicate and
 * concurrency guarantees under test on every run.
 *
 * The partner refresh runs against a REAL JobService (fake Involve and Mongo
 * underneath), so its preview and apply are proven to go through main's
 * bounded, forward-only re-read (#3098) rather than an older full-month sync.
 */

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const OTHER_ADMIN = { id: 'admin-2', label: 'other@gogocash.co' };
const COUNTRY_ACCESS = {
  ...HQ_ACCESS,
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;

const tick = () => new Promise((resolve) => setImmediate(resolve));

function query<T>(value: T | (() => T)) {
  const resolve = () =>
    typeof value === 'function' ? (value as () => T)() : value;
  const q = {
    select: () => q,
    sort: () => q,
    limit: () => q,
    session: () => q,
    lean: () => q,
    exec: async () => resolve(),
    then: (
      onFulfilled: (v: T) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };
  return q;
}

function matches(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>,
) {
  return Object.entries(filter).every(([key, condition]) => {
    const value = doc[key];
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      const c = condition as Record<string, unknown>;
      if ('$lt' in c) return value instanceof Date && value < (c.$lt as Date);
    }
    return value === condition;
  });
}

/** A collection with unique indexes, like the real schema declares. */
class FakeStore {
  docs: Record<string, unknown>[] = [];
  createIndexes = jest.fn(async () => undefined);
  constructor(
    private readonly unique: (
      existing: Record<string, unknown>,
      incoming: Record<string, unknown>,
    ) => boolean,
  ) {}

  findOne = (filter: Record<string, unknown>) =>
    query(() => this.docs.find((doc) => matches(doc, filter)) ?? null);

  create = async (doc: Record<string, unknown>) => {
    await tick();
    if (this.docs.some((existing) => this.unique(existing, doc))) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    this.docs.push({ ...doc });
    return doc;
  };

  updateOne = (
    filter: Record<string, unknown>,
    update: { $set: Record<string, unknown> },
  ) =>
    query(() => {
      const doc = this.docs.find((d) => matches(d, filter));
      if (doc) Object.assign(doc, update.$set);
      return { matchedCount: doc ? 1 : 0 };
    });

  updateMany = (
    filter: Record<string, unknown>,
    update: { $set: Record<string, unknown> },
  ) =>
    query(() => {
      const hits = this.docs.filter((d) => matches(d, filter));
      for (const doc of hits) Object.assign(doc, update.$set);
      return { matchedCount: hits.length };
    });
}

/*
 * #5185 r2: fake deeplinks and offers for the ingest's own shop rule. They
 * answer the filter shapes that rule sends (equality, an ObjectId, `$in` with
 * null, `$exists`, `$or`, `$and`) and an ascending sort on one field the way
 * Mongo does: an ObjectId matches only an ObjectId, and a value that is not a
 * date sorts first.
 */
function fieldMatches(value: unknown, condition: unknown): boolean {
  if (condition instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(condition);
  }
  if (condition !== null && typeof condition === 'object') {
    const c = condition as Record<string, unknown>;
    if ('$exists' in c) return (value !== undefined) === c.$exists;
    if ('$in' in c) {
      return (c.$in as unknown[]).some((candidate) =>
        candidate === null
          ? value === null || value === undefined
          : fieldMatches(value, candidate),
      );
    }
  }
  return value === condition;
}

function docMatches(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const clauses = condition as Record<string, unknown>[];
    if (key === '$or') return clauses.some((c) => docMatches(doc, c));
    if (key === '$and') return clauses.every((c) => docMatches(doc, c));
    return fieldMatches(doc[key], condition);
  });
}

function fakeModel(docs: () => Record<string, unknown>[]) {
  const answer = (filter: Record<string, unknown>, one: boolean) => {
    let sortKey: string | null = null;
    const run = () => {
      const hits = docs().filter((doc) => docMatches(doc, filter));
      if (sortKey !== null) {
        const key = sortKey;
        const time = (doc: Record<string, unknown>) =>
          doc[key] instanceof Date ? (doc[key] as Date).getTime() : -Infinity;
        hits.sort((a, b) => time(a) - time(b));
      }
      return one ? (hits[0] ?? null) : hits;
    };
    const q = {
      sort: (spec: Record<string, number>) => {
        sortKey = Object.keys(spec)[0];
        return q;
      },
      select: () => q,
      lean: () => q,
      exec: async () => run(),
      then: (
        onFulfilled: (value: unknown) => unknown,
        onRejected?: (error: unknown) => unknown,
      ) => Promise.resolve().then(run).then(onFulfilled, onRejected),
    };
    return q;
  };
  return {
    find: (filter: Record<string, unknown>) => answer(filter, false),
    findOne: (filter: Record<string, unknown>) => answer(filter, true),
  };
}

/**
 * The ingest's issuedMintIds and earliestIssuedMintAt, run on the fakes. Each
 * is looked up when called, so a build without one fails only the tests that
 * reach it.
 */
function realShopRule(
  deeplinks: () => Record<string, unknown>[],
  offers: () => Record<string, unknown>[],
) {
  const ingest = ConversionIngestService.prototype as unknown as Record<
    string,
    (this: unknown, ...args: unknown[]) => Promise<unknown>
  >;
  const self: Record<string, unknown> = {
    // #6466 Part 4: the ingest reads offers and links through its port. These
    // two reads touch no conversion, so its Conversion model is an empty stub.
    store: new MongoConversionIngestAdapter(
      fakeModel(offers) as never,
      fakeModel(deeplinks) as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    relinkedInvolveMintIdentity: (...args: unknown[]) =>
      ingest.relinkedInvolveMintIdentity.apply(self, args),
  };
  return {
    issuedMintIds: (
      userId: string,
      offerId: number,
      source: string,
      merchantId: number,
    ) =>
      ingest.issuedMintIds.call(
        self,
        userId,
        offerId,
        source,
        merchantId,
      ) as Promise<string[]>,
    earliestIssuedMintAt: (
      userId: string,
      offerId: number,
      source: string,
      merchantId: number,
    ) =>
      ingest.earliestIssuedMintAt.call(
        self,
        userId,
        offerId,
        source,
        merchantId,
      ) as Promise<Date | null>,
  };
}

const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const USER_B = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const ACCOUNT = 'bbbbbbbbbbbbbbbbbbbbbbbb';

function heldRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    conversion_id: '4242',
    offer_id: 10,
    // #5185 r2 (review L1): production stores the member as an ObjectId.
    user_id: new Types.ObjectId(USER_A),
    payout: 12.3456,
    currency: 'THB',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    raw: { original_conversion_status: 'approved' },
    ...overrides,
  };
}

type PartnerPage = { rows: Record<string, unknown>[]; nextPage?: boolean };

function build(
  options: {
    conversion?: Record<string, unknown> | null;
    account?: Record<string, unknown> | null;
    users?: Record<string, unknown>[];
    owner?: string | null;
    claimants?: string[];
    settled?: Array<{ userId: string }>;
    /** Involve's answer per page, for the real JobService. */
    partnerPages?: PartnerPage[] | ((page: number) => PartnerPage);
    /** Our stored status per Involve conversion_id. */
    storedStatuses?: Record<number, string>;
    /**
     * #5185: the member's tracking links. The click proof's read gets all of
     * them; the ingest's own shop rule (below) filters them as Mongo would.
     */
    links?: Record<string, unknown>[];
    /** #5185 r2: catalogue offers, for the relinked Involve card lookup. */
    offers?: Record<string, unknown>[];
  } = {},
) {
  const operations = new FakeStore(
    (existing, incoming) =>
      existing.idempotency_key === incoming.idempotency_key ||
      (existing.status === 'running' &&
        incoming.status === 'running' &&
        existing.lock_key === incoming.lock_key),
  );
  const previews = new FakeStore(
    (existing, incoming) => existing.token === incoming.token,
  );

  let conversion =
    options.conversion === undefined ? heldRow() : options.conversion;
  const conversionModel = {
    find: jest.fn(() => query(() => (conversion ? [conversion] : []))),
    findOne: jest.fn(() => query(() => conversion)),
    aggregate: jest.fn(() => query([])),
  };
  const emptyCollection = {
    collection: { find: () => ({ toArray: async () => [] }) },
  };
  // #5185: the links read is a spy, so a test can pin its filter and fields.
  const deeplinkFind = jest.fn(
    (_filter: Record<string, unknown>, _options?: Record<string, unknown>) => ({
      toArray: async () => options.links ?? [],
    }),
  );
  const deeplinkModel = { collection: { find: deeplinkFind } };

  const users = options.users ?? [
    { _id: new Types.ObjectId(USER_A), mycashback_linked_ids: [] },
    { _id: new Types.ObjectId(USER_B), mycashback_linked_ids: [] },
  ];
  const userModel = {
    collection: { collectionName: 'users' },
    findOne: jest.fn(() =>
      query(options.owner ? { _id: options.owner } : null),
    ),
    find: jest.fn((filter: Record<string, unknown>) => {
      if ('$or' in filter) {
        return query(
          (options.claimants ?? [USER_A, USER_B]).map((id) => ({ _id: id })),
        );
      }
      // #4786: the settled owners' erased read asks for erased rows only.
      if ('anonymized_at' in filter) {
        return query(users.filter((user) => user.anonymized_at != null));
      }
      return query(users);
    }),
    updateOne: jest.fn(() => query({ matchedCount: 1 })),
  };
  const myCashbackModel = {
    findById: jest.fn(() =>
      query(
        options.account === undefined
          ? {
              _id: ACCOUNT,
              phoneNumber: '0812345678',
              balance: [{ amount: 220.87, currency: 'THB' }],
            }
          : options.account,
      ),
    ),
    aggregate: jest.fn(() => query([])),
  };
  const withdrawModel = {
    aggregate: jest.fn(async () =>
      (options.settled ?? []).map((row) => ({
        userId: row.userId,
        mycashbackId: ACCOUNT,
        currency: 'THB',
        statuses: ['approved'],
        withdrawCount: 1,
        amountNet: 100.1,
      })),
    ),
  };
  const connection = {
    startSession: jest.fn(async () => ({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    })),
  };
  const adminService = {
    releaseQuarantinedConversion: jest.fn(async () => {
      await tick();
      await tick();
      return {
        released: true,
        conversion_id: '4242',
        restored_status: 'approved',
      };
    }),
  };
  // #5185 r2: the ingest's own shop rule runs for real (issuedMintIds,
  // earliestIssuedMintAt and the relinked card lookup) over fake deeplinks
  // and offers that answer its filters as Mongo does.
  const shopRule = realShopRule(
    () => options.links ?? [],
    () => options.offers ?? [],
  );
  const conversionIngest = {
    recordQuarantineKeep: jest.fn(async () => true),
    recordQuarantineKeepNote: jest.fn(async () => true),
    issuedMintIds: jest.fn(shopRule.issuedMintIds),
    earliestIssuedMintAt: jest.fn(shopRule.earliestIssuedMintAt),
  };

  // The real re-read, over a fake Involve API and a fake conversions model.
  const pageOf = (page: number): PartnerPage => {
    const pages = options.partnerPages ?? [];
    if (typeof pages === 'function') return pages(page);
    return pages[page - 1] ?? { rows: [] };
  };
  const involveService = {
    getConversionRange: jest.fn(async (payload: { page: number }) => {
      await tick();
      const page = pageOf(payload.page);
      return { data: { data: page.rows, nextPage: page.nextPage } };
    }),
  };
  const upsertFromAuthoritativePull = jest.fn(async () => {
    await tick();
    return null;
  });
  const stored = options.storedStatuses ?? {};
  const jobConversionModel = {
    aggregate: jest.fn(() => ({ exec: async () => [] })),
    find: jest.fn(
      (filter: { conversion_id: { $in: Array<number | string> } }) => ({
        lean: () => ({
          exec: async () =>
            filter.conversion_id.$in
              .map(Number)
              .filter((id) => stored[id] !== undefined)
              .map((id) => ({
                conversion_id: id,
                conversion_status: stored[id],
              })),
        }),
      }),
    ),
  };
  const jobService = new JobService(
    involveService as never,
    { upsertFromAuthoritativePull } as never,
    {} as never,
    undefined,
    undefined,
    new MongoWithdrawCronjobAdapter(jobConversionModel as never),
  );
  const reconcile = jest.spyOn(jobService, 'reconcileInvolveHistoricalCohorts');
  const syncConversion = jest.spyOn(jobService, 'syncConversion');
  const adminActivity = {
    append: jest.fn(async () => undefined),
    appendRequired: jest.fn(async () => undefined),
  };

  const service = new AdminMoneyOperationsService(
    new MongoAdminMoneyOperationsAdapter(
      operations as never,
      previews as never,
      conversionModel as never,
      {} as never,
      userModel as never,
      myCashbackModel as never,
    ),
    conversionModel as never,
    deeplinkModel as never,
    emptyCollection as never,
    userModel as never,
    myCashbackModel as never,
    withdrawModel as never,
    connection as never,
    adminService as never,
    conversionIngest as never,
    jobService,
    adminActivity as never,
  );

  return {
    service,
    operations,
    previews,
    conversionModel,
    adminService,
    conversionIngest,
    involveService,
    upsertFromAuthoritativePull,
    reconcile,
    syncConversion,
    adminActivity,
    userModel,
    deeplinkFind,
    setConversion: (next: Record<string, unknown> | null) => {
      conversion = next;
    },
  };
}

let keySeq = 0;
const key = () => `idem-key-${String(++keySeq).padStart(8, '0')}`;

/** The summaries of the Platform activity entries a test wrote, in order. */
function entrySummaries(ctx: ReturnType<typeof build>): string[] {
  return (
    ctx.adminActivity.append.mock.calls as unknown as Array<
      [{ summary: string }]
    >
  ).map(([entry]) => entry.summary);
}
const REASON = 'Verified against the partner order export 2026-09-28';

async function releaseHeld(
  ctx: ReturnType<typeof build>,
  decision: 'release' | 'keep' = 'release',
) {
  const preview = await ctx.service.previewHeldConversion(
    '4242',
    ADMIN,
    HQ_ACCESS,
  );
  return ctx.service.decideHeldConversion(
    {
      conversion_id: '4242',
      decision,
      reason: REASON,
      confirm: true,
      preview_token: preview.preview_token,
      idempotency_key: key(),
    },
    ADMIN,
    HQ_ACCESS,
  );
}

describe('AdminMoneyOperationsService — HQ only', () => {
  const body = {
    reason: REASON,
    confirm: true as const,
    preview_token: 'preview-token-000000000001',
    idempotency_key: 'idem-key-hq-000000001',
  };
  it.each([
    [
      'the held list',
      (s: AdminMoneyOperationsService) => s.listHeldConversions(COUNTRY_ACCESS),
    ],
    [
      'a held preview',
      (s: AdminMoneyOperationsService) =>
        s.previewHeldConversion('4242', ADMIN, COUNTRY_ACCESS),
    ],
    [
      'a held decision',
      (s: AdminMoneyOperationsService) =>
        s.decideHeldConversion(
          { ...body, conversion_id: '4242', decision: 'release' },
          ADMIN,
          COUNTRY_ACCESS,
        ),
    ],
    [
      'the stranded list',
      (s: AdminMoneyOperationsService) =>
        s.listStrandedMyCashbackAccounts(COUNTRY_ACCESS),
    ],
    [
      'a MyCashback preview',
      (s: AdminMoneyOperationsService) =>
        s.previewMyCashbackAdjudication(
          { account_id: ACCOUNT },
          ADMIN,
          COUNTRY_ACCESS,
        ),
    ],
    [
      'a MyCashback link',
      (s: AdminMoneyOperationsService) =>
        s.adjudicateMyCashback(
          { ...body, account_id: ACCOUNT, user_id: USER_A },
          ADMIN,
          COUNTRY_ACCESS,
        ),
    ],
    [
      'a refresh preview',
      (s: AdminMoneyOperationsService) =>
        s.previewInvolveRefresh({ cohort: '2026-08' }, ADMIN, COUNTRY_ACCESS),
    ],
    [
      'a refresh apply',
      (s: AdminMoneyOperationsService) =>
        s.applyInvolveRefresh(
          { ...body, cohort: '2026-08' },
          ADMIN,
          COUNTRY_ACCESS,
        ),
    ],
  ])('refuses %s to a country-scoped admin', async (_label, call) => {
    const ctx = build();
    await expect(call(ctx.service)).rejects.toThrow(
      new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
    );
    expect(
      ctx.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
    expect(ctx.reconcile).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });
});

describe('AdminMoneyOperationsService — index fence', () => {
  it('writes nothing, and runs nothing, until the unique indexes exist', async () => {
    const ctx = build();
    ctx.operations.createIndexes.mockRejectedValueOnce(
      new Error('index build failed'),
    );
    await expect(
      ctx.service.previewHeldConversion('4242', ADMIN, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(ctx.previews.docs).toHaveLength(0);

    // The next attempt retries the index build, then works.
    const result = await releaseHeld(ctx);
    expect(result).toMatchObject({ released: true });
    expect(ctx.operations.createIndexes).toHaveBeenCalledTimes(2);
    expect(ctx.previews.createIndexes).toHaveBeenCalled();
  });

  it('refuses an apply when the index build fails, before any release', async () => {
    const ctx = build();
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    // A new process: the fence is checked again, and fails.
    const fresh = build();
    fresh.previews.docs.push(...ctx.previews.docs);
    fresh.operations.createIndexes.mockRejectedValue(new Error('conflict'));
    await expect(
      fresh.service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(
      fresh.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
    expect(fresh.operations.docs).toHaveLength(0);
  });
});

describe('AdminMoneyOperationsService — held conversions', () => {
  /*
   * #3484 S2b (S2a r2 L12): the list's projection left out conversion_status, so
   * every held row read as no longer held. The fake ignores projections, so the
   * test pins the field list the query asks for.
   */
  it('asks the held list for the status word and the amount, or every row reads as no longer held', async () => {
    const ctx = build();
    const selected: Record<string, unknown>[] = [];
    ctx.conversionModel.find.mockImplementationOnce(() => {
      const listQuery = query([]) as unknown as Record<string, unknown>;
      listQuery.select = (projection: Record<string, unknown>) => {
        selected.push(projection);
        return listQuery;
      };
      return listQuery as never;
    });

    await ctx.service.listHeldConversions(HQ_ACCESS);

    expect(selected[0]).toEqual(
      expect.objectContaining({ conversion_status: 1, sale_amount: 1 }),
    );
  });

  it('lists held rows with evidence and exact per-currency totals', async () => {
    const { service } = build();
    const list = await service.listHeldConversions(HQ_ACCESS);
    expect(list.total).toBe(1);
    expect(list.payout_by_currency).toEqual({ THB: '12.3456' });
    expect(list.rows[0]).toMatchObject({
      conversion_id: '4242',
      payout: '12.3456',
      evidence: 'no_deeplink',
      release: { possible: true, restores_to: 'approved', refusal: null },
    });
  });

  it('lists the SEC-9 holds next to unmatched_attribution, and no other hold', async () => {
    const ctx = build({
      conversion: heldRow({ flag_reason: 'predates_mint' }),
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    const [filter] = ctx.conversionModel.find.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(filter).toEqual({
      conversion_status: 'quarantined',
      flag_reason: {
        $in: [
          'unmatched_attribution',
          'predates_mint',
          'unconfirmed_first_approval',
        ],
      },
    });
    expect(list.by_reason).toEqual({
      unmatched_attribution: 0,
      predates_mint: 1,
      unconfirmed_first_approval: 0,
    });
    expect(list.rows[0]).toMatchObject({
      flag_reason: 'predates_mint',
      release: { possible: true, restores_to: 'approved' },
      rule: expect.objectContaining({
        flag_reason: 'predates_mint',
        auto_enabled: false,
      }),
    });
  });

  it('lists SEC-9 hold rules with auto_enabled false (#4955)', () => {
    const { service } = build();
    const body = service.listHeldConversionRules(HQ_ACCESS);
    expect(body.rules).toHaveLength(2);
    expect(body.rules.every((r) => r.auto_enabled === false)).toBe(true);
  });

  it.each(['predates_mint', 'unconfirmed_first_approval'])(
    'releases a %s hold through the existing reviewed-release path',
    async (reason) => {
      const ctx = build({ conversion: heldRow({ flag_reason: reason }) });
      await expect(releaseHeld(ctx)).resolves.toMatchObject({
        released: true,
        operation_status: 'completed',
      });
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it('never offers or sends a release for a row still waiting for an FX rate', async () => {
    const ctx = build({ conversion: heldRow({ ingest_fx_pending: true }) });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    expect(list.rows[0]).toMatchObject({
      awaiting_fx: true,
      open_hold: true,
      release: { possible: false, restores_to: null, refusal: 'fx_pending' },
    });

    const result = await releaseHeld(ctx);
    expect(result).toMatchObject({
      released: false,
      reason: 'fx_pending',
      operation_status: 'refused',
    });
    expect(
      ctx.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.quarantine_release_refused',
        actor_id: ADMIN.id,
        metadata: expect.objectContaining({
          refusal: 'fx_pending',
          reason: REASON,
          before: expect.objectContaining({ ingest_fx_pending: true }),
        }),
      }),
    );
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'refused' });
  });

  it('still lets an admin record a Keep on a row waiting for an FX rate', async () => {
    const ctx = build({ conversion: heldRow({ ingest_fx_pending: true }) });
    await expect(releaseHeld(ctx, 'keep')).resolves.toMatchObject({
      kept: true,
    });
    expect(
      ctx.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the network had rejected it',
      { raw: { original_conversion_status: 'rejected' } },
      'original_status_not_releasable',
    ],
    ['no original status was kept', { raw: {} }, 'original_status_missing'],
    [
      'an earlier reviewed release was refused',
      {
        raw: {
          original_conversion_status: 'approved',
          release_refused_reason: 'lifecycle_quarantined',
        },
      },
      'refused_earlier',
    ],
    [
      'it was already released',
      {
        conversion_status: 'approved',
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'ops@gogocash.co',
          reason: 'unmatched_attribution',
        },
        raw: { original_conversion_status: 'approved' },
      },
      'already_released',
    ],
    [
      'it carries a forged referral-bonus offer name (#3484 S1 review L6)',
      { offer_name: 'referral_bonus_conversion' },
      'integrity_hold',
    ],
  ])('does not send a release when %s', async (_label, overrides, refusal) => {
    const ctx = build({ conversion: heldRow(overrides) });
    await expect(releaseHeld(ctx)).resolves.toMatchObject({
      released: false,
      reason: refusal,
      operation_status: 'refused',
    });
    expect(
      ctx.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
  });

  /*
   * #5185 (founder decision, 7 Nov 2026): the decide releases only what its
   * preview offered. The offer name is not in the preview's state, so it can
   * change under an unexpired preview without making it stale; a Release on a
   * preview that refused it is still refused, with the preview's own code.
   */
  it("refuses a Release on a preview that refused it, with the preview's code, even when the row would pass now", async () => {
    const ctx = build({
      conversion: heldRow({ offer_name: 'referral_bonus_conversion' }),
    });
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      release: { possible: false, refusal: 'integrity_hold' },
    });
    ctx.setConversion(heldRow({ offer_name: 'Shop' }));

    await expect(
      ctx.service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).resolves.toMatchObject({
      released: false,
      reason: 'integrity_hold',
      operation_status: 'refused',
    });
    expect(
      ctx.adminService.releaseQuarantinedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.quarantine_release_refused',
        metadata: expect.objectContaining({ refusal: 'integrity_hold' }),
      }),
    );
  });

  it('offers no Release, and says why, for a held row that fails the integrity check (#3484 S1 review L6)', async () => {
    const ctx = build({
      conversion: heldRow({ offer_name: 'referral_bonus_conversion' }),
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    expect(list.rows[0]).toMatchObject({
      open_hold: true,
      release: { possible: false, refusal: 'integrity_hold' },
    });
  });

  it('releases a row whose raw carries a released_at a partner wrote, because only the receipt counts (#3108)', async () => {
    const ctx = build({
      conversion: heldRow({
        raw: { original_conversion_status: 'approved', released_at: 'x' },
      }),
    });
    await expect(releaseHeld(ctx)).resolves.toMatchObject({
      released: true,
      operation_status: 'completed',
    });
    expect(ctx.adminService.releaseQuarantinedConversion).toHaveBeenCalledTimes(
      1,
    );
  });

  it('keeps a hold open when its raw carries a released_at a partner wrote, so Keep is offered and completes (#3108)', async () => {
    const ctx = build({
      conversion: heldRow({
        raw: { original_conversion_status: 'approved', released_at: 'x' },
      }),
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    expect(list.rows[0]).toMatchObject({
      open_hold: true,
      release: { possible: true },
    });
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      open_hold: true,
      keep: { possible: true },
    });
    await expect(releaseHeld(ctx, 'keep')).resolves.toMatchObject({
      kept: true,
      operation_status: 'completed',
    });
  });

  it('offers no open hold and no Keep on a quarantined row that carries a valid release receipt (#3108)', async () => {
    const ctx = build({
      conversion: heldRow({
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'ops@gogocash.co',
          reason: 'unmatched_attribution',
        },
      }),
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    expect(list.rows[0]).toMatchObject({
      open_hold: false,
      release: { possible: false, refusal: 'already_released' },
    });
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({ keep: { possible: false } });
  });

  /*
   * #5185 review round 1, L2: the release's write and the Keep's write land
   * only on a row with no `hold_release` at all, so a null or malformed one
   * is closed for the screens too. They used to offer Release and Keep on
   * it, and every press answered already_released or not_an_open_hold.
   */
  it.each([
    ['null', null],
    ['malformed', { at: 'not a date', by: '', reason: 'x' }],
  ])(
    'offers no open hold, no Release and no Keep on a quarantined row whose hold_release is %s (#5185 round 1, L2)',
    async (_label, receipt) => {
      const ctx = build({ conversion: heldRow({ hold_release: receipt }) });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS);
      expect(list.rows[0]).toMatchObject({
        open_hold: false,
        release: { possible: false, refusal: 'already_released' },
      });
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary).toMatchObject({
        release: { possible: false, refusal: 'already_released' },
        keep: { possible: false, refusal: 'not_an_open_hold' },
      });
    },
  );

  it('refuses to release without a preview, and never calls the release path', async () => {
    const { service, adminService } = build();
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: 'no-such-preview-token',
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
  });

  it('refuses a preview made by a different admin', async () => {
    const { service, adminService } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      OTHER_ADMIN,
      HQ_ACCESS,
    );
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'PREVIEW_REQUIRED' } });
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
  });

  it('refuses a preview older than 15 minutes', async () => {
    const { service, adminService, previews } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const expires = previews.docs[0].expires_at as Date;
    expect(expires.getTime() - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(expires.getTime() - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    previews.docs[0].expires_at = new Date(Date.now() - 1);
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'PREVIEW_REQUIRED' } });
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
  });

  it('refuses without confirm: true and without a real reason', async () => {
    const { service, adminService } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: false as unknown as true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: 'ok',
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
  });

  it('releases through the existing reviewed-release path with before/after audit', async () => {
    const { service, adminService, operations } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      release: { restores_to: 'approved' },
    });
    const idem = key();
    const result = await service.decideHeldConversion(
      {
        conversion_id: '4242',
        decision: 'release',
        reason: REASON,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: idem,
      },
      ADMIN,
      HQ_ACCESS,
    );

    expect(result).toMatchObject({
      released: true,
      operation_status: 'completed',
      replayed: false,
    });
    expect(adminService.releaseQuarantinedConversion).toHaveBeenCalledWith(
      { conversion_id: '4242', note: REASON },
      ADMIN,
      HQ_ACCESS,
      expect.objectContaining({
        idempotency_key: idem,
        reason: REASON,
        before: expect.objectContaining({
          conversion_status: 'quarantined',
          payout: '12.3456',
        }),
        after: { conversion_status: 'approved' },
      }),
      // #5185: the decide's preview read the click proof.
      { clickProofReadByPreview: true },
    );
    expect(operations.docs[0]).toMatchObject({
      status: 'completed',
      actor_id: ADMIN.id,
      actor_label: ADMIN.label,
      reason: REASON,
      operation: 'held_conversion.release',
      before: expect.objectContaining({ conversion_status: 'quarantined' }),
      after: { conversion_status: 'approved' },
    });
  });

  it('replays a duplicate submit instead of releasing twice', async () => {
    const { service, adminService } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const body = {
      conversion_id: '4242',
      decision: 'release' as const,
      reason: REASON,
      confirm: true as const,
      preview_token: preview.preview_token,
      idempotency_key: key(),
    };
    const first = await service.decideHeldConversion(body, ADMIN, HQ_ACCESS);
    const second = await service.decideHeldConversion(body, ADMIN, HQ_ACCESS);

    expect(adminService.releaseQuarantinedConversion).toHaveBeenCalledTimes(1);
    expect(first.replayed).toBe(false);
    expect(second).toMatchObject({ released: true, replayed: true });
  });

  it('still replays a finished release after its preview expired', async () => {
    const { service, adminService, previews } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const body = {
      conversion_id: '4242',
      decision: 'release' as const,
      reason: REASON,
      confirm: true as const,
      preview_token: preview.preview_token,
      idempotency_key: key(),
    };
    await service.decideHeldConversion(body, ADMIN, HQ_ACCESS);
    previews.docs[0].expires_at = new Date(Date.now() - 1000);

    await expect(
      service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({ released: true, replayed: true });
    expect(adminService.releaseQuarantinedConversion).toHaveBeenCalledTimes(1);

    // A NEW attempt on that expired preview is refused.
    await expect(
      service.decideHeldConversion(
        { ...body, idempotency_key: key() },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'PREVIEW_REQUIRED' } });
  });

  it('replays the SAME key sent twice concurrently (double-click) exactly once', async () => {
    const { service, adminService } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const body = {
      conversion_id: '4242',
      decision: 'release' as const,
      reason: REASON,
      confirm: true as const,
      preview_token: preview.preview_token,
      idempotency_key: key(),
    };
    const results = await Promise.allSettled([
      service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
      service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
    ]);
    expect(adminService.releaseQuarantinedConversion).toHaveBeenCalledTimes(1);
    // The loser either sees the finished answer or "still running" — never a second release.
    const loser = results.find(
      (r) =>
        r.status === 'rejected' || (r.value as { replayed?: boolean }).replayed,
    );
    expect(loser).toBeDefined();
  });

  it('lets only one of two admins act on the same held row at once', async () => {
    const { service, adminService } = build();
    const a = await service.previewHeldConversion('4242', ADMIN, HQ_ACCESS);
    const b = await service.previewHeldConversion(
      '4242',
      OTHER_ADMIN,
      HQ_ACCESS,
    );
    const results = await Promise.allSettled([
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: a.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'keep',
          reason: REASON,
          confirm: true,
          preview_token: b.preview_token,
          idempotency_key: key(),
        },
        OTHER_ADMIN,
        HQ_ACCESS,
      ),
    ]);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      response: { code: 'OPERATION_IN_PROGRESS' },
    });
    // The release admin got the lock first, so its release ran exactly once.
    expect(adminService.releaseQuarantinedConversion).toHaveBeenCalledTimes(1);
  });

  it('refuses when the row changed after the preview, writing nothing', async () => {
    const { service, adminService, setConversion, operations } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    setConversion(
      heldRow({
        conversion_status: 'approved',
        hold_release: {
          at: new Date('2026-10-17T00:00:00.000Z'),
          by: 'ops@gogocash.co',
          reason: 'unmatched_attribution',
        },
      }),
    );
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'PREVIEW_STALE' } });
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
    expect(operations.docs[0]).toMatchObject({ status: 'failed' });
  });

  it('treats a row that started waiting for an FX rate after the preview as stale', async () => {
    const { service, adminService, setConversion } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    setConversion(heldRow({ ingest_fx_pending: true }));
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'PREVIEW_STALE' } });
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
  });

  it('refuses to reuse an idempotency key for a different decision', async () => {
    const { service } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const idem = key();
    await service.decideHeldConversion(
      {
        conversion_id: '4242',
        decision: 'keep',
        reason: REASON,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: idem,
      },
      ADMIN,
      HQ_ACCESS,
    );
    await expect(
      service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: idem,
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('records a Keep in one transaction with its audit row, moving no money', async () => {
    const { service, conversionIngest, adminActivity, adminService } = build();
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const result = await service.decideHeldConversion(
      {
        conversion_id: '4242',
        decision: 'keep',
        reason: REASON,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      },
      ADMIN,
      HQ_ACCESS,
    );
    expect(result).toMatchObject({ kept: true, operation_status: 'completed' });
    expect(adminService.releaseQuarantinedConversion).not.toHaveBeenCalled();
    const session = (
      conversionIngest.recordQuarantineKeep.mock.calls[0] as unknown[]
    )[2];
    expect(session).toBeDefined();
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.quarantine_keep',
        actor_id: ADMIN.id,
        metadata: expect.objectContaining({
          reason: REASON,
          before: expect.any(Object),
          after: expect.any(Object),
        }),
      }),
      session,
    );
  });

  describe('a note change on a row already kept (#5218 round 3, founder option B)', () => {
    const KEPT_AT = new Date('2026-11-05T02:00:00.000Z');
    const FIRST_NOTE = 'Asked the partner for the order export';
    const NEW_NOTE = 'Partner confirmed the order, still waiting on the export';
    const keptRow = (extra: Record<string, unknown> = {}) =>
      heldRow({
        hold_keep: { at: KEPT_AT, by: 'ops@gogocash.co', note: FIRST_NOTE },
        ...extra,
      });

    const noteChangeOf = (ctx: ReturnType<typeof build>) =>
      (
        ctx.conversionIngest.recordQuarantineKeepNote.mock
          .calls[0] as unknown as unknown[]
      )[1];

    async function keepWith(
      ctx: ReturnType<typeof build>,
      reason: string,
      after?: () => void,
    ) {
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      after?.();
      return ctx.service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'keep',
          reason,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      );
    }

    it('previews Keep on a kept row as a note change, with the current note, and Release as before', async () => {
      const ctx = build({ conversion: keptRow() });
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary).toMatchObject({
        open_hold: true,
        release: { possible: true, restores_to: 'approved' },
        keep: {
          possible: true,
          effect:
            'Changes the note only. The hold, its status and the money stay as they are.',
          refusal: null,
          note_only: true,
          current_note: FIRST_NOTE,
        },
      });
    });

    it('a different note records a note change: the write is the note change, with one audit entry, and nothing else moves', async () => {
      const ctx = build({ conversion: keptRow() });
      await expect(keepWith(ctx, NEW_NOTE)).resolves.toMatchObject({
        kept: true,
        note_updated: true,
        conversion_id: '4242',
        operation_status: 'completed',
      });
      expect(ctx.conversionIngest.recordQuarantineKeep).not.toHaveBeenCalled();
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).not.toHaveBeenCalled();
      const [id, change, session] = ctx.conversionIngest
        .recordQuarantineKeepNote.mock.calls[0] as unknown as [
        string,
        Record<string, unknown>,
        unknown,
      ];
      expect(id).toBe('4242');
      expect(change).toEqual({
        by: ADMIN.label,
        note: NEW_NOTE,
        now: expect.any(Date),
        version: 0,
        legacy: null,
      });
      expect(session).toBeDefined();
      expect(ctx.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
      expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'conversion.quarantine_keep_note',
          entity_id: '4242',
          metadata: expect.objectContaining({
            reason: NEW_NOTE,
            before_note: FIRST_NOTE,
            after_note: NEW_NOTE,
          }),
        }),
        session,
      );
      expect(ctx.adminActivity.append).not.toHaveBeenCalled();
    });

    it('the same note after trimming is still refused as already_kept, and writes nothing', async () => {
      const ctx = build({ conversion: keptRow() });
      await expect(keepWith(ctx, `   ${FIRST_NOTE}  `)).resolves.toMatchObject({
        kept: false,
        reason: 'already_kept',
        operation_status: 'refused',
      });
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('the same note as the latest note change is refused too; the next change carries its version', async () => {
      const changedAt = new Date('2026-11-06T02:00:00.000Z');
      const row = keptRow({
        hold_keep: {
          at: KEPT_AT,
          by: 'ops@gogocash.co',
          note: FIRST_NOTE,
          note_change: {
            note: NEW_NOTE,
            by: 'other@gogocash.co',
            at: changedAt,
          },
          version: 3,
        },
      });
      const same = build({ conversion: row });
      await expect(keepWith(same, NEW_NOTE)).resolves.toMatchObject({
        reason: 'already_kept',
        operation_status: 'refused',
      });
      const ctx = build({ conversion: row });
      await keepWith(ctx, 'A third note, after the partner called back');
      expect(noteChangeOf(ctx)).toMatchObject({ version: 3, legacy: null });
    });

    it('a note changed by someone else after the preview is refused as note_changed, and writes nothing', async () => {
      const ctx = build({ conversion: keptRow() });
      await expect(
        keepWith(ctx, NEW_NOTE, () =>
          ctx.setConversion(
            keptRow({
              hold_keep: {
                at: KEPT_AT,
                by: 'ops@gogocash.co',
                note: FIRST_NOTE,
                note_change: {
                  note: 'Someone else changed it meanwhile',
                  by: 'other@gogocash.co',
                  at: new Date(),
                },
                version: 1,
              },
            }),
          ),
        ),
      ).resolves.toMatchObject({
        kept: false,
        reason: 'note_changed',
        operation_status: 'refused',
      });
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('a row kept since the preview, which showed it unkept, is refused as kept_since_preview, and writes nothing (#5218 round 3 delta, Low 2)', async () => {
      const ctx = build({ conversion: heldRow() });
      await expect(
        keepWith(ctx, NEW_NOTE, () => ctx.setConversion(keptRow())),
      ).resolves.toMatchObject({
        kept: false,
        reason: 'kept_since_preview',
        operation_status: 'refused',
      });
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
      expect(ctx.conversionIngest.recordQuarantineKeep).not.toHaveBeenCalled();
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('a compare-and-set that misses because the hold closed meanwhile says not_an_open_hold, with no audit entry (#5218 round 3 delta, Low 2)', async () => {
      const ctx = build({ conversion: keptRow() });
      ctx.conversionIngest.recordQuarantineKeepNote.mockImplementationOnce(
        async () => {
          ctx.setConversion(
            keptRow({
              conversion_status: 'pending',
              hold_release: {
                at: new Date(),
                by: 'ops@gogocash.co',
                reason: 'unmatched_attribution',
              },
            }),
          );
          return false;
        },
      );
      await expect(keepWith(ctx, NEW_NOTE)).resolves.toMatchObject({
        kept: false,
        reason: 'not_an_open_hold',
        operation_status: 'refused',
      });
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('a note change whose compare-and-set misses is refused as note_changed, with no audit entry', async () => {
      const ctx = build({ conversion: keptRow() });
      ctx.conversionIngest.recordQuarantineKeepNote.mockResolvedValueOnce(
        false,
      );
      await expect(keepWith(ctx, NEW_NOTE)).resolves.toMatchObject({
        kept: false,
        reason: 'note_changed',
        operation_status: 'refused',
      });
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('a row kept before #5218 (stamp only) changes its note by copying the first Keep into the record, unchanged', async () => {
      const ctx = build({
        conversion: heldRow({
          raw: {
            original_conversion_status: 'approved',
            hold_kept_at: '2026-10-01T03:00:00.000Z',
            hold_kept_by: 'old@gogocash.co',
            hold_kept_note: FIRST_NOTE,
          },
        }),
      });
      await expect(keepWith(ctx, NEW_NOTE)).resolves.toMatchObject({
        note_updated: true,
        operation_status: 'completed',
      });
      expect(noteChangeOf(ctx)).toMatchObject({
        version: 0,
        legacy: {
          at: '2026-10-01T03:00:00.000Z',
          by: 'old@gogocash.co',
          note: FIRST_NOTE,
        },
      });
    });

    it('the list shows the current note and who changed it, and keeps the first Keep', async () => {
      const changedAt = new Date('2026-11-06T02:00:00.000Z');
      const ctx = build({
        conversion: keptRow({
          hold_keep: {
            at: KEPT_AT,
            by: 'ops@gogocash.co',
            note: FIRST_NOTE,
            note_change: {
              note: NEW_NOTE,
              by: 'other@gogocash.co',
              at: changedAt,
            },
            version: 1,
          },
        }),
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS);
      expect(list.rows[0].kept).toEqual({
        at: KEPT_AT,
        by: 'ops@gogocash.co',
        note: NEW_NOTE,
        note_updated: { by: 'other@gogocash.co', at: changedAt },
      });
    });

    it('Release on a kept row with a changed note releases exactly as before', async () => {
      const ctx = build({
        conversion: keptRow({
          hold_keep: {
            at: KEPT_AT,
            by: 'ops@gogocash.co',
            note: FIRST_NOTE,
            note_change: { note: NEW_NOTE, by: 'x', at: new Date() },
            version: 1,
          },
        }),
      });
      await expect(releaseHeld(ctx)).resolves.toMatchObject({
        released: true,
        operation_status: 'completed',
      });
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).toHaveBeenCalledTimes(1);
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
    });
  });

  describe('a second Keep on a row already kept (#5218)', () => {
    const KEPT_RAW = {
      original_conversion_status: 'approved',
      hold_kept_at: '2026-10-30T04:10:00.000Z',
      hold_kept_by: 'other@gogocash.co',
      hold_kept_note: 'Asked the partner for the order export',
    };

    /** Preview, then decide a Keep with `reason`, as one admin would. */
    async function keepOnce(ctx: ReturnType<typeof build>, reason: string) {
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      return ctx.service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'keep',
          reason,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      );
    }
    const noteChangeCall = (ctx: ReturnType<typeof build>) =>
      (
        ctx.conversionIngest.recordQuarantineKeepNote.mock
          .calls[0] as unknown as unknown[]
      )[1];

    it("previews Keep on a row kept before #5218 (stamp only) as a note change, with the stamp's note, while Release stays as before (founder option B)", async () => {
      const ctx = build({ conversion: heldRow({ raw: KEPT_RAW }) });
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary).toMatchObject({
        open_hold: true,
        release: { possible: true, restores_to: 'approved' },
        keep: {
          possible: true,
          refusal: null,
          note_only: true,
          current_note: KEPT_RAW.hold_kept_note,
        },
      });
    });

    it('previews Keep on an open hold not kept yet as a first Keep, and on a closed hold as refused', async () => {
      const open = build();
      const openPreview = await open.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(openPreview.summary.keep).toEqual({
        possible: true,
        effect:
          'Stays held and unpaid. A later reviewed release is still possible.',
        refusal: null,
        note_only: false,
        current_note: null,
      });
      const closed = build({
        conversion: heldRow({ conversion_status: 'approved' }),
      });
      const closedPreview = await closed.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(closedPreview.summary.keep).toMatchObject({
        possible: false,
        refusal: 'not_an_open_hold',
        note_only: false,
      });
    });

    it('refuses the same note again as already_kept: no keep write, no note change, no audit row, the operation recorded as refused', async () => {
      const ctx = build({ conversion: heldRow({ raw: KEPT_RAW }) });
      await expect(
        keepOnce(ctx, KEPT_RAW.hold_kept_note),
      ).resolves.toMatchObject({
        kept: false,
        reason: 'already_kept',
        operation_status: 'refused',
        replayed: false,
      });
      expect(ctx.conversionIngest.recordQuarantineKeep).not.toHaveBeenCalled();
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(ctx.adminActivity.append).not.toHaveBeenCalled();
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).not.toHaveBeenCalled();
      expect(ctx.operations.docs).toHaveLength(1);
      expect(ctx.operations.docs[0]).toMatchObject({
        operation: 'held_conversion.keep',
        status: 'refused',
        result: { kept: false, reason: 'already_kept' },
      });
    });

    it('reads the Keep record, a field no partner write touches: the list shows who kept it, the preview offers a note change, and the same note is refused, with no stamp in raw (#5218 r2, L4)', async () => {
      const at = new Date('2026-11-05T02:00:00.000Z');
      const ctx = build({
        conversion: heldRow({
          raw: { original_conversion_status: 'approved' },
          hold_keep: { at, by: 'ops@gogocash.co', note: REASON },
        }),
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS);
      expect(list.rows[0].kept).toEqual({
        at,
        by: 'ops@gogocash.co',
        note: REASON,
        note_updated: null,
      });
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary.keep).toMatchObject({
        possible: true,
        note_only: true,
        current_note: REASON,
      });
      await expect(releaseHeld(ctx, 'keep')).resolves.toMatchObject({
        kept: false,
        reason: 'already_kept',
        operation_status: 'refused',
      });
      expect(ctx.conversionIngest.recordQuarantineKeep).not.toHaveBeenCalled();
      expect(
        ctx.conversionIngest.recordQuarantineKeepNote,
      ).not.toHaveBeenCalled();
    });

    it.each([
      ['alone', { original_conversion_status: 'approved' }],
      [
        'beside a stamp from before #5218, which the record wins over',
        {
          original_conversion_status: 'approved',
          hold_kept_at: '2026-10-01T03:00:00.000Z',
          hold_kept_by: 'old@gogocash.co',
          hold_kept_note: 'Kept before the record existed',
        },
      ],
    ])(
      'a Keep record stored as null still counts as kept (%s): the list, the preview and the decide treat the row as kept, so a Keep is a note change, never a first Keep (#5218 r2 delta, Low 2)',
      async (_label, raw) => {
        const ctx = build({ conversion: heldRow({ raw, hold_keep: null }) });
        const list = await ctx.service.listHeldConversions(HQ_ACCESS);
        expect(list.rows[0].kept).toEqual({
          at: null,
          by: null,
          note: null,
          note_updated: null,
        });
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
        );
        expect(preview.summary.keep).toMatchObject({
          possible: true,
          note_only: true,
          current_note: null,
        });
        await keepOnce(ctx, REASON);
        expect(
          ctx.conversionIngest.recordQuarantineKeep,
        ).not.toHaveBeenCalled();
        // The record exists (as null), so the stamp is never copied over it.
        expect(noteChangeCall(ctx)).toMatchObject({ legacy: null });
      },
    );

    it.each([
      ['null', null],
      ['empty', ''],
    ])(
      'a stamp in raw from before #5218 that is %s still counts as kept, in the list, the preview and the decide alike (#5218 r2, R8)',
      async (_label, stamp) => {
        const ctx = build({
          conversion: heldRow({
            raw: {
              original_conversion_status: 'approved',
              hold_kept_at: stamp,
            },
          }),
        });
        const list = await ctx.service.listHeldConversions(HQ_ACCESS);
        expect(list.rows[0].kept).toEqual({
          at: stamp,
          by: null,
          note: null,
          note_updated: null,
        });
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
        );
        expect(preview.summary.keep).toMatchObject({
          possible: true,
          note_only: true,
        });
        await keepOnce(ctx, REASON);
        expect(
          ctx.conversionIngest.recordQuarantineKeep,
        ).not.toHaveBeenCalled();
        expect(noteChangeCall(ctx)).toMatchObject({
          legacy: { at: stamp, by: null, note: null },
        });
      },
    );

    it.each([
      [
        'the Keep record',
        { hold_keep: { at: new Date(), by: 'ops', note: REASON } },
      ],
      ['a stamp in raw', { raw: { ...KEPT_RAW } }],
    ])(
      'a row kept and then released says it is no longer an open hold, not that it is kept (%s; #5218 r2, R9)',
      async (_label, kept) => {
        const ctx = build({
          conversion: heldRow({
            conversion_status: 'approved',
            hold_release: {
              at: new Date('2026-11-05T03:00:00.000Z'),
              by: 'ops@gogocash.co',
              reason: 'unmatched_attribution',
            },
            ...kept,
          }),
        });
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
        );
        expect(preview.summary.keep).toMatchObject({
          possible: false,
          refusal: 'not_an_open_hold',
        });
        await expect(releaseHeld(ctx, 'keep')).resolves.toMatchObject({
          reason: 'not_an_open_hold',
          operation_status: 'refused',
        });
      },
    );

    it('still releases a kept row exactly as before: Release moves the money a Keep never did', async () => {
      const ctx = build({ conversion: heldRow({ raw: KEPT_RAW }) });
      await expect(releaseHeld(ctx)).resolves.toMatchObject({
        released: true,
        operation_status: 'completed',
      });
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).toHaveBeenCalledTimes(1);
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).toHaveBeenCalledWith(
        { conversion_id: '4242', note: REASON },
        ADMIN,
        HQ_ACCESS,
        expect.objectContaining({ source: 'admin_money_operations' }),
        { clickProofReadByPreview: true },
      );
    });
  });

  it('reports a Keep that no longer matches an open hold as refused, with no audit', async () => {
    const { service, conversionIngest, adminActivity } = build();
    conversionIngest.recordQuarantineKeep.mockResolvedValueOnce(false);
    const preview = await service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    const result = await service.decideHeldConversion(
      {
        conversion_id: '4242',
        decision: 'keep',
        reason: REASON,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      },
      ADMIN,
      HQ_ACCESS,
    );
    expect(result).toMatchObject({ kept: false, operation_status: 'refused' });
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
  });
});

describe('AdminMoneyOperationsService held rows: member, order date and click proof (#5185)', () => {
  const ORDERED = new Date('2026-10-18T09:30:00.000Z');
  const HELD = new Date('2026-10-19T01:00:00.000Z');
  const NO_NAME = { displayName: null, source: null };
  const REVIEW = { includeReview: true };
  const MEMBER = new Types.ObjectId(USER_A);
  const at = (day: number) => new Date(Date.UTC(2026, 9, day));
  /** One of member A's links as the app mints it: offer 10 at merchant 77. */
  const link = (overrides: Record<string, unknown> = {}) => ({
    _id: new Types.ObjectId(),
    user_id: MEMBER,
    offer_id: 10,
    merchant_id: 77,
    source: 'involve',
    createdAt: at(1),
    click_date: [at(1)],
    ...overrides,
  });
  /** Member A's held order at that shop, dated ORDERED. */
  const order = (overrides: Record<string, unknown> = {}) =>
    heldRow({ merchant_id: 77, datetime_conversion: ORDERED, ...overrides });

  it('without include_review (the classic panel, the dashboard) sends no member, name or click proof, and reads nothing more', async () => {
    const ctx = build({
      conversion: order(),
      users: [{ _id: MEMBER, username: 'nok.p' }],
      links: [link()],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS);
    for (const key of ['user_id', 'memberName', 'click_proof']) {
      expect(list.rows[0]).not.toHaveProperty(key);
    }
    expect(list.rows[0]).toMatchObject({
      member_ref: '...aaaaa1',
      evidence: 'same_offer',
    });
    expect(ctx.userModel.find).not.toHaveBeenCalled();
    expect(ctx.conversionIngest.issuedMintIds).not.toHaveBeenCalled();
    expect(ctx.conversionIngest.earliestIssuedMintAt).not.toHaveBeenCalled();
    expect(ctx.deeplinkFind.mock.calls[0][1]).toEqual({
      projection: { offer_id: 1 },
    });
  });

  it('without include_review the preview sends none of them either, and the stored preview holds no username', async () => {
    const ctx = build({
      conversion: order(),
      users: [{ _id: MEMBER, username: 'nok.p' }],
      links: [link()],
    });
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    for (const key of ['user_id', 'memberName', 'click_proof']) {
      expect(preview.summary).not.toHaveProperty(key);
    }
    expect(preview.summary).toMatchObject({ release: { possible: true } });
    expect(JSON.stringify(ctx.previews.docs)).not.toContain('nok.p');
    expect(ctx.userModel.find).not.toHaveBeenCalled();
    // Founder decision (7 Nov 2026): every preview reads the shop Release
    // depends on, so the classic panel's Release waits for it too; only the
    // username and the click proof itself stay page 17's.
    expect(ctx.conversionIngest.issuedMintIds).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an ObjectId', MEMBER],
    ['text', USER_A],
  ])(
    'with include_review sends the member in full and their username, trimmed (D3), when user_id is stored as %s, and keeps member_ref masked',
    async (_label, stored) => {
      const ctx = build({
        conversion: heldRow({ user_id: stored }),
        users: [{ _id: MEMBER, username: '  nok.p ' }],
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        member_ref: '...aaaaa1',
        user_id: USER_A,
        memberName: { displayName: 'nok.p', source: 'username' },
      });
    },
  );

  it('reads every username in one read that asks for the username only, never an email or phone', async () => {
    const users = [
      { _id: MEMBER, username: 'nok.p' },
      { _id: new Types.ObjectId(USER_B), username: 'ploy.s' },
    ];
    const ctx = build({ users });
    ctx.conversionModel.find.mockImplementationOnce(
      () =>
        query([
          heldRow(),
          heldRow({
            conversion_id: '4243',
            user_id: new Types.ObjectId(USER_B),
          }),
          heldRow({ conversion_id: '4244' }),
        ]) as never,
    );
    const selected: unknown[] = [];
    ctx.userModel.find.mockImplementation(() => {
      const usersQuery = query(users) as unknown as Record<string, unknown>;
      usersQuery.select = (fields: unknown) => {
        selected.push(fields);
        return usersQuery;
      };
      return usersQuery as never;
    });

    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);

    expect(ctx.userModel.find).toHaveBeenCalledTimes(1);
    expect(ctx.userModel.find).toHaveBeenCalledWith({
      _id: { $in: [USER_A, USER_B] },
    });
    expect(selected).toEqual(['username']);
    expect(list.rows.map((row) => row.memberName)).toEqual([
      { displayName: 'nok.p', source: 'username' },
      { displayName: 'ploy.s', source: 'username' },
      { displayName: 'nok.p', source: 'username' },
    ]);
  });

  it.each([
    ['a blank username', [{ _id: MEMBER, username: '   ' }]],
    ['no username', [{ _id: MEMBER }]],
    ['no account', []],
  ])(
    'a member with %s gets a null name and keeps the user ID',
    async (_label, users) => {
      const ctx = build({ users });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        user_id: USER_A,
        memberName: NO_NAME,
      });
    },
  );

  it('a row that names no member sends no user ID, name or click proof, and reads no username or shop', async () => {
    const ctx = build({ conversion: heldRow({ user_id: undefined }) });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(list.rows[0]).toMatchObject({
      evidence: 'no_user',
      user_id: null,
      memberName: NO_NAME,
      click_proof: null,
    });
    expect(ctx.userModel.find).not.toHaveBeenCalled();
    expect(ctx.conversionIngest.issuedMintIds).not.toHaveBeenCalled();
    expect(ctx.conversionIngest.earliestIssuedMintAt).not.toHaveBeenCalled();
  });

  it('takes the member from the aff_sub1 tag, in lower case, when the row has no user_id, as the click proof does', async () => {
    const ctx = build({
      conversion: heldRow({
        user_id: undefined,
        aff_sub1: `user_id:${USER_B.toUpperCase()}`,
      }),
      users: [{ _id: new Types.ObjectId(USER_B), username: 'ploy.s' }],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(ctx.userModel.find).toHaveBeenCalledWith({
      _id: { $in: [USER_B] },
    });
    expect(list.rows[0]).toMatchObject({
      user_id: USER_B,
      memberName: { displayName: 'ploy.s', source: 'username' },
    });
  });

  it("sends the order date the partner sent and the order's network, with or without include_review", async () => {
    const ctx = build({
      conversion: heldRow({
        datetime_conversion: ORDERED,
        createdAt: HELD,
        source: 'optimise',
      }),
    });
    for (const options of [{}, REVIEW]) {
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, options);
      expect(list.rows[0]).toMatchObject({
        ordered_at: ORDERED,
        held_since: HELD,
        source: 'optimise',
      });
    }

    const bare = build();
    const plain = await bare.service.listHeldConversions(HQ_ACCESS);
    expect(plain.rows[0]).toMatchObject({ ordered_at: null, source: null });
  });

  it('asks the held list for the order date and the network and merchant the first link is judged by', async () => {
    const ctx = build();
    const selected: Record<string, unknown>[] = [];
    ctx.conversionModel.find.mockImplementationOnce(() => {
      const listQuery = query([]) as unknown as Record<string, unknown>;
      listQuery.select = (projection: Record<string, unknown>) => {
        selected.push(projection);
        return listQuery;
      };
      return listQuery as never;
    });

    await ctx.service.listHeldConversions(HQ_ACCESS);

    expect(selected[0]).toEqual(
      expect.objectContaining({
        user_id: 1,
        aff_sub1: 1,
        datetime_conversion: 1,
        merchant_id: 1,
        source: 1,
      }),
    );
  });

  it('with include_review the links read also asks when each link was clicked', async () => {
    const ctx = build({ conversion: order(), links: [link()] });
    await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(ctx.deeplinkFind).toHaveBeenCalledTimes(1);
    expect(ctx.deeplinkFind.mock.calls[0][1]).toEqual({
      projection: { offer_id: 1, click_date: 1, createdAt: 1 },
    });
  });

  it("counts the clicks in the 30 days up to the order (board 1B), on this shop and on the member's other links", async () => {
    const ctx = build({
      conversion: order(),
      links: [
        link({ click_date: [at(17), at(18)] }),
        link({ click_date: [new Date('2026-10-18T10:00:00.000Z')] }),
        link({ click_date: [new Date('2026-09-18T09:00:00.000Z'), at(5)] }),
        link({
          offer_id: 20,
          merchant_id: 88,
          click_date: [at(3), at(4), at(9)],
        }),
        link({
          offer_id: 21,
          merchant_id: 88,
          click_date: [],
          createdAt: at(2),
        }),
        link({ offer_id: 22, click_date: [], createdAt: undefined }),
      ],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(list.rows[0]).toMatchObject({
      evidence: 'same_offer',
      click_proof: {
        window_days: 30,
        this_shop_clicks: 3,
        other_clicks: 4,
        first_link_at: at(1),
      },
    });
  });

  it("counts the relinked card's links as this shop, the shop the first link and the hold judge (review M1)", async () => {
    const ctx = build({
      conversion: order({
        offer_id: 777,
        merchant_id: 8001,
        flag_reason: 'unconfirmed_first_approval',
      }),
      offers: [
        {
          offer_id: 501,
          merchant_id: 9001,
          source: 'involve',
          provider_offer_id: 777,
        },
      ],
      links: [
        link({
          offer_id: 501,
          merchant_id: 9001,
          createdAt: at(2),
          click_date: [at(2), at(12)],
        }),
        link({ offer_id: 20, merchant_id: 88, click_date: [at(3)] }),
      ],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(list.rows[0]).toMatchObject({
      click_proof: {
        this_shop_clicks: 2,
        other_clicks: 1,
        first_link_at: at(2),
      },
    });
  });

  it("never counts another network's offer with the same numbers as this shop (review M1)", async () => {
    const ctx = build({
      conversion: order({
        offer_id: 777,
        merchant_id: 5005,
        source: 'optimise',
      }),
      links: [
        link({
          offer_id: 777,
          merchant_id: 5005,
          click_date: [at(10), at(11), at(12)],
        }),
        link({
          offer_id: 777,
          merchant_id: 5005,
          source: 'optimise',
          createdAt: at(4),
          click_date: [at(14)],
        }),
      ],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(list.rows[0]).toMatchObject({
      click_proof: {
        this_shop_clicks: 1,
        other_clicks: 3,
        first_link_at: at(4),
      },
    });
  });

  it('sends no click counts when the order date cannot be read, since the 30 days cannot be placed, but still the first link', async () => {
    const ctx = build({
      conversion: heldRow({ merchant_id: 77 }),
      links: [link()],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(list.rows[0]).toMatchObject({
      click_proof: {
        window_days: 30,
        this_shop_clicks: null,
        other_clicks: null,
        first_link_at: at(1),
      },
    });
  });

  it("asks the hold's own rule with the order's network and merchant, and sends its first link, the date predates_mint compares with", async () => {
    const ctx = build({
      conversion: order({ source: 'optimise' }),
      links: [
        link({ source: 'optimise', createdAt: at(6) }),
        link({ source: 'optimise', createdAt: at(3) }),
      ],
    });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(ctx.conversionIngest.issuedMintIds).toHaveBeenCalledWith(
      USER_A,
      10,
      'optimise',
      77,
    );
    expect(ctx.conversionIngest.earliestIssuedMintAt).toHaveBeenCalledWith(
      USER_A,
      10,
      'optimise',
      77,
    );
    expect(list.rows[0]).toMatchObject({
      click_proof: { first_link_at: at(3) },
    });
  });

  it('judges a row stored with no network as Involve, and sends no first link when there is none', async () => {
    const ctx = build({ conversion: order() });
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(ctx.conversionIngest.earliestIssuedMintAt).toHaveBeenCalledWith(
      USER_A,
      10,
      'involve',
      77,
    );
    expect(list.rows[0]).toMatchObject({
      click_proof: {
        window_days: 30,
        this_shop_clicks: 0,
        other_clicks: 0,
        first_link_at: null,
      },
    });
  });

  it("reads each member's links once, and each member and shop's links and first link once, in one list (review L2)", async () => {
    const ctx = build({ links: [link()] });
    ctx.conversionModel.find.mockImplementationOnce(
      () =>
        query([
          order(),
          order({ conversion_id: '4243' }),
          order({ conversion_id: '4244', merchant_id: 78 }),
          order({
            conversion_id: '4245',
            user_id: new Types.ObjectId(USER_B),
          }),
        ]) as never,
    );
    await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    expect(ctx.userModel.find).toHaveBeenCalledTimes(1);
    expect(ctx.deeplinkFind).toHaveBeenCalledTimes(2);
    expect(ctx.conversionIngest.issuedMintIds).toHaveBeenCalledTimes(3);
    expect(ctx.conversionIngest.earliestIssuedMintAt).toHaveBeenCalledTimes(3);
  });

  it('the preview with include_review sends the same member, order date, network and click proof as the list', async () => {
    const ctx = build({
      conversion: order({ createdAt: HELD }),
      users: [{ _id: MEMBER, username: 'nok.p' }],
      links: [link({ click_date: [at(10), at(12)] })],
    });
    const facts = {
      user_id: USER_A,
      memberName: { displayName: 'nok.p', source: 'username' },
      ordered_at: ORDERED,
      source: null,
      click_proof: {
        window_days: 30,
        this_shop_clicks: 2,
        other_clicks: 0,
        first_link_at: at(1),
      },
    };
    const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
      REVIEW,
    );
    expect(list.rows[0]).toMatchObject(facts);
    expect(preview.summary).toMatchObject(facts);
  });

  it('keeps the new facts out of what Release and Keep check: a preview made after only they changed has the same state', async () => {
    const users = [{ _id: MEMBER, username: 'nok.p' }];
    const options: NonNullable<Parameters<typeof build>[0]> = {
      conversion: order(),
      users,
      links: [],
    };
    const ctx = build(options);
    await ctx.service.previewHeldConversion('4242', ADMIN, HQ_ACCESS, REVIEW);
    users[0].username = 'nok.p2';
    options.links = [link({ click_date: [at(10)] })];
    await ctx.service.previewHeldConversion('4242', ADMIN, HQ_ACCESS, REVIEW);

    const [first, second] = ctx.previews.docs;
    expect(second.summary).toMatchObject({
      memberName: { displayName: 'nok.p2', source: 'username' },
      click_proof: { this_shop_clicks: 1, first_link_at: at(1) },
    });
    expect(second.state_hash).toBe(first.state_hash);
  });

  /*
   * #5185 follow-up (#5370 review): the 30-day window ends at the earlier of
   * the stored order time and the row's first ingest (`createdAt`). An
   * Involve time has no zone and can be stored hours late; the order cannot
   * have happened after it reached us, so taps after that never count.
   */
  describe('the 30-day window', () => {
    const iso = (text: string) => new Date(text);

    it("ends at the row's first ingest when that is earlier than the stored order time, and starts 30 days before it", async () => {
      const ctx = build({
        conversion: order({
          datetime_conversion: iso('2026-10-18T16:30:00.000Z'),
          createdAt: iso('2026-10-18T09:35:00.000Z'),
        }),
        links: [
          link({
            click_date: [
              iso('2026-09-18T09:34:59.999Z'),
              iso('2026-09-18T09:35:00.000Z'),
              iso('2026-09-18T12:00:00.000Z'),
              iso('2026-10-18T09:35:00.000Z'),
              iso('2026-10-18T10:00:00.000Z'),
            ],
          }),
          link({
            offer_id: 20,
            merchant_id: 88,
            click_date: [at(10), iso('2026-10-18T12:00:00.000Z')],
          }),
        ],
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        ordered_at: iso('2026-10-18T16:30:00.000Z'),
        click_proof: {
          window_days: 30,
          this_shop_clicks: 3,
          other_clicks: 1,
          first_link_at: at(1),
        },
      });
    });

    it.each([
      ['a first ingest after the order', HELD],
      ['no first ingest', undefined],
      ['a first ingest that is not a date', iso('not a date')],
    ])('ends at the order time for %s', async (_label, createdAt) => {
      const ctx = build({
        conversion: order({ createdAt }),
        links: [
          link({
            click_date: [ORDERED, iso('2026-10-18T10:00:00.000Z')],
          }),
        ],
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        click_proof: { this_shop_clicks: 1, other_clicks: 0 },
      });
    });

    it('spans 30 whole days: a click exactly 30 days before counts, one a millisecond earlier does not (review mutant: a 29-day window)', async () => {
      const ctx = build({
        conversion: order(),
        links: [
          link({
            click_date: [
              iso('2026-09-18T09:29:59.999Z'),
              iso('2026-09-18T09:30:00.000Z'),
              iso('2026-09-18T21:30:00.000Z'),
            ],
          }),
        ],
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        click_proof: { window_days: 30, this_shop_clicks: 2, other_clicks: 0 },
      });
    });
  });

  describe("this shop is the hold's shop (review mutants)", () => {
    it("never counts the member's link for the same offer at another merchant as this shop, nor as its first link", async () => {
      const ctx = build({
        conversion: order(),
        links: [
          link({ merchant_id: 99, createdAt: at(1), click_date: [at(10)] }),
          link({ createdAt: at(5), click_date: [at(12)] }),
        ],
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        click_proof: {
          this_shop_clicks: 1,
          other_clicks: 1,
          first_link_at: at(5),
        },
      });
    });

    it.each([
      [
        'with a direct link',
        true,
        { this_shop_clicks: 1, other_clicks: 1, first_link_at: at(6) },
      ],
      [
        'with no direct link',
        false,
        { this_shop_clicks: 0, other_clicks: 1, first_link_at: null },
      ],
    ])(
      "never takes Involve's relinked card for another network's order, %s",
      async (_label, direct, proof) => {
        const ctx = build({
          conversion: order({
            offer_id: 777,
            merchant_id: 5005,
            source: 'optimise',
          }),
          offers: [
            {
              offer_id: 501,
              merchant_id: 9001,
              source: 'involve',
              provider_offer_id: 777,
            },
          ],
          links: [
            link({
              offer_id: 501,
              merchant_id: 9001,
              source: 'optimise',
              createdAt: at(2),
              click_date: [at(12)],
            }),
            ...(direct
              ? [
                  link({
                    offer_id: 777,
                    merchant_id: 5005,
                    source: 'optimise',
                    createdAt: at(6),
                    click_date: [at(14)],
                  }),
                ]
              : []),
          ],
        });
        const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
        expect(list.rows[0]).toMatchObject({ click_proof: proof });
      },
    );

    it("reads the shop again for the same member, offer and merchant on another network, and never shares one network's proof with the other", async () => {
      const ctx = build({
        links: [
          link({ createdAt: at(1), click_date: [at(10)] }),
          link({
            source: 'optimise',
            createdAt: at(4),
            click_date: [at(12), at(13)],
          }),
        ],
      });
      ctx.conversionModel.find.mockImplementationOnce(
        () =>
          query([
            order(),
            order({ conversion_id: '4243', source: 'optimise' }),
          ]) as never,
      );
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows.map((row) => row.click_proof)).toEqual([
        {
          window_days: 30,
          this_shop_clicks: 1,
          other_clicks: 2,
          first_link_at: at(1),
        },
        {
          window_days: 30,
          this_shop_clicks: 2,
          other_clicks: 1,
          first_link_at: at(4),
        },
      ]);
      expect(ctx.conversionIngest.issuedMintIds).toHaveBeenCalledTimes(2);
    });
  });

  /*
   * #5185 follow-up (#5370 review): with include_review, one failed shop
   * read (the hold's links, its first link, or the relinked card behind them)
   * used to fail page 17's whole list and the preview that Release and Keep
   * need. It now empties that row's click proof only, and says so in the log.
   */
  describe('a click-proof read that fails', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    const failAtMerchant = (
      ctx: ReturnType<typeof build>,
      method: 'issuedMintIds' | 'earliestIssuedMintAt',
      merchantId: number,
    ) => {
      const fn = ctx.conversionIngest[method] as jest.Mock;
      const real = fn.getMockImplementation() as (
        ...args: unknown[]
      ) => Promise<unknown>;
      fn.mockImplementation(async (...args: unknown[]) => {
        if (args[3] === merchantId) throw new Error('connection reset');
        return real(...args);
      });
    };

    it.each([
      ["the hold's links", 'issuedMintIds'],
      ['the first link', 'earliestIssuedMintAt'],
    ] as const)(
      "a failed read of %s empties only that shop's rows' click proof, keeps their member, and the list still answers",
      async (_label, method) => {
        const ctx = build({
          users: [{ _id: MEMBER, username: 'nok.p' }],
          links: [
            link({ click_date: [at(10)] }),
            link({ merchant_id: 78, click_date: [at(11), at(12)] }),
          ],
        });
        ctx.conversionModel.find.mockImplementationOnce(
          () =>
            query([
              order(),
              order({ conversion_id: '4243', merchant_id: 78 }),
              order({ conversion_id: '4244' }),
              order({ conversion_id: '4245', merchant_id: 78 }),
            ]) as never,
        );
        failAtMerchant(ctx, method, 78);

        const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);

        const proof = {
          window_days: 30,
          this_shop_clicks: 1,
          other_clicks: 2,
          first_link_at: at(1),
        };
        expect(list.total).toBe(4);
        expect(list.evidence.same_offer).toBe(4);
        expect(list.rows.map((row) => row.click_proof)).toEqual([
          proof,
          null,
          proof,
          null,
        ]);
        for (const row of list.rows) {
          expect(row).toMatchObject({
            user_id: USER_A,
            memberName: { displayName: 'nok.p', source: 'username' },
            ordered_at: ORDERED,
            release: { possible: true },
          });
        }
        // The failed shop is read once per call, not once per row.
        expect(ctx.conversionIngest[method]).toHaveBeenCalledTimes(2);
        // #5696 review L4: one line per call, naming the first row it emptied
        // and how many rows it emptied in all.
        const lines = warn.mock.calls.map(([line]) => String(line));
        expect(lines).toEqual([
          expect.stringContaining(
            'held_click_proof_read_failed conversion_id=4243 rows=2 ',
          ),
        ]);
        expect(lines.join('\n')).toContain('connection reset');
        expect(lines.join('\n')).not.toContain(USER_A);
      },
    );

    /*
     * #5696 review L4: when the shop read fails for every row (the deeplinks
     * or offers read is down), each row used to try its own shop again and
     * log its own line, up to 500 per load. After the first failure no new
     * shop is read in that call: later rows send a null click proof, a shop
     * already read still answers, and one line is logged.
     */
    it('when every shop read fails, the shop is read once per load, every row keeps its member, and one line is logged', async () => {
      const ctx = build({
        users: [{ _id: MEMBER, username: 'nok.p' }],
        links: [link()],
      });
      const rows = Array.from({ length: 6 }, (_unused, index) =>
        order({ conversion_id: String(4300 + index), merchant_id: 70 + index }),
      );
      ctx.conversionModel.find.mockImplementationOnce(
        () => query(rows) as never,
      );
      (ctx.conversionIngest.issuedMintIds as jest.Mock).mockRejectedValue(
        new Error('deeplinks read timed out'),
      );

      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);

      expect(list.total).toBe(6);
      expect(list.rows.map((row) => row.click_proof)).toEqual(
        rows.map(() => null),
      );
      for (const row of list.rows) {
        expect(row).toMatchObject({
          user_id: USER_A,
          memberName: { displayName: 'nok.p', source: 'username' },
          release: { possible: true },
        });
      }
      expect(ctx.conversionIngest.issuedMintIds).toHaveBeenCalledTimes(1);
      expect(ctx.conversionIngest.earliestIssuedMintAt).toHaveBeenCalledTimes(
        1,
      );
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toEqual([
        expect.stringContaining(
          'held_click_proof_read_failed conversion_id=4300 rows=6 error=deeplinks read timed out',
        ),
      ]);
      expect(lines.join('\n')).not.toContain(USER_A);
    });

    it('after a failed shop read, a shop read earlier in the call still answers, and a shop not yet read is not read', async () => {
      const ctx = build({
        links: [
          link({ click_date: [at(10)] }),
          link({ merchant_id: 79, click_date: [at(11)] }),
        ],
      });
      ctx.conversionModel.find.mockImplementationOnce(
        () =>
          query([
            order({ conversion_id: '4242' }),
            order({ conversion_id: '4243', merchant_id: 78 }),
            order({ conversion_id: '4244' }),
            order({ conversion_id: '4245', merchant_id: 79 }),
          ]) as never,
      );
      failAtMerchant(ctx, 'issuedMintIds', 78);

      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);

      expect(list.rows.map((row) => row.click_proof)).toEqual([
        {
          window_days: 30,
          this_shop_clicks: 1,
          other_clicks: 1,
          first_link_at: at(1),
        },
        null,
        {
          window_days: 30,
          this_shop_clicks: 1,
          other_clicks: 1,
          first_link_at: at(1),
        },
        null,
      ]);
      const asked = (
        ctx.conversionIngest.issuedMintIds as jest.Mock
      ).mock.calls.map((args: unknown[]) => args[3]);
      expect(asked).toEqual([77, 78]);
      expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
        expect.stringContaining(
          'held_click_proof_read_failed conversion_id=4243 rows=2 ',
        ),
      ]);
    });

    it("a failed read of the relinked card behind an Involve order's shop empties that row's click proof", async () => {
      const ctx = build({
        conversion: order({ offer_id: 777, merchant_id: 8001 }),
        links: [link()],
      });
      const fn = ctx.conversionIngest.issuedMintIds as jest.Mock;
      fn.mockRejectedValueOnce(new Error('offers read timed out'));
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        user_id: USER_A,
        click_proof: null,
      });
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        'offers read timed out',
      );
    });

    /*
     * Founder decision (7 Nov 2026): when the click proof could not be read,
     * Release stays off until a re-read works, and Keep stays available. The
     * preview says so with its own refusal code, and the decide refuses a
     * Release with the same code, so no money moves on proof nobody could see.
     */
    describe('Release waits for a re-read (founder decision, 7 Nov 2026)', () => {
      const decide = (
        ctx: ReturnType<typeof build>,
        token: string,
        decision: 'release' | 'keep' = 'release',
      ) =>
        ctx.service.decideHeldConversion(
          {
            conversion_id: '4242',
            decision,
            reason: REASON,
            confirm: true,
            preview_token: token,
            idempotency_key: key(),
          },
          ADMIN,
          HQ_ACCESS,
        );

      it.each([
        ["the hold's links", 'issuedMintIds'],
        ['the first link', 'earliestIssuedMintAt'],
      ] as const)(
        'a failed read of %s still answers the preview, with Release off as click_proof_unread and Keep on',
        async (_label, method) => {
          const ctx = build({
            conversion: order(),
            users: [{ _id: MEMBER, username: 'nok.p' }],
            links: [link()],
          });
          failAtMerchant(ctx, method, 77);

          const preview = await ctx.service.previewHeldConversion(
            '4242',
            ADMIN,
            HQ_ACCESS,
            REVIEW,
          );
          expect(preview.summary).toMatchObject({
            user_id: USER_A,
            memberName: { displayName: 'nok.p', source: 'username' },
            click_proof: null,
            open_hold: true,
            release: {
              possible: false,
              restores_to: null,
              refusal: 'click_proof_unread',
            },
            keep: { possible: true, refusal: null },
          });
          expect(preview.preview_token).toEqual(expect.any(String));
          // #5696 review L4: the preview logs its failed shop read once too.
          expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
            expect.stringContaining(
              'held_click_proof_read_failed conversion_id=4242 rows=1 ',
            ),
          ]);
        },
      );

      it('the decide refuses a Release on that preview with the same code: nothing is released, the refusal is in Platform activity, and a Keep on the same preview goes through', async () => {
        const ctx = build({ conversion: order(), links: [link()] });
        failAtMerchant(ctx, 'issuedMintIds', 77);
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
          REVIEW,
        );

        await expect(decide(ctx, preview.preview_token)).resolves.toMatchObject(
          {
            released: false,
            reason: 'click_proof_unread',
            operation_status: 'refused',
            replayed: false,
          },
        );
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).not.toHaveBeenCalled();
        expect(ctx.adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'conversion.quarantine_release_refused',
            actor_id: ADMIN.id,
            entity_id: '4242',
            metadata: expect.objectContaining({
              refusal: 'click_proof_unread',
              reason: REASON,
            }),
          }),
        );
        expect(ctx.operations.docs[0]).toMatchObject({
          operation: 'held_conversion.release',
          status: 'refused',
        });

        await expect(
          decide(ctx, preview.preview_token, 'keep'),
        ).resolves.toMatchObject({ kept: true, operation_status: 'completed' });
        expect(ctx.conversionIngest.recordQuarantineKeep).toHaveBeenCalledTimes(
          1,
        );
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).not.toHaveBeenCalled();
      });

      it('a re-read that works offers Release again and the decide releases on it, while the first preview still refuses', async () => {
        const ctx = build({ conversion: order(), links: [link()] });
        (ctx.conversionIngest.issuedMintIds as jest.Mock).mockRejectedValueOnce(
          new Error('connection reset'),
        );
        const unread = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
          REVIEW,
        );
        expect(unread.summary).toMatchObject({
          click_proof: null,
          release: { possible: false, refusal: 'click_proof_unread' },
        });

        const reread = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
          REVIEW,
        );
        expect(reread.summary).toMatchObject({
          click_proof: { this_shop_clicks: 1, first_link_at: at(1) },
          release: { possible: true, restores_to: 'approved', refusal: null },
        });

        await expect(decide(ctx, unread.preview_token)).resolves.toMatchObject({
          released: false,
          reason: 'click_proof_unread',
        });
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).not.toHaveBeenCalled();
        await expect(decide(ctx, reread.preview_token)).resolves.toMatchObject({
          released: true,
          operation_status: 'completed',
        });
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).toHaveBeenCalledTimes(1);
        // #5185 (founder decision, 7 Nov 2026): the reviewed release reads
        // the click proof itself unless its caller's preview read it. The
        // decide's preview did, so the release is not read twice.
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).toHaveBeenCalledWith(
          { conversion_id: '4242', note: REASON },
          ADMIN,
          HQ_ACCESS,
          expect.objectContaining({ source: 'admin_money_operations' }),
          { clickProofReadByPreview: true },
        );
      });

      it("the classic panel's preview (no include_review) reads the shop too: a failed read turns its Release off with the same code, and still sends no member, name or proof", async () => {
        const ctx = build({
          conversion: order(),
          users: [{ _id: MEMBER, username: 'nok.p' }],
          links: [link()],
        });
        failAtMerchant(ctx, 'earliestIssuedMintAt', 77);

        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
        );
        for (const field of ['user_id', 'memberName', 'click_proof']) {
          expect(preview.summary).not.toHaveProperty(field);
        }
        expect(preview.summary).toMatchObject({
          release: {
            possible: false,
            restores_to: null,
            refusal: 'click_proof_unread',
          },
          keep: { possible: true },
        });
        expect(ctx.userModel.find).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        await expect(decide(ctx, preview.preview_token)).resolves.toMatchObject(
          {
            released: false,
            reason: 'click_proof_unread',
            operation_status: 'refused',
          },
        );
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).not.toHaveBeenCalled();
      });

      it('a row the release path refuses anyway keeps its own refusal, and the decide gives that one', async () => {
        const ctx = build({
          conversion: order({ ingest_fx_pending: true }),
          links: [link()],
        });
        failAtMerchant(ctx, 'issuedMintIds', 77);
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
          REVIEW,
        );
        expect(preview.summary).toMatchObject({
          click_proof: null,
          release: { possible: false, refusal: 'fx_pending' },
        });
        await expect(decide(ctx, preview.preview_token)).resolves.toMatchObject(
          { released: false, reason: 'fx_pending' },
        );
      });

      it("the row's refusal now comes before the preview's: a row that fails the integrity check since gives integrity_hold", async () => {
        const ctx = build({ conversion: order(), links: [link()] });
        failAtMerchant(ctx, 'issuedMintIds', 77);
        const preview = await ctx.service.previewHeldConversion(
          '4242',
          ADMIN,
          HQ_ACCESS,
          REVIEW,
        );
        expect(preview.summary).toMatchObject({
          release: { refusal: 'click_proof_unread' },
        });
        // The offer name is not in the preview's state, so the token stays.
        ctx.setConversion(order({ offer_name: 'referral_bonus_conversion' }));
        await expect(decide(ctx, preview.preview_token)).resolves.toMatchObject(
          { released: false, reason: 'integrity_hold' },
        );
        expect(
          ctx.adminService.releaseQuarantinedConversion,
        ).not.toHaveBeenCalled();
      });

      it.each([
        ['names no member', { user_id: null, aff_sub1: null }],
        ['has no readable offer id', { offer_id: null }],
      ])(
        'a row that %s reads no shop, so its click proof is not "could not be read" and Release stays possible',
        async (_label, overrides) => {
          const ctx = build({ conversion: order(overrides), links: [link()] });
          (ctx.conversionIngest.issuedMintIds as jest.Mock).mockRejectedValue(
            new Error('connection reset'),
          );
          const preview = await ctx.service.previewHeldConversion(
            '4242',
            ADMIN,
            HQ_ACCESS,
            REVIEW,
          );
          expect(preview.summary).toMatchObject({
            release: { possible: true, refusal: null },
          });
          expect(ctx.conversionIngest.issuedMintIds).not.toHaveBeenCalled();
          await expect(
            decide(ctx, preview.preview_token),
          ).resolves.toMatchObject({ released: true });
        },
      );

      it('the list is unchanged: a row whose shop could not be read keeps Release possible there, since the decision reads its own preview', async () => {
        const ctx = build({ conversion: order(), links: [link()] });
        failAtMerchant(ctx, 'issuedMintIds', 77);
        const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
        expect(list.rows[0]).toMatchObject({
          click_proof: null,
          release: { possible: true, refusal: null },
        });
      });
    });

    it('without include_review nothing changes: the shop is never read, so nothing can fail or be logged', async () => {
      const ctx = build({ conversion: order(), links: [link()] });
      failAtMerchant(ctx, 'issuedMintIds', 77);
      const list = await ctx.service.listHeldConversions(HQ_ACCESS);
      expect(list.rows[0]).not.toHaveProperty('click_proof');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  /*
   * #5696 review L1: the one username read per call (D3's name) had no
   * catch, so a failed users read still failed page 17's whole list and the
   * preview Release and Keep need. Now each row's name is null (the page
   * shows the user ID alone, D3's fallback), one line is logged without any
   * member, and the rest of each row answers.
   */
  describe('a username read that fails', () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
      warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    const failUsernames = (ctx: ReturnType<typeof build>) => {
      ctx.userModel.find.mockImplementation(() =>
        query(() => {
          throw new Error('users read timed out');
        }),
      );
    };

    it('the list still answers: every row keeps its user ID and click proof, its name is null, and one line is logged', async () => {
      const ctx = build({ links: [link({ click_date: [at(10)] })] });
      ctx.conversionModel.find.mockImplementationOnce(
        () =>
          query([
            order(),
            order({
              conversion_id: '4243',
              user_id: new Types.ObjectId(USER_B),
            }),
            order({ conversion_id: '4244' }),
          ]) as never,
      );
      failUsernames(ctx);

      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);

      expect(list.total).toBe(3);
      expect(list.rows.map((row) => [row.user_id, row.memberName])).toEqual([
        [USER_A, NO_NAME],
        [USER_B, NO_NAME],
        [USER_A, NO_NAME],
      ]);
      expect(list.rows[0]).toMatchObject({
        ordered_at: ORDERED,
        evidence: 'same_offer',
        click_proof: {
          window_days: 30,
          this_shop_clicks: 1,
          other_clicks: 0,
          first_link_at: at(1),
        },
        release: { possible: true },
      });
      expect(ctx.userModel.find).toHaveBeenCalledTimes(1);
      const lines = warn.mock.calls.map(([line]) => String(line));
      expect(lines).toEqual([
        'held_member_name_read_failed members=2 error=users read timed out',
      ]);
      expect(lines.join('\n')).not.toContain(USER_A);
      expect(lines.join('\n')).not.toContain(USER_B);
    });

    it('a users read that throws before it is sent is caught the same way', async () => {
      const ctx = build({ conversion: order(), links: [link()] });
      ctx.userModel.find.mockImplementation(() => {
        throw new Error('users model not ready');
      });
      const list = await ctx.service.listHeldConversions(HQ_ACCESS, REVIEW);
      expect(list.rows[0]).toMatchObject({
        user_id: USER_A,
        memberName: NO_NAME,
      });
      expect(String(warn.mock.calls[0]?.[0])).toBe(
        'held_member_name_read_failed members=1 error=users model not ready',
      );
    });

    it('the preview still answers with a null name, so Release can go ahead on it', async () => {
      const ctx = build({ conversion: order(), links: [link()] });
      failUsernames(ctx);

      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
        REVIEW,
      );
      expect(preview.summary).toMatchObject({
        user_id: USER_A,
        memberName: NO_NAME,
        click_proof: { this_shop_clicks: 1, first_link_at: at(1) },
        release: { possible: true },
      });
      expect(warn).toHaveBeenCalledTimes(1);

      const result = await ctx.service.decideHeldConversion(
        {
          conversion_id: '4242',
          decision: 'release',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      );
      expect(result).toMatchObject({ released: true });
    });

    it('without include_review no username is read, so nothing can fail or be logged', async () => {
      const ctx = build({ conversion: order() });
      failUsernames(ctx);
      const list = await ctx.service.listHeldConversions(HQ_ACCESS);
      expect(list.rows[0]).not.toHaveProperty('memberName');
      expect(ctx.userModel.find).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

describe('AdminMoneyOperationsService — MyCashback ownership', () => {
  const ORIGINAL = process.env.MYCASHBACK_ADJUDICATION_ENABLED;
  beforeEach(() => {
    process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'true';
  });
  afterAll(() => {
    if (ORIGINAL === undefined)
      delete process.env.MYCASHBACK_ADJUDICATION_ENABLED;
    else process.env.MYCASHBACK_ADJUDICATION_ENABLED = ORIGINAL;
  });

  it('shows both claimants side by side with the exact THB balance', async () => {
    const { service } = build();
    const result = await service.previewMyCashbackAdjudication(
      { account_id: ACCOUNT },
      ADMIN,
      HQ_ACCESS,
    );
    expect(result).not.toHaveProperty('preview_token');
    expect(result.summary).toMatchObject({
      account: { balance_thb: '220.87', owner_user_id: null },
    });
    expect(
      (result.summary.claimants as Array<{ user_id: string }>).map(
        (c) => c.user_id,
      ),
    ).toEqual([USER_A, USER_B]);
  });

  it('gives no preview token when the adjudication rules refuse', async () => {
    const { service } = build({ settled: [{ userId: USER_B }] });
    const result = await service.previewMyCashbackAdjudication(
      { account_id: ACCOUNT, user_id: USER_A },
      ADMIN,
      HQ_ACCESS,
    );
    expect(result).not.toHaveProperty('preview_token');
    expect(result.summary.verdict).toMatchObject({
      ok: false,
      refusal: 'settled_history_names_another_user',
    });
  });

  async function adjudicate(ctx: ReturnType<typeof build>, idem = key()) {
    const preview = (await ctx.service.previewMyCashbackAdjudication(
      { account_id: ACCOUNT, user_id: USER_A },
      ADMIN,
      HQ_ACCESS,
    )) as { preview_token: string; summary: Record<string, unknown> };
    return {
      preview,
      run: () =>
        ctx.service.adjudicateMyCashback(
          {
            account_id: ACCOUNT,
            user_id: USER_A,
            reason: REASON,
            confirm: true,
            preview_token: preview.preview_token,
            idempotency_key: idem,
          },
          ADMIN,
          HQ_ACCESS,
        ),
    };
  }

  // #5211 review L4: as for the refresh routes, a decision cut by a deploy
  // ends for its own request id once it is stale, after head office and the
  // switch are checked.
  it('given a decision cut part-way > then its own request id says still running until the run is 30 minutes old, then failed earlier, and nothing is linked again under it (#5211 review L4)', async () => {
    const ctx = build();
    const idem = key();
    const { preview } = await adjudicate(ctx, idem);
    const body = {
      account_id: ACCOUNT,
      user_id: USER_A,
      reason: REASON,
      confirm: true as const,
      preview_token: preview.preview_token,
      idempotency_key: idem,
    };
    const decide = (access = HQ_ACCESS) =>
      ctx.service.adjudicateMyCashback(body, ADMIN, access);
    // The first process dies inside the link write.
    ctx.userModel.updateOne.mockImplementationOnce(
      () => query(() => new Promise<never>(() => {})) as never,
    );
    void decide();
    for (
      let i = 0;
      i < 200 && ctx.userModel.updateOne.mock.calls.length === 0;
      i += 1
    ) {
      await tick();
    }
    expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
    expect(ctx.operations.docs[0]).toMatchObject({
      idempotency_key: idem,
      status: 'running',
    });

    ctx.operations.docs[0].started_at = new Date(Date.now() - 29 * 60 * 1000);
    await expect(decide()).rejects.toMatchObject({
      response: { code: 'OPERATION_IN_PROGRESS' },
    });

    ctx.operations.docs[0].started_at = new Date(Date.now() - 31 * 60 * 1000);
    await expect(decide(COUNTRY_ACCESS)).rejects.toThrow(
      new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
    );
    process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'false';
    await expect(decide()).rejects.toBeInstanceOf(ForbiddenException);
    process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'true';
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });

    // #5211 follow-up L1: the link may have committed before the cut, so the
    // words do not say it failed.
    await expect(decide()).rejects.toMatchObject({
      response: {
        code: 'OPERATION_FAILED_EARLIER',
        message: expect.stringContaining('may already have been applied'),
      },
    });
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
    });
    expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('warns on a contested account and links with the script fence + audit in one transaction', async () => {
    const ctx = build();
    const { preview, run } = await adjudicate(ctx);
    expect(preview.summary.verdict).toMatchObject({ ok: true });
    expect(JSON.stringify(preview.summary.verdict)).toContain('CONTESTED');

    const result = await run();
    expect(result).toMatchObject({
      linked: true,
      operation_status: 'completed',
    });
    const [filter, update, options] = ctx.userModel.updateOne.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, Record<string, unknown>>,
      { session?: unknown },
    ];
    expect(filter.$or).toEqual([
      { mycashback_linked_ids: null },
      { mycashback_linked_ids: { $size: 0 } },
    ]);
    expect(String((update.$set.mycashback_linked_ids as unknown[])[0])).toBe(
      ACCOUNT,
    );
    expect(options.session).toBeDefined();
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'usermycashback.ownership_adjudicated',
        metadata: expect.objectContaining({
          reason: REASON,
          before: expect.any(Object),
          after: expect.any(Object),
        }),
      }),
      options.session,
    );
  });

  it('replays a duplicate submit without writing twice', async () => {
    const ctx = build();
    const { run } = await adjudicate(ctx);
    await run();
    const again = await run();
    expect(again).toMatchObject({ linked: true, replayed: true });
    expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('lets only one link run on the same account at once', async () => {
    const ctx = build();
    // The first link is still writing its audit row when the second arrives.
    ctx.adminActivity.appendRequired.mockImplementation(async () => {
      for (let i = 0; i < 5; i += 1) await tick();
    });
    const a = await adjudicate(ctx);
    const results = await Promise.allSettled([
      a.run(),
      ctx.service.adjudicateMyCashback(
        {
          account_id: ACCOUNT,
          user_id: USER_A,
          reason: REASON,
          confirm: true,
          preview_token: a.preview.preview_token,
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('refuses (not 500s) when another user takes the account concurrently', async () => {
    const ctx = build();
    ctx.userModel.updateOne.mockImplementationOnce(() => {
      throw Object.assign(new Error('E11000'), { code: 11000 });
    });
    const { run } = await adjudicate(ctx);
    await expect(run()).resolves.toMatchObject({
      linked: false,
      refusal: 'account_already_owned',
      operation_status: 'refused',
    });
  });

  it('refuses when the user gained a link after the empty-set check', async () => {
    const ctx = build();
    ctx.userModel.updateOne.mockImplementationOnce(() =>
      query({ matchedCount: 0 }),
    );
    const { run } = await adjudicate(ctx);
    await expect(run()).resolves.toMatchObject({
      linked: false,
      refusal: 'user_gained_link',
    });
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('refuses when the account changed after the preview', async () => {
    const ctx = build();
    const { run } = await adjudicate(ctx);
    ctx.userModel.findOne.mockImplementation(() => query({ _id: USER_B }));
    await expect(run()).rejects.toMatchObject({
      response: { code: 'PREVIEW_STALE' },
    });
    expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
  });

  // #4786: once the nightly purge has erased a member (`anonymized_at`), no
  // MyCashback account is linked to them and nothing is recorded as done
  // (the contact edits' 409). Review round 1 (L1): a member who asked for
  // deletion is refused too, as the admin MyCashback claim refuses them (400
  // "This user cannot be linked."); the erased refusal comes first.
  describe('an erased member, or one who asked for deletion (#4786)', () => {
    // The words the admin contact edits already answer with (#4422).
    const ERASED_MESSAGE =
      "This member's personal data was removed, so their profile and contacts can't be changed.";
    // The words the admin MyCashback claim already answers with.
    const NOT_LINKABLE_MESSAGE = 'This user cannot be linked.';
    const UserDocumentModel = createConnection().model(User.name, UserSchema);
    /** A deletion request still in its 30-day grace window. */
    const DELETION_REQUESTED = {
      deletion_requested_at: new Date('2026-09-01T05:00:00.000Z'),
      deletion_scheduled_for: new Date('2026-10-01T05:00:00.000Z'),
    };
    /** The request, then what the purge writes (purgeDueAccountDeletions). */
    const PURGE = {
      ...DELETION_REQUESTED,
      anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
      disabled: true,
      mycashback_linked_ids: [],
    };
    /** USER_A, a live Thai member with no link and no deletion request. */
    const memberA = (fields: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(USER_A),
      market: 'TH',
      mycashback_linked_ids: [],
      deletion_requested_at: null,
      anonymized_at: null,
      ...fields,
    });
    const leanShape = (row: Record<string, unknown>) => row;
    const hydratedShape = (row: Record<string, unknown>) =>
      UserDocumentModel.hydrate(row);
    const SHAPES = [
      ['a lean', leanShape],
      // A hydrated document copies none of its schema paths when spread, so
      // the check must read anonymized_at from the document itself.
      ['a hydrated Mongoose', hydratedShape],
    ] as const;

    /** Only the fields a projection selects, as Mongo returns them. */
    const project = (
      row: Record<string, unknown>,
      projection: Record<string, unknown>,
    ) =>
      Object.fromEntries(
        Object.entries(row).filter(([field]) => Boolean(projection[field])),
      );
    /** A member filter as Mongo reads it: null also matches a missing field. */
    function memberRowMatches(
      row: Record<string, unknown>,
      filter: Record<string, unknown>,
    ): boolean {
      return Object.entries(filter).every(([field, condition]) => {
        if (field === '$or') {
          return (condition as Record<string, unknown>[]).some((clause) =>
            memberRowMatches(row, clause),
          );
        }
        const value = row[field];
        if (field === '_id') return String(value) === String(condition);
        if (condition === null) return value === undefined || value === null;
        if (
          typeof condition === 'object' &&
          '$size' in (condition as Record<string, unknown>)
        ) {
          return (
            Array.isArray(value) &&
            value.length === (condition as { $size: number }).$size
          );
        }
        return value === condition;
      });
    }

    /**
     * USER_A as one stored row: the member read honours its projection and
     * answers `shape(row)`; a read by `_id` (with a session) honours its own;
     * the fence write matches its filter against the row. `beforeWrite` runs
     * just before the write, as a purge committing in between would.
     */
    function storeMemberA(
      ctx: ReturnType<typeof build>,
      row: Record<string, unknown>,
      shape: (projected: Record<string, unknown>) => unknown = leanShape,
      beforeWrite: (stored: Record<string, unknown>) => void = () => {},
    ) {
      const stored = { ...row };
      const memberB = { _id: new Types.ObjectId(USER_B) };
      const claimantRead = ctx.userModel.find.getMockImplementation()!;
      ctx.userModel.find.mockImplementation(((
        filter: Record<string, unknown>,
      ) => {
        if ('$or' in filter) return claimantRead(filter);
        // The settled owners' erased read: erased rows only.
        const erasedOnly = 'anonymized_at' in filter;
        let projection: Record<string, unknown> = {};
        const q = {
          select: (fields: Record<string, unknown>) => {
            projection = fields;
            return q;
          },
          lean: () => q,
          exec: async () =>
            [stored, memberB]
              .filter(
                (one: Record<string, unknown>) =>
                  !erasedOnly || one.anonymized_at != null,
              )
              .map((one) => shape(project(one, projection))),
          then: (
            onFulfilled: (rows: unknown[]) => unknown,
            onRejected?: (error: unknown) => unknown,
          ) => q.exec().then(onFulfilled, onRejected),
        };
        return q;
      }) as never);
      const ownerRead = ctx.userModel.findOne.getMockImplementation()!;
      ctx.userModel.findOne.mockImplementation(((
        filter: Record<string, unknown>,
      ) => {
        // The account's owner lookup (by link) keeps the build's answer.
        if (!('_id' in filter)) return ownerRead();
        let projection: Record<string, unknown> = {};
        const q = {
          select: (fields: Record<string, unknown>) => {
            projection = fields;
            return q;
          },
          session: () => q,
          lean: () => q,
          exec: async () =>
            memberRowMatches(stored, { _id: filter._id })
              ? project(stored, projection)
              : null,
        };
        return q;
      }) as never);
      ctx.userModel.updateOne.mockImplementation(((
        filter: Record<string, unknown>,
        update: { $set: Record<string, unknown> },
      ) =>
        query(() => {
          beforeWrite(stored);
          const hit = memberRowMatches(stored, filter);
          if (hit) Object.assign(stored, update.$set);
          return { matchedCount: hit ? 1 : 0 };
        })) as never);
      return stored;
    }

    const previewA = (ctx: ReturnType<typeof build>, access = HQ_ACCESS) =>
      ctx.service.previewMyCashbackAdjudication(
        { account_id: ACCOUNT, user_id: USER_A },
        ADMIN,
        access,
      );
    const applyA = (
      ctx: ReturnType<typeof build>,
      previewToken: string,
      access = HQ_ACCESS,
    ) =>
      ctx.service.adjudicateMyCashback(
        {
          account_id: ACCOUNT,
          user_id: USER_A,
          reason: REASON,
          confirm: true,
          preview_token: previewToken,
          idempotency_key: key(),
        },
        ADMIN,
        access,
      );

    function expectNothingLinkedOrDone(
      ctx: ReturnType<typeof build>,
      stored: Record<string, unknown>,
      message = ERASED_MESSAGE,
    ) {
      expect(stored.mycashback_linked_ids).toEqual([]);
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
      expect(ctx.operations.docs).toEqual([
        expect.objectContaining({ status: 'failed', error: message }),
      ]);
    }

    it.each(SHAPES)(
      'given %s erased member document > then the preview answers 409 in the contact edits words and stores no preview',
      async (_label, shape) => {
        const ctx = build();
        storeMemberA(ctx, memberA(PURGE), shape);

        await expect(previewA(ctx)).rejects.toMatchObject({
          status: 409,
          message: ERASED_MESSAGE,
        });
        expect(ctx.previews.docs).toHaveLength(0);
      },
    );

    it.each(SHAPES)(
      'given %s member document erased after the preview > then Link answers 409 before anything is linked, and the run is recorded as failed',
      async (_label, shape) => {
        const ctx = build();
        const stored = storeMemberA(ctx, memberA(), shape);
        const preview = (await previewA(ctx)) as { preview_token: string };
        Object.assign(stored, PURGE);

        await expect(applyA(ctx, preview.preview_token)).rejects.toMatchObject({
          status: 409,
          message: ERASED_MESSAGE,
        });
        expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
        expectNothingLinkedOrDone(ctx, stored);
      },
    );

    it('given the purge also blanked their contacts, so the contest changed since the preview > then Link still answers the erased 409, not a stale preview', async () => {
      const claimants = [USER_A, USER_B];
      const ctx = build({ claimants });
      const stored = storeMemberA(ctx, memberA());
      const preview = (await previewA(ctx)) as { preview_token: string };
      Object.assign(stored, PURGE);
      // The account's phone no longer matches USER_A's blanked contacts.
      claimants.splice(0, 1);

      await expect(applyA(ctx, preview.preview_token)).rejects.toMatchObject({
        status: 409,
        message: ERASED_MESSAGE,
      });
      expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
      expectNothingLinkedOrDone(ctx, stored);
    });

    it('given the purge commits between the member read and the fence write > then the fence misses and Link answers 409, not a gained link', async () => {
      const ctx = build();
      const stored = storeMemberA(ctx, memberA(), leanShape, (row) =>
        Object.assign(row, PURGE),
      );
      const preview = (await previewA(ctx)) as { preview_token: string };

      await expect(applyA(ctx, preview.preview_token)).rejects.toMatchObject({
        status: 409,
        message: ERASED_MESSAGE,
      });
      expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
      expectNothingLinkedOrDone(ctx, stored);
    });

    it('given a live member gains a link before the fence write > then the answer is still a gained link', async () => {
      const ctx = build();
      const otherAccount = new Types.ObjectId();
      const stored = storeMemberA(ctx, memberA(), leanShape, (row) => {
        row.mycashback_linked_ids = [otherAccount];
      });
      const preview = (await previewA(ctx)) as { preview_token: string };

      await expect(applyA(ctx, preview.preview_token)).resolves.toMatchObject({
        linked: false,
        refusal: 'user_gained_link',
        operation_status: 'refused',
      });
      expect(stored.mycashback_linked_ids).toEqual([otherAccount]);
      expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a country-scoped admin > then the head-office refusal comes first, on the preview and on Link', async () => {
      const ctx = build();
      const stored = storeMemberA(ctx, memberA(PURGE));

      await expect(previewA(ctx, COUNTRY_ACCESS)).rejects.toThrow(
        new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
      );
      await expect(
        applyA(ctx, 'preview-token-000000000001', COUNTRY_ACCESS),
      ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
      expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
      expect(ctx.previews.docs).toHaveLength(0);
      expect(ctx.operations.docs).toHaveLength(0);
      expect(stored.mycashback_linked_ids).toEqual([]);
    });

    it.each(SHAPES)(
      'given %s document of a member who asked for deletion > then the preview answers 400 in the MyCashback claim words and stores no preview',
      async (_label, shape) => {
        const ctx = build();
        storeMemberA(ctx, memberA(DELETION_REQUESTED), shape);

        await expect(previewA(ctx)).rejects.toMatchObject({
          status: 400,
          message: NOT_LINKABLE_MESSAGE,
        });
        expect(ctx.previews.docs).toHaveLength(0);
      },
    );

    it('given a member who asks for deletion after the preview > then Link answers 400 before anything is linked, and the run is recorded as failed', async () => {
      const ctx = build();
      const stored = storeMemberA(ctx, memberA());
      const preview = (await previewA(ctx)) as { preview_token: string };
      Object.assign(stored, DELETION_REQUESTED);

      await expect(applyA(ctx, preview.preview_token)).rejects.toMatchObject({
        status: 400,
        message: NOT_LINKABLE_MESSAGE,
      });
      expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
      expectNothingLinkedOrDone(ctx, stored, NOT_LINKABLE_MESSAGE);
    });

    it('given a deletion request lands between the member read and the fence write > then the fence misses and Link answers 400, not a gained link', async () => {
      const ctx = build();
      const stored = storeMemberA(ctx, memberA(), leanShape, (row) =>
        Object.assign(row, DELETION_REQUESTED),
      );
      const preview = (await previewA(ctx)) as { preview_token: string };

      await expect(applyA(ctx, preview.preview_token)).rejects.toMatchObject({
        status: 400,
        message: NOT_LINKABLE_MESSAGE,
      });
      expect(ctx.userModel.updateOne).toHaveBeenCalledTimes(1);
      expectNothingLinkedOrDone(ctx, stored, NOT_LINKABLE_MESSAGE);
    });

    it('given settled withdrawals that name only an erased member > then a live claimant is still refused, and told the erased member cannot be linked either', async () => {
      const ctx = build({
        users: [
          { _id: new Types.ObjectId(USER_A), ...PURGE },
          { _id: new Types.ObjectId(USER_B), mycashback_linked_ids: [] },
        ],
        settled: [{ userId: USER_A }],
      });

      const result = (await ctx.service.previewMyCashbackAdjudication(
        { account_id: ACCOUNT, user_id: USER_B },
        ADMIN,
        HQ_ACCESS,
      )) as { summary: { verdict: { refusal?: string; message?: string } } };

      expect(result).not.toHaveProperty('preview_token');
      expect(result.summary.verdict.refusal).toBe(
        'settled_history_names_another_user',
      );
      expect(result.summary.verdict.message).toContain(
        `${USER_A} had their personal data removed, so this account cannot be linked to them either.`,
      );
    });

    it('given a live member with no deletion request > then the preview and Link work as before', async () => {
      const ctx = build();
      const stored = storeMemberA(ctx, memberA());
      const preview = (await previewA(ctx)) as { preview_token: string };

      await expect(applyA(ctx, preview.preview_token)).resolves.toMatchObject({
        linked: true,
        operation_status: 'completed',
      });
      expect((stored.mycashback_linked_ids as unknown[]).map(String)).toEqual([
        ACCOUNT,
      ]);
      expect(ctx.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    });
  });

  it.each([undefined, '', 'TRUE', '1', 'yes'])(
    'is switched off unless MYCASHBACK_ADJUDICATION_ENABLED is exactly true (%p)',
    async (value) => {
      const ctx = build();
      const { preview, run } = await adjudicate(ctx);
      if (value === undefined)
        delete process.env.MYCASHBACK_ADJUDICATION_ENABLED;
      else process.env.MYCASHBACK_ADJUDICATION_ENABLED = value;
      await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
      expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
      expect(ctx.operations.docs).toHaveLength(0);
      // The preview still works, and says the apply is off.
      expect(preview.summary.apply_enabled).toBe(true);
      const offPreview = await ctx.service.previewMyCashbackAdjudication(
        { account_id: ACCOUNT },
        ADMIN,
        HQ_ACCESS,
      );
      expect(offPreview.summary.apply_enabled).toBe(false);
    },
  );
});

describe('AdminMoneyOperationsService — Involve refresh from partner', () => {
  // 20 Oct 2026: the 4-month window is Jul-Oct, so 2026-08 is inside it and
  // 2026-03 is an older month.
  const NOW = new Date('2026-10-20T05:00:00.000Z');
  const ORIGINAL = process.env.INVOLVE_RECONCILIATION_ENABLED;
  beforeEach(() => {
    delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    jest.useFakeTimers({
      now: NOW,
      doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
    });
  });
  afterEach(() => {
    jest.useRealTimers();
    if (ORIGINAL === undefined)
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = ORIGINAL;
  });

  const partnerPages: PartnerPage[] = [
    {
      rows: [
        {
          conversion_id: 1,
          conversion_status: 'paid',
          payout: 0.1,
          currency: 'THB',
        },
        {
          conversion_id: 2,
          conversion_status: 'approved',
          payout: 0.2,
          currency: 'THB',
        },
        {
          conversion_id: 3,
          conversion_status: 'rejected',
          payout: 5,
          currency: 'THB',
        },
      ],
      nextPage: true,
    },
    {
      rows: [
        {
          conversion_id: 4,
          conversion_status: 'approved',
          payout: 9,
          currency: 'THB',
        },
        {
          conversion_id: 5,
          conversion_status: 'pending',
          payout: 1,
          currency: 'THB',
        },
        {
          conversion_id: 6,
          conversion_status: 'approved',
          payout: 7,
          currency: 'USD',
        },
        // Stored approved; the partner says pending. A backwards move.
        {
          conversion_id: 7,
          conversion_status: 'pending',
          payout: 3,
          currency: 'THB',
        },
      ],
    },
  ];
  const storedStatuses = {
    1: 'pending',
    2: 'pending',
    3: 'pending',
    4: 'quarantined',
    5: 'pending',
    7: 'approved',
  };

  it('previews what the re-read would change, read-only, with exact money per currency', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(ctx.involveService.getConversionRange).toHaveBeenCalledWith(
      { page: 1, limit: 100 },
      { start_date: '2026-08-01', end_date: '2026-08-31' },
      undefined,
    );
    expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
    expect(ctx.reconcile).not.toHaveBeenCalled();
    expect(preview.summary).toMatchObject({
      partner_rows: 7,
      unchanged: 1,
      new_rows: 1,
      held_rows: 1,
      skipped_backwards: 1,
      skipped_final: 0,
      in_lookback: true,
      pages_read: 2,
      truncated: false,
      transitions: {
        'pending→approved': { count: 2, payout_by_currency: { THB: '0.3' } },
        'pending→rejected': { count: 1, payout_by_currency: { THB: '5' } },
      },
      newly_approved: {
        count: 3,
        payout_by_currency: { THB: '0.3', USD: '7' },
      },
    });
    // The backwards row is not shown as a change.
    expect(JSON.stringify(preview.summary.transitions)).not.toContain(
      'approved→pending',
    );
  });

  it('before the floor month, counts never-stored rows as skipped, not new (#4157)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 21,
              conversion_status: 'approved',
              payout: 4,
              currency: 'THB',
            },
            {
              conversion_id: 22,
              conversion_status: 'approved',
              payout: 2,
              currency: 'THB',
            },
          ],
        },
      ],
      storedStatuses: { 22: 'pending' },
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2025-10' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary.note).toContain('only from 2026-01 on');
    expect(preview.summary).toMatchObject({
      partner_rows: 2,
      new_rows: 0,
      skipped_never_stored_before_floor: 1,
      never_stored_floor_cohort: '2026-01',
      transitions: {
        'pending→approved': { count: 1, payout_by_currency: { THB: '2' } },
      },
      newly_approved: { count: 1 },
    });
  });

  // #5211: the rows GoGoCash never stored, by the status Involve gives them,
  // so page 22 can draw "New > Pending" with its commission.
  it('previews the rows GoGoCash never stored by partner status, each with its count and exact commission per currency, in the shape of transitions (#5211)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            // Never stored. Grouped by the status the ingest would store:
            // trimmed, lower case, paid folded into approved, and a missing
            // status read as pending.
            {
              conversion_id: 41,
              conversion_status: 'pending',
              payout: 0.1,
              currency: 'THB',
            },
            {
              conversion_id: 42,
              conversion_status: 'paid',
              payout: 4,
              currency: 'THB',
            },
            {
              conversion_id: 43,
              conversion_status: 'Rejected',
              payout: 9,
              currency: 'THB',
            },
            {
              conversion_id: 44,
              conversion_status: ' PENDING ',
              payout: 0.2,
              currency: 'THB',
            },
            { conversion_id: 45, payout: '2.5', currency: 'USD' },
            {
              conversion_id: 46,
              conversion_status: 'pending',
              payout: 7,
              currency: 'usd',
            },
            // Counted, with no amount to add.
            {
              conversion_id: 47,
              conversion_status: 'rejected',
              currency: 'THB',
            },
          ],
          nextPage: true,
        },
        {
          rows: [
            // Stored rows are never new: a move, a held row, a row with no
            // change and a move back the re-read skips.
            {
              conversion_id: 48,
              conversion_status: 'approved',
              payout: 100,
              currency: 'THB',
            },
            {
              conversion_id: 49,
              conversion_status: 'approved',
              payout: 50,
              currency: 'THB',
            },
            {
              conversion_id: 50,
              conversion_status: 'approved',
              payout: 30,
              currency: 'THB',
            },
            {
              conversion_id: 51,
              conversion_status: 'pending',
              payout: 20,
              currency: 'THB',
            },
          ],
        },
      ],
      storedStatuses: {
        48: 'pending',
        49: 'quarantined',
        50: 'approved',
        51: 'approved',
      },
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    const summary = preview.summary as typeof preview.summary & {
      new_rows_by_status: Record<string, Record<string, unknown>>;
    };

    // Exact decimals per currency: 0.1 + 0.2 is 0.3, never
    // 0.30000000000000004, and THB and USD are never added together.
    expect(summary.new_rows_by_status).toEqual({
      approved: { count: 1, payout_by_currency: { THB: '4' } },
      pending: { count: 4, payout_by_currency: { THB: '0.3', USD: '9.5' } },
      rejected: { count: 2, payout_by_currency: { THB: '9' } },
    });
    // In key order, as transitions are, not in the order the rows came.
    expect(Object.keys(summary.new_rows_by_status)).toEqual([
      'approved',
      'pending',
      'rejected',
    ]);
    // Each status carries what each transition carries, and nothing more.
    for (const entry of [
      ...Object.values(summary.transitions),
      ...Object.values(summary.new_rows_by_status),
    ]) {
      expect(Object.keys(entry).sort()).toEqual([
        'count',
        'payout_by_currency',
      ]);
    }
    expect(summary).toMatchObject({
      partner_rows: 11,
      unchanged: 1,
      new_rows: 7,
      held_rows: 1,
      skipped_backwards: 1,
      newly_approved: { count: 2, payout_by_currency: { THB: '104' } },
    });
    expect(Object.values(summary.transitions)).toEqual([
      { count: 1, payout_by_currency: { THB: '100' } },
    ]);
  });

  it('before the floor month, sends new_rows_by_status empty, never absent: a row never stored there is skipped, not new (#5211)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 21,
              conversion_status: 'approved',
              payout: 4,
              currency: 'THB',
            },
            {
              conversion_id: 22,
              conversion_status: 'approved',
              payout: 2,
              currency: 'THB',
            },
          ],
        },
      ],
      storedStatuses: { 22: 'pending' },
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2025-10' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      new_rows: 0,
      skipped_never_stored_before_floor: 1,
    });
    expect(preview.summary.new_rows_by_status).toEqual({});
  });

  it('a partner status that names an object property (constructor, __proto__) is a status of its own, and no other object changes (#5211)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 61,
              conversion_status: 'constructor',
              payout: 1,
              currency: 'THB',
            },
            {
              conversion_id: 62,
              conversion_status: '__proto__',
              payout: 2,
              currency: 'THB',
            },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    const byStatus = preview.summary.new_rows_by_status as
      Record<string, unknown> | undefined;
    expect(Object.entries(byStatus ?? {})).toEqual([
      ['__proto__', { count: 1, payout_by_currency: { THB: '2' } }],
      ['constructor', { count: 1, payout_by_currency: { THB: '1' } }],
    ]);
    expect(Object.getPrototypeOf(byStatus)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).count).toBeUndefined();
    expect(preview.summary.new_rows).toBe(2);
  });

  // #5211 round 2 review M1: every payout shape the review found to fail the
  // whole month preview, on a pending and on a rejected row. Each is read as
  // the ingest's own amount guard reads it: no amount, an exact amount, or held
  // as out of range, so not known. R1 and R1b are the review's own probes.
  const PAYOUT_SHAPES: ReadonlyArray<{
    shape: string;
    payout: unknown;
    money: Record<string, unknown>;
  }> = [
    { shape: "''", payout: '', money: { payout_by_currency: {} } },
    { shape: "'   '", payout: '   ', money: { payout_by_currency: {} } },
    {
      shape: "'1,234.50'",
      payout: '1,234.50',
      money: { payout_by_currency: {}, payout_unknown: 1 },
    },
    {
      shape: "'abc'",
      payout: 'abc',
      money: { payout_by_currency: {}, payout_unknown: 1 },
    },
    {
      shape: "'.5'",
      payout: '.5',
      money: { payout_by_currency: { THB: '0.5' } },
    },
    {
      shape: "'5.'",
      payout: '5.',
      money: { payout_by_currency: { THB: '5' } },
    },
    {
      shape: "'+5'",
      payout: '+5',
      money: { payout_by_currency: { THB: '5' } },
    },
    {
      shape: '1e-7',
      payout: 1e-7,
      money: { payout_by_currency: { THB: '0.0000001' } },
    },
    {
      shape: '1e21',
      payout: 1e21,
      money: { payout_by_currency: {}, payout_unknown: 1 },
    },
  ];
  const REVIEW_PROBES: Record<string, string> = {
    "pending ''": ' (review R1)',
    "rejected '1,234.50'": ' (review R1b)',
  };
  it.each(
    ['pending', 'rejected'].flatMap((status) =>
      PAYOUT_SHAPES.map(
        (entry) =>
          [
            `${status}, payout ${entry.shape}${REVIEW_PROBES[`${status} ${entry.shape}`] ?? ''}`,
            { ...entry, status },
          ] as const,
      ),
    ),
  )(
    'a never-stored row, %s: the month preview answers, and the payout is read as the ingest reads it (#5211 round 2 review M1)',
    async (_name, { status, payout, money }) => {
      const ctx = build({
        partnerPages: [
          {
            rows: [
              {
                conversion_id: 310,
                conversion_status: status,
                payout,
                currency: 'THB',
              },
            ],
          },
        ],
      });
      const preview = await ctx.service.previewInvolveRefresh(
        { cohort: '2026-08' },
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary).toMatchObject({ new_rows: 1 });
      expect(preview.summary.new_rows_by_status).toEqual({
        [status]: { count: 1, ...money },
      });
      // The commission is not known exactly when the ingest's own guard holds
      // the row as out of range.
      expect(
        applyPostbackIntegrityQuarantine({ conversion_status: status, payout })
          .flag_reason === OUT_OF_RANGE_AMOUNT_QUARANTINE_REASON,
      ).toBe('payout_unknown' in money);
    },
  );

  it('a never-stored approved row whose payout is not known: newly_approved counts it, adds none of its money and says how many are not known (#5211 round 2 review M1)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 321,
              conversion_status: 'approved',
              payout: '',
              currency: 'THB',
            },
            {
              conversion_id: 322,
              conversion_status: 'approved',
              payout: 'abc',
              currency: 'THB',
            },
            // Neither a number nor text: not known either.
            {
              conversion_id: 323,
              conversion_status: 'approved',
              payout: true,
              currency: 'THB',
            },
            {
              conversion_id: 324,
              conversion_status: 'approved',
              payout: 2.5,
              currency: 'THB',
            },
            // A stored row that moves keeps its payout as sent, as before.
            {
              conversion_id: 325,
              conversion_status: 'approved',
              payout: 100,
              currency: 'THB',
            },
          ],
        },
      ],
      storedStatuses: { 325: 'pending' },
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary.new_rows_by_status).toEqual({
      approved: {
        count: 4,
        payout_by_currency: { THB: '2.5' },
        payout_unknown: 2,
      },
    });
    expect(preview.summary.newly_approved).toEqual({
      count: 5,
      payout_by_currency: { THB: '102.5' },
      payout_unknown: 2,
    });
    expect(Object.values(preview.summary.transitions)).toEqual([
      { count: 1, payout_by_currency: { THB: '100' } },
    ]);
  });

  it('counts a never-stored conversion ID read more than once as one row: the later read, unless it would move a final status back to an open one (#5211 round 2 review L1)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 77,
              conversion_status: 'pending',
              payout: 10,
              currency: 'THB',
            },
            {
              conversion_id: 78,
              conversion_status: 'approved',
              payout: 20,
              currency: 'THB',
            },
            {
              conversion_id: 79,
              conversion_status: 'rejected',
              payout: 30,
              currency: 'THB',
            },
            {
              conversion_id: ' 080',
              conversion_status: 'pending',
              payout: 1,
              currency: 'THB',
            },
            { conversion_status: 'pending', payout: 2, currency: 'THB' },
          ],
          nextPage: true,
        },
        {
          rows: [
            {
              conversion_id: 77,
              conversion_status: 'approved',
              payout: 11,
              currency: 'THB',
            },
            {
              conversion_id: 78,
              conversion_status: 'pending',
              payout: 21,
              currency: 'THB',
            },
            {
              conversion_id: 79,
              conversion_status: 'approved',
              payout: 31,
              currency: 'THB',
            },
            {
              conversion_id: 80,
              conversion_status: 'approved',
              payout: 3,
              currency: 'THB',
            },
            { conversion_status: 'pending', payout: 4, currency: 'THB' },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    // 77: pending, then approved, a forward move: the later read. 78:
    // approved, then pending, a move back the ingest refuses: the earlier
    // read. 79: rejected, then approved, final to final: the later read.
    // ' 080' and 80 are one ID, as the stored-row read matches them. The two
    // rows with no ID are two rows.
    expect(preview.summary).toMatchObject({ partner_rows: 10, new_rows: 6 });
    expect(preview.summary.new_rows_by_status).toEqual({
      approved: { count: 4, payout_by_currency: { THB: '65' } },
      pending: { count: 2, payout_by_currency: { THB: '6' } },
    });
    expect(preview.summary.newly_approved).toEqual({
      count: 4,
      payout_by_currency: { THB: '65' },
    });
  });

  it('groups a never-stored row whose status is not text as pending, and an empty or blank status as an empty one, as the ingest stores them (#5211 round 2 review L2)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 91,
              conversion_status: 7,
              payout: 1,
              currency: 'THB',
            },
            {
              conversion_id: 92,
              conversion_status: null,
              payout: 2,
              currency: 'THB',
            },
            {
              conversion_id: 93,
              conversion_status: '',
              payout: 4,
              currency: 'THB',
            },
            {
              conversion_id: 94,
              conversion_status: '   ',
              payout: 8,
              currency: 'THB',
            },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary.new_rows_by_status).toEqual({
      '': { count: 2, payout_by_currency: { THB: '12' } },
      pending: { count: 2, payout_by_currency: { THB: '3' } },
    });
  });

  it("sums a never-stored row's fractional satang and a negative payout exactly, never rounded or left out (#5211 round 2 review L2)", async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 95,
              conversion_status: 'pending',
              payout: 0.105,
              currency: 'THB',
            },
            {
              conversion_id: 96,
              conversion_status: 'pending',
              payout: -3.25,
              currency: 'THB',
            },
            {
              conversion_id: 97,
              conversion_status: 'rejected',
              payout: '100.005',
              currency: 'THB',
            },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary.new_rows_by_status).toEqual({
      pending: { count: 2, payout_by_currency: { THB: '-3.145' } },
      rejected: { count: 1, payout_by_currency: { THB: '100.005' } },
    });
  });

  it('in an older month, previews only rows still open, like the re-read', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            { conversion_id: 11, conversion_status: 'approved', payout: 2 },
            { conversion_id: 12, conversion_status: 'approved', payout: 4 },
          ],
        },
      ],
      storedStatuses: { 11: 'pending', 12: 'approved' },
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-03' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      in_lookback: false,
      skipped_final: 1,
      transitions: { 'pending→approved': { count: 1 } },
    });
  });

  it('stops the preview at its page cap and says so', async () => {
    const ctx = build({
      partnerPages: (page) => ({
        rows: [{ conversion_id: 1000 + page, conversion_status: 'pending' }],
        nextPage: true,
      }),
    });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(ctx.involveService.getConversionRange).toHaveBeenCalledTimes(50);
    expect(preview.summary).toMatchObject({
      truncated: true,
      pages_read: 50,
      partner_rows: 50,
      bounds: { preview_max_pages: 50, apply_max_pages: 500 },
    });
  });

  it('rejects a future month and a malformed one', async () => {
    const { service } = build();
    await expect(
      service.previewInvolveRefresh({ cohort: '2999-01' }, ADMIN, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.previewInvolveRefresh({ cohort: '2026-13' }, ADMIN, HQ_ACCESS),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  async function refresh(
    ctx: ReturnType<typeof build>,
    actor = ADMIN,
    cohort = '2026-08',
  ) {
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort },
      actor,
      HQ_ACCESS,
    );
    return (idem = key()) =>
      ctx.service.applyInvolveRefresh(
        {
          cohort,
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: idem,
        },
        actor,
        HQ_ACCESS,
      );
  }

  it('applies through the bounded forward-only re-read, never the full-month sync', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    const result = await run();

    expect(ctx.reconcile).toHaveBeenCalledTimes(1);
    expect(ctx.reconcile).toHaveBeenCalledWith({
      cohorts: ['2026-08'],
      reReadOpenTakeBack: true,
    });
    expect(ctx.syncConversion).not.toHaveBeenCalled();
    // Row 7 (stored approved, partner pending) is never passed on.
    const ingestedIds = (
      ctx.upsertFromAuthoritativePull.mock.calls as unknown as Array<
        [Record<string, unknown>, string]
      >
    ).map(([row]) => row.conversion_id);
    expect(ingestedIds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result).toMatchObject({
      cohort: '2026-08',
      ingested: 6,
      skipped_backwards: 1,
      skipped_final: 0,
      failed_rows: 0,
      truncated: null,
      partner_read_failed: false,
      deferred: false,
      operation_status: 'completed',
    });
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.partner_refresh',
        actor_id: ADMIN.id,
        entity_id: '2026-08',
        metadata: expect.objectContaining({
          reason: REASON,
          before: expect.any(Object),
          after: expect.any(Object),
          result: expect.objectContaining({ skipped_backwards: 1 }),
        }),
      }),
    );
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'completed',
      operation: 'involve.refresh',
      actor_id: ADMIN.id,
      reason: REASON,
    });
  });

  it('in an older month, applies the older-month rule: final rows are left alone', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            { conversion_id: 11, conversion_status: 'approved' },
            { conversion_id: 12, conversion_status: 'rejected' },
          ],
        },
      ],
      storedStatuses: { 11: 'pending', 12: 'approved' },
    });
    const run = await refresh(ctx, ADMIN, '2026-03');
    await expect(run()).resolves.toMatchObject({
      ingested: 1,
      skipped_final: 1,
    });
    expect(ctx.upsertFromAuthoritativePull).toHaveBeenCalledTimes(1);
  });

  it('before the floor month, the apply reports the never-stored rows it did not import (#4157)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            { conversion_id: 31, conversion_status: 'approved' },
            { conversion_id: 32, conversion_status: 'approved' },
          ],
        },
      ],
      storedStatuses: { 32: 'pending' },
    });
    const run = await refresh(ctx, ADMIN, '2025-10');
    await expect(run()).resolves.toMatchObject({
      ingested: 1,
      skipped_final: 0,
      skipped_never_stored_before_floor: 1,
      never_stored_floor_cohort: '2026-01',
    });
    expect(ctx.upsertFromAuthoritativePull).toHaveBeenCalledTimes(1);
  });

  it('reports a failed partner read instead of claiming the month was refreshed', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    ctx.involveService.getConversionRange.mockRejectedValueOnce(
      new Error('Involve 503'),
    );
    await expect(run()).resolves.toMatchObject({
      ingested: 0,
      partner_read_failed: true,
      operation_status: 'completed',
    });
  });

  it('replays a duplicate and refuses a concurrent second run for the same month', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    const idem = key();
    await run(idem);
    await expect(run(idem)).resolves.toMatchObject({ replayed: true });
    expect(ctx.reconcile).toHaveBeenCalledTimes(1);

    const runB = await refresh(ctx, OTHER_ADMIN);
    const results = await Promise.allSettled([run(key()), runB(key())]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(ctx.reconcile).toHaveBeenCalledTimes(2);
  });

  it('keeps the lock of a month still re-reading for 90 minutes, then takes it over', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    ctx.operations.docs.push({
      idempotency_key: 'running-run-key-0001',
      operation: 'involve.refresh',
      lock_key: 'reread:involve:month:2026-08',
      status: 'running',
      actor_id: ADMIN.id,
      started_at: new Date(Date.now() - 31 * 60 * 1000),
    });
    const run = await refresh(ctx);
    await expect(run()).rejects.toMatchObject({
      response: { code: 'OPERATION_IN_PROGRESS' },
    });
    expect(ctx.reconcile).not.toHaveBeenCalled();

    ctx.operations.docs[0].started_at = new Date(Date.now() - 91 * 60 * 1000);
    await expect(run()).resolves.toMatchObject({
      operation_status: 'completed',
    });
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'abandoned' });
  });

  // #5211 M1 follow-up: the month Apply gets the IDs box's treatment. Its
  // Platform activity entry used to be written after the re-read only, so a
  // run cut part-way (a deploy past the drain) left no entry at all.
  it('writes a start entry naming the actor, the reason and the month before the first Involve call, and its finish entry after the last (#5211 M1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    // Only the apply's Involve reads count from here, not the preview's.
    ctx.involveService.getConversionRange.mockClear();
    const idem = key();

    await run(idem);

    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(ctx.adminActivity.append).toHaveBeenNthCalledWith(1, {
      actor_type: 'admin',
      actor_id: ADMIN.id,
      actor_label: ADMIN.label,
      action: 'conversion.partner_refresh',
      entity_type: 'conversion_cohort',
      entity_id: '2026-08',
      summary: 'Refreshing Involve conversions for 2026-08',
      metadata: { idempotency_key: idem, reason: REASON, cohort: '2026-08' },
    });
    expect(ctx.adminActivity.append).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_cohort',
        entity_id: '2026-08',
        summary: 'Refreshed Involve conversions for 2026-08 (6 rows pulled)',
        metadata: expect.objectContaining({
          idempotency_key: idem,
          reason: REASON,
          cohort: '2026-08',
          result: expect.objectContaining({ ingested: 6 }),
        }),
      }),
    );
    const entries = ctx.adminActivity.append.mock.invocationCallOrder;
    const reads =
      ctx.involveService.getConversionRange.mock.invocationCallOrder;
    expect(reads.length).toBeGreaterThan(0);
    expect(entries[0]).toBeLessThan(Math.min(...reads));
    expect(entries[1]).toBeGreaterThan(Math.max(...reads));
  });

  it('keeps the reason as the run stores it, trimmed, in both entries (#5211 M1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );

    await ctx.service.applyInvolveRefresh(
      {
        cohort: '2026-08',
        reason: `  ${REASON}  `,
        confirm: true,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      },
      ADMIN,
      HQ_ACCESS,
    );

    const reasons = (
      ctx.adminActivity.append.mock.calls as unknown as Array<
        [{ metadata: { reason: unknown } }]
      >
    ).map(([entry]) => entry.metadata.reason);
    expect(reasons).toEqual([REASON, REASON]);
    expect(ctx.operations.docs[0]).toMatchObject({ reason: REASON });
  });

  it('given the start entry cannot be written > then Involve is not read, the run is failed, and the request id answers failed earlier (#5211 M1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    ctx.involveService.getConversionRange.mockClear();
    const idem = key();
    ctx.adminActivity.append.mockRejectedValueOnce(
      new Error('activity write failed'),
    );

    await expect(run(idem)).rejects.toThrow('activity write failed');

    expect(ctx.involveService.getConversionRange).not.toHaveBeenCalled();
    expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'failed' });
    await expect(run(idem)).rejects.toMatchObject({
      response: { code: 'OPERATION_FAILED_EARLIER' },
    });
    expect(ctx.involveService.getConversionRange).not.toHaveBeenCalled();
  });

  // #5211 review L1 (mutant R20): the re-read checks the switch again. When
  // it refuses, nothing was read, so the run keeps its start entry only and
  // no entry claims a refresh.
  it('given the re-read refuses after the start entry (the switch went off) > then the run is refused with its start entry only (#5211 review L1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    ctx.reconcile.mockResolvedValueOnce({ skipped: true } as never);

    await expect(run()).resolves.toMatchObject({
      operation_status: 'refused',
      ingested: 0,
      reason: 'reconciliation_disabled',
    });

    expect(ctx.operations.docs[0]).toMatchObject({ status: 'refused' });
    expect(entrySummaries(ctx)).toEqual([
      'Refreshing Involve conversions for 2026-08',
    ]);
  });

  /**
   * #5211 review L2: a month run still going at 91 minutes (Involve is slow)
   * is ended by its own request id, which answers "failed earlier" (it may
   * also have been applied: follow-up L1). The run then finishes: its record
   * must stay `abandoned`, and what it did is kept beside it, which the id
   * answers from then on (follow-up L1).
   */
  async function slowRunEndedByItsOwnId(ctx: ReturnType<typeof build>) {
    const run = await refresh(ctx);
    ctx.involveService.getConversionRange.mockClear();
    const idem = key();
    let answer: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const page = ctx.involveService.getConversionRange.getMockImplementation();
    ctx.involveService.getConversionRange.mockImplementationOnce(
      async (payload: { page: number }) => {
        await slow;
        return page!(payload);
      },
    );
    const first = run(idem);
    for (
      let i = 0;
      i < 200 && ctx.involveService.getConversionRange.mock.calls.length === 0;
      i += 1
    ) {
      await tick();
    }
    ctx.operations.docs[0].started_at = new Date(Date.now() - 91 * 60 * 1000);
    await expect(run(idem)).rejects.toMatchObject({
      response: { code: 'OPERATION_FAILED_EARLIER' },
    });
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
    });
    return { run, idem, first, answer };
  }

  it('given a live but slow run its own request id ended at 91 minutes > then its late finish keeps it abandoned, keeps the late outcome beside it, and the id then answers that outcome (#5211 review L2, follow-up L1)', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const ctx = build({ partnerPages, storedStatuses });
      const { run, idem, first, answer } = await slowRunEndedByItsOwnId(ctx);

      answer();
      // The request that ran it hears what it did.
      await expect(first).resolves.toMatchObject({
        operation_status: 'completed',
        ingested: 6,
        replayed: false,
      });

      const record = ctx.operations.docs[0];
      expect(record).toMatchObject({
        status: 'abandoned',
        error: 'lock expired',
        late_outcome: {
          status: 'completed',
          result: expect.objectContaining({ cohort: '2026-08', ingested: 6 }),
          finished_at: expect.any(Date),
        },
      });
      expect(record).not.toHaveProperty('result');
      // The refresh did finish, so its finish entry is written.
      expect(entrySummaries(ctx)).toEqual([
        'Refreshing Involve conversions for 2026-08',
        'Refreshed Involve conversions for 2026-08 (6 rows pulled)',
      ]);
      expect(warn).toHaveBeenCalledWith(
        `admin_money_operation_late_finish operation=involve.refresh idempotency_key=${idem} late_status=completed`,
      );

      // #5211 follow-up L1: "failed earlier" would now be false. The id
      // answers the stored outcome as a replay; nothing is read again.
      const reads = ctx.involveService.getConversionRange.mock.calls.length;
      await expect(run(idem)).resolves.toMatchObject({
        operation_status: 'completed',
        cohort: '2026-08',
        ingested: 6,
        idempotency_key: idem,
        replayed: true,
      });
      expect(ctx.operations.docs[0]).toMatchObject({ status: 'abandoned' });
      expect(ctx.involveService.getConversionRange).toHaveBeenCalledTimes(
        reads,
      );
      expect(entrySummaries(ctx)).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('given a live but slow run its own request id ended > then a late failure keeps it abandoned too, with the late error beside it (#5211 review L2)', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const ctx = build({ partnerPages, storedStatuses });
      const { run, idem, first, answer } = await slowRunEndedByItsOwnId(ctx);
      // The finish entry cannot be written, so the late run fails.
      ctx.adminActivity.append.mockRejectedValueOnce(
        new Error('activity write failed'),
      );

      answer();
      await expect(first).rejects.toThrow('activity write failed');

      expect(ctx.operations.docs[0]).toMatchObject({
        status: 'abandoned',
        error: 'lock expired',
        late_outcome: {
          status: 'failed',
          error: 'activity write failed',
          finished_at: expect.any(Date),
        },
      });
      expect(warn).toHaveBeenCalledWith(
        `admin_money_operation_late_finish operation=involve.refresh idempotency_key=${idem} late_status=failed`,
      );
      await expect(run(idem)).rejects.toMatchObject({
        response: { code: 'OPERATION_FAILED_EARLIER' },
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('given the server stops part-way > then the same request id says still running until the run is 90 minutes old, then failed earlier, and the month is not read again under it (#5211 M1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    ctx.involveService.getConversionRange.mockClear();
    const idem = key();
    // The first process dies waiting for Involve's first page.
    ctx.involveService.getConversionRange.mockImplementationOnce(
      () => new Promise(() => {}),
    );
    void run(idem);
    for (
      let i = 0;
      i < 200 && ctx.involveService.getConversionRange.mock.calls.length === 0;
      i += 1
    ) {
      await tick();
    }
    expect(ctx.involveService.getConversionRange).toHaveBeenCalledTimes(1);
    expect(ctx.operations.docs[0]).toMatchObject({
      idempotency_key: idem,
      status: 'running',
    });
    // The cut run already has its start entry, and only that one.
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: 'Refreshing Involve conversions for 2026-08',
      }),
    );

    // A month re-read may still be running at 31 and at 89 minutes.
    for (const minutes of [31, 89]) {
      ctx.operations.docs[0].started_at = new Date(
        Date.now() - minutes * 60 * 1000,
      );
      await expect(run(idem)).rejects.toMatchObject({
        response: { code: 'OPERATION_IN_PROGRESS' },
      });
      expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });
    }

    ctx.operations.docs[0].started_at = new Date(Date.now() - 91 * 60 * 1000);
    await expect(run(idem)).rejects.toMatchObject({
      response: { code: 'OPERATION_FAILED_EARLIER' },
    });
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
    });
    expect(ctx.involveService.getConversionRange).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('given a stale cut run > then a country-scoped admin, or a request while the switch is off, is refused before it can end that run (#5211 M1)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    ctx.operations.docs.push({
      idempotency_key: 'cut-month-run-key-0001',
      operation: 'involve.refresh',
      lock_key: 'reread:involve:month:2026-08',
      status: 'running',
      actor_id: ADMIN.id,
      started_at: new Date(Date.now() - 91 * 60 * 1000),
    });
    const body = {
      cohort: '2026-08',
      reason: REASON,
      confirm: true as const,
      preview_token: 'preview-token-000000000001',
      idempotency_key: 'cut-month-run-key-0001',
    };

    await expect(
      ctx.service.applyInvolveRefresh(body, ADMIN, COUNTRY_ACCESS),
    ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });

    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    await expect(
      ctx.service.applyInvolveRefresh(body, ADMIN, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });
    expect(ctx.involveService.getConversionRange).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
  });

  it('takes over a held-row lock left by a crashed run after 30 minutes', async () => {
    const ctx = build();
    ctx.operations.docs.push({
      idempotency_key: 'crashed-run-key-0001',
      operation: 'held_conversion.release',
      lock_key: 'held:4242',
      status: 'running',
      actor_id: ADMIN.id,
      started_at: new Date(Date.now() - 31 * 60 * 1000),
    });
    await expect(releaseHeld(ctx)).resolves.toMatchObject({
      operation_status: 'completed',
    });
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'abandoned' });
  });

  // #5211 review L4: runApply ends a stale cut run for its own request id
  // too, so a held Release or Keep cut by a deploy does not say "still
  // running" for ever. Head office, confirm and the reason come first.
  it.each(['release', 'keep'] as const)(
    'given a held %s cut part-way > then its own request id says still running until the run is 30 minutes old, then failed earlier, and nothing is decided again under it (#5211 review L4)',
    async (decision) => {
      const ctx = build();
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      const write =
        decision === 'release'
          ? ctx.adminService.releaseQuarantinedConversion
          : ctx.conversionIngest.recordQuarantineKeep;
      // The first process dies inside the decision's write.
      if (decision === 'release') {
        ctx.adminService.releaseQuarantinedConversion.mockImplementationOnce(
          () => new Promise<never>(() => {}),
        );
      } else {
        ctx.conversionIngest.recordQuarantineKeep.mockImplementationOnce(
          () => new Promise<never>(() => {}),
        );
      }
      const body = {
        conversion_id: '4242',
        decision,
        reason: REASON,
        confirm: true as const,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      };
      const decide = (access = HQ_ACCESS, overrides = {}) =>
        ctx.service.decideHeldConversion(
          { ...body, ...overrides },
          ADMIN,
          access,
        );
      void decide();
      for (let i = 0; i < 200 && write.mock.calls.length === 0; i += 1) {
        await tick();
      }
      expect(write).toHaveBeenCalledTimes(1);
      expect(ctx.operations.docs[0]).toMatchObject({
        idempotency_key: body.idempotency_key,
        status: 'running',
      });

      ctx.operations.docs[0].started_at = new Date(Date.now() - 29 * 60 * 1000);
      await expect(decide()).rejects.toMatchObject({
        response: { code: 'OPERATION_IN_PROGRESS' },
      });

      ctx.operations.docs[0].started_at = new Date(Date.now() - 31 * 60 * 1000);
      await expect(decide(COUNTRY_ACCESS)).rejects.toThrow(
        new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
      );
      await expect(decide(HQ_ACCESS, { confirm: false })).rejects.toThrow(
        BadRequestException,
      );
      await expect(decide(HQ_ACCESS, { reason: 'too short' })).rejects.toThrow(
        BadRequestException,
      );
      expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });

      await expect(decide()).rejects.toMatchObject({
        response: { code: 'OPERATION_FAILED_EARLIER' },
      });
      expect(ctx.operations.docs[0]).toMatchObject({
        status: 'abandoned',
        error: 'lock expired',
      });
      expect(write).toHaveBeenCalledTimes(1);
    },
  );

  it('honours the INVOLVE_RECONCILIATION_ENABLED=false kill switch', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.reconcile).not.toHaveBeenCalled();
    expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
  });

  // #5211: the single-ID re-read (PATCH /admin/update-conversion/:id) refuses
  // through the same gate, so both read the same while the switch is off.
  it('with the switch off, refuses with 403 in the words the single-ID re-read shares, before anything is written (#5211)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    const run = await refresh(ctx);
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const refusal: unknown = await run().then(
      () => 'not refused',
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getStatus()).toBe(403);
    expect((refusal as ForbiddenException).message).toBe(
      'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
    );
    expect(ctx.reconcile).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  // #5211 review L1: the switch is checked where the month Apply always had
  // it, after the head-office check and before the month check.
  it('with the switch off, a country-scoped admin still gets the head-office words first (#5211)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    await expect(
      ctx.service.applyInvolveRefresh(
        {
          cohort: '2026-08',
          reason: REASON,
          confirm: true,
          preview_token: 'preview-token-000000000001',
          idempotency_key: key(),
        },
        ADMIN,
        COUNTRY_ACCESS,
      ),
    ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
    expect(ctx.reconcile).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  it('with the switch off, a month that is not a month gets the switch 403, not the month 400 (#5211)', async () => {
    const ctx = build({ partnerPages, storedStatuses });
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const refusal: unknown = await ctx.service
      .applyInvolveRefresh(
        {
          cohort: '2026-13',
          reason: REASON,
          confirm: true,
          preview_token: 'preview-token-000000000001',
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      )
      .then(
        () => 'not refused',
        (error: unknown) => error,
      );

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getStatus()).toBe(403);
    expect((refusal as ForbiddenException).message).toBe(
      'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).',
    );
    expect(ctx.reconcile).not.toHaveBeenCalled();
  });

  // The Partner refresh panel offers Apply only when the preview says the
  // re-read can run, so `enabled` must follow the kill switch exactly: off
  // only for the exact value `false`.
  it.each([
    [undefined, true],
    ['', true],
    ['0', true],
    ['False', true],
    ['false', false],
  ])(
    'with INVOLVE_RECONCILIATION_ENABLED=%p the preview reports enabled=%p',
    async (value, enabled) => {
      if (value === undefined)
        delete process.env.INVOLVE_RECONCILIATION_ENABLED;
      else process.env.INVOLVE_RECONCILIATION_ENABLED = value;
      const ctx = build({ partnerPages, storedStatuses });
      const preview = await ctx.service.previewInvolveRefresh(
        { cohort: '2026-08' },
        ADMIN,
        HQ_ACCESS,
      );
      expect(preview.summary.enabled).toBe(enabled);
    },
  );
});

describe('AdminMoneyOperationsService — partner refresh (#4955)', () => {
  const body = {
    reason: 'Checked the partner feed for this month.',
    confirm: true as const,
    preview_token: 'preview_token_abcdefgh',
    idempotency_key: 'idem_key_abcdefghijkl',
  };

  it('refuses apply when ADMIN_PARTNER_REFRESH_APPLY_ENABLED is not 1', async () => {
    delete process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED;
    const ctx = build();
    await expect(
      ctx.service.applyPartnerRefresh(
        { ...body, partner: 'involve', cohort: '2026-08' },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('previews Involve with an offer_id filter without writing', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 1,
              offer_id: 10,
              status: 'pending',
              payout: '1',
            },
            {
              conversion_id: 2,
              offer_id: 99,
              status: 'pending',
              payout: '1',
            },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewPartnerRefresh(
      { partner: 'involve', cohort: '2026-08', offer_id: 10 },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      partner: 'involve',
      offer_id: 10,
      apply_enabled: false,
    });
    expect(ctx.reconcile).not.toHaveBeenCalled();
  });

  it('its Involve month preview sends new_rows_by_status too, for the offer it is filtered to (#5211 round 2 review L2)', async () => {
    const ctx = build({
      partnerPages: [
        {
          rows: [
            {
              conversion_id: 1,
              offer_id: 10,
              conversion_status: 'pending',
              payout: '1.5',
              currency: 'THB',
            },
            {
              conversion_id: 2,
              offer_id: 99,
              conversion_status: 'approved',
              payout: '7',
              currency: 'THB',
            },
            {
              conversion_id: 3,
              offer_id: 10,
              conversion_status: 'paid',
              payout: 2,
              currency: 'THB',
            },
          ],
        },
      ],
    });
    const preview = await ctx.service.previewPartnerRefresh(
      { partner: 'involve', cohort: '2026-08', offer_id: 10 },
      ADMIN,
      HQ_ACCESS,
    );
    expect(preview.summary).toMatchObject({
      partner: 'involve',
      mode: 'cohort',
      offer_id: 10,
      new_rows: 2,
    });
    expect(preview.summary.new_rows_by_status).toEqual({
      approved: { count: 1, payout_by_currency: { THB: '2' } },
      pending: { count: 1, payout_by_currency: { THB: '1.5' } },
    });
  });

  // #5211 M1 follow-up: like the month Apply, partner refresh's Involve month
  // logs before it reads Involve, and its own request id ends a cut run.
  describe('its Involve month (#5211 M1)', () => {
    const ORIGINAL_OPT_IN = process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED;
    beforeEach(() => {
      process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    });
    afterEach(() => {
      if (ORIGINAL_OPT_IN === undefined)
        delete process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED;
      else process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = ORIGINAL_OPT_IN;
    });

    const month = {
      partner: 'involve' as const,
      cohort: '2026-08',
      offer_id: 10,
    };
    const pages: PartnerPage[] = [
      {
        rows: [
          { conversion_id: 1, offer_id: 10, conversion_status: 'approved' },
          { conversion_id: 2, offer_id: 10, conversion_status: 'pending' },
        ],
      },
    ];

    /** Previews the month, then returns its apply under one request id. */
    async function monthRun(ctx: ReturnType<typeof build>) {
      const { preview_token } = await ctx.service.previewPartnerRefresh(
        month,
        ADMIN,
        HQ_ACCESS,
      );
      // Only the apply's Involve reads count from here.
      ctx.involveService.getConversionRange.mockClear();
      return (idem: string) =>
        ctx.service.applyPartnerRefresh(
          { ...body, ...month, preview_token, idempotency_key: idem },
          ADMIN,
          HQ_ACCESS,
        );
    }

    it('writes a start entry naming the actor, the reason and the month before the first Involve call, and its finish entry after the last', async () => {
      const ctx = build({
        partnerPages: pages,
        storedStatuses: { 1: 'pending' },
      });
      const run = await monthRun(ctx);
      const idem = key();

      await run(idem);

      expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
      expect(ctx.adminActivity.append).toHaveBeenNthCalledWith(1, {
        actor_type: 'admin',
        actor_id: ADMIN.id,
        actor_label: ADMIN.label,
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_cohort',
        entity_id: 'involve:2026-08',
        summary: 'Partner refresh (Involve 2026-08): started',
        metadata: {
          idempotency_key: idem,
          reason: body.reason,
          cohort: '2026-08',
          offer_id: 10,
        },
      });
      expect(ctx.adminActivity.append).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          entity_type: 'conversion_cohort',
          entity_id: 'involve:2026-08',
          summary: 'Partner refresh (Involve 2026-08): 2 rows pulled',
          metadata: expect.objectContaining({
            idempotency_key: idem,
            reason: body.reason,
            cohort: '2026-08',
            offer_id: 10,
            result: expect.objectContaining({ ingested: 2 }),
          }),
        }),
      );
      const entries = ctx.adminActivity.append.mock.invocationCallOrder;
      const reads =
        ctx.involveService.getConversionRange.mock.invocationCallOrder;
      expect(reads.length).toBeGreaterThan(0);
      expect(entries[0]).toBeLessThan(Math.min(...reads));
      expect(entries[1]).toBeGreaterThan(Math.max(...reads));
    });

    // #5211 review L1 (mutant R12): the start entry is awaited, so a month
    // is never read without one.
    it('given the start entry cannot be written > then Involve is not read, the run is failed, and the request id answers failed earlier (#5211 review L1)', async () => {
      const ctx = build({ partnerPages: pages });
      const run = await monthRun(ctx);
      ctx.reconcile.mockClear();
      const idem = key();
      ctx.adminActivity.append.mockRejectedValueOnce(
        new Error('activity write failed'),
      );

      await expect(run(idem)).rejects.toThrow('activity write failed');

      expect(ctx.reconcile).not.toHaveBeenCalled();
      expect(ctx.involveService.getConversionRange).not.toHaveBeenCalled();
      expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
      expect(ctx.operations.docs[0]).toMatchObject({
        operation: 'partner.refresh',
        status: 'failed',
        error: 'activity write failed',
      });
      await expect(run(idem)).rejects.toMatchObject({
        response: { code: 'OPERATION_FAILED_EARLIER' },
      });
      expect(ctx.involveService.getConversionRange).not.toHaveBeenCalled();
      expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    });

    it('given the server stops part-way > then its own request id says still running until the run is 90 minutes old, then failed earlier, and the month is not read again under it', async () => {
      const ctx = build({ partnerPages: pages });
      const run = await monthRun(ctx);
      const idem = key();
      ctx.involveService.getConversionRange.mockImplementationOnce(
        () => new Promise(() => {}),
      );
      void run(idem);
      for (
        let i = 0;
        i < 200 &&
        ctx.involveService.getConversionRange.mock.calls.length === 0;
        i += 1
      ) {
        await tick();
      }
      expect(ctx.operations.docs[0]).toMatchObject({
        idempotency_key: idem,
        operation: 'partner.refresh',
        status: 'running',
      });
      expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);

      for (const minutes of [31, 89]) {
        ctx.operations.docs[0].started_at = new Date(
          Date.now() - minutes * 60 * 1000,
        );
        await expect(run(idem)).rejects.toMatchObject({
          response: { code: 'OPERATION_IN_PROGRESS' },
        });
      }
      ctx.operations.docs[0].started_at = new Date(Date.now() - 91 * 60 * 1000);
      await expect(run(idem)).rejects.toMatchObject({
        response: { code: 'OPERATION_FAILED_EARLIER' },
      });
      expect(ctx.operations.docs[0]).toMatchObject({
        status: 'abandoned',
        error: 'lock expired',
      });
      expect(ctx.involveService.getConversionRange).toHaveBeenCalledTimes(1);
      expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * #5211 follow-ups to #5663's round 2 review (L1, L2). A run ended as stale
 * (`abandoned`) has no outcome of its own: its server may have stopped before
 * or after the write committed. Its request id answers the outcome a late
 * finish stored (`late_outcome`), or, with none, words that keep "failed
 * earlier" (the admin matches that phrase) and say it may already have been
 * applied. And every refusal comes before a stale run is ended: a refused
 * request, or a replay, ends nothing, its own run or another admin's.
 */
describe('AdminMoneyOperationsService — a run ended as stale (#5211 follow-ups L1, L2)', () => {
  const STOPPED =
    'This attempt stopped before it finished, so it may have failed earlier or may already have been applied. Check the record, then preview it again.';
  const FAILED =
    'This attempt failed earlier. Check the record, then preview it again.';
  const RELEASED = {
    released: true,
    conversion_id: '4242',
    restored_status: 'approved',
  };

  /**
   * A held decision whose write waits for `finish` (never called for a
   * server cut part-way). Returns the first request and a way to send the
   * same body again, with overrides.
   */
  async function heldDecisionInFlight(
    ctx: ReturnType<typeof build>,
    decision: 'release' | 'keep',
  ) {
    const preview = await ctx.service.previewHeldConversion(
      '4242',
      ADMIN,
      HQ_ACCESS,
    );
    let finish: (outcome: () => unknown) => void = () => undefined;
    const late = new Promise<() => unknown>((resolve) => {
      finish = resolve;
    });
    const write =
      decision === 'release'
        ? ctx.adminService.releaseQuarantinedConversion
        : ctx.conversionIngest.recordQuarantineKeep;
    (write as jest.Mock).mockImplementationOnce(async () => (await late)());
    const body = {
      conversion_id: '4242',
      decision,
      reason: REASON,
      confirm: true as const,
      preview_token: preview.preview_token,
      idempotency_key: key(),
    };
    const decide = (overrides: Partial<typeof body> = {}, actor = ADMIN) =>
      ctx.service.decideHeldConversion(
        { ...body, ...overrides },
        actor,
        HQ_ACCESS,
      );
    const first = decide();
    // Read only by the tests that let it finish.
    first.catch(() => undefined);
    for (let i = 0; i < 200 && write.mock.calls.length === 0; i += 1) {
      await tick();
    }
    expect(write).toHaveBeenCalledTimes(1);
    expect(ctx.operations.docs[0]).toMatchObject({
      idempotency_key: body.idempotency_key,
      status: 'running',
    });
    const stale = (minutes = 31) => {
      ctx.operations.docs[0].started_at = new Date(
        Date.now() - minutes * 60 * 1000,
      );
    };
    return { body, decide, first, finish, write, stale, preview };
  }

  describe('L1: what a request id ended as stale answers', () => {
    it.each(['release', 'keep'] as const)(
      'given a held %s cut part-way (no outcome stored) > then at 31 minutes its own request id says it may already have been applied, keeps the "failed earlier" code and phrase, and decides nothing again',
      async (decision) => {
        const ctx = build();
        const { decide, write, stale } = await heldDecisionInFlight(
          ctx,
          decision,
        );
        stale();

        const answer = await decide().catch((error: unknown) => error);

        expect(answer).toBeInstanceOf(ConflictException);
        expect((answer as ConflictException).getResponse()).toEqual({
          code: 'OPERATION_FAILED_EARLIER',
          message: STOPPED,
        });
        // The admin's refresh page matches this phrase (refreshModel.ts).
        expect(STOPPED).toMatch(/failed earlier/i);
        expect(STOPPED).not.toMatch(/still running/i);
        expect(ctx.operations.docs[0]).toMatchObject({
          status: 'abandoned',
          error: 'lock expired',
        });
        expect(ctx.operations.docs[0]).not.toHaveProperty('late_outcome');
        expect(write).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      {
        late: 'completed',
        outcome: () => RELEASED,
        answer: { operation_status: 'completed', ...RELEASED },
      },
      {
        late: 'refused',
        outcome: () => ({ released: false, reason: 'already_released' }),
        answer: {
          operation_status: 'refused',
          released: false,
          reason: 'already_released',
        },
      },
    ])(
      'given a held release ended as stale whose late finish was $late > then its own request id answers that stored outcome as a replay, the run stays abandoned, and nothing is released again',
      async ({ late, outcome, answer }) => {
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const ctx = build();
          const { body, decide, first, finish, write, stale } =
            await heldDecisionInFlight(ctx, 'release');
          stale();
          await expect(decide()).rejects.toMatchObject({
            response: { code: 'OPERATION_FAILED_EARLIER', message: STOPPED },
          });

          finish(outcome);
          await expect(first).resolves.toMatchObject({
            ...answer,
            replayed: false,
          });
          expect(ctx.operations.docs[0]).toMatchObject({
            status: 'abandoned',
            late_outcome: { status: late },
          });

          await expect(decide()).resolves.toEqual({
            ...answer,
            idempotency_key: body.idempotency_key,
            replayed: true,
          });
          expect(ctx.operations.docs[0]).toMatchObject({
            status: 'abandoned',
            error: 'lock expired',
          });
          expect(write).toHaveBeenCalledTimes(1);
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('given a held keep ended as stale whose late finish completed > then its own request id answers kept, as a replay', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const ctx = build();
        const { body, decide, first, finish, write, stale } =
          await heldDecisionInFlight(ctx, 'keep');
        stale();
        await expect(decide()).rejects.toMatchObject({
          response: { code: 'OPERATION_FAILED_EARLIER', message: STOPPED },
        });

        finish(() => true);
        await expect(first).resolves.toMatchObject({
          operation_status: 'completed',
          kept: true,
        });

        await expect(decide()).resolves.toEqual({
          operation_status: 'completed',
          kept: true,
          conversion_id: '4242',
          idempotency_key: body.idempotency_key,
          replayed: true,
        });
        expect(write).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('given a held release ended as stale whose late finish failed > then its own request id says it failed earlier, without "may already have been applied"', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const ctx = build();
        const { decide, first, finish, stale } = await heldDecisionInFlight(
          ctx,
          'release',
        );
        stale();
        await expect(decide()).rejects.toMatchObject({
          response: { message: STOPPED },
        });

        finish(() => {
          throw new Error('release path threw');
        });
        await expect(first).rejects.toThrow('release path threw');
        expect(ctx.operations.docs[0]).toMatchObject({
          status: 'abandoned',
          late_outcome: { status: 'failed', error: 'release path threw' },
        });

        await expect(decide()).rejects.toMatchObject({
          response: { code: 'OPERATION_FAILED_EARLIER', message: FAILED },
        });
      } finally {
        warn.mockRestore();
      }
    });

    it('given a run that failed (not ended as stale) > then its request id keeps the plain failed earlier words', async () => {
      const ctx = build();
      ctx.adminService.releaseQuarantinedConversion.mockRejectedValueOnce(
        new Error('release path threw'),
      );
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      const body = {
        conversion_id: '4242',
        decision: 'release' as const,
        reason: REASON,
        confirm: true as const,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      };
      await expect(
        ctx.service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
      ).rejects.toThrow('release path threw');

      await expect(
        ctx.service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
      ).rejects.toMatchObject({
        response: { code: 'OPERATION_FAILED_EARLIER', message: FAILED },
      });
    });
  });

  describe('L2: refuse first, then end', () => {
    it("given an admin's held run stale at 31 minutes > then a request that reuses its request id for another admin or another decision is refused and ends nothing", async () => {
      const ctx = build();
      const { body, decide, write, stale } = await heldDecisionInFlight(
        ctx,
        'release',
      );
      stale();
      // Another admin's own preview, so only the request id is wrong.
      const theirs = await ctx.service.previewHeldConversion(
        '4242',
        OTHER_ADMIN,
        HQ_ACCESS,
      );

      await expect(
        decide({ preview_token: theirs.preview_token }, OTHER_ADMIN),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
      await expect(decide({ decision: 'keep' })).rejects.toMatchObject({
        response: { code: 'IDEMPOTENCY_KEY_REUSED' },
      });

      expect(ctx.operations.docs).toHaveLength(1);
      expect(ctx.operations.docs[0]).toMatchObject({
        idempotency_key: body.idempotency_key,
        status: 'running',
      });
      expect(ctx.operations.docs[0]).not.toHaveProperty('error');
      expect(write).toHaveBeenCalledTimes(1);
    });

    it("given an admin's held run stale at 31 minutes > then a new request id refused for its preview ends nothing, and one with its own preview then takes the lock over", async () => {
      const ctx = build();
      const { body, decide, write, stale, preview } =
        await heldDecisionInFlight(ctx, 'release');
      stale();
      const fresh = { idempotency_key: key() };

      // Another admin carrying the first admin's preview, then a token
      // nobody made: both are refused before anything is ended.
      await expect(decide(fresh, OTHER_ADMIN)).rejects.toMatchObject({
        response: { code: 'PREVIEW_REQUIRED' },
      });
      await expect(
        decide({ ...fresh, preview_token: 'no-such-preview-token-0001' }),
      ).rejects.toMatchObject({ response: { code: 'PREVIEW_REQUIRED' } });
      expect(ctx.operations.docs).toHaveLength(1);
      expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });
      expect(write).toHaveBeenCalledTimes(1);

      // The same admin's own preview passes, so the stale run is ended and
      // the new request id runs.
      await expect(
        decide({ ...fresh, preview_token: preview.preview_token }),
      ).resolves.toMatchObject({
        operation_status: 'completed',
        replayed: false,
      });
      expect(ctx.operations.docs[0]).toMatchObject({
        idempotency_key: body.idempotency_key,
        status: 'abandoned',
        error: 'lock expired',
      });
      expect(ctx.operations.docs[1]).toMatchObject({
        idempotency_key: fresh.idempotency_key,
        status: 'completed',
      });
      expect(write).toHaveBeenCalledTimes(2);
    });

    it("given a finished request id and another admin's stale run on the same target > then its replay answers and ends nothing", async () => {
      const ctx = build();
      const preview = await ctx.service.previewHeldConversion(
        '4242',
        ADMIN,
        HQ_ACCESS,
      );
      const body = {
        conversion_id: '4242',
        decision: 'release' as const,
        reason: REASON,
        confirm: true as const,
        preview_token: preview.preview_token,
        idempotency_key: key(),
      };
      await expect(
        ctx.service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
      ).resolves.toMatchObject({ operation_status: 'completed' });
      ctx.operations.docs.push({
        idempotency_key: 'other-admin-held-run-0001',
        operation: 'held_conversion.keep',
        lock_key: 'held:4242',
        status: 'running',
        actor_id: OTHER_ADMIN.id,
        started_at: new Date(Date.now() - 31 * 60 * 1000),
      });

      await expect(
        ctx.service.decideHeldConversion(body, ADMIN, HQ_ACCESS),
      ).resolves.toMatchObject({
        operation_status: 'completed',
        replayed: true,
      });
      expect(ctx.operations.docs[1]).toMatchObject({
        idempotency_key: 'other-admin-held-run-0001',
        status: 'running',
      });
      expect(
        ctx.adminService.releaseQuarantinedConversion,
      ).toHaveBeenCalledTimes(1);
    });

    it('given its own stale run finished between the read and the end > then the request id answers that finish, not "failed earlier"', async () => {
      const ctx = build();
      const { body, decide, stale } = await heldDecisionInFlight(
        ctx,
        'release',
      );
      stale();
      // The run's server stores its finish just before this request ends its
      // own run. A new object, as Mongo's lean read is a copy: the request
      // must read the run again to see it.
      const updateMany = ctx.operations.updateMany;
      ctx.operations.updateMany = (filter, update) => {
        if ('idempotency_key' in filter && 'started_at' in filter) {
          ctx.operations.docs[0] = {
            ...ctx.operations.docs[0],
            status: 'completed',
            result: RELEASED,
          };
        }
        return updateMany(filter, update);
      };

      await expect(decide()).resolves.toEqual({
        operation_status: 'completed',
        ...RELEASED,
        idempotency_key: body.idempotency_key,
        replayed: true,
      });
      expect(ctx.operations.docs[0]).toMatchObject({ status: 'completed' });
      expect(ctx.operations.docs[0]).not.toHaveProperty('error');
    });
  });
});
