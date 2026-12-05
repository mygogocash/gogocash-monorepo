import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import mongoose from 'mongoose';

import { InvolveConversionSyncError } from 'src/involve/involve.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { ConversionSchema } from 'src/withdraw/schemas/conversion.schema';

import { MongoAdminActivityAdapter } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  AdminMoneyOperationsService,
  MONEY_OPERATIONS_HQ_ONLY,
  partnerRereadLockKey,
} from './admin-money-operations.service';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';

/**
 * #5211: page 22's "Refresh these conversion IDs" as a money operation, and
 * partner refresh's ID batch, which shares its loop. The per-ID re-read is
 * main's real JobService.syncConversionByConversionId over a fake Involve, so
 * an unknown ID fails the way it really fails (Involve sends no row, a
 * cardinality mismatch), and a failed Involve call throws the real client's
 * InvolveConversionSyncError. The two unique indexes the real collection
 * declares are enforced by fakes, as in admin-money-operations.service.spec.ts.
 *
 * A "world" is what outlives one API process: the money-operation and preview
 * collections, and our stored status per Involve conversion_id. Two services
 * built on one world are two processes, before and after a deploy.
 */

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const COUNTRY_ACCESS = {
  ...HQ_ACCESS,
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;
const REASON = 'Involve fixed these approvals (ticket IA-88213)';
const SWITCH_WORDS =
  'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).';
const OPT_IN_WORDS =
  'Partner refresh apply is switched off (ADMIN_PARTNER_REFRESH_APPLY_ENABLED is not 1).';
/** The stored status read: Involve rows only, the status only. */
const STATUS_FILTER_SOURCE = { $in: ['involve', null] };
const STATUS_PROJECTION = { conversion_status: 1, _id: 0 };
/**
 * A real model on the real conversion schema, only to cast a filter the way
 * Mongoose does before it queries. `cast` does no I/O; nothing connects.
 */
const CastingConversion = (mongoose.models.InvolveRereadIdsSpecConversion ??
  mongoose.model(
    'InvolveRereadIdsSpecConversion',
    ConversionSchema,
  )) as unknown as mongoose.Model<Record<string, unknown>>;

const tick = () => new Promise((resolve) => setImmediate(resolve));

function query<T>(value: T | (() => T)) {
  const resolve = () =>
    typeof value === 'function' ? (value as () => T)() : value;
  const q = {
    select: () => q,
    sort: () => q,
    skip: () => q,
    limit: () => q,
    session: () => q,
    lean: () => q,
    exec: async () => resolve(),
    then: (
      onFulfilled: (v: T) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve().then(resolve).then(onFulfilled, onRejected),
  };
  return q;
}

function matches(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>,
) {
  return Object.entries(filter).every(([field, condition]) => {
    const value = doc[field];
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
  /** The progress pushes allowed before the next one fails. */
  pushesBeforeFailure = Infinity;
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
    update: {
      $set?: Record<string, unknown>;
      $push?: Record<string, unknown>;
    },
  ) =>
    query(() => {
      if (update.$push) {
        if (this.pushesBeforeFailure <= 0) {
          throw new Error('progress write failed');
        }
        this.pushesBeforeFailure -= 1;
      }
      const doc = this.docs.find((d) => matches(d, filter));
      if (doc) {
        if (update.$set) Object.assign(doc, update.$set);
        for (const [field, value] of Object.entries(update.$push ?? {})) {
          doc[field] = [
            ...((doc[field] as unknown[] | undefined) ?? []),
            value,
          ];
        }
      }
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

type World = {
  operations: FakeStore;
  previews: FakeStore;
  /** Our stored status per Involve conversion_id. */
  stored: Map<string, string>;
};

function world(stored: Record<string, string> = {}): World {
  return {
    operations: new FakeStore(
      (existing, incoming) =>
        existing.idempotency_key === incoming.idempotency_key ||
        (existing.status === 'running' &&
          incoming.status === 'running' &&
          existing.lock_key === incoming.lock_key),
    ),
    previews: new FakeStore(
      (existing, incoming) => existing.token === incoming.token,
    ),
    stored: new Map(Object.entries(stored)),
  };
}

function build(
  options: {
    world?: World;
    /** Involve's status for each ID it holds; any other ID gets no row. */
    involve?: Record<string, string>;
    /** IDs whose Involve read fails as the real client fails it. */
    failing?: Record<string, InvolveConversionSyncError>;
    /** IDs Involve answers with another conversion's row. */
    mismatched?: string[];
    /** IDs Involve never answers: the process dies waiting. */
    hanging?: string[];
    /** IDs our checks decline to store (the ingest stores nothing). */
    declined?: string[];
    /**
     * IDs whose ingest stores the status, then fails: the partner word and
     * the approval time are written last (#5211 round 2 review Low 4).
     */
    storesThenFails?: string[];
    /** The Platform activity write fails. */
    activityFails?: boolean;
    /** The Platform activity write with this number fails (the first is 1). */
    activityFailsOn?: number;
    /** The status read casts its filter as Mongoose does before it queries. */
    castLikeMongoose?: boolean;
    /** Our database fails the status read with this number (the first is 1). */
    statusReadFailsOn?: number;
  } = {},
) {
  const w = options.world ?? world();
  const involve = new Map(Object.entries(options.involve ?? {}));
  const declined = new Set(options.declined ?? []);
  // Involve's conversions read, filtered by one conversion_id.
  const getConversionAll = jest.fn(
    async (
      _page: { page: number; limit: number },
      filter: { conversion_id: string },
    ) => {
      await tick();
      const id = filter.conversion_id;
      if (options.hanging?.includes(id)) return new Promise(() => {});
      const failure = options.failing?.[id];
      if (failure) throw failure;
      if (options.mismatched?.includes(id)) {
        return {
          data: {
            data: [{ conversion_id: 999999999, conversion_status: 'approved' }],
            nextPage: false,
          },
        };
      }
      const status = involve.get(id);
      return {
        data: {
          data:
            status === undefined
              ? []
              : [
                  {
                    conversion_id: Number(id),
                    conversion_status: status,
                    offer_id: 10,
                    payout: 12.5,
                    currency: 'THB',
                  },
                ],
          nextPage: false,
        },
      };
    },
  );
  // The ingest stores what Involve reports, unless our checks decline it.
  const upsertFromAuthoritativePull = jest.fn(
    async (conversion: Record<string, unknown>) => {
      await tick();
      const id = String(conversion.conversion_id);
      if (declined.has(id)) return null;
      w.stored.set(id, String(conversion.conversion_status));
      if (options.storesThenFails?.includes(id)) {
        throw new Error('partner word write failed');
      }
      return conversion;
    },
  );
  const jobService = new JobService(
    { getConversionAll } as never,
    { upsertFromAuthoritativePull } as never,
    {} as never,
  );
  const syncById = jest.spyOn(jobService, 'syncConversionByConversionId');
  const syncOptimise = jest.spyOn(jobService, 'syncOptimiseConversions');
  const syncAccesstrade = jest.spyOn(jobService, 'syncAccesstradeConversions');
  const reconcile = jest.spyOn(jobService, 'reconcileInvolveHistoricalCohorts');
  const previewMonth = jest.spyOn(jobService, 'previewInvolveCohortReRead');
  let activityWrites = 0;
  const adminActivity = {
    append: jest.fn(async (_entry: Record<string, unknown>) => {
      activityWrites += 1;
      if (options.activityFails || activityWrites === options.activityFailsOn) {
        throw new Error('activity write failed');
      }
    }),
    appendRequired: jest.fn(async () => undefined),
  };
  let statusReads = 0;
  const conversionModel = {
    aggregate: jest.fn(() => query([])),
    countDocuments: jest.fn(() => ({ exec: async () => 0 })),
    findOne: jest.fn(
      (
        filter: { conversion_id: number; source: unknown },
        projection: Record<string, number>,
      ) => {
        statusReads += 1;
        const read = statusReads;
        return query(() => {
          if (read === options.statusReadFailsOn) {
            throw new Error('status read failed');
          }
          if (options.castLikeMongoose) {
            // A filter Mongoose refuses throws its CastError here.
            CastingConversion.findOne(filter as never, projection).cast(
              CastingConversion,
            );
          }
          const status = w.stored.get(String(filter.conversion_id));
          return status === undefined ? null : { conversion_status: status };
        });
      },
    ),
  };
  const unused = {} as never;
  const service = new AdminMoneyOperationsService(
    new MongoAdminMoneyOperationsAdapter(
      w.operations as never,
      w.previews as never,
      conversionModel as never,
      unused,
    ),
    conversionModel as never,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    jobService,
    adminActivity as never,
  );
  return {
    service,
    world: w,
    operations: w.operations,
    previews: w.previews,
    getConversionAll,
    upsertFromAuthoritativePull,
    syncById,
    syncOptimise,
    syncAccesstrade,
    reconcile,
    previewMonth,
    adminActivity,
    conversionModel,
  };
}

type Ctx = ReturnType<typeof build>;

let keySeq = 0;
const key = () => `idem-ids-${String(++keySeq).padStart(8, '0')}`;

/** The IDs each Involve read asked for, in order. */
function idsRead(ctx: Ctx): string[] {
  return ctx.getConversionAll.mock.calls.map(([, filter]) =>
    String(filter.conversion_id),
  );
}

function preview(ctx: Ctx, ids: string[], access: AdminGeoAccess = HQ_ACCESS) {
  return ctx.service.previewInvolveRereadIds(
    { conversion_ids: ids },
    ADMIN,
    access,
  );
}

async function apply(
  ctx: Ctx,
  ids: string[],
  options: {
    token?: string;
    idempotencyKey?: string;
    reason?: string;
    access?: AdminGeoAccess;
  } = {},
) {
  const token = options.token ?? (await preview(ctx, ids)).preview_token;
  return ctx.service.applyInvolveRereadIds(
    {
      conversion_ids: ids,
      reason: options.reason ?? REASON,
      confirm: true,
      preview_token: token,
      idempotency_key: options.idempotencyKey ?? key(),
    },
    ADMIN,
    options.access ?? HQ_ACCESS,
  );
}

/** The refusal a call rejects with, or the words 'not refused'. */
function refusalOf(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => 'not refused',
    (error: unknown) => error,
  );
}

/** One row of a batch's answer, as the server sends it. */
function row(
  conversionId: string,
  outcome: string,
  before: string | null,
  after: string | null,
) {
  return {
    conversion_id: conversionId,
    ok:
      outcome === 'changed' ||
      outcome === 'unchanged' ||
      outcome === 'not_stored',
    outcome,
    before,
    after,
  };
}

/**
 * A batch whose server stops part-way (a deploy past the 20 s drain): process
 * 1 stores every ID but the last, then waits for Involve on the last for ever.
 * Resolves with its run once the first ID's row has landed on it.
 */
async function stoppedBatch(
  shared: World,
  ids: string[],
  idempotencyKey: string,
): Promise<Record<string, unknown>> {
  const first = build({
    world: shared,
    involve: Object.fromEntries(ids.map((id) => [id, 'approved'])),
    hanging: ids.slice(-1),
  });
  void apply(first, ids, { idempotencyKey });
  const run = () =>
    shared.operations.docs.find(
      (doc) => doc.idempotency_key === idempotencyKey,
    );
  for (
    let i = 0;
    i < 200 && ((run()?.progress as unknown[] | undefined) ?? []).length === 0;
    i += 1
  ) {
    await tick();
  }
  return run() ?? {};
}

/**
 * Platform activity's collection in memory, behind the real
 * AdminActivityService, so the page's list, its filters and its export are
 * the real ones. A filter is matched as Mongo matches these fields: a dotted
 * path into metadata, an array that holds the value, `$or`, `$and` and `$ne`.
 */
function activityLog(): AdminActivityService {
  const docs: Record<string, unknown>[] = [];
  const at = (doc: Record<string, unknown>, path: string): unknown =>
    path
      .split('.')
      .reduce<unknown>(
        (value, part) =>
          value && typeof value === 'object'
            ? (value as Record<string, unknown>)[part]
            : undefined,
        doc,
      );
  const holds = (
    doc: Record<string, unknown>,
    filter: Record<string, unknown>,
  ): boolean =>
    Object.entries(filter).every(([field, condition]) => {
      if (field === '$or') {
        return (condition as Record<string, unknown>[]).some((part) =>
          holds(doc, part),
        );
      }
      if (field === '$and') {
        return (condition as Record<string, unknown>[]).every((part) =>
          holds(doc, part),
        );
      }
      const value = at(doc, field);
      if (condition && typeof condition === 'object' && '$ne' in condition) {
        return value !== (condition as { $ne: unknown }).$ne;
      }
      return Array.isArray(value)
        ? value.includes(condition)
        : value === condition;
    });
  const found = (filter: Record<string, unknown>) =>
    docs.filter((doc) => holds(doc, filter));
  return new AdminActivityService(
    new MongoAdminActivityAdapter({
      create: async (doc: Record<string, unknown>) => {
        docs.push(doc);
        return doc;
      },
      find: (filter: Record<string, unknown>) => query(() => found(filter)),
      countDocuments: (filter: Record<string, unknown>) =>
        query(() => found(filter).length),
    } as never),
  );
}

const ENV_KEYS = [
  'INVOLVE_RECONCILIATION_ENABLED',
  'ADMIN_PARTNER_REFRESH_APPLY_ENABLED',
] as const;
const ORIGINAL_ENV = Object.fromEntries(
  ENV_KEYS.map((name) => [name, process.env[name]]),
);

beforeEach(() => {
  for (const name of ENV_KEYS) delete process.env[name];
});

afterEach(() => {
  for (const name of ENV_KEYS) {
    const value = ORIGINAL_ENV[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('AdminMoneyOperationsService: Refresh these conversion IDs (#5211)', () => {
  it('preview > reads nothing from Involve, and keeps each ID once in the order typed', async () => {
    const ctx = build({
      involve: { '670041412': 'approved', '671101377': 'approved' },
    });

    const answer = await preview(ctx, ['671101377', '670041412', '671101377']);

    expect(answer.preview_token).toEqual(expect.any(String));
    expect(answer.summary).toMatchObject({
      partner: 'involve',
      conversion_ids: ['671101377', '670041412'],
      count: 2,
    });
    expect(ctx.previews.docs).toEqual([
      expect.objectContaining({
        kind: 'involve.reread_ids',
        actor_id: 'admin-1',
        params_key: JSON.stringify({
          conversion_ids: ['671101377', '670041412'],
        }),
      }),
    ]);
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  it('apply > reads each ID again from Involve, one at a time in the order typed, and stores what Involve reports', async () => {
    const ctx = build({
      world: world({ '671101377': 'pending' }),
      involve: { '670041412': 'approved', '671101377': 'approved' },
    });

    const answer = await apply(ctx, ['671101377', '670041412']);

    expect(answer).toMatchObject({
      results: [
        row('671101377', 'changed', 'pending', 'approved'),
        row('670041412', 'changed', null, 'approved'),
      ],
      read: 2,
      operation_status: 'completed',
      replayed: false,
    });
    expect(idsRead(ctx)).toEqual(['671101377', '670041412']);
    expect(ctx.syncById.mock.calls).toEqual([['671101377'], ['670041412']]);
    expect(ctx.upsertFromAuthoritativePull.mock.calls).toEqual([
      [expect.objectContaining({ conversion_id: 671101377 }), 'involve'],
      [expect.objectContaining({ conversion_id: 670041412 }), 'involve'],
    ]);
    expect(ctx.operations.docs).toEqual([
      expect.objectContaining({
        operation: 'involve.reread_ids',
        lock_key: 'reread:involve:ids:670041412,671101377',
        status: 'completed',
        reason: REASON,
      }),
    ]);
  });

  it('apply > given an ID Involve does not hold > then that ID is its own not_found row, the others still run, and nothing answers 500', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });

    const answer = await apply(ctx, ['670041412', '671101377']);

    expect(answer).toMatchObject({
      results: [
        row('670041412', 'not_found', null, null),
        row('671101377', 'changed', null, 'approved'),
      ],
      read: 1,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
    expect(ctx.upsertFromAuthoritativePull).toHaveBeenCalledTimes(1);
  });

  it('apply > given Involve fails for one ID > then that ID is its own read_failed row and the batch goes on', async () => {
    // The real client's failure: its message is its code, with the same
    // INVOLVE_CONVERSION_SYNC_ prefix as the not_found code (review L2).
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved', '671101377': 'approved' },
      failing: {
        '670041412': new InvolveConversionSyncError({
          code: 'INVOLVE_CONVERSION_SYNC_RATE_LIMITED',
          statusCode: 429,
        }),
      },
    });

    const answer = await apply(ctx, ['670041412', '671101377']);

    expect(answer).toMatchObject({
      results: [
        row('670041412', 'read_failed', 'pending', 'pending'),
        row('671101377', 'changed', null, 'approved'),
      ],
      read: 1,
    });
  });

  it('apply > given Involve answers with another conversion > then read_failed, never not_found (#5211 review L2)', async () => {
    const ctx = build({ mismatched: ['670041412'] });

    const answer = await apply(ctx, ['670041412']);

    expect(answer).toMatchObject({
      results: [row('670041412', 'read_failed', null, null)],
      read: 0,
    });
    expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
  });

  it('apply > writes a start entry with the actor, the reason and every ID', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    const idempotencyKey = key();

    await apply(ctx, ['670041412', '671101377'], {
      idempotencyKey,
      reason: `  ${REASON}  `,
    });

    expect(ctx.adminActivity.append.mock.calls[0]).toEqual([
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_ids',
        entity_id: '670041412',
        summary: 'Reading 2 Involve conversion IDs again',
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          conversion_ids: ['670041412', '671101377'],
          subject_ids: ['670041412', '671101377'],
        },
      },
    ]);
  });

  it("apply > when the batch finishes > then a second Platform activity entry records each ID's outcome, our status before and after, like the month Apply's entry (#5211, founder 4 Nov 2026)", async () => {
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved' },
    });
    const idempotencyKey = key();
    const rows = [
      row('670041412', 'changed', 'pending', 'approved'),
      row('671101377', 'not_found', null, null),
    ];
    const before = { '670041412': 'pending', '671101377': null };
    const after = { '670041412': 'approved', '671101377': null };

    const answer = await apply(ctx, ['670041412', '671101377'], {
      idempotencyKey,
      reason: `  ${REASON}  `,
    });

    expect(answer).toMatchObject({ results: rows, read: 1 });
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    // The start entry's fields, the run's rows and `read`, and our status
    // before and after per ID: nothing about a member.
    expect(ctx.adminActivity.append.mock.calls[1]).toEqual([
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_ids',
        entity_id: '670041412',
        summary: 'Read 1 of 2 Involve conversion IDs again',
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          conversion_ids: ['670041412', '671101377'],
          subject_ids: ['670041412', '671101377'],
          before,
          after,
          result: { results: rows, read: 1 },
        },
      },
    ]);
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'completed',
      result: { results: rows, read: 1 },
      before,
      after,
    });
  });

  it('apply > writes its start entry before the first Involve call and its finish entry after the last, and one ID is one ID in both (#5211 review M1; founder 4 Nov 2026)', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });

    await apply(ctx, ['670041412']);

    expect(
      ctx.adminActivity.append.mock.calls.map(([entry]) => entry.summary),
    ).toEqual([
      'Reading 1 Involve conversion ID again',
      'Read 1 of 1 Involve conversion ID again',
    ]);
    const [start, finish] = ctx.adminActivity.append.mock.invocationCallOrder;
    const [read] = ctx.getConversionAll.mock.invocationCallOrder;
    expect(start).toBeLessThan(read);
    expect(finish).toBeGreaterThan(read);
  });

  it("apply > Platform activity finds both entries by either ID, by the action and by the entity, draws the finish entry's before and after, and exports both as writes (#5211, founder 4 Nov 2026)", async () => {
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved' },
    });
    await apply(ctx, ['670041412', '671101377']);
    const activity = activityLog();
    for (const [entry] of ctx.adminActivity.append.mock.calls) {
      await activity.append(entry as never);
    }
    const START = 'Reading 2 Involve conversion IDs again';
    const FINISH = 'Read 1 of 2 Involve conversion IDs again';

    for (const filter of [
      { entity_id: '670041412' },
      { entity_id: '671101377' },
      { action: 'conversion.partner_refresh', entity_type: 'conversion_ids' },
    ]) {
      const { data, total } = await activity.list(filter);
      expect(total).toBe(2);
      expect(data.map((event) => event.summary).sort()).toEqual([
        FINISH,
        START,
      ]);
    }
    // The page's "Before and after": the finish entry's statuses per ID; the
    // start entry has none.
    const { data } = await activity.list({ entity_id: '671101377' });
    expect(
      Object.fromEntries(data.map((event) => [event.summary, event.changes])),
    ).toEqual({
      [START]: [],
      [FINISH]: [
        {
          field: null,
          country: null,
          before: JSON.stringify({ '670041412': 'pending', '671101377': null }),
          after: JSON.stringify({ '670041412': 'approved', '671101377': null }),
          before_unit: null,
          after_unit: null,
        },
      ],
    });
    const { csv, rowCount } = await activity.exportCsv(
      { entity_id: '671101377' },
      HQ_ACCESS,
    );
    expect(rowCount).toBe(2);
    const lines = csv.split('\n');
    for (const summary of [START, FINISH]) {
      expect(
        lines.filter(
          (line) =>
            line.includes(
              ',conversion.partner_refresh,write,conversion_ids,',
            ) && line.includes(summary),
        ),
      ).toHaveLength(1);
    }
  });

  it('apply > given a batch in which no status moved > then it still writes its finish entry, and Platform activity draws no before and after for either entry (#5211 PR 6 review Low 2)', async () => {
    // Re-reading IDs that are already up to date is the common case.
    const ctx = build({
      world: world({ '670041412': 'approved' }),
      involve: { '670041412': 'approved' },
    });

    const answer = await apply(ctx, ['670041412', '671101377']);

    expect(answer).toMatchObject({
      results: [
        row('670041412', 'unchanged', 'approved', 'approved'),
        row('671101377', 'not_found', null, null),
      ],
      read: 1,
    });
    expect(
      ctx.adminActivity.append.mock.calls.map(([entry]) => entry.summary),
    ).toEqual([
      'Reading 2 Involve conversion IDs again',
      'Read 1 of 2 Involve conversion IDs again',
    ]);
    const activity = activityLog();
    for (const [entry] of ctx.adminActivity.append.mock.calls) {
      await activity.append(entry as never);
    }
    const { data, total } = await activity.list({ entity_id: '671101377' });
    expect(total).toBe(2);
    expect(data.map((event) => event.changes)).toEqual([[], []]);
  });

  it("apply > given the finish entry cannot be written > then the run is failed with every ID's row on it, the answer is that error, the start entry is the only one written, and the request id answers failed earlier (#5211, founder 4 Nov 2026)", async () => {
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved', '671101377': 'approved' },
      activityFailsOn: 2,
    });
    const idempotencyKey = key();

    const refusal = await refusalOf(
      apply(ctx, ['670041412', '671101377'], { idempotencyKey }),
    );
    const again = await refusalOf(
      apply(ctx, ['670041412', '671101377'], { idempotencyKey }),
    );

    expect(refusal).toEqual(new Error('activity write failed'));
    // Every ID was read and stored, and its row is on the run.
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
    expect(ctx.world.stored.get('670041412')).toBe('approved');
    expect(ctx.operations.docs).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: 'activity write failed',
        progress: [
          row('670041412', 'changed', 'pending', 'approved'),
          row('671101377', 'changed', null, 'approved'),
        ],
      }),
    ]);
    // The second write, the finish entry, is the one that failed.
    expect(
      ctx.adminActivity.append.mock.calls.map(([entry]) => entry.summary),
    ).toEqual([
      'Reading 2 Involve conversion IDs again',
      'Read 2 of 2 Involve conversion IDs again',
    ]);
    expect(again).toBeInstanceOf(ConflictException);
    expect((again as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
    expect(idsRead(ctx)).toHaveLength(2);
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
  });

  it('apply > given the Platform activity entry cannot be written > then no ID is read, and the request id answers failed earlier (#5211 review M1)', async () => {
    const ctx = build({
      involve: { '670041412': 'approved' },
      activityFails: true,
    });
    const idempotencyKey = key();

    const first = await refusalOf(
      apply(ctx, ['670041412'], { idempotencyKey }),
    );
    const again = await refusalOf(
      apply(ctx, ['670041412'], { idempotencyKey }),
    );

    expect(first).toEqual(new Error('activity write failed'));
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: 'activity write failed',
      }),
    ]);
    expect(again).toBeInstanceOf(ConflictException);
    expect((again as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
  });

  it('apply > each row says what happened to our stored status: changed, unchanged, or not stored by our checks (#5211 review L3)', async () => {
    const ctx = build({
      world: world({ '670041412': 'pending', '671101377': 'approved' }),
      involve: {
        '670041412': 'approved',
        '671101377': 'approved',
        '672000001': 'approved',
      },
      declined: ['672000001'],
    });

    const answer = await apply(ctx, ['670041412', '671101377', '672000001']);

    expect(answer).toMatchObject({
      results: [
        row('670041412', 'changed', 'pending', 'approved'),
        row('671101377', 'unchanged', 'approved', 'approved'),
        row('672000001', 'not_stored', null, null),
      ],
      read: 3,
    });
  });

  it('apply > reads our stored status only, never member data, and keeps it before and after on the run (#5211 review L3)', async () => {
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved' },
    });

    const answer = (await apply(ctx, ['670041412'])) as {
      results: Record<string, unknown>[];
    };

    expect(ctx.conversionModel.findOne.mock.calls).toEqual([
      [
        { conversion_id: 670041412, source: STATUS_FILTER_SOURCE },
        STATUS_PROJECTION,
      ],
      [
        { conversion_id: 670041412, source: STATUS_FILTER_SOURCE },
        STATUS_PROJECTION,
      ],
    ]);
    expect(Object.keys(answer.results[0]).sort()).toEqual([
      'after',
      'before',
      'conversion_id',
      'ok',
      'outcome',
    ]);
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'completed',
      before: { '670041412': 'pending' },
      after: { '670041412': 'approved' },
      progress: [row('670041412', 'changed', 'pending', 'approved')],
    });
  });

  it('apply > given the server stops part-way > then the IDs read so far stay on the run, the request id says still running until the run is stale, then failed earlier, and a new request id reads every ID again (#5211 review M1)', async () => {
    const shared = world({ '670041412': 'pending', '671101377': 'pending' });
    const involve = { '670041412': 'approved', '671101377': 'approved' };
    const ids = ['670041412', '671101377'];
    const idempotencyKey = key();
    // Process 1 stores the first ID, then dies waiting for Involve on the
    // second (a deploy past the 20 s drain).
    const first = build({ world: shared, involve, hanging: ['671101377'] });
    void apply(first, ids, { idempotencyKey });
    const run = () => shared.operations.docs[0];
    for (
      let i = 0;
      i < 200 &&
      ((run()?.progress as unknown[] | undefined) ?? []).length === 0;
      i += 1
    ) {
      await tick();
    }
    expect(run()).toMatchObject({
      status: 'running',
      progress: [row('670041412', 'changed', 'pending', 'approved')],
    });
    // A batch cut part-way keeps only its start entry.
    expect(first.adminActivity.append).toHaveBeenCalledTimes(1);

    // Process 2, after the deploy. The page kept the request id (no answer).
    const second = build({ world: shared, involve });
    const stillRunning = await refusalOf(
      apply(second, ids, { idempotencyKey }),
    );
    expect((stillRunning as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });

    // 29 minutes on, the run is still inside the lock's 30 minutes: the same
    // request id still says it is running, and the run is left as it is.
    run().started_at = new Date(Date.now() - 29 * 60 * 1000);
    const stillFresh = await refusalOf(apply(second, ids, { idempotencyKey }));
    expect((stillFresh as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(run()).toMatchObject({ status: 'running' });

    // Once the run is older than the lock's 30 minutes, it is over.
    run().started_at = new Date(Date.now() - 31 * 60 * 1000);
    const stopped = await refusalOf(apply(second, ids, { idempotencyKey }));
    expect((stopped as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
    expect(run()).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
      finished_at: expect.any(Date),
      progress: [row('670041412', 'changed', 'pending', 'approved')],
    });
    expect(second.getConversionAll).not.toHaveBeenCalled();
    expect(second.adminActivity.append).not.toHaveBeenCalled();

    // A new request id (a new preview) reads both again; the first is safe
    // to read twice and now changes nothing.
    const again = await apply(second, ids);
    expect(again).toMatchObject({
      results: [
        row('670041412', 'unchanged', 'approved', 'approved'),
        row('671101377', 'changed', 'pending', 'approved'),
      ],
      replayed: false,
    });
    // The new batch's start and finish entries.
    expect(second.adminActivity.append).toHaveBeenCalledTimes(2);
  });

  it("apply > given an ID's outcome cannot be recorded on the run > then the batch stops before the next ID (#5211 review M1)", async () => {
    const ctx = build({
      involve: {
        '670041412': 'approved',
        '671101377': 'approved',
        '672000001': 'approved',
      },
    });
    ctx.operations.pushesBeforeFailure = 1;
    const idempotencyKey = key();

    const refusal = await refusalOf(
      apply(ctx, ['670041412', '671101377', '672000001'], { idempotencyKey }),
    );

    expect(refusal).toEqual(new Error('progress write failed'));
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'failed',
      progress: [row('670041412', 'changed', null, 'approved')],
    });
  });

  it('apply > given our database fails to read a stored status > then the batch stops there: the run is failed with the rows so far, and the activity entry names every ID (#5211 round 2 review Low 1)', async () => {
    // An ID no stored row can match is null without a read (Low 1); a read
    // that fails is our database failing, never "no row". The third read is
    // the status before the second ID.
    const ctx = build({
      involve: { '670041412': 'approved', '671101377': 'approved' },
      statusReadFailsOn: 3,
    });
    const idempotencyKey = key();

    const refusal = await refusalOf(
      apply(ctx, ['670041412', '671101377'], { idempotencyKey }),
    );

    expect(refusal).toEqual(new Error('status read failed'));
    expect(idsRead(ctx)).toEqual(['670041412']);
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'failed',
      error: 'status read failed',
      progress: [row('670041412', 'changed', null, 'approved')],
    });
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append.mock.calls[0][0]).toMatchObject({
      metadata: {
        idempotency_key: idempotencyKey,
        conversion_ids: ['670041412', '671101377'],
      },
    });
  });

  it('apply > given our database fails to read the stored status after an ID > then the batch stops there, though that ID was stored: the run is failed and the start entry is the only entry (#5211 round 3 review R3-1)', async () => {
    // The second status read is the one after the first ID.
    const ctx = build({
      involve: { '670041412': 'approved', '671101377': 'approved' },
      statusReadFailsOn: 2,
    });

    const refusal = await refusalOf(apply(ctx, ['670041412', '671101377']));

    expect(refusal).toEqual(new Error('status read failed'));
    expect(ctx.world.stored.get('670041412')).toBe('approved');
    expect(idsRead(ctx)).toEqual(['670041412']);
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'failed',
      error: 'status read failed',
    });
    // No row was recorded for it: the batch never called it not stored.
    expect(ctx.operations.docs[0].progress ?? []).toEqual([]);
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('apply > given the ingest stores the status and then fails > then that ID is read_failed with the move it made, the finish entry keeps the move, and reading it again is safe: no status change (#5211 round 2 review Low 4)', async () => {
    const shared = world({ '670041412': 'pending' });
    const involve = { '670041412': 'approved' };
    // The partner word and the approval time are written after the status,
    // and a failure there reaches the caller.
    const first = build({
      world: shared,
      involve,
      storesThenFails: ['670041412'],
    });

    const answer = await apply(first, ['670041412']);

    expect(answer).toMatchObject({
      results: [row('670041412', 'read_failed', 'pending', 'approved')],
      read: 0,
      operation_status: 'completed',
    });
    expect(first.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(first.adminActivity.append.mock.calls[1][0]).toMatchObject({
      summary: 'Read 0 of 1 Involve conversion ID again',
      metadata: {
        before: { '670041412': 'pending' },
        after: { '670041412': 'approved' },
      },
    });

    const second = build({ world: shared, involve });
    const again = await apply(second, ['670041412']);

    expect(again).toMatchObject({
      results: [row('670041412', 'unchanged', 'approved', 'approved')],
      read: 1,
    });
  });

  it('apply > given a stopped batch whose IDs were typed out of sorted order > then its own request id, typed the same way, ends it once it is stale (#5211 round 2 review Low 3, R2-A1)', async () => {
    const shared = world();
    // The run's lock key sorts the IDs, so the step that ends a stale run
    // must sort them too.
    const ids = ['671101377', '670041412'];
    const idempotencyKey = key();
    const run = await stoppedBatch(shared, ids, idempotencyKey);
    expect(run).toMatchObject({
      status: 'running',
      lock_key: 'reread:involve:ids:670041412,671101377',
      progress: [row('671101377', 'changed', null, 'approved')],
    });
    run.started_at = new Date(Date.now() - 31 * 60 * 1000);

    const second = build({ world: shared });
    const stopped = await refusalOf(apply(second, ids, { idempotencyKey }));

    expect((stopped as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
    expect(run).toMatchObject({ status: 'abandoned', error: 'lock expired' });
    expect(second.getConversionAll).not.toHaveBeenCalled();
  });

  it('apply > given a stale stopped batch > then a country-scoped admin, or a request while the switch is off, is refused before it can end that run (#5211 round 2 review Low 3, R2-A2)', async () => {
    const shared = world();
    const ids = ['670041412', '671101377'];
    const idempotencyKey = key();
    const run = await stoppedBatch(shared, ids, idempotencyKey);
    run.started_at = new Date(Date.now() - 31 * 60 * 1000);
    const second = build({ world: shared });
    // Even with the run's own request id: head office and the switch are
    // checked first.
    const token = 'preview-token-000000000001';

    const country = await refusalOf(
      apply(second, ids, { idempotencyKey, token, access: COUNTRY_ACCESS }),
    );
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    const switchedOff = await refusalOf(
      apply(second, ids, { idempotencyKey, token }),
    );

    expect(country).toBeInstanceOf(ForbiddenException);
    expect((country as ForbiddenException).message).toBe(
      MONEY_OPERATIONS_HQ_ONLY,
    );
    expect(switchedOff).toBeInstanceOf(ForbiddenException);
    expect((switchedOff as ForbiddenException).message).toBe(SWITCH_WORDS);
    expect(run).toMatchObject({ status: 'running' });
    expect(second.getConversionAll).not.toHaveBeenCalled();
  });

  it('apply > given the same request id again > then the first answer is replayed and nothing is read twice', async () => {
    const ctx = build({
      involve: { '670041412': 'approved', '671101377': 'approved' },
    });
    const token = (await preview(ctx, ['670041412', '671101377']))
      .preview_token;
    const idempotencyKey = key();

    const first = await apply(ctx, ['670041412', '671101377'], {
      token,
      idempotencyKey,
    });
    const again = await apply(ctx, ['670041412', '671101377'], {
      token,
      idempotencyKey,
    });

    expect(first).toMatchObject({ replayed: false, read: 2 });
    expect(again).toEqual({ ...first, replayed: true });
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
    // The first run's start and finish entries; the replay writes neither.
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(ctx.operations.docs).toHaveLength(1);
  });

  it('apply > given the same request id with a new preview (the page after no answer and Cancel) > then the first answer is replayed (#5211 review L1)', async () => {
    const ctx = build({
      involve: { '670041412': 'approved', '671101377': 'approved' },
    });
    const idempotencyKey = key();

    const first = await apply(ctx, ['670041412', '671101377'], {
      idempotencyKey,
    });
    const again = await apply(ctx, ['670041412', '671101377'], {
      idempotencyKey,
    });

    expect(again).toEqual({ ...first, replayed: true });
    expect(ctx.previews.docs).toHaveLength(2);
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
  });

  it('apply > given the same request id for other IDs > then it is refused and those IDs are not read', async () => {
    const ctx = build({
      involve: { '670041412': 'approved', '672000001': 'approved' },
    });
    const idempotencyKey = key();
    await apply(ctx, ['670041412'], { idempotencyKey });

    const refusal = await refusalOf(
      apply(ctx, ['672000001'], { idempotencyKey }),
    );

    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(idsRead(ctx)).toEqual(['670041412']);
    // The first batch's two entries; the refused request writes none.
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
  });

  it('apply > given a preview made for other IDs > then it is refused before anything is read or recorded', async () => {
    const ctx = build({
      involve: { '670041412': 'approved', '672000001': 'approved' },
    });
    const token = (await preview(ctx, ['670041412'])).preview_token;

    const refusal = await refusalOf(apply(ctx, ['672000001'], { token }));

    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  it('apply > given a reason under 10 characters > then 400 and nothing is read', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });

    const refusal = await refusalOf(
      apply(ctx, ['670041412'], { reason: 'checked   ' }),
    );

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  it('given a country-scoped admin > then the preview and the apply are refused in the head-office words', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });

    await expect(preview(ctx, ['670041412'], COUNTRY_ACCESS)).rejects.toThrow(
      new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
    );
    await expect(
      apply(ctx, ['670041412'], {
        token: 'preview-token-000000000001',
        access: COUNTRY_ACCESS,
      }),
    ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
    expect(ctx.previews.docs).toHaveLength(0);
    expect(ctx.operations.docs).toHaveLength(0);
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
  });

  it('given INVOLVE_RECONCILIATION_ENABLED=false > then the preview and the apply answer 403 in the switch words, and nothing is read or recorded', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });
    const token = (await preview(ctx, ['670041412'])).preview_token;
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const previewRefusal = await refusalOf(preview(ctx, ['670041412']));
    const applyRefusal = await refusalOf(apply(ctx, ['670041412'], { token }));

    for (const refusal of [previewRefusal, applyRefusal]) {
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).message).toBe(SWITCH_WORDS);
    }
    expect(ctx.previews.docs).toHaveLength(1);
    expect(ctx.operations.docs).toHaveLength(0);
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
  });

  it('with the switch off, a country-scoped admin still gets the head-office words first', async () => {
    const ctx = build();
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    await expect(preview(ctx, ['670041412'], COUNTRY_ACCESS)).rejects.toThrow(
      new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
    );
    await expect(
      apply(ctx, ['670041412'], {
        token: 'preview-token-000000000001',
        access: COUNTRY_ACCESS,
      }),
    ).rejects.toThrow(new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY));
  });

  it('with the switch off, IDs that are not IDs get the switch 403, not the 400', async () => {
    const ctx = build();
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    for (const call of [
      preview(ctx, ['67/00']),
      apply(ctx, ['67/00'], { token: 'preview-token-000000000001' }),
    ]) {
      const refusal = await refusalOf(call);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).message).toBe(SWITCH_WORDS);
    }
  });

  it('refuses no IDs, more than 20 IDs and an ID that is not digits with 400, before anything is saved', async () => {
    const ctx = build();
    const many = Array.from({ length: 21 }, (_, i) => String(600000 + i));

    for (const [ids, words] of [
      [[], 'Send at least one Involve conversion ID.'],
      [many, 'Send at most 20 Involve conversion IDs at a time.'],
      [['670041412', '67004141a'], 'Involve conversion IDs are digits only.'],
    ] as const) {
      for (const call of [
        preview(ctx, [...ids]),
        apply(ctx, [...ids], { token: 'preview-token-000000000001' }),
      ]) {
        const refusal = await refusalOf(call);
        expect(refusal).toBeInstanceOf(BadRequestException);
        expect((refusal as BadRequestException).message).toBe(words);
      }
    }
    // 20 IDs, one of them typed twice, are 20: the limit counts each ID once.
    await expect(
      preview(ctx, [...many.slice(0, 20), many[0]]),
    ).resolves.toMatchObject({ summary: { count: 20 } });
    expect(ctx.previews.docs).toHaveLength(1);
    expect(ctx.operations.docs).toHaveLength(0);
  });
});

