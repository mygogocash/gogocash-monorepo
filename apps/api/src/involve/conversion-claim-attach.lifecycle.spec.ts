import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/**
 * Claim-attach against the REAL conversion lifecycle on its pre-task-v2
 * (legacy) path, which is what production runs (#3103).
 *
 * The unit spec mocks the lifecycle; this one proves the write-once identity
 * rules agree with the design: the attach backfills `user_id` and
 * `attribution_source` once, later untagged Involve re-reads leave the member
 * credited, and no second member can be attached.
 *
 * The conversions collection is a small in-memory stand-in that understands
 * exactly the filters these paths send and throws on anything else.
 */
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  // Mongoose casts `conversion_id: '900003516'` to the schema's number.
  return String(left) === String(right);
}

// A dotted key reads into embedded documents, as Mongo does (#5185 review
// round 1: the release's write guard pins `raw.original_conversion_status`).
function valueAt(doc: Doc, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === 'object' ? (node as Doc)[part] : undefined,
      doc,
    );
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Doc[]).every((part) => matches(doc, part));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    const value = valueAt(doc, key);
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        if (operator === '$exists') return (value !== undefined) === operand;
        // Mongo's `$ne` also matches a document without the field.
        if (operator === '$ne') {
          return operand === null
            ? value !== undefined && value !== null
            : value === undefined || !same(value, operand);
        }
        if (operator === '$in') {
          return (operand as unknown[]).some((option) =>
            option === null
              ? value === undefined || value === null
              : same(value, option),
          );
        }
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return value !== undefined && same(value, condition);
  });
}

// A copy per read, as Mongo returns. Not structuredClone: that turns an
// ObjectId into a plain object.
function copy(doc: Doc): Doc {
  const raw = doc.raw;
  return raw && typeof raw === 'object'
    ? { ...doc, raw: { ...(raw as Doc) } }
    : { ...doc };
}

function memoryConversions(initial: Doc[]) {
  const docs = initial.map((doc) => copy(doc));
  const find = (filter: Doc) => docs.find((doc) => matches(doc, filter));
  return {
    docs,
    model: {
      findOne: jest.fn((filter: Doc) => {
        const found = find(filter);
        return queryReturning(found ? copy(found) : null);
      }),
      countDocuments: jest.fn((filter: Doc) =>
        queryReturning(docs.filter((doc) => matches(doc, filter)).length),
      ),
      findOneAndUpdate: jest.fn(
        async (filter: Doc, update: { $set?: Doc }, options?: Doc) => {
          const found = find(filter);
          if (!found) {
            if (options?.upsert) throw new Error('unexpected upsert');
            return null;
          }
          Object.assign(found, update.$set ?? {});
          return copy(found);
        },
      ),
      updateOne: jest.fn(),
    },
  };
}

const HELD_ROW: Doc = {
  _id: new Types.ObjectId(),
  conversion_id: 900003516,
  source: 'involve',
  provider_account: 'default',
  conversion_status: 'quarantined',
  flag_reason: 'unattributed_manual_link',
  flagged: true,
  offer_id: 4648,
  merchant_id: 1,
  offer_name: 'Lazada Talent TH',
  aff_sub1: '',
  currency: 'THB',
  sale_amount: 1000,
  payout: 30,
  datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
  raw: { original_conversion_status: 'approved' },
};

function build() {
  const store = memoryConversions([HELD_ROW]);
  const quarantineModel = { updateOne: jest.fn().mockResolvedValue({}) };
  const lifecycle = new QuestConversionLifecycleService(
    { collection: jest.fn() } as never,
    new MongoConversionLifecycleAdapter(
      store.model as never,
      { create: jest.fn() } as never,
      quarantineModel as never,
      { create: jest.fn() } as never,
      { collection: jest.fn() } as never,
    ),
    {
      durableJournalRequired: jest.fn().mockResolvedValue(false),
      assertReady: jest.fn(),
    } as never,
    { freezeMatchingInSession: jest.fn() } as never,
  );
  const users = {
    [USER_ID]: { _id: new Types.ObjectId(USER_ID), market: 'TH' },
    [OTHER_USER_ID]: { _id: new Types.ObjectId(OTHER_USER_ID), market: 'TH' },
  } as Record<string, Doc>;
  const offerModel = {
    findOne: jest.fn((filter: Doc) =>
      queryReturning(
        filter.source === 'involve' && filter.offer_id === 4648
          ? { merchant_id: 1 }
          : null,
      ),
    ),
  };
  const memberModel = {
    findById: jest.fn((id: unknown) =>
      queryReturning(users[String(id)] ?? null),
    ),
  };
  const service = new ConversionIngestService(
    store.model as never,
    offerModel as never,
    new MongoConversionIngestAdapter(
      offerModel as never,
      { exists: jest.fn().mockResolvedValue(null) } as never,
      store.model as never,
      undefined as never,
      undefined as never,
      memberModel as never,
    ),
    memberModel as never,
    lifecycle,
  );
  const row = () => store.docs[0];
  return { service, lifecycle, quarantineModel, row };
}

