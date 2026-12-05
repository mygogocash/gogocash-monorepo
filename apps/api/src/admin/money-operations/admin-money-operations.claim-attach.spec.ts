import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsService } from './admin-money-operations.service';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';

/**
 * #3103 — claim-attach as an admin money operation: attach the member who
 * filed a missing-order claim to one held `unattributed_manual_link` Involve
 * conversion. This changes who a partner order is credited to.
 *
 * The attach mechanism and its fences are covered in
 * src/involve/conversion-claim-attach*.spec.ts. This pins the operator layer:
 * HQ only, preview first and by the same admin, the confirm fields, one run
 * per conversion, an idempotent replay, a stale preview refused, and the
 * audit with actor, before, after and reason.
 */

// #5862 R-L2: an order nobody claimed is attached by a Super Admin only, so
// the admins of the cases below are Super Admins; the Admin rank (approver,
// the route's floor) is pinned on its own at the end.
const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co', role: 'superadmin' };
const OTHER_ADMIN = {
  id: 'admin-2',
  label: 'other@gogocash.co',
  role: 'superadmin',
};
const APPROVER = {
  id: 'admin-3',
  label: 'approver@gogocash.co',
  role: 'approver',
};
const NO_CLAIM_REFUSAL = {
  code: 'CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN',
  message:
    'No missing-order claim names this order, so only a Super Admin can attach a member to it. Nothing was attached.',
};
const COUNTRY_ACCESS = {
  ...HQ_ACCESS,
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const REASON =
  'Owner decision 2 Oct 2026 (#3103): the member claim for order 9000000000003516';
const STATE_HASH = 'a'.repeat(64);
const CHANGE = {
  before: {
    conversion_status: 'quarantined',
    flag_reason: 'unattributed_manual_link',
    flagged: true,
    user_id: null,
    attribution_source: null,
    market: null,
  },
  after: {
    conversion_status: 'approved',
    flag_reason: 'unattributed_manual_link',
    flagged: false,
    user_id: USER_ID,
    attribution_source: 'member_claim',
    market: 'TH',
  },
};

const ORDER = '9000000000003516';
const CLAIM_1 = '65a000000000000000000001';
const CLAIM_2 = '65a000000000000000000002';
/** The held Involve row the claim fence reads: its order number is in adv_sub2. */
const HELD_ROW = {
  conversion_id: 900003516,
  source: 'involve',
  merchant_id: 1,
  adv_sub2: ORDER,
};

/** The same digits as full-width characters, as a phone keyboard types them. */
function fullWidth(digits: string): string {
  return [...digits]
    .map((ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0))
    .join('');
}

/** A `missionorders` claim as the fence's claim read returns it. */
function claimDoc(
  id: string,
  userId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    user_id: userId,
    order_id: ORDER,
    status: 'pending',
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 4648,
      name: 'Lazada Talent',
    },
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    ...overrides,
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function query<T>(resolve: () => T) {
  const q = {
    select: () => q,
    sort: () => q,
    skip: () => q,
    limit: () => q,
    maxTimeMS: () => q,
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
    if (condition && typeof condition === 'object' && '$lt' in condition) {
      return value instanceof Date && value < (condition.$lt as Date);
    }
    return value === condition;
  });
}

/** A collection with the unique indexes the real schema declares. */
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

type AttachInput = {
  userId: string;
  reviewedBy: string;
  reason: string;
  orderId: string;
  idempotencyKey: string;
  verifyStateHash: (hash: string) => boolean;
  audit: (change: typeof CHANGE, session: undefined) => Promise<void>;
};