describe('AdminMoneyOperationsService: partner refresh obeys the switch and shares the IDs loop (#5211)', () => {
  const confirmFields = {
    reason: REASON,
    confirm: true as const,
    preview_token: 'preview-token-000000000001',
  };

  it.each([
    [
      'ID batch',
      { partner: 'involve' as const, conversion_ids: ['670041412'] },
    ],
    ['Involve month', { partner: 'involve' as const, cohort: '2026-08' }],
    ['Optimise month', { partner: 'optimise' as const, cohort: '2026-08' }],
  ])(
    'given INVOLVE_RECONCILIATION_ENABLED=false > then its %s apply answers 403 in the switch words and reads nothing',
    async (_label, mode) => {
      const ctx = build({ involve: { '670041412': 'approved' } });
      process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
      process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

      const refusal = await refusalOf(
        ctx.service.applyPartnerRefresh(
          { ...confirmFields, ...mode, idempotency_key: key() },
          ADMIN,
          HQ_ACCESS,
        ),
      );

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).message).toBe(SWITCH_WORDS);
      expect(ctx.getConversionAll).not.toHaveBeenCalled();
      expect(ctx.reconcile).not.toHaveBeenCalled();
      expect(ctx.syncOptimise).not.toHaveBeenCalled();
      expect(ctx.operations.docs).toHaveLength(0);
      expect(ctx.adminActivity.append).not.toHaveBeenCalled();
    },
  );

  it('with both switches off, its own opt-in words come first', async () => {
    const ctx = build();
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const refusal = await refusalOf(
      ctx.service.applyPartnerRefresh(
        {
          ...confirmFields,
          partner: 'involve',
          conversion_ids: ['670041412'],
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    );

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).message).toBe(OPT_IN_WORDS);
  });

  it('with the switch off, a request naming both a month and IDs gets the switch 403, not the mode 400 (#5211 review)', async () => {
    const ctx = build();
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';

    const refusal = await refusalOf(
      ctx.service.applyPartnerRefresh(
        {
          ...confirmFields,
          partner: 'involve',
          cohort: '2026-08',
          conversion_ids: ['670041412'],
          idempotency_key: key(),
        },
        ADMIN,
        HQ_ACCESS,
      ),
    );

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).message).toBe(SWITCH_WORDS);
  });

  it('its ID batch reports an ID Involve does not hold on its own row, never a 500', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    const body = {
      partner: 'involve' as const,
      conversion_ids: ['670041412', '671101377'],
    };
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );

    const answer = await ctx.service.applyPartnerRefresh(
      {
        ...confirmFields,
        ...body,
        preview_token,
        idempotency_key: key(),
      },
      ADMIN,
      HQ_ACCESS,
    );

    expect(answer).toMatchObject({
      mode: 'conversion_ids',
      results: [
        row('670041412', 'not_found', null, null),
        row('671101377', 'changed', null, 'approved'),
      ],
      synced: 1,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
  });

  it('its ID batch gives an ID no stored row can match (not all digits, or past a safe integer) its own row and reads no status for it, never a 500 (#5211 round 2 review Low 1)', async () => {
    const ctx = build({
      world: world({ '670041412': 'pending' }),
      involve: { '670041412': 'approved' },
      castLikeMongoose: true,
    });
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    // Partner refresh takes any text up to 120 characters as an ID. Number()
    // turns the second into NaN, which Mongoose refuses on the Number path
    // conversion_id, and rounds the third, one past the largest safe integer,
    // to 9007199254740992, another ID.
    const body = {
      partner: 'involve' as const,
      conversion_ids: ['670041412', 'IA-670041413', '9007199254740993'],
    };
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );

    const answer = await ctx.service.applyPartnerRefresh(
      { ...confirmFields, ...body, preview_token, idempotency_key: key() },
      ADMIN,
      HQ_ACCESS,
    );

    expect(answer).toMatchObject({
      mode: 'conversion_ids',
      results: [
        row('670041412', 'changed', 'pending', 'approved'),
        row('IA-670041413', 'not_found', null, null),
        row('9007199254740993', 'not_found', null, null),
      ],
      synced: 1,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual([
      '670041412',
      'IA-670041413',
      '9007199254740993',
    ]);
    // Our stored status is read for the first ID only: before and after.
    expect(
      ctx.conversionModel.findOne.mock.calls.map(
        ([filter]) => filter.conversion_id,
      ),
    ).toEqual([670041412, 670041412]);
    // #5211 M1: its start entry and its finish entry.
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'completed' });
  });

  it('its ID batch keeps each ID row on its own run (#5211 round 2 review Low 3, R2-P1)', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    const body = {
      partner: 'involve' as const,
      conversion_ids: ['670041412', '671101377'],
    };
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );
    const idempotencyKey = key();

    await ctx.service.applyPartnerRefresh(
      {
        ...confirmFields,
        ...body,
        preview_token,
        idempotency_key: idempotencyKey,
      },
      ADMIN,
      HQ_ACCESS,
    );

    expect(ctx.operations.docs).toEqual([
      expect.objectContaining({
        operation: 'partner.refresh',
        idempotency_key: idempotencyKey,
        status: 'completed',
        progress: [
          row('670041412', 'not_found', null, null),
          row('671101377', 'changed', null, 'approved'),
        ],
      }),
    ]);
  });

  it('its ID batch reads no stored status for text Number() reads as another ID (1e3, 0x1A, -5), and gives each its own row (#5211 round 3 review R3-1)', async () => {
    // Conversions 1000 and 26 are stored: Number('1e3') is 1000 and
    // Number('0x1A') is 26, so a read by Number(id) would take their status.
    const ctx = build({
      world: world({ '1000': 'approved', '26': 'approved' }),
      castLikeMongoose: true,
    });
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    const body = {
      partner: 'involve' as const,
      conversion_ids: ['1e3', '0x1A', '-5'],
    };
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );

    const answer = await ctx.service.applyPartnerRefresh(
      { ...confirmFields, ...body, preview_token, idempotency_key: key() },
      ADMIN,
      HQ_ACCESS,
    );

    expect(answer).toMatchObject({
      mode: 'conversion_ids',
      results: [
        row('1e3', 'not_found', null, null),
        row('0x1A', 'not_found', null, null),
        row('-5', 'not_found', null, null),
      ],
      synced: 0,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual(['1e3', '0x1A', '-5']);
    expect(ctx.conversionModel.findOne).not.toHaveBeenCalled();
  });
});

