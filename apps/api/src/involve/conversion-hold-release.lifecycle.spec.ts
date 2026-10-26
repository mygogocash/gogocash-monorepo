import { Types } from 'mongoose';
import { queryReturning } from 'src/test-support/query-returning';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';

import { ConversionIngestService } from './conversion-ingest.service';

/**
 * A reviewed release of a held conversion, then the partner's own writes,
 * against the REAL conversion lifecycle on its pre-task-v2 (legacy) path, which
 * is what production runs (#3108).
 *
 * The unit specs mock the lifecycle; this one proves the rules agree. A release
 * leaves a receipt on a top-level field that partner payloads cannot set, so a
 * later rejection lands on the released order and a re-read never holds it
 * again. A release made before the receipt existed lets a rejection through and
 * nothing more. An open hold is not moved by a rejection. Only the authoritative
 * pull counts the receipt as attribution: a postback can name the member and the
 * offer, so it cannot rewrite a released order or approve a released pending one.
 *
 * The conversions collection is a small in-memory stand-in. Its `.select()`
 * applies the projection the way Mongo does for the top-level and `raw.*` paths
 * these reads name, so a read that drops a field the decision needs gets nothing
 * back: the receipt, the member, or the raw release copy. It understands only the
 * filter operators these paths send and throws on anything else.
 */
const USER_ID = '69633368bff67c7fc8e5c7c2';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const RELEASE_AT = new Date('2026-10-22T03:00:00.000Z');

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  // Mongoose casts `conversion_id: '787184300'` to the schema's number.
  return String(left) === String(right);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Doc[]).every((part) => matches(doc, part));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    const value = doc[key];
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        if (operator === '$exists') return (value !== undefined) === operand;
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

/**
 * Mongo's `.select()` for the paths these specs name: the listed top-level
 * fields and `raw.*` keys, with `_id` always. A field left out of the list is
 * not on the result, so the decision cannot read it.
 */
function project(doc: Doc, fields: string[]): Doc {
  const out: Doc = { _id: doc._id };
  for (const field of fields) {
    if (field.startsWith('raw.')) {
      const raw = doc.raw as Doc | undefined;
      if (raw && typeof raw === 'object') {
        const projected = (out.raw ?? {}) as Doc;
        out.raw = projected;
        const key = field.slice('raw.'.length);
        if (key in raw) projected[key] = raw[key];
      }
    } else if (field in doc) {
      out[field] = doc[field];
    }
  }
  return out;
}

/**
 * A query over one stored row. `.select()` projects it; a read with no
 * `.select()` gets the whole document, as the lifecycle's own reads expect.
 */
function projectingQuery(found: Doc | null) {
  return {
    ...queryReturning(found),
    select: (projection: string) =>
      queryReturning(
        found === null
          ? null
          : project(found, projection.split(/\s+/).filter(Boolean)),
      ),
  };
}