function build(
  options: {
    preview?: Record<string, unknown>;
    /** The state hash the attach sees now. */
    currentHash?: string;
    attachResult?: Record<string, unknown>;
    /** The conversion row the claim fence reads (HELD_ROW by default). */
    row?: Record<string, unknown> | null;
    /** The missing-order claims the fence reads on each call. */
    claims?: Record<string, unknown>[];
    /** Makes the claim read fail. */
    claimsError?: Error;
  } = {},
) {
  let claims = options.claims ?? [];
  const conversionModel = {
    findOne: jest.fn((_filter: Record<string, unknown>) =>
      query(() => (options.row === undefined ? HELD_ROW : options.row)),
    ),
  };
  const claimModel = {
    find: jest.fn((_filter: Record<string, unknown>) =>
      query(() => {
        if (options.claimsError) throw options.claimsError;
        return claims;
      }),
    ),
    setClaims: (next: Record<string, unknown>[]) => {
      claims = next;
    },
  };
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
  const conversionIngest = {
    previewClaimAttach: jest.fn(
      async () =>
        options.preview ?? {
          attachable: true,
          conversion_id: '900003516',
          user_id: USER_ID,
          restored_status: 'approved',
          evidence: { offer_id: 4648, currency: 'THB', payout: 30.5 },
          state_hash: STATE_HASH,
          ...CHANGE,
        },
    ),
    attachClaimMemberToUnattributedConversion: jest.fn(
      async (_conversionId: string, input: AttachInput) => {
        await tick();
        await tick();
        if (!input.verifyStateHash(options.currentHash ?? STATE_HASH)) {
          return { attached: false, reason: 'preview_stale' };
        }
        const result = options.attachResult ?? {
          attached: true,
          replayed: false,
          conversion_id: '900003516',
          user_id: USER_ID,
          restored_status: 'approved',
        };
        if (result.attached === true) await input.audit(CHANGE, undefined);
        return result;
      },
    ),
  };
  const adminActivity = {
    append: jest.fn(async () => undefined),
    appendRequired: jest.fn(async () => undefined),
  };
  const unused = {} as never;
  const service = new AdminMoneyOperationsService(
    new MongoAdminMoneyOperationsAdapter(
      operations as never,
      previews as never,
      conversionModel as never,
      claimModel as never,
    ),
    conversionModel as never,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    conversionIngest as never,
    unused,
    adminActivity as never,
  );
  return {
    service,
    operations,
    previews,
    conversionIngest,
    adminActivity,
    conversionModel,
    claimModel,
  };
}

const PARAMS = {
  conversion_id: '900003516',
  user_id: USER_ID,
  order_id: '9000000000003516',
};

let keySeq = 0;
const key = () => `claim-attach-key-${String(++keySeq).padStart(8, '0')}`;

async function previewToken(ctx: ReturnType<typeof build>, actor = ADMIN) {
  const preview = (await ctx.service.previewClaimAttach(
    PARAMS,
    actor,
    HQ_ACCESS,
  )) as { preview_token: string };
  return preview.preview_token;
}

function confirm(token: string, idempotencyKey = key()) {
  return {
    ...PARAMS,
    reason: REASON,
    confirm: true as const,
    preview_token: token,
    idempotency_key: idempotencyKey,
  };
}