/**
 * #5211 M1 follow-up: partner refresh (Super Admin, opt-in) gets the IDs
 * box's treatment in every mode. Its Platform activity entry used to be
 * written after the partner read only, so a run cut part-way left no entry,
 * and its own request id said "still running" for ever.
 */
describe('AdminMoneyOperationsService: partner refresh logs before it works and ends a cut run (#5211 M1)', () => {
  type PartnerBody = {
    partner: 'involve' | 'optimise' | 'accesstrade';
    cohort?: string;
    conversion_ids?: string[];
  };

  beforeEach(() => {
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
  });

  async function partnerApply(
    ctx: Ctx,
    body: PartnerBody,
    options: { idempotencyKey?: string; reason?: string } = {},
  ) {
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );
    return ctx.service.applyPartnerRefresh(
      {
        ...body,
        reason: options.reason ?? REASON,
        confirm: true,
        preview_token,
        idempotency_key: options.idempotencyKey ?? key(),
      },
      ADMIN,
      HQ_ACCESS,
    );
  }

  const IDS_BODY: PartnerBody = {
    partner: 'involve',
    conversion_ids: ['670041412', '671101377'],
  };

  it('its ID batch writes a start entry naming the actor, the reason and every ID before the first Involve call, and its finish entry names every ID too', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    const idempotencyKey = key();

    await partnerApply(ctx, IDS_BODY, {
      idempotencyKey,
      reason: `  ${REASON}  `,
    });

    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(ctx.adminActivity.append.mock.calls[0]).toEqual([
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_ids',
        entity_id: '670041412',
        summary: 'Partner refresh (Involve ids): started for 2 IDs',
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          conversion_ids: ['670041412', '671101377'],
          subject_ids: ['670041412', '671101377'],
        },
      },
    ]);
    expect(ctx.adminActivity.append.mock.calls[1]).toEqual([
      expect.objectContaining({
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_ids',
        entity_id: '670041412',
        summary: 'Partner refresh (Involve ids): 1/2 synced',
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          conversion_ids: ['670041412', '671101377'],
          subject_ids: ['670041412', '671101377'],
          result: expect.objectContaining({ synced: 1 }),
        },
      }),
    ]);
    const [start, finish] = ctx.adminActivity.append.mock.invocationCallOrder;
    const reads = ctx.getConversionAll.mock.invocationCallOrder;
    expect(reads).toHaveLength(2);
    expect(start).toBeLessThan(Math.min(...reads));
    expect(finish).toBeGreaterThan(Math.max(...reads));
  });

  it('a one-ID batch says one ID', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });

    await partnerApply(ctx, {
      partner: 'involve',
      conversion_ids: ['670041412'],
    });

    expect(
      ctx.adminActivity.append.mock.calls.map(([entry]) => entry.summary),
    ).toEqual([
      'Partner refresh (Involve ids): started for 1 ID',
      'Partner refresh (Involve ids): 1/1 synced',
    ]);
  });

  it('Platform activity finds both entries of its ID batch by either ID, and by the action and the entity', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    await partnerApply(ctx, IDS_BODY);
    const activity = activityLog();
    for (const [entry] of ctx.adminActivity.append.mock.calls) {
      await activity.append(entry as never);
    }

    for (const filter of [
      { entity_id: '670041412' },
      { entity_id: '671101377' },
      { action: 'conversion.partner_refresh', entity_type: 'conversion_ids' },
    ]) {
      const { data, total } = await activity.list(filter);
      expect(total).toBe(2);
      expect(data.map((event) => event.summary).sort()).toEqual([
        'Partner refresh (Involve ids): 1/2 synced',
        'Partner refresh (Involve ids): started for 2 IDs',
      ]);
    }
  });

  it('its Optimise month writes a start entry before the partner pull, and its finish entry after it', async () => {
    const ctx = build();
    ctx.syncOptimise.mockImplementation(async () => undefined as never);
    const idempotencyKey = key();

    await partnerApply(
      ctx,
      { partner: 'optimise', cohort: '2026-08' },
      { idempotencyKey },
    );

    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(2);
    expect(ctx.adminActivity.append.mock.calls[0]).toEqual([
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'conversion.partner_refresh',
        entity_type: 'conversion_cohort',
        entity_id: 'optimise:2026-08',
        summary: 'Partner refresh (optimise 2026-08): started',
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          cohort: '2026-08',
          offer_id: null,
        },
      },
    ]);
    expect(ctx.adminActivity.append.mock.calls[1]).toEqual([
      expect.objectContaining({
        entity_type: 'conversion_cohort',
        entity_id: 'optimise:2026-08',
        summary: 'Partner refresh (optimise 2026-08)',
        metadata: expect.objectContaining({
          idempotency_key: idempotencyKey,
          reason: REASON,
          cohort: '2026-08',
          offer_id: null,
        }),
      }),
    ]);
    const [start, finish] = ctx.adminActivity.append.mock.invocationCallOrder;
    const [pull] = ctx.syncOptimise.mock.invocationCallOrder;
    expect(start).toBeLessThan(pull);
    expect(finish).toBeGreaterThan(pull);
  });

  // #5211 review L1 (mutant R13): the Optimise and Accesstrade months await
  // their start entry too, so a month is never pulled without one.
  it.each(['optimise', 'accesstrade'] as const)(
    'its %s month > given the start entry cannot be written > then nothing is pulled from the partner, the run is failed, and the request id answers failed earlier (#5211 review L1)',
    async (partner) => {
      const ctx = build({ activityFailsOn: 1 });
      ctx.syncOptimise.mockImplementation(async () => undefined as never);
      ctx.syncAccesstrade.mockImplementation(async () => undefined as never);
      const idempotencyKey = key();
      const month: PartnerBody = { partner, cohort: '2026-08' };

      const failure = await refusalOf(
        partnerApply(ctx, month, { idempotencyKey }),
      );

      expect(failure).toEqual(new Error('activity write failed'));
      expect(ctx.syncOptimise).not.toHaveBeenCalled();
      expect(ctx.syncAccesstrade).not.toHaveBeenCalled();
      expect(ctx.operations.docs[0]).toMatchObject({
        operation: 'partner.refresh',
        status: 'failed',
        error: 'activity write failed',
      });
      const again = await refusalOf(
        partnerApply(ctx, month, { idempotencyKey }),
      );
      expect((again as ConflictException).getResponse()).toMatchObject({
        code: 'OPERATION_FAILED_EARLIER',
      });
      expect(ctx.syncOptimise).not.toHaveBeenCalled();
      expect(ctx.syncAccesstrade).not.toHaveBeenCalled();
      expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    },
  );

  it('given the start entry cannot be written > then nothing is read from the partner, the run is failed, and the request id answers failed earlier', async () => {
    const ctx = build({
      involve: { '671101377': 'approved' },
      activityFailsOn: 1,
    });
    const idempotencyKey = key();

    const failure = await refusalOf(
      partnerApply(ctx, IDS_BODY, { idempotencyKey }),
    );

    expect(failure).toEqual(new Error('activity write failed'));
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.upsertFromAuthoritativePull).not.toHaveBeenCalled();
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'failed' });
    const again = await refusalOf(
      partnerApply(ctx, IDS_BODY, { idempotencyKey }),
    );
    expect((again as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
  });

  it('given its ID batch stops part-way > then its own request id says still running until the run is 90 minutes old, then failed earlier, and reads nothing again', async () => {
    const shared = world({ '670041412': 'pending', '671101377': 'pending' });
    const involve = { '670041412': 'approved', '671101377': 'approved' };
    const idempotencyKey = key();
    // Process 1 stores the first ID, then dies waiting for Involve on the
    // second (a deploy past the 20 s drain).
    const first = build({ world: shared, involve, hanging: ['671101377'] });
    void partnerApply(first, IDS_BODY, { idempotencyKey });
    const run = () => shared.operations.docs[0];
    for (
      let i = 0;
      i < 200 &&
      ((run()?.progress as unknown[] | undefined) ?? []).length === 0;
      i += 1
    ) {
      await tick();
    }
    expect(run()).toMatchObject({
      operation: 'partner.refresh',
      status: 'running',
      progress: [row('670041412', 'changed', 'pending', 'approved')],
    });
    // A run cut part-way keeps only its start entry.
    expect(
      first.adminActivity.append.mock.calls.map(([entry]) => entry.summary),
    ).toEqual(['Partner refresh (Involve ids): started for 2 IDs']);

    // Process 2, after the deploy, with the same request id. Partner
    // refresh's lock lasts 90 minutes in every mode.
    const second = build({ world: shared, involve });
    for (const minutes of [31, 89]) {
      run().started_at = new Date(Date.now() - minutes * 60 * 1000);
      const stillRunning = await refusalOf(
        partnerApply(second, IDS_BODY, { idempotencyKey }),
      );
      expect((stillRunning as ConflictException).getResponse()).toMatchObject({
        code: 'OPERATION_IN_PROGRESS',
      });
      expect(run()).toMatchObject({ status: 'running' });
    }

    run().started_at = new Date(Date.now() - 91 * 60 * 1000);
    const stopped = await refusalOf(
      partnerApply(second, IDS_BODY, { idempotencyKey }),
    );
    expect((stopped as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_FAILED_EARLIER',
    });
    expect(run()).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
      progress: [row('670041412', 'changed', 'pending', 'approved')],
    });
    expect(second.getConversionAll).not.toHaveBeenCalled();
    expect(second.adminActivity.append).not.toHaveBeenCalled();
  });

  it('given a stale cut run > then a country-scoped admin, or a request while either switch is off, is refused before it can end that run', async () => {
    const shared = world();
    const idempotencyKey = key();
    shared.operations.docs.push({
      idempotency_key: idempotencyKey,
      operation: 'partner.refresh',
      lock_key: 'reread:involve:ids:670041412,671101377',
      status: 'running',
      actor_id: ADMIN.id,
      started_at: new Date(Date.now() - 91 * 60 * 1000),
    });
    const ctx = build({ world: shared });
    const body = {
      partner: 'involve' as const,
      conversion_ids: ['670041412', '671101377'],
      reason: REASON,
      confirm: true as const,
      preview_token: 'preview-token-000000000001',
      idempotency_key: idempotencyKey,
    };

    const country = await refusalOf(
      ctx.service.applyPartnerRefresh(body, ADMIN, COUNTRY_ACCESS),
    );
    expect((country as ForbiddenException).message).toBe(
      MONEY_OPERATIONS_HQ_ONLY,
    );
    delete process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED;
    const optIn = await refusalOf(
      ctx.service.applyPartnerRefresh(body, ADMIN, HQ_ACCESS),
    );
    expect((optIn as ForbiddenException).message).toBe(OPT_IN_WORDS);
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    const switchOff = await refusalOf(
      ctx.service.applyPartnerRefresh(body, ADMIN, HQ_ACCESS),
    );
    expect((switchOff as ForbiddenException).message).toBe(SWITCH_WORDS);

    expect(shared.operations.docs[0]).toMatchObject({ status: 'running' });
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
  });
});

