import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import mongoose from 'mongoose';

import { InvolveConversionSyncError } from 'src/involve/involve.service';
import { JobService } from 'src/withdraw/cronjob/job.service';
import { ConversionSchema } from 'src/withdraw/schemas/conversion.schema';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  AdminMoneyOperationsService,
  MONEY_OPERATIONS_HQ_ONLY,
} from './admin-money-operations.service';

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
    /** The Platform activity write fails. */
    activityFails?: boolean;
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
  const reconcile = jest.spyOn(jobService, 'reconcileInvolveHistoricalCohorts');
  const adminActivity = {
    append: jest.fn(async (_entry: Record<string, unknown>) => {
      if (options.activityFails) throw new Error('activity write failed');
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
    w.operations as never,
    w.previews as never,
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
    unused,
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
    reconcile,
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
        lock_key: 'involve-ids:670041412,671101377',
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

  it('apply > writes one Platform activity entry with the actor, the reason and every ID', async () => {
    const ctx = build({ involve: { '671101377': 'approved' } });
    const idempotencyKey = key();

    await apply(ctx, ['670041412', '671101377'], {
      idempotencyKey,
      reason: `  ${REASON}  `,
    });

    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append).toHaveBeenCalledWith({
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
    });
  });

  it('apply > writes its Platform activity entry before the first Involve call (#5211 review M1)', async () => {
    const ctx = build({ involve: { '670041412': 'approved' } });

    await apply(ctx, ['670041412']);

    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.getConversionAll.mock.invocationCallOrder[0],
    );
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
    expect(second.adminActivity.append).toHaveBeenCalledTimes(1);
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

  it('apply > given a stopped batch whose IDs were typed out of sorted order > then its own request id, typed the same way, ends it once it is stale (#5211 round 2 review Low 3, R2-A1)', async () => {
    const shared = world();
    // The run's lock key sorts the IDs, so the step that ends a stale run
    // must sort them too.
    const ids = ['671101377', '670041412'];
    const idempotencyKey = key();
    const run = await stoppedBatch(shared, ids, idempotencyKey);
    expect(run).toMatchObject({
      status: 'running',
      lock_key: 'involve-ids:670041412,671101377',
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
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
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
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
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
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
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
});