describe('claim-attach money operation (#3103)', () => {
  it('is HQ-only, for the preview and the apply', async () => {
    const ctx = build();
    await expect(
      ctx.service.previewClaimAttach(PARAMS, ADMIN, COUNTRY_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      ctx.service.claimAttach(confirm('t'.repeat(32)), ADMIN, COUNTRY_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.conversionIngest.previewClaimAttach).not.toHaveBeenCalled();
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.conversionModel.findOne).not.toHaveBeenCalled();
    expect(ctx.claimModel.find).not.toHaveBeenCalled();
  });

  it('previews what changes and stores the state the admin saw', async () => {
    const ctx = build();

    const preview = (await ctx.service.previewClaimAttach(
      PARAMS,
      ADMIN,
      HQ_ACCESS,
    )) as Record<string, unknown>;

    expect(ctx.conversionIngest.previewClaimAttach).toHaveBeenCalledWith(
      '900003516',
      USER_ID,
    );
    expect(preview.preview_token).toEqual(expect.any(String));
    expect(preview.summary).toMatchObject({
      attachable: true,
      order_id: '9000000000003516',
      payout: '30.5',
      before: { conversion_status: 'quarantined', user_id: null },
      after: { conversion_status: 'approved', user_id: USER_ID },
      evidence_kind: 'no_claim',
      order_numbers: [ORDER],
      claims: [],
    });
    expect(preview.summary).not.toHaveProperty('state_hash');
    expect(ctx.previews.docs).toHaveLength(1);
    expect(ctx.previews.docs[0]).toMatchObject({
      kind: 'conversion.claim_attach',
      actor_id: ADMIN.id,
      state_hash: createHash('sha256')
        .update(
          JSON.stringify({
            claims: [],
            order_numbers: [ORDER],
            row: STATE_HASH,
          }),
        )
        .digest('hex'),
    });
  });

  it('answers a refusal without a preview to confirm', async () => {
    const ctx = build({
      preview: {
        attachable: false,
        conversion_id: '900003516',
        reason: 'already_attached_other_user',
        user_id: OTHER_USER_ID,
      },
    });

    await expect(
      ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: {
        ...PARAMS,
        attachable: false,
        refusal: 'already_attached_other_user',
        attached_user_id: OTHER_USER_ID,
      },
    });
    expect(ctx.previews.docs).toHaveLength(0);
  });

  it.each(['not_found', 'user_not_found'])(
    'answers 404 for %s',
    async (reason) => {
      const ctx = build({
        preview: { attachable: false, conversion_id: '900003516', reason },
      });
      await expect(
        ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
    },
  );

  it('rejects a malformed request before reading anything', async () => {
    const ctx = build();
    for (const bad of [
      { ...PARAMS, conversion_id: '900003516; drop' },
      { ...PARAMS, user_id: 'user_id:guest' },
      { ...PARAMS, order_id: ' ' },
    ]) {
      await expect(
        ctx.service.previewClaimAttach(bad, ADMIN, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(ctx.conversionIngest.previewClaimAttach).not.toHaveBeenCalled();
  });

  it('attaches with the previewed state and audits actor, before, after and reason', async () => {
    const ctx = build();
    const token = await previewToken(ctx);
    const idempotencyKey = key();

    const result = await ctx.service.claimAttach(
      confirm(token, idempotencyKey),
      ADMIN,
      HQ_ACCESS,
    );

    expect(result).toEqual({
      attached: true,
      conversion_id: '900003516',
      user_id: USER_ID,
      restored_status: 'approved',
      operation_status: 'completed',
      idempotency_key: idempotencyKey,
      replayed: false,
    });
    const call = ctx.conversionIngest.attachClaimMemberToUnattributedConversion
      .mock.calls[0] as unknown as [string, AttachInput];
    expect(call[0]).toBe('900003516');
    expect(call[1]).toMatchObject({
      userId: USER_ID,
      reviewedBy: ADMIN.label,
      reason: REASON,
      orderId: '9000000000003516',
      idempotencyKey,
    });
    // The attach checks the state against exactly the previewed one.
    expect(call[1].verifyStateHash(STATE_HASH)).toBe(true);
    expect(call[1].verifyStateHash('b'.repeat(64))).toBe(false);

    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      {
        actor_type: 'admin',
        actor_id: ADMIN.id,
        actor_label: ADMIN.label,
        action: 'conversion.claim_attach',
        entity_type: 'conversion',
        entity_id: '900003516',
        summary: expect.stringContaining(USER_ID),
        metadata: {
          idempotency_key: idempotencyKey,
          reason: REASON,
          order_id: '9000000000003516',
          subject_ids: [USER_ID],
          before: CHANGE.before,
          after: CHANGE.after,
          evidence_kind: 'no_claim',
          claim_ids: [],
        },
      },
      undefined,
    );
    expect(ctx.operations.docs[0]).toMatchObject({
      operation: 'conversion.claim_attach',
      lock_key: 'claim_attach:900003516',
      status: 'completed',
      actor_id: ADMIN.id,
      reason: REASON,
      before: CHANGE.before,
      after: CHANGE.after,
    });
  });

  it('replays the first answer for the same idempotency key and attaches once', async () => {
    const ctx = build();
    const token = await previewToken(ctx);
    const body = confirm(token);

    await ctx.service.claimAttach(body, ADMIN, HQ_ACCESS);
    const again = await ctx.service.claimAttach(body, ADMIN, HQ_ACCESS);

    expect(again).toMatchObject({ attached: true, replayed: true });
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledTimes(1);
  });

  it('runs one attach per conversion at a time', async () => {
    const ctx = build();
    const first = await previewToken(ctx);
    const second = await previewToken(ctx);

    const results = await Promise.allSettled([
      ctx.service.claimAttach(confirm(first), ADMIN, HQ_ACCESS),
      ctx.service.claimAttach(confirm(second), ADMIN, HQ_ACCESS),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as
      PromiseRejectedResult | undefined;
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).toHaveBeenCalledTimes(1);
  });

  it('needs a preview this admin made for this exact request', async () => {
    const ctx = build();
    const token = await previewToken(ctx, OTHER_ADMIN);

    await expect(
      ctx.service.claimAttach(confirm(token), ADMIN, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      ctx.service.claimAttach(
        { ...confirm(await previewToken(ctx)), user_id: OTHER_USER_ID },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).not.toHaveBeenCalled();
  });

  it('refuses without confirm: true or a real reason', async () => {
    const ctx = build();
    const token = await previewToken(ctx);

    await expect(
      ctx.service.claimAttach(
        { ...confirm(token), confirm: false as unknown as true },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      ctx.service.claimAttach(
        { ...confirm(token), reason: 'ok' },
        ADMIN,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).not.toHaveBeenCalled();
  });

  // #5211 review L4: runApply ends a stale cut run for its own request id
  // too, so an attach cut by a deploy does not say "still running" for ever.
  it('given an attach cut part-way > then its own request id says still running until the run is 30 minutes old, then failed earlier, and nothing is attached again under it (#5211 review L4)', async () => {
    const ctx = build();
    const token = await previewToken(ctx);
    const body = confirm(token);
    const attach =
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion;
    // The first process dies inside the attach.
    attach.mockImplementationOnce(() => new Promise<never>(() => {}));
    void ctx.service.claimAttach(body, ADMIN, HQ_ACCESS);
    for (let i = 0; i < 200 && attach.mock.calls.length === 0; i += 1) {
      await tick();
    }
    expect(attach).toHaveBeenCalledTimes(1);
    expect(ctx.operations.docs[0]).toMatchObject({
      idempotency_key: body.idempotency_key,
      status: 'running',
    });

    ctx.operations.docs[0].started_at = new Date(Date.now() - 29 * 60 * 1000);
    await expect(
      ctx.service.claimAttach(body, ADMIN, HQ_ACCESS),
    ).rejects.toMatchObject({
      response: { code: 'OPERATION_IN_PROGRESS' },
    });

    ctx.operations.docs[0].started_at = new Date(Date.now() - 31 * 60 * 1000);
    await expect(
      ctx.service.claimAttach(body, ADMIN, COUNTRY_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.operations.docs[0]).toMatchObject({ status: 'running' });

    // #5211 follow-up L1: the attach may have committed before the cut, so
    // the words do not say it failed.
    await expect(
      ctx.service.claimAttach(body, ADMIN, HQ_ACCESS),
    ).rejects.toMatchObject({
      response: {
        code: 'OPERATION_FAILED_EARLIER',
        message: expect.stringContaining('may already have been applied'),
      },
    });
    expect(ctx.operations.docs[0]).toMatchObject({
      status: 'abandoned',
      error: 'lock expired',
    });
    expect(attach).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('refuses with 409 when the row or member changed since the preview', async () => {
    const ctx = build({ currentHash: 'c'.repeat(64) });
    const token = await previewToken(ctx);
    const idempotencyKey = key();

    await expect(
      ctx.service.claimAttach(confirm(token, idempotencyKey), ADMIN, HQ_ACCESS),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PREVIEW_STALE' }),
    });
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(ctx.operations.docs[0]).toMatchObject({
      idempotency_key: idempotencyKey,
      status: 'failed',
    });
  });

  it('records a refusal as a refused operation with its reason', async () => {
    const ctx = build({
      attachResult: {
        attached: false,
        reason: 'already_has_member',
        user_id: OTHER_USER_ID,
      },
    });
    const token = await previewToken(ctx);

    await expect(
      ctx.service.claimAttach(confirm(token), ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({
      attached: false,
      reason: 'already_has_member',
      attached_user_id: OTHER_USER_ID,
      operation_status: 'refused',
    });
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.claim_attach_refused',
        entity_id: '900003516',
        metadata: expect.objectContaining({
          refusal: 'already_has_member',
          reason: REASON,
        }),
      }),
    );
  });
});

describe('claim-attach claim fence (#3108 slice 3)', () => {
  it('previews an own claim and names it as the evidence', async () => {
    const ctx = build({ claims: [claimDoc(CLAIM_1, USER_ID)] });

    const preview = (await ctx.service.previewClaimAttach(
      PARAMS,
      ADMIN,
      HQ_ACCESS,
    )) as { preview_token: string; summary: Record<string, unknown> };

    expect(preview.preview_token).toEqual(expect.any(String));
    expect(preview.summary).toMatchObject({
      evidence_kind: 'member_claim',
      order_numbers: [ORDER],
      claims: [
        expect.objectContaining({ claim_id: CLAIM_1, user_id: USER_ID }),
      ],
    });
    expect(ctx.claimModel.find).toHaveBeenCalledWith({
      status: { $ne: 'rejected' },
    });
    expect(ctx.conversionModel.findOne).toHaveBeenCalledWith({
      conversion_id: '900003516',
      source: { $in: ['involve', null] },
    });
    expect(ctx.previews.docs).toHaveLength(1);
  });

  it('matches a slash order number on the row to the member claim, folded to upper case', async () => {
    const ctx = build({
      row: { ...HELD_ROW, adv_sub2: 'TH-2208/77889' },
      claims: [claimDoc(CLAIM_1, USER_ID, { order_id: 'th-2208/77889' })],
    });

    const preview = (await ctx.service.previewClaimAttach(
      { ...PARAMS, order_id: 'TH-2208/77889' },
      ADMIN,
      HQ_ACCESS,
    )) as { preview_token: string; summary: Record<string, unknown> };

    expect(preview.preview_token).toEqual(expect.any(String));
    expect(preview.summary).toMatchObject({
      attachable: true,
      evidence_kind: 'member_claim',
      order_numbers: ['TH-2208/77889'],
      claims: [
        expect.objectContaining({
          claim_id: CLAIM_1,
          user_id: USER_ID,
          order_number: 'TH-2208/77889',
        }),
      ],
    });
    expect(ctx.previews.docs).toHaveLength(1);
  });

  it('refuses when two members claimed the order, with no preview to confirm', async () => {
    const ctx = build({
      claims: [claimDoc(CLAIM_1, USER_ID), claimDoc(CLAIM_2, OTHER_USER_ID)],
    });

    await expect(
      ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: expect.objectContaining({
        attachable: false,
        refusal: 'claims_conflict',
      }),
    });
    expect(ctx.previews.docs).toHaveLength(0);
  });

  it('refuses an order another member claimed, also when that claim types the number full-width', async () => {
    const plain = build({ claims: [claimDoc(CLAIM_2, OTHER_USER_ID)] });
    const typed = build({
      claims: [
        claimDoc(CLAIM_2, OTHER_USER_ID, { order_id: `${fullWidth(ORDER)} ` }),
      ],
    });

    for (const ctx of [plain, typed]) {
      await expect(
        ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
      ).resolves.toEqual({
        summary: expect.objectContaining({
          attachable: false,
          refusal: 'claimed_by_other_member',
        }),
      });
      expect(ctx.previews.docs).toHaveLength(0);
    }
  });

  it('counts a claim whose member id is stored upper case and padded', async () => {
    const paddedOther = ` ${OTHER_USER_ID.toUpperCase()} `;
    const otherOnly = build({ claims: [claimDoc(CLAIM_2, paddedOther)] });

    await expect(
      otherOnly.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: expect.objectContaining({
        attachable: false,
        refusal: 'claimed_by_other_member',
      }),
    });

    const twoMembers = build({
      claims: [claimDoc(CLAIM_1, USER_ID), claimDoc(CLAIM_2, paddedOther)],
    });

    await expect(
      twoMembers.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: expect.objectContaining({
        attachable: false,
        refusal: 'claims_conflict',
      }),
    });
  });

  it('lets the attach through when the other member claim was rejected', async () => {
    const ctx = build({
      claims: [claimDoc(CLAIM_2, OTHER_USER_ID, { status: 'rejected' })],
    });

    const preview = (await ctx.service.previewClaimAttach(
      PARAMS,
      ADMIN,
      HQ_ACCESS,
    )) as { summary: Record<string, unknown> };

    expect(preview.summary).toMatchObject({
      attachable: true,
      evidence_kind: 'no_claim',
      claims: [],
    });
    expect(ctx.previews.docs).toHaveLength(1);
  });

  it('refuses an order number that is not on the order, and a row that names no order number', async () => {
    const wrongNumber = build();
    const noNumber = build({
      row: { conversion_id: 900003516, source: 'involve', merchant_id: 1 },
    });

    await expect(
      wrongNumber.service.previewClaimAttach(
        { ...PARAMS, order_id: '1234567890' },
        ADMIN,
        HQ_ACCESS,
      ),
    ).resolves.toEqual({
      summary: expect.objectContaining({
        attachable: false,
        refusal: 'order_number_not_on_order',
      }),
    });
    await expect(
      noNumber.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: expect.objectContaining({
        attachable: false,
        refusal: 'no_order_number',
      }),
    });
  });

  it('refuses when the claims cannot be read, or when there are more than 5,000', async () => {
    const failed = build({ claimsError: new Error('read timeout') });
    const capped = build({
      claims: Array.from({ length: 5001 }, (_, i) =>
        claimDoc(`65b${String(i).padStart(21, '0')}`, OTHER_USER_ID),
      ),
    });

    for (const ctx of [failed, capped]) {
      await expect(
        ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
      ).resolves.toEqual({
        summary: expect.objectContaining({
          attachable: false,
          refusal: 'claims_unreadable',
        }),
      });
    }
  });

  it('refuses at apply when another member claimed the order after the preview', async () => {
    const ctx = build();
    const token = await previewToken(ctx);
    ctx.claimModel.setClaims([claimDoc(CLAIM_2, OTHER_USER_ID)]);
    const idempotencyKey = key();

    await expect(
      ctx.service.claimAttach(confirm(token, idempotencyKey), ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({
      attached: false,
      reason: 'claimed_by_other_member',
      operation_status: 'refused',
    });
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'conversion.claim_attach_refused',
        entity_id: '900003516',
        metadata: expect.objectContaining({
          refusal: 'claimed_by_other_member',
          claim_ids: [CLAIM_2],
        }),
      }),
    );
  });

  it('refuses with 409 when a claim appeared after the preview, even one for the attaching member', async () => {
    const ctx = build();
    const token = await previewToken(ctx);
    ctx.claimModel.setClaims([claimDoc(CLAIM_1, USER_ID)]);

    await expect(
      ctx.service.claimAttach(confirm(token), ADMIN, HQ_ACCESS),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PREVIEW_STALE' }),
    });
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it('attaches on the own claim and audits the claim ids and the evidence kind', async () => {
    const ctx = build({ claims: [claimDoc(CLAIM_1, USER_ID)] });
    const token = await previewToken(ctx);

    await expect(
      ctx.service.claimAttach(confirm(token), ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({ attached: true, operation_status: 'completed' });
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          evidence_kind: 'member_claim',
          claim_ids: [CLAIM_1],
        }),
      }),
      undefined,
    );
  });

  it('lets the one member who filed two claims attach, as member_claim with both claim ids', async () => {
    const ctx = build({
      claims: [
        claimDoc(CLAIM_1, USER_ID),
        claimDoc(CLAIM_2, USER_ID, {
          createdAt: new Date('2026-10-02T00:00:00.000Z'),
        }),
      ],
    });

    const preview = (await ctx.service.previewClaimAttach(
      PARAMS,
      ADMIN,
      HQ_ACCESS,
    )) as { preview_token: string; summary: Record<string, unknown> };

    expect(preview.summary).toMatchObject({
      attachable: true,
      evidence_kind: 'member_claim',
      claims: [
        expect.objectContaining({ claim_id: CLAIM_1 }),
        expect.objectContaining({ claim_id: CLAIM_2 }),
      ],
    });
    expect(ctx.previews.docs).toHaveLength(1);

    await expect(
      ctx.service.claimAttach(confirm(preview.preview_token), ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({ attached: true, operation_status: 'completed' });
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          evidence_kind: 'member_claim',
          claim_ids: [CLAIM_1, CLAIM_2],
        }),
      }),
      undefined,
    );
  });

  it('answers the ingest refusal order_compensated before any claim is read', async () => {
    const ctx = build({
      preview: {
        attachable: false,
        conversion_id: '900003516',
        reason: 'order_compensated',
      },
    });

    await expect(
      ctx.service.previewClaimAttach(PARAMS, ADMIN, HQ_ACCESS),
    ).resolves.toEqual({
      summary: { ...PARAMS, attachable: false, refusal: 'order_compensated' },
    });
    expect(ctx.claimModel.find).not.toHaveBeenCalled();
  });
});

