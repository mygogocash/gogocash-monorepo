import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  AdminMoneyOperationsService,
  MONEY_OPERATIONS_HQ_ONLY,
} from './admin-money-operations.service';

/**
 * #2889 — the safety properties of the admin money operations, proven against
 * fakes that enforce the two unique indexes the real collection declares
 * (`idempotency_key`, and `lock_key` while `running`). Mongo-backed specs are
 * skipped in lean CI, so these fakes are what keeps the duplicate and
 * concurrency guarantees under test on every run.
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

const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const USER_B = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const ACCOUNT = 'bbbbbbbbbbbbbbbbbbbbbbbb';

function heldRow(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    conversion_id: '4242',
    offer_id: 10,
    user_id: USER_A,
    payout: 12.3456,
    currency: 'THB',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    raw: { original_conversion_status: 'approved' },
    ...overrides,
  };
}

function build(
  options: {
    conversion?: Record<string, unknown> | null;
    account?: Record<string, unknown> | null;
    users?: Record<string, unknown>[];
    owner?: string | null;
    claimants?: string[];
    settled?: Array<{ userId: string }>;
    partnerRows?: Record<string, unknown>[];
    storedStatuses?: Record<string, string>;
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
    find: jest.fn((filter: Record<string, unknown>) => {
      if (filter.conversion_id && typeof filter.conversion_id === 'object') {
        return query(
          Object.entries(options.storedStatuses ?? {}).map(([id, status]) => ({
            conversion_id: id,
            conversion_status: status,
          })),
        );
      }
      return query(() => (conversion ? [conversion] : []));
    }),
    findOne: jest.fn(() => query(() => conversion)),
    aggregate: jest.fn(() => query([])),
  };
  const emptyCollection = {
    collection: { find: () => ({ toArray: async () => [] }) },
  };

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
  const conversionIngest = { recordQuarantineKeep: jest.fn(async () => true) };
  const jobService = {
    fetchInvolveConversionRange: jest.fn(async () => options.partnerRows ?? []),
    syncConversion: jest.fn(async () => {
      await tick();
      await tick();
      return { ingested: 3 };
    }),
  };
  const adminActivity = {
    append: jest.fn(async () => undefined),
    appendRequired: jest.fn(async () => undefined),
  };

  const service = new AdminMoneyOperationsService(
    operations as never,
    previews as never,
    conversionModel as never,
    emptyCollection as never,
    emptyCollection as never,
    userModel as never,
    myCashbackModel as never,
    withdrawModel as never,
    connection as never,
    adminService as never,
    conversionIngest as never,
    jobService as never,
    adminActivity as never,
  );

  return {
    service,
    operations,
    previews,
    adminService,
    conversionIngest,
    conversionModel,
    jobService,
    adminActivity,
    userModel,
    setConversion: (next: Record<string, unknown> | null) => {
      conversion = next;
    },
  };
}

let keySeq = 0;
const key = () => `idem-key-${String(++keySeq).padStart(8, '0')}`;
const REASON = 'Verified against the partner order export 2026-09-28';

describe('AdminMoneyOperationsService — held conversions', () => {
  it('lists held rows with evidence and exact per-currency totals', async () => {
    const { service } = build();
    const list = await service.listHeldConversions(HQ_ACCESS);
    expect(list.total).toBe(1);
    expect(list.list_kind).toBe('unclaimed');
    expect(list.flag_reasons).toEqual([
      'unmatched_attribution',
      'unattributed_manual_link',
    ]);
    expect(list.payout_by_currency).toEqual({ THB: '12.3456' });
    expect(list.rows[0]).toMatchObject({
      conversion_id: '4242',
      payout: '12.3456',
      flag_reason: 'unmatched_attribution',
      evidence: 'no_deeplink',
      release: { possible: true, restores_to: 'approved' },
      unclaimed: false,
      team_decision: { released: null, claim_attached: null },
    });
  });

  it('queries unmatched_attribution and unattributed_manual_link (#3108 Unclaimed)', async () => {
    const { service, conversionModel } = build();
    await service.listHeldConversions(HQ_ACCESS);
    expect(conversionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_status: 'quarantined',
        flag_reason: {
          $in: ['unmatched_attribution', 'unattributed_manual_link'],
        },
      }),
    );
  });

  it('marks untagged rows as unclaimed and points release at claim-attach', async () => {
    const { service } = build({
      conversion: heldRow({
        conversion_id: '787184292',
        flag_reason: 'unattributed_manual_link',
        user_id: undefined,
        aff_sub1: '',
      }),
    });
    const list = await service.listHeldConversions(HQ_ACCESS);
    expect(list.rows[0]).toMatchObject({
      conversion_id: '787184292',
      flag_reason: 'unattributed_manual_link',
      unclaimed: true,
      open_hold: false,
      release: { possible: false, refusal: 'use_claim_attach' },
    });
  });

  it('queries both unmatched_attribution and unattributed_manual_link (#3095)', async () => {
    const { service, conversionModel } = build();
    await service.listHeldConversions(HQ_ACCESS);
    expect(conversionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        conversion_status: 'quarantined',
        flag_reason: {
          $in: ['unmatched_attribution', 'unattributed_manual_link'],
        },
      }),
    );
  });

  it('is HQ-only', async () => {
    const { service } = build();
    await expect(service.listHeldConversions(COUNTRY_ACCESS)).rejects.toThrow(
      new ForbiddenException(MONEY_OPERATIONS_HQ_ONLY),
    );
  });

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
    );
    expect(operations.docs[0]).toMatchObject({
      status: 'completed',
      actor_id: ADMIN.id,
      reason: REASON,
      operation: 'held_conversion.release',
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
      heldRow({ conversion_status: 'approved', raw: { released_at: 'x' } }),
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
        }),
      }),
      session,
    );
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

  it('is switched off unless MYCASHBACK_ADJUDICATION_ENABLED is exactly true', async () => {
    const ctx = build();
    const { run } = await adjudicate(ctx);
    process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'TRUE';
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.userModel.updateOne).not.toHaveBeenCalled();
  });
});

describe('AdminMoneyOperationsService — Involve refresh from partner', () => {
  const ORIGINAL = process.env.INVOLVE_RECONCILIATION_ENABLED;
  afterEach(() => {
    if (ORIGINAL === undefined)
      delete process.env.INVOLVE_RECONCILIATION_ENABLED;
    else process.env.INVOLVE_RECONCILIATION_ENABLED = ORIGINAL;
  });

  const partnerRows = [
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
  ];
  const storedStatuses = {
    '1': 'pending',
    '2': 'pending',
    '3': 'pending',
    '4': 'quarantined',
    '5': 'pending',
  };

  it('previews what the partner would change, with exact money per currency', async () => {
    const { service, jobService } = build({ partnerRows, storedStatuses });
    const preview = await service.previewInvolveRefresh(
      { cohort: '2026-08' },
      ADMIN,
      HQ_ACCESS,
    );
    expect(jobService.fetchInvolveConversionRange).toHaveBeenCalledWith({
      start_date: '2026-08-01',
      end_date: '2026-08-31',
    });
    expect(jobService.syncConversion).not.toHaveBeenCalled();
    expect(preview.summary).toMatchObject({
      partner_rows: 6,
      unchanged: 1,
      new_rows: 1,
      held_rows: 1,
      transitions: {
        // #3107: paid stays distinct from approved in transition keys.
        'pending→paid': { count: 1, payout_by_currency: { THB: '0.1' } },
        'pending→approved': { count: 1, payout_by_currency: { THB: '0.2' } },
        'pending→rejected': { count: 1, payout_by_currency: { THB: '5' } },
      },
      newly_approved: {
        // Partner settled for ops preview: approved + paid (Confirmed).
        count: 3,
        payout_by_currency: { THB: '0.3', USD: '7' },
      },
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

  async function refresh(ctx: ReturnType<typeof build>, actor = ADMIN) {
    const preview = await ctx.service.previewInvolveRefresh(
      { cohort: '2026-08' },
      actor,
      HQ_ACCESS,
    );
    return (idem = key()) =>
      ctx.service.applyInvolveRefresh(
        {
          cohort: '2026-08',
          reason: REASON,
          confirm: true,
          preview_token: preview.preview_token,
          idempotency_key: idem,
        },
        actor,
        HQ_ACCESS,
      );
  }

  it('applies through the existing cohort sync once, with before/after audit', async () => {
    const ctx = build({ partnerRows, storedStatuses });
    const run = await refresh(ctx);
    const result = await run();
    expect(result).toMatchObject({
      cohort: '2026-08',
      ingested: 3,
      operation_status: 'completed',
    });
    expect(ctx.jobService.syncConversion).toHaveBeenCalledWith(undefined, {
      start_date: '2026-08-01',
      end_date: '2026-08-31',
    });
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.partner_refresh',
        entity_id: '2026-08',
        metadata: expect.objectContaining({
          reason: REASON,
          before: expect.any(Object),
          after: expect.any(Object),
        }),
      }),
    );
  });

  it('replays a duplicate and refuses a concurrent second run for the same month', async () => {
    const ctx = build({ partnerRows, storedStatuses });
    const run = await refresh(ctx);
    const idem = key();
    await run(idem);
    await expect(run(idem)).resolves.toMatchObject({ replayed: true });
    expect(ctx.jobService.syncConversion).toHaveBeenCalledTimes(1);

    const runB = await refresh(ctx, OTHER_ADMIN);
    const results = await Promise.allSettled([run(key()), runB(key())]);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(ctx.jobService.syncConversion).toHaveBeenCalledTimes(2);
  });

  it('takes over a lock left by a crashed run after 30 minutes', async () => {
    const ctx = build({ partnerRows, storedStatuses });
    ctx.operations.docs.push({
      idempotency_key: 'crashed-run-key-0001',
      operation: 'involve.refresh',
      lock_key: 'involve:2026-08',
      status: 'running',
      actor_id: ADMIN.id,
      started_at: new Date(Date.now() - 31 * 60 * 1000),
    });
    const run = await refresh(ctx);
    await expect(run()).resolves.toMatchObject({
      operation_status: 'completed',
    });
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'abandoned' });
  });

  it('honours the INVOLVE_RECONCILIATION_ENABLED=false kill switch', async () => {
    const ctx = build({ partnerRows, storedStatuses });
    const run = await refresh(ctx);
    process.env.INVOLVE_RECONCILIATION_ENABLED = 'false';
    await expect(run()).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.jobService.syncConversion).not.toHaveBeenCalled();
  });
});