/**
 * #5862 R-L4: the month Apply, the IDs box and partner refresh re-read the
 * same partner targets, so they share one "one run per target" lock: one key
 * per partner and month, and one per sorted, de-duplicated ID set. A run
 * holds that lock for its own stale time, whichever route asks to take it
 * over.
 */
describe('one lock per partner re-read target, whichever route asks (#5862 R-L4)', () => {
  type PartnerBody = {
    partner: 'involve' | 'optimise' | 'accesstrade';
    cohort?: string;
    conversion_ids?: string[];
  };
  const IDS = ['670041412', '671101377'];
  const INVOLVE = { '670041412': 'approved', '671101377': 'approved' };

  beforeEach(() => {
    process.env.ADMIN_PARTNER_REFRESH_APPLY_ENABLED = '1';
  });

  async function partnerApply(
    ctx: Ctx,
    body: PartnerBody,
    options: { idempotencyKey?: string } = {},
  ) {
    const { preview_token } = await ctx.service.previewPartnerRefresh(
      body,
      ADMIN,
      HQ_ACCESS,
    );
    return ctx.service.applyPartnerRefresh(
      {
        ...body,
        reason: REASON,
        confirm: true,
        preview_token,
        idempotency_key: options.idempotencyKey ?? key(),
      },
      ADMIN,
      HQ_ACCESS,
    );
  }

  async function monthApply(ctx: Ctx, cohort: string) {
    const { preview_token } = await ctx.service.previewInvolveRefresh(
      { cohort },
      ADMIN,
      HQ_ACCESS,
    );
    return ctx.service.applyInvolveRefresh(
      {
        cohort,
        reason: REASON,
        confirm: true,
        preview_token,
        idempotency_key: key(),
      },
      ADMIN,
      HQ_ACCESS,
    );
  }

  /** Waits until a run is `running` in the shared world, and returns it. */
  async function inFlight(shared: World): Promise<Record<string, unknown>> {
    const running = () =>
      shared.operations.docs.find((doc) => doc.status === 'running');
    for (let i = 0; i < 400; i += 1) {
      const run = running();
      if (run && ((run.progress as unknown[] | undefined)?.length ?? 1) > 0) {
        return run;
      }
      await tick();
    }
    throw new Error('no run in flight');
  }

  /**
   * The month's preview reads no partner row; its re-read never comes back,
   * like a server that stopped.
   */
  function hangMonth(ctx: Ctx) {
    ctx.reconcile.mockImplementation(() => new Promise(() => {}));
  }
  function quietMonth(ctx: Ctx) {
    ctx.previewMonth.mockResolvedValue({
      rows: [],
      cohortInLookback: true,
      pagesRead: 1,
      truncated: null,
    } as never);
  }

  it('partnerRereadLockKey > one key per partner and month, and one per sorted, de-duplicated ID set', () => {
    expect(partnerRereadLockKey('involve', { cohort: '2026-08' })).toBe(
      'reread:involve:month:2026-08',
    );
    expect(
      partnerRereadLockKey('involve', {
        conversion_ids: ['671101377', '670041412', '671101377'],
      }),
    ).toBe('reread:involve:ids:670041412,671101377');
    expect(partnerRereadLockKey('optimise', { cohort: '2026-08' })).not.toBe(
      partnerRereadLockKey('involve', { cohort: '2026-08' }),
    );
    expect(
      partnerRereadLockKey('involve', { conversion_ids: ['670041412'] }),
    ).not.toBe(
      partnerRereadLockKey('involve', {
        conversion_ids: ['670041412', '671101377'],
      }),
    );
  });

  it('given a partner refresh ID batch in flight > then the IDs box for the same IDs, typed in another order, is refused and reads nothing', async () => {
    const shared = world();
    const first = build({ world: shared, involve: INVOLVE, hanging: [IDS[1]] });
    void partnerApply(first, { partner: 'involve', conversion_ids: IDS });
    const run = await inFlight(shared);
    expect(run).toMatchObject({
      operation: 'partner.refresh',
      lock_key: 'reread:involve:ids:670041412,671101377',
    });

    const second = build({ world: shared, involve: INVOLVE });
    const refused = await refusalOf(apply(second, [IDS[1], IDS[0]]));

    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(second.getConversionAll).not.toHaveBeenCalled();
  });

  it('given the IDs box in flight > then a partner refresh of the same IDs, one typed twice, is refused and reads nothing', async () => {
    const shared = world();
    const first = build({ world: shared, involve: INVOLVE, hanging: [IDS[1]] });
    void apply(first, IDS);
    const run = await inFlight(shared);
    expect(run).toMatchObject({
      operation: 'involve.reread_ids',
      lock_key: 'reread:involve:ids:670041412,671101377',
    });

    const second = build({ world: shared, involve: INVOLVE });
    const refused = await refusalOf(
      partnerApply(second, {
        partner: 'involve',
        conversion_ids: [IDS[1], IDS[0], IDS[1]],
      }),
    );

    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(second.getConversionAll).not.toHaveBeenCalled();
  });

  it('given a month Apply in flight > then a partner refresh of the same Involve month is refused and re-reads nothing', async () => {
    const shared = world();
    const first = build({ world: shared });
    quietMonth(first);
    hangMonth(first);
    void monthApply(first, '2026-08');
    const run = await inFlight(shared);
    expect(run).toMatchObject({
      operation: 'involve.refresh',
      lock_key: 'reread:involve:month:2026-08',
    });

    const second = build({ world: shared });
    quietMonth(second);
    const refused = await refusalOf(
      partnerApply(second, { partner: 'involve', cohort: '2026-08' }),
    );

    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(second.reconcile).not.toHaveBeenCalled();
  });

  it('given a partner refresh of an Involve month in flight > then the month Apply for that month is refused and re-reads nothing', async () => {
    const shared = world();
    const first = build({ world: shared });
    quietMonth(first);
    hangMonth(first);
    void partnerApply(first, { partner: 'involve', cohort: '2026-08' });
    await inFlight(shared);

    const second = build({ world: shared });
    quietMonth(second);
    const refused = await refusalOf(monthApply(second, '2026-08'));

    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(second.reconcile).not.toHaveBeenCalled();
  });

  it('given a partner refresh ID batch in flight > then the IDs box cannot take its lock over until the batch is past its own 90 minutes', async () => {
    const shared = world();
    const first = build({ world: shared, involve: INVOLVE, hanging: [IDS[1]] });
    void partnerApply(first, { partner: 'involve', conversion_ids: IDS });
    const run = await inFlight(shared);
    const second = build({ world: shared, involve: INVOLVE });

    // Past the IDs box's own 30 minutes, inside the batch's 90.
    run.started_at = new Date(Date.now() - 31 * 60 * 1000);
    const refused = await refusalOf(apply(second, IDS));
    expect((refused as ConflictException).getResponse()).toMatchObject({
      code: 'OPERATION_IN_PROGRESS',
    });
    expect(run).toMatchObject({ status: 'running' });
    expect(second.getConversionAll).not.toHaveBeenCalled();

    // Past the batch's 90 minutes, the IDs box ends it and runs.
    run.started_at = new Date(Date.now() - 91 * 60 * 1000);
    await expect(apply(second, IDS)).resolves.toMatchObject({
      operation_status: 'completed',
    });
    expect(run).toMatchObject({ status: 'abandoned', error: 'lock expired' });
  });

  it('different targets still run side by side: another ID set, another month, another partner', async () => {
    const shared = world();
    const first = build({ world: shared, involve: INVOLVE, hanging: [IDS[1]] });
    void partnerApply(first, { partner: 'involve', conversion_ids: IDS });
    await inFlight(shared);

    const second = build({ world: shared, involve: INVOLVE });
    await expect(apply(second, [IDS[0]])).resolves.toMatchObject({
      operation_status: 'completed',
    });
  });
});