function attach(
  service: ConversionIngestService,
  userId: string,
  audit = jest.fn(async () => undefined),
  now?: Date,
) {
  return (
    service as unknown as {
      attachClaimMemberToUnattributedConversion: (
        conversionId: string,
        input: Doc,
      ) => Promise<Doc>;
    }
  ).attachClaimMemberToUnattributedConversion('900003516', {
    userId,
    reviewedBy: 'ops@gogocash.co',
    reason: 'Member missing-order claim for order 9000000000003516',
    orderId: '9000000000003516',
    idempotencyKey: `key-${userId}-000000`,
    verifyStateHash: () => true,
    audit,
    ...(now ? { now } : {}),
  });
}

const UNTAGGED_PULL: Doc = {
  conversion_id: 900003516,
  conversion_status: 'approved',
  offer_id: 4648,
  merchant_id: 1,
  offer_name: 'Lazada Talent TH',
  datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
  currency: 'THB',
  sale_amount: 1000,
  payout: 30,
  aff_sub1: '',
  raw: { from: 'involve-api' },
};

describe('claim-attach on the legacy lifecycle path (#3103)', () => {
  it('credits the member once and writes the audit after the row moved', async () => {
    const { service, row } = build();
    const audit = jest.fn(async () => undefined);

    await expect(attach(service, USER_ID, audit)).resolves.toMatchObject({
      attached: true,
      restored_status: 'approved',
    });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
      user_id: new Types.ObjectId(USER_ID),
      attribution_source: 'member_claim',
      market: 'TH',
      aff_sub1: '',
    });
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('stays credited to the member through untagged Involve re-reads', async () => {
    const { service, row } = build();
    await attach(service, USER_ID);

    await service.upsertFromAuthoritativePull({ ...UNTAGGED_PULL }, 'involve');
    await service.upsertFromPostback({
      conversion_id: '900003516',
      offer_id: '4648',
      status: 'approved',
      currency: 'THB',
      sale_amount: '1000',
      payout: '30',
      datetime_conversion: '2026-07-31 12:00:00',
    });
    // The record survives the raw replacement each write makes, so a third
    // read still finds it.
    await service.upsertFromAuthoritativePull({ ...UNTAGGED_PULL }, 'involve');

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      user_id: new Types.ObjectId(USER_ID),
      attribution_source: 'member_claim',
    });
    expect(row().raw).toMatchObject({
      claim_attached_user_id: USER_ID,
      claim_attach_order_id: '9000000000003516',
    });
  });

  it('still takes a later partner reversal', async () => {
    const { service, row } = build();
    await attach(service, USER_ID);

    await service.upsertFromAuthoritativePull(
      { ...UNTAGGED_PULL, conversion_status: 'rejected' },
      'involve',
    );

    expect(row()).toMatchObject({
      conversion_status: 'rejected',
      user_id: new Types.ObjectId(USER_ID),
    });
  });

  it('never attaches a second member', async () => {
    const { service, row } = build();
    await attach(service, USER_ID);

    await expect(attach(service, OTHER_USER_ID)).resolves.toMatchObject({
      attached: false,
      reason: 'already_attached_other_user',
    });
    expect(row().user_id).toEqual(new Types.ObjectId(USER_ID));
  });

  it('the lifecycle refuses to rewrite a stored member tag, which is why the attach leaves aff_sub1 alone', async () => {
    const { lifecycle, quarantineModel, row } = build();

    // The archive version set aff_sub1 to the member's tag. On a row the
    // partner stored with an empty tag that is a write-once conflict: the
    // attach is parked and the money stays held.
    await expect(
      lifecycle.ingest(
        {
          ...HELD_ROW,
          conversion_status: 'approved',
          flagged: false,
          aff_sub1: `user_id:${USER_ID}`,
          user_id: new Types.ObjectId(USER_ID),
        },
        { adapter: 'admin', authoritative: true },
      ),
    ).resolves.toMatchObject({ outcome: 'quarantined' });
    expect(quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          reason: 'immutable_attribution_conflict',
        }),
      }),
      { upsert: true },
    );
    expect(row().conversion_status).toBe('quarantined');
  });
});

describe('claim-attach dates the approval it restores (#3107 D3)', () => {
  const ATTACHED_AT = new Date('2026-10-22T05:00:00.000Z');

  it('stores the approval time in the same write as the approved status', async () => {
    const { service, row } = build();

    await expect(
      attach(service, USER_ID, undefined, ATTACHED_AT),
    ).resolves.toMatchObject({ attached: true, restored_status: 'approved' });
    expect(row()).toMatchObject({
      conversion_status: 'approved',
      partner_approved_at: ATTACHED_AT,
    });
  });

  it('keeps the approval time through untagged Involve re-reads', async () => {
    const { service, row } = build();
    await attach(service, USER_ID, undefined, ATTACHED_AT);

    await service.upsertFromAuthoritativePull({ ...UNTAGGED_PULL }, 'involve');
    await service.upsertFromAuthoritativePull({ ...UNTAGGED_PULL }, 'involve');

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      partner_approved_at: ATTACHED_AT,
    });
  });
});
