import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import { JobService } from 'src/withdraw/cronjob/job.service';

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
 * cardinality mismatch) and the batch is proven to report it on its own row.
 * The two unique indexes the real collection declares are enforced by fakes,
 * as in admin-money-operations.service.spec.ts.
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

/** Involve's row for one conversion, as `getConversionAll` sends it. */
function involveRow(id: string) {
  return {
    conversion_id: Number(id),
    conversion_status: 'approved',
    offer_id: 10,
    payout: 12.5,
    currency: 'THB',
  };
}

function build(
  options: {
    /** The IDs Involve holds; any other ID gets no row. */
    known?: string[];
    /** The IDs whose read fails at Involve (a 502). */
    failing?: string[];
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
  const known = new Set(options.known ?? []);
  const failing = new Set(options.failing ?? []);
  // Involve's conversions read, filtered by one conversion_id.
  const getConversionAll = jest.fn(
    async (
      _page: { page: number; limit: number },
      filter: { conversion_id: string },
    ) => {
      await tick();
      if (failing.has(filter.conversion_id)) {
        throw new Error('Request failed with status code 502');
      }
      return {
        data: {
          data: known.has(filter.conversion_id)
            ? [involveRow(filter.conversion_id)]
            : [],
          nextPage: false,
        },
      };
    },
  );
  const upsertFromAuthoritativePull = jest.fn(async () => {
    await tick();
    return null;
  });
  const jobService = new JobService(
    { getConversionAll } as never,
    { upsertFromAuthoritativePull } as never,
    {} as never,
  );
  const syncById = jest.spyOn(jobService, 'syncConversionByConversionId');
  const syncOptimise = jest.spyOn(jobService, 'syncOptimiseConversions');
  const reconcile = jest.spyOn(jobService, 'reconcileInvolveHistoricalCohorts');
  const adminActivity = {
    append: jest.fn(async (_entry: Record<string, unknown>) => undefined),
    appendRequired: jest.fn(async () => undefined),
  };
  const conversionModel = {
    aggregate: jest.fn(() => query([])),
    countDocuments: jest.fn(() => ({ exec: async () => 0 })),
  };
  const unused = {} as never;
  const service = new AdminMoneyOperationsService(
    operations as never,
    previews as never,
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
    operations,
    previews,
    getConversionAll,
    upsertFromAuthoritativePull,
    syncById,
    syncOptimise,
    reconcile,
    adminActivity,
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
    const ctx = build({ known: ['670041412', '671101377'] });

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
    const ctx = build({ known: ['670041412', '671101377'] });

    const answer = await apply(ctx, ['671101377', '670041412']);

    expect(answer).toMatchObject({
      results: [
        { conversion_id: '671101377', ok: true },
        { conversion_id: '670041412', ok: true },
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
    const ctx = build({ known: ['671101377'] });

    const answer = await apply(ctx, ['670041412', '671101377']);

    expect(answer).toMatchObject({
      results: [
        { conversion_id: '670041412', ok: false, reason: 'not_found' },
        { conversion_id: '671101377', ok: true },
      ],
      read: 1,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
    expect(ctx.upsertFromAuthoritativePull).toHaveBeenCalledTimes(1);
  });

  it('apply > given Involve fails for one ID > then that ID is its own read_failed row and the batch goes on', async () => {
    const ctx = build({
      known: ['670041412', '671101377'],
      failing: ['670041412'],
    });

    const answer = await apply(ctx, ['670041412', '671101377']);

    expect(answer).toMatchObject({
      results: [
        { conversion_id: '670041412', ok: false, reason: 'read_failed' },
        { conversion_id: '671101377', ok: true },
      ],
      read: 1,
    });
  });

  it('apply > writes one Platform activity entry with the actor, the reason and every ID', async () => {
    const ctx = build({ known: ['671101377'] });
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
      summary: 'Read 1 of 2 Involve conversion IDs again',
      metadata: {
        idempotency_key: idempotencyKey,
        reason: REASON,
        conversion_ids: ['670041412', '671101377'],
        subject_ids: ['670041412', '671101377'],
        result: {
          results: [
            { conversion_id: '670041412', ok: false, reason: 'not_found' },
            { conversion_id: '671101377', ok: true },
          ],
          read: 1,
        },
      },
    });
  });

  it('apply > given the same request id again > then the first answer is replayed and nothing is read twice', async () => {
    const ctx = build({ known: ['670041412', '671101377'] });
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

  it('apply > given the same request id for other IDs > then it is refused and those IDs are not read', async () => {
    const ctx = build({ known: ['670041412', '672000001'] });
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
    const ctx = build({ known: ['670041412', '672000001'] });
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
    const ctx = build({ known: ['670041412'] });

    const refusal = await refusalOf(
      apply(ctx, ['670041412'], { reason: 'checked   ' }),
    );

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect(ctx.getConversionAll).not.toHaveBeenCalled();
    expect(ctx.operations.docs).toHaveLength(0);
  });

  it('given a country-scoped admin > then the preview and the apply are refused in the head-office words', async () => {
    const ctx = build({ known: ['670041412'] });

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
    const ctx = build({ known: ['670041412'] });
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
      const ctx = build({ known: ['670041412'] });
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

  it('its ID batch reports an ID Involve does not hold on its own row, never a 500', async () => {
    const ctx = build({ known: ['671101377'] });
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
        { conversion_id: '670041412', ok: false, reason: 'not_found' },
        { conversion_id: '671101377', ok: true },
      ],
      synced: 1,
      operation_status: 'completed',
    });
    expect(idsRead(ctx)).toEqual(['670041412', '671101377']);
  });
});
