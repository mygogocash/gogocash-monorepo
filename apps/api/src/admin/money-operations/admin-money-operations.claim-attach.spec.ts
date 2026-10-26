import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { AdminMoneyOperationsService } from './admin-money-operations.service';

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

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const OTHER_ADMIN = { id: 'admin-2', label: 'other@gogocash.co' };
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

const tick = () => new Promise((resolve) => setImmediate(resolve));

function query<T>(resolve: () => T) {
  const q = {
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
    operations as never,
    previews as never,
    unused,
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
  return { service, operations, previews, conversionIngest, adminActivity };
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
    });
    expect(preview.summary).not.toHaveProperty('state_hash');
    expect(ctx.previews.docs).toHaveLength(1);
    expect(ctx.previews.docs[0]).toMatchObject({
      kind: 'conversion.claim_attach',
      actor_id: ADMIN.id,
      state_hash: createHash('sha256')
        .update(JSON.stringify(STATE_HASH))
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