function memoryConversions(initial: Doc[]) {
  const docs = initial.map((doc) => copy(doc));
  const find = (filter: Doc) => docs.find((doc) => matches(doc, filter));
  return {
    docs,
    model: {
      findOne: jest.fn((filter: Doc) => {
        const found = find(filter);
        return projectingQuery(found ? copy(found) : null);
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

/** A held Involve order, the way the ingest stored it before any release. */
const HELD_ROW: Doc = {
  _id: new Types.ObjectId(),
  conversion_id: 787184300,
  source: 'involve',
  provider_account: 'default',
  conversion_status: 'quarantined',
  flag_reason: 'unmatched_attribution',
  flagged: true,
  offer_id: 4648,
  merchant_id: 1,
  offer_name: 'Lazada Talent TH',
  aff_sub1: `user_id:${USER_ID}`,
  user_id: new Types.ObjectId(USER_ID),
  currency: 'THB',
  sale_amount: 1000,
  payout: 30,
  datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
  raw: { original_conversion_status: 'approved' },
};

function build(held: Doc = HELD_ROW) {
  const store = memoryConversions([held]);
  const quarantineModel = { updateOne: jest.fn().mockResolvedValue({}) };
  const lifecycle = new QuestConversionLifecycleService(
    { collection: jest.fn() } as never,
    store.model as never,
    { create: jest.fn() } as never,
    quarantineModel as never,
    { create: jest.fn() } as never,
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
  const service = new ConversionIngestService(
    store.model as never,
    offerModel as never,
    { exists: jest.fn().mockResolvedValue(null) } as never,
    {
      findById: jest.fn((id: unknown) =>
        queryReturning(users[String(id)] ?? null),
      ),
    } as never,
    lifecycle,
  );
  const row = () => store.docs[0];
  return { service, lifecycle, quarantineModel, row };
}

function release(service: ConversionIngestService) {
  return service.releaseQuarantinedAttribution('787184300', {
    reviewedBy: 'ops@gogocash.co',
    now: RELEASE_AT,
  });
}

/** The Involve pull for the order. The tag names the member unless overridden. */
function pull(overrides: Doc = {}): Doc {
  return {
    conversion_id: 787184300,
    conversion_status: 'approved',
    offer_id: 4648,
    merchant_id: 1,
    offer_name: 'Lazada Talent TH',
    datetime_conversion: new Date('2026-07-31T05:00:00.000Z'),
    currency: 'THB',
    sale_amount: 1000,
    payout: 30,
    aff_sub1: `user_id:${USER_ID}`,
    raw: { from: 'involve-api' },
    ...overrides,
  };
}

function pullWith(service: ConversionIngestService, overrides: Doc = {}) {
  return service.upsertFromAuthoritativePull(pull(overrides), 'involve');
}

/** An Involve postback for the order, tagged with the member. */
function postback(
  service: ConversionIngestService,
  status: string,
  overrides: Record<string, string> = {},
) {
  return service.upsertFromPostback({
    conversion_id: '787184300',
    offer_id: '4648',
    status,
    aff_sub: `user_id:${USER_ID}`,
    currency: 'THB',
    sale_amount: '1000',
    payout: '30',
    datetime_conversion: '2026-07-31 12:00:00',
    ...overrides,
  });
}

const RECEIPT = {
  at: RELEASE_AT,
  by: 'ops@gogocash.co',
  reason: 'unmatched_attribution',
};

describe('a reviewed release leaves a receipt the partner cannot forge (#3108)', () => {
  it('R1: a pull rejection lands on the approved order after a release', async () => {
    const { service, row } = build();
    await expect(release(service)).resolves.toMatchObject({
      released: true,
      restored_status: 'approved',
    });

    await pullWith(service, { conversion_status: 'rejected' });

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('R2: a postback rejection lands on the approved order after a release', async () => {
    const { service, row } = build();
    await release(service);

    await postback(service, 'rejected');

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('R3: a released pending order stays pending through re-reads, then follows the partner to approved', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });
    await expect(release(service)).resolves.toMatchObject({
      released: true,
      restored_status: 'pending',
    });

    await pullWith(service, { conversion_status: 'pending' });
    expect(row().conversion_status).toBe('pending');
    await pullWith(service, { conversion_status: 'pending' });
    expect(row().conversion_status).toBe('pending');

    await pullWith(service, { conversion_status: 'approved' });
    expect(row().conversion_status).toBe('approved');
  });

  it('R4: the release writes a receipt that later re-reads keep, with the forensic release copy', async () => {
    const { service, row } = build();
    await release(service);
    expect(row().hold_release).toEqual(RECEIPT);

    await pullWith(service);
    await postback(service, 'approved');
    await pullWith(service);

    expect(row().hold_release).toEqual(RECEIPT);
    expect(row().raw).toMatchObject({ released_by: 'ops@gogocash.co' });
  });

  it('R4b: a pending release keeps its receipt and stays pending through three pulls', async () => {
    // A pending order re-held on a re-read is visible in its status, so this
    // case fails if a re-read stops reading the receipt.
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });
    await release(service);

    await pullWith(service, { conversion_status: 'pending' });
    await pullWith(service, { conversion_status: 'pending' });
    await pullWith(service, { conversion_status: 'pending' });

    expect(row()).toMatchObject({
      conversion_status: 'pending',
      hold_release: RECEIPT,
      raw: expect.objectContaining({ released_by: 'ops@gogocash.co' }),
    });
  });

  it('R5: a release made before the receipt existed lets a pull rejection land', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      conversion_status: 'approved',
      flagged: false,
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-21T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await pullWith(service, { conversion_status: 'rejected' });

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('R5: a release made before the receipt existed lets a postback rejection land', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      conversion_status: 'approved',
      flagged: false,
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-21T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await postback(service, 'rejected');

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('R6: a pre-receipt release that a re-read held again can be released, and then follows the partner', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: {
        original_conversion_status: 'pending',
        released_at: '2026-10-21T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await expect(release(service)).resolves.toMatchObject({
      released: true,
      restored_status: 'pending',
    });
    expect(row().hold_release).toEqual(RECEIPT);

    await pullWith(service, { conversion_status: 'pending' });
    expect(row().conversion_status).toBe('pending');
  });

  it('R7: an open hold that was never released is not moved by a rejection', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'approved' },
    });

    await pullWith(service, { conversion_status: 'rejected' });

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      raw: expect.objectContaining({ original_conversion_status: 'rejected' }),
    });
  });

  it('R8: a postback cannot rewrite the amounts or the date of a released order', async () => {
    const { service, row } = build();
    await release(service);

    await postback(service, 'approved', {
      payout: '9000000',
      datetime_conversion: '2026-07-01 00:00:00',
    });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      payout: 30,
      datetime_conversion: HELD_ROW.datetime_conversion,
    });
  });

  it('R9: a postback approval of a released pending order waits for the pull', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });
    await release(service);

    await postback(service, 'approved');
    expect(row().conversion_status).not.toBe('approved');

    await pullWith(service, { conversion_status: 'approved' });
    expect(row().conversion_status).toBe('approved');
  });
});