describe('claim-attach with no claim needs a Super Admin (#5862 R-L2)', () => {
  it.each([
    ['an Admin (approver)', APPROVER],
    [
      'a custom role holding conversion:manage',
      { id: 'admin-4', label: 'lead@gogocash.co', role: 'ops_lead' },
    ],
    [
      'the Accountant',
      { id: 'admin-5', label: 'acc@gogocash.co', role: 'accountant' },
    ],
    ['an admin whose token names no role', { id: 'admin-6', label: 'x' }],
  ])(
    'given %s and an order nobody claimed > then the preview is refused with 403 CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN, and no preview is saved',
    async (_who, actor) => {
      const ctx = build();

      const refusal = await ctx.service
        .previewClaimAttach(PARAMS, actor, HQ_ACCESS)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getStatus()).toBe(403);
      expect((refusal as ForbiddenException).getResponse()).toEqual(
        NO_CLAIM_REFUSAL,
      );
      expect(ctx.previews.docs).toHaveLength(0);
    },
  );

  it("given an Admin whose preview had the member's own claim, and the claim gone at apply > then the apply is refused with 403 before anything is attached", async () => {
    const ctx = build({ claims: [claimDoc(CLAIM_1, USER_ID)] });
    const token = await previewToken(ctx, APPROVER);
    ctx.claimModel.setClaims([]);

    const refusal = await ctx.service
      .claimAttach(confirm(token), APPROVER, HQ_ACCESS)
      .catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect((refusal as ForbiddenException).getResponse()).toEqual(
      NO_CLAIM_REFUSAL,
    );
    expect(
      ctx.conversionIngest.attachClaimMemberToUnattributedConversion,
    ).not.toHaveBeenCalled();
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
  });

  it("given an Admin and the member's own claim > then the preview and the attach go through as before", async () => {
    const ctx = build({ claims: [claimDoc(CLAIM_1, USER_ID)] });
    const token = await previewToken(ctx, APPROVER);

    await expect(
      ctx.service.claimAttach(confirm(token), APPROVER, HQ_ACCESS),
    ).resolves.toMatchObject({ attached: true, operation_status: 'completed' });
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: APPROVER.id,
        metadata: expect.objectContaining({
          evidence_kind: 'member_claim',
          claim_ids: [CLAIM_1],
        }),
      }),
      undefined,
    );
  });

  it("given an Admin and an order another member claimed > then the fence's own refusal answers, as before", async () => {
    const ctx = build({ claims: [claimDoc(CLAIM_2, OTHER_USER_ID)] });

    await expect(
      ctx.service.previewClaimAttach(PARAMS, APPROVER, HQ_ACCESS),
    ).resolves.toMatchObject({
      summary: { attachable: false, refusal: 'claimed_by_other_member' },
    });
  });

  it('given a Super Admin and an order nobody claimed > then it previews and attaches, recorded as no_claim', async () => {
    const ctx = build();
    const token = await previewToken(ctx, ADMIN);

    await expect(
      ctx.service.claimAttach(confirm(token), ADMIN, HQ_ACCESS),
    ).resolves.toMatchObject({ attached: true, operation_status: 'completed' });
    expect(ctx.adminActivity.appendRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ evidence_kind: 'no_claim' }),
      }),
      undefined,
    );
  });
});
