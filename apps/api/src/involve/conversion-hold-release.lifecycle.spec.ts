import { Types } from 'mongoose';
import { projectFields } from 'src/test-support/project-fields';
import { queryReturning } from 'src/test-support/query-returning';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import { isConfirmedConversion } from 'src/common/confirmed-conversion';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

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
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER_USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const RELEASE_AT = new Date('2026-10-22T03:00:00.000Z');

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  // Mongoose casts `conversion_id: '900003524'` to the schema's number.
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

/**
 * `upsert` lets the first write of an order insert it, as the lifecycle's first
 * insert does. It is off unless a spec asks, so every other spec still fails on
 * an upsert it did not expect.
 */
function memoryConversions(initial: Doc[], options: { upsert?: boolean } = {}) {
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
        async (
          filter: Doc,
          update: { $set?: Doc; $setOnInsert?: Doc },
          writeOptions?: Doc,
        ) => {
          const found = find(filter);
          if (!found) {
            if (writeOptions?.upsert && options.upsert) {
              const inserted: Doc = {
                _id: new Types.ObjectId(),
                ...(update.$setOnInsert ?? {}),
                ...(update.$set ?? {}),
              };
              docs.push(inserted);
              return copy(inserted);
            }
            if (writeOptions?.upsert) throw new Error('unexpected upsert');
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
  conversion_id: 900003524,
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

/**
 * `held` is the one stored order, or null for a store with none. `upsert` lets
 * the first write of an order insert it. `members` replaces the two default
 * members and answers the way Mongo does for a projection (only the asked-for
 * fields), so a member field the decision reads must be in the projection.
 */
function build(
  held: Doc | null = HELD_ROW,
  options: { upsert?: boolean; members?: Record<string, Doc> } = {},
) {
  const store = memoryConversions(held ? [held] : [], {
    upsert: options.upsert,
  });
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
  const users =
    options.members ??
    ({
      [USER_ID]: { _id: new Types.ObjectId(USER_ID), market: 'TH' },
      [OTHER_USER_ID]: { _id: new Types.ObjectId(OTHER_USER_ID), market: 'TH' },
    } as Record<string, Doc>);
  const findMember = jest.fn((id: unknown, projection?: unknown) => {
    const found = users[String(id)] ?? null;
    return queryReturning(
      options.members ? projectFields(found, projection) : found,
    );
  });
  const offerModel = {
    findOne: jest.fn((filter: Doc) =>
      queryReturning(
        filter.source === 'involve' && filter.offer_id === 4648
          ? { merchant_id: 1 }
          : null,
      ),
    ),
  };
  // No mint unless a test sets one: a member with no mint is unattributed.
  const deeplinks = { exists: jest.fn().mockResolvedValue(null) };
  const memberModel = { findById: findMember };
  const service = new ConversionIngestService(
    store.model as never,
    offerModel as never,
    new MongoConversionIngestAdapter(
      offerModel as never,
      deeplinks as never,
      store.model as never,
      undefined as never,
      undefined as never,
      memberModel as never,
    ),
    memberModel as never,
    lifecycle,
  );
  const row = () => store.docs[0];
  return {
    service,
    lifecycle,
    quarantineModel,
    row,
    deeplinks,
    findMember,
    conversions: store.model,
  };
}

function release(service: ConversionIngestService) {
  return service.releaseQuarantinedAttribution('900003524', {
    reviewedBy: 'ops@gogocash.co',
    now: RELEASE_AT,
  });
}

/** The Involve pull for the order. The tag names the member unless overridden. */
function pull(overrides: Doc = {}): Doc {
  return {
    conversion_id: 900003524,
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
    conversion_id: '900003524',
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

/** The quarantine upsert that parks a write under `reason`. */
function parkedAs(reason: string) {
  return expect.objectContaining({
    $setOnInsert: expect.objectContaining({ reason }),
  });
}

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
    expect(row().raw).toMatchObject({
      attribution_receipt_source: 'hold_release',
    });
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

  it('R8b: a postback cannot rewrite the amounts or the date of a released pending order', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });
    await release(service);

    await postback(service, 'approved', {
      payout: '9000000',
      datetime_conversion: '2026-07-01 00:00:00',
    });

    expect(row()).toMatchObject({
      conversion_status: 'pending',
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
    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
    });
  });

  it('R10: a rejection tagged for another member is parked on a release made before receipts existed', async () => {
    const { service, row, quarantineModel } = build({
      ...HELD_ROW,
      conversion_status: 'approved',
      flagged: false,
      raw: {
        original_conversion_status: 'approved',
        released_at: '2026-10-21T00:00:00.000Z',
        released_by: 'ops@gogocash.co',
      },
    });

    await pullWith(service, {
      conversion_status: 'rejected',
      aff_sub1: `user_id:${OTHER_USER_ID}`,
    });

    expect(row()).toMatchObject({ conversion_status: 'approved' });
    expect(String(row().user_id)).toBe(USER_ID);
    expect(quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      parkedAs('immutable_attribution_conflict'),
      expect.anything(),
    );
  });

  it('R10b: a rejection tagged for another member is parked on a release that left a receipt', async () => {
    const { service, row, quarantineModel } = build();
    await release(service);

    await pullWith(service, {
      conversion_status: 'rejected',
      aff_sub1: `user_id:${OTHER_USER_ID}`,
    });

    expect(row()).toMatchObject({ conversion_status: 'approved' });
    expect(String(row().user_id)).toBe(USER_ID);
    expect(quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      parkedAs('immutable_attribution_conflict'),
      expect.anything(),
    );
  });
});

describe('a postback never changes a released order except to reject it (#3108, slice 1b)', () => {
  /** A held order the operator released while it was still pending. */
  function releasedPending(source = 'involve'): Doc {
    return {
      ...HELD_ROW,
      source,
      raw: { original_conversion_status: 'pending' },
    };
  }

  /**
   * The same order from Optimise or AccessTrade. The lifecycle finds a network
   * row by its provider identity, so the row carries it, as the network wrote it.
   */
  function releasedNetworkPending(source: 'accesstrade' | 'optimise'): Doc {
    return { ...releasedPending(source), provider_conversion_id: '900003524' };
  }

  /** The amounts and date a released order keeps. */
  const KEPT = {
    payout: 30,
    datetime_conversion: HELD_ROW.datetime_conversion,
  };

  /** A later approval whose amounts and date a postback must not write. */
  const LATER_APPROVAL = {
    payout: '9000000',
    datetime_conversion: '2026-07-01 00:00:00',
  };

  /** The same later approval, as a network postback row. */
  function networkApproval(
    service: ConversionIngestService,
    source: 'accesstrade' | 'optimise',
  ) {
    return service.upsertFromNetworkPostback(
      pull({
        conversion_status: 'approved',
        payout: 9000000,
        datetime_conversion: new Date('2026-07-01T00:00:00.000Z'),
      }),
      source,
    );
  }

  it('S1: an Involve approval of a released pending order is skipped and keeps its amounts and date', async () => {
    const { service, row } = build(releasedPending());
    await release(service);
    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      hold_release: RECEIPT,
    });

    await expect(postback(service, 'approved', LATER_APPROVAL)).resolves.toBe(
      'skipped',
    );

    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      ...KEPT,
    });
  });

  it('S2: a repeated Involve pending notice on a released pending order is skipped', async () => {
    const { service, row } = build(releasedPending());
    await release(service);

    await expect(postback(service, 'pending')).resolves.toBe('skipped');

    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      ...KEPT,
    });
  });

  it.each(['accesstrade', 'optimise'] as const)(
    'S3: a %s approval of a released pending order returns null and changes nothing',
    async (source) => {
      const { service, row } = build(releasedNetworkPending(source));
      await release(service);

      await expect(networkApproval(service, source)).resolves.toBeNull();

      expect(row()).toMatchObject({
        conversion_status: 'pending',
        flagged: false,
        ...KEPT,
      });
    },
  );

  it('S4: an Involve approval of a released approved order keeps its payout and date', async () => {
    const { service, row } = build();
    await release(service);
    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
    });

    await postback(service, 'approved', LATER_APPROVAL);

    expect(row()).toMatchObject({ conversion_status: 'approved', ...KEPT });
  });

  it('S5: a postback that names another member does not change a released pending order', async () => {
    const { service, row } = build(releasedPending());
    await release(service);

    await postback(service, 'approved', {
      ...LATER_APPROVAL,
      aff_sub: `user_id:${OTHER_USER_ID}`,
    });

    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      aff_sub1: `user_id:${USER_ID}`,
      ...KEPT,
    });
  });

  it('S6: an Involve rejection still lands on a released pending order', async () => {
    const { service, row } = build(releasedPending());
    await release(service);

    await postback(service, 'rejected');

    expect(row()).toMatchObject({ conversion_status: 'rejected' });
  });

  it('S7: a pull that lifts a re-held released order clears the flag the re-hold set', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      hold_release: RECEIPT,
      flagged: true,
      flag_reason: 'unmatched_attribution',
      raw: { original_conversion_status: 'pending' },
    });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
      hold_release: RECEIPT,
    });
  });

  it('S8: an Involve approval is skipped even when the member has a mint for the order', async () => {
    // A matched notice used to skip the stored-row read, so the skip never saw
    // the receipt and the approval landed on the released order.
    const { service, row, deeplinks } = build(releasedPending());
    await release(service);
    deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });

    await expect(postback(service, 'approved', LATER_APPROVAL)).resolves.toBe(
      'skipped',
    );

    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      ...KEPT,
    });
  });

  it.each(['accesstrade', 'optimise'] as const)(
    'S8: a %s approval is skipped even when the member has a mint for the order',
    async (source) => {
      const { service, row, deeplinks } = build(releasedNetworkPending(source));
      await release(service);
      deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });

      await expect(networkApproval(service, source)).resolves.toBeNull();

      expect(row()).toMatchObject({
        conversion_status: 'pending',
        flagged: false,
        ...KEPT,
      });
    },
  );

  it('S9: a clean pull does not clear the flag of a receipt row held for another reason', async () => {
    // An out-of-range hold is not a releasable reason, so the receipt does not
    // clear its flag. Flag-aware readers (quest scoring, missing-order
    // settlement) keep the row flagged. The pull still sets conversion_status to
    // approved, and balances match that status.
    const { service, row } = build({
      ...HELD_ROW,
      hold_release: RECEIPT,
      flagged: true,
      flag_reason: 'amount_out_of_range',
      raw: { original_conversion_status: 'approved' },
    });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: true,
      flag_reason: 'amount_out_of_range',
      hold_release: RECEIPT,
    });
  });

  it('S10: a postback naming another member makes no lifecycle or quarantine-model write at all', async () => {
    // The member check catches a notice that names someone else. Without the
    // skip, the lifecycle would refuse the identity change, but it would still
    // record an ambiguity entry in the quarantine model.
    const { service, row, quarantineModel, conversions } =
      build(releasedPending());
    await release(service);
    conversions.findOneAndUpdate.mockClear();
    conversions.updateOne.mockClear();
    quarantineModel.updateOne.mockClear();

    await postback(service, 'approved', {
      ...LATER_APPROVAL,
      aff_sub: `user_id:${OTHER_USER_ID}`,
    });

    expect(conversions.findOneAndUpdate).not.toHaveBeenCalled();
    expect(conversions.updateOne).not.toHaveBeenCalled();
    expect(quarantineModel.updateOne).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ conversion_status: 'pending', ...KEPT });
  });

  /** A network postback for the order with the given status, from the member. */
  function networkStatus(
    service: ConversionIngestService,
    source: 'accesstrade' | 'optimise',
    status: string,
  ) {
    return service.upsertFromNetworkPostback(
      pull({ conversion_status: status }),
      source,
    );
  }

  /** A stored order that carries a receipt, on the network source. */
  function receiptNetworkRow(
    source: 'accesstrade' | 'optimise',
    status: 'pending' | 'approved',
  ): Doc {
    return {
      ...releasedNetworkPending(source),
      hold_release: RECEIPT,
      conversion_status: status,
      flagged: false,
      raw: { original_conversion_status: status },
    };
  }

  // The rejection pin: a rejection lands on a receipt row whatever the stored
  // status and the mint, and it is not skipped with the other notices.
  const NETWORK_REJECTION_MATRIX = (
    ['accesstrade', 'optimise'] as const
  ).flatMap((source) =>
    (['pending', 'approved'] as const).flatMap((stored) =>
      (['none', 'issued'] as const).map((mint) => ({ source, stored, mint })),
    ),
  );

  it.each(NETWORK_REJECTION_MATRIX)(
    'S6-network: a $source rejection of a receipt row stored as $stored, with mint $mint, ends rejected',
    async ({ source, stored, mint }) => {
      const { service, row, deeplinks } = build(
        receiptNetworkRow(source, stored),
      );
      if (mint === 'issued') {
        deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });
      }

      await networkStatus(service, source, 'rejected');

      expect(row()).toMatchObject({ conversion_status: 'rejected' });
    },
  );

  it.each(['accesstrade', 'optimise'] as const)(
    'S6-network: a %s reversal of a receipt row ends reversed',
    async (source) => {
      const { service, row } = build(receiptNetworkRow(source, 'pending'));

      await networkStatus(service, source, 'reversed');

      expect(row()).toMatchObject({ conversion_status: 'reversed' });
    },
  );

  it.each(['accesstrade', 'optimise'] as const)(
    'S10-network: a %s postback naming another member makes no lifecycle or quarantine-model write',
    async (source) => {
      const { service, row, quarantineModel, conversions } = build(
        releasedNetworkPending(source),
      );
      await release(service);
      conversions.findOneAndUpdate.mockClear();
      conversions.updateOne.mockClear();
      quarantineModel.updateOne.mockClear();

      await service.upsertFromNetworkPostback(
        pull({
          conversion_status: 'approved',
          payout: 9000000,
          datetime_conversion: new Date('2026-07-01T00:00:00.000Z'),
          aff_sub1: `user_id:${OTHER_USER_ID}`,
        }),
        source,
      );

      expect(conversions.findOneAndUpdate).not.toHaveBeenCalled();
      expect(conversions.updateOne).not.toHaveBeenCalled();
      expect(quarantineModel.updateOne).not.toHaveBeenCalled();
      expect(row()).toMatchObject({ conversion_status: 'pending', ...KEPT });
    },
  );
});

describe('a reviewed release dates the approval it restores (#3107 D3)', () => {
  // The order was bought on 31 Jul and is released on 22 Oct (RELEASE_AT).
  const CUT_OVER_BEFORE_RELEASE = new Date('2026-10-01T00:00:00.000Z');
  const CUT_OVER_AFTER_RELEASE = new Date('2026-10-23T00:00:00.000Z');

  it('A1: a release that restores approved stores the approval time in the same write', async () => {
    const { service, row } = build();

    await expect(release(service)).resolves.toMatchObject({
      released: true,
      restored_status: 'approved',
    });
    expect(row().partner_approved_at).toEqual(RELEASE_AT);
  });

  it('A2: with a cut-over before the release, the released order bought before it waits for the partner payment', async () => {
    const { service, row } = build();
    await release(service);

    expect(isConfirmedConversion(row(), CUT_OVER_BEFORE_RELEASE)).toBe(false);
    expect(
      isConfirmedConversion(
        { ...row(), partner_status: 'paid' },
        CUT_OVER_BEFORE_RELEASE,
      ),
    ).toBe(true);
  });

  it('A3: with a cut-over after the release, the released order stays withdrawable', async () => {
    const { service, row } = build();
    await release(service);

    expect(isConfirmedConversion(row(), CUT_OVER_AFTER_RELEASE)).toBe(true);
  });

  it('A4: a later approved pull keeps the release approval time', async () => {
    const { service, row } = build();
    await release(service);

    await pullWith(service);

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      partner_approved_at: RELEASE_AT,
    });
  });

  it('A5: a pending release stores no approval time', async () => {
    const { service, row } = build({
      ...HELD_ROW,
      raw: { original_conversion_status: 'pending' },
    });

    await expect(release(service)).resolves.toMatchObject({
      released: true,
      restored_status: 'pending',
    });
    expect(row().partner_approved_at).toBeUndefined();
  });
});

/**
 * #3095, the owner's rule "GGC gets paid = member gets paid" (4 Nov 2026): the
 * partner's own daily report is proof enough for an order that names a live
 * member, so a missing click record no longer holds it. Behind
 * PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED, off by default, and only for the
 * Involve pull. Everything else keeps its hold: a postback alone (SEC-9, D36),
 * an order with no member tag, a member who is not live, a partner rejection
 * and every other network.
 *
 * The pull leaves the same receipt a reviewed release does, on a top-level
 * field a partner payload cannot set, so the decision outlives the switch.
 * Against the real lifecycle, as the rest of this file.
 */
describe('the daily pull accepts an order with no click record for a live member (#3095)', () => {
  const SWITCH = 'PULL_ACCEPTS_NO_CLICK_ORDERS_ENABLED';
  let previousSwitch: string | undefined;

  beforeEach(() => {
    previousSwitch = process.env[SWITCH];
    process.env[SWITCH] = '1';
  });

  afterEach(() => {
    if (previousSwitch === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = previousSwitch;
  });

  /** The member the partner names: no flag that closes or merges an account. */
  const LIVE_MEMBER: Doc = { _id: new Types.ObjectId(USER_ID), market: 'TH' };
  const OTHER_MEMBER: Doc = {
    _id: new Types.ObjectId(OTHER_USER_ID),
    market: 'TH',
  };
  const LIVE_MEMBERS = {
    [USER_ID]: LIVE_MEMBER,
    [OTHER_USER_ID]: OTHER_MEMBER,
  };

  /** What the pull writes when it accepts the order, held before or never. */
  const ACCEPTED_RECEIPT = {
    at: expect.any(Date),
    by: 'authoritative_pull',
    reason: 'unmatched_attribution',
  };

  /** An order the pull reads first: nothing stored, a live member, no mint. */
  function firstRead(members: Record<string, Doc> = LIVE_MEMBERS) {
    return build(null, { upsert: true, members });
  }

  /** The order held for a missing click, as an earlier write stored it. */
  function held(originalStatus: 'approved' | 'pending' = 'approved'): Doc {
    return { ...HELD_ROW, raw: { original_conversion_status: originalStatus } };
  }

  it('N1: a held order the partner reports approved is lifted, flag cleared, receipt written', async () => {
    const { service, row } = build(held(), { members: LIVE_MEMBERS });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
      hold_release: ACCEPTED_RECEIPT,
      raw: expect.objectContaining({
        attribution_receipt_source: 'authoritative_pull_no_click',
        released_by: 'authoritative_pull',
        released_from_status: 'quarantined',
      }),
    });
  });

  it('N2: a held order the partner reports pending is lifted to pending, stays pending, then follows the partner', async () => {
    const { service, row } = build(held('pending'), { members: LIVE_MEMBERS });

    await pullWith(service, { conversion_status: 'pending' });
    expect(row()).toMatchObject({
      conversion_status: 'pending',
      flagged: false,
      hold_release: ACCEPTED_RECEIPT,
    });
    const receipt = row().hold_release;

    await pullWith(service, { conversion_status: 'pending' });
    expect(row().conversion_status).toBe('pending');

    await pullWith(service, { conversion_status: 'approved' });
    expect(row().conversion_status).toBe('approved');
    expect(row().hold_release).toEqual(receipt);
  });

  it('N3: an order the pull reads first is stored with its receipt, not held', async () => {
    const { service, row } = firstRead();

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      hold_release: ACCEPTED_RECEIPT,
      raw: expect.objectContaining({
        attribution_receipt_source: 'authoritative_pull_no_click',
      }),
    });
    expect(row().flagged).not.toBe(true);
    expect(String(row().user_id)).toBe(USER_ID);
  });

  it.each(['pending', 'approved'] as const)(
    'N4: switching it off does not hold or swallow an order it accepted as %s',
    async (status) => {
      const { service, row } = firstRead();
      await pullWith(service, { conversion_status: status });
      expect(row().conversion_status).toBe(status);

      delete process.env[SWITCH];
      await pullWith(service, { conversion_status: status });
      expect(row().conversion_status).toBe(status);

      // The partner takes the order back later: it lands, as on any order.
      await pullWith(service, { conversion_status: 'rejected' });
      expect(row().conversion_status).toBe('rejected');
    },
  );

  it.each([undefined, '', '0', 'true', 'TRUE', ' 1', 'yes'])(
    'N5: with the switch at %p the pull holds the order, as before',
    async (value) => {
      if (value === undefined) delete process.env[SWITCH];
      else process.env[SWITCH] = value;

      const stored = build(held(), { members: LIVE_MEMBERS });
      await pullWith(stored.service, { conversion_status: 'approved' });
      expect(stored.row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(stored.row().hold_release).toBeUndefined();

      const fresh = firstRead();
      await pullWith(fresh.service, { conversion_status: 'approved' });
      expect(fresh.row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(fresh.row().hold_release).toBeUndefined();
    },
  );

  it.each(['rejected', 'cancelled', 'reversed', 'declined'])(
    'N6: an order the partner turned down (%s) stays held',
    async (status) => {
      const { service, row } = firstRead();

      await pullWith(service, { conversion_status: status });

      expect(row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(row().hold_release).toBeUndefined();
    },
  );

  it('N7: an order with no member tag stays held as an unattributed link', async () => {
    const { service, row } = firstRead();

    await pullWith(service, { aff_sub1: '' });

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_manual_link',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N7: a guest click-out stays held as a guest click', async () => {
    const { service, row } = firstRead();

    await pullWith(service, { aff_sub1: 'user_id:guest' });

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unattributed_guest_click',
    });
  });

  // Each case drops one field a member's liveness reads. The member double
  // answers only the projected fields, so a field missing from the projection
  // reads as a live member and the order is wrongly accepted.
  const NOT_LIVE: Array<[string, Doc | null]> = [
    ['has no account', null],
    ['is disabled', { disabled: true }],
    ['is anonymized', { anonymized_at: new Date('2026-10-01T00:00:00.000Z') }],
    [
      'has a deletion scheduled',
      { deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z') },
    ],
    [
      'has asked for deletion',
      { deletion_requested_at: new Date('2026-11-01T00:00:00.000Z') },
    ],
    [
      'was merged into another account',
      { merged_into_user_id: new Types.ObjectId(OTHER_USER_ID) },
    ],
  ];

  function membersWhere(extra: Doc | null): Record<string, Doc> {
    return extra === null
      ? { [OTHER_USER_ID]: OTHER_MEMBER }
      : {
          [USER_ID]: { ...LIVE_MEMBER, ...extra },
          [OTHER_USER_ID]: OTHER_MEMBER,
        };
  }

  it.each(NOT_LIVE)(
    'N8: an order whose member %s stays held',
    async (_name, extra) => {
      const { service, row } = firstRead(membersWhere(extra));

      await pullWith(service, { conversion_status: 'approved' });

      expect(row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(row().hold_release).toBeUndefined();
    },
  );

  it('N8: a held order whose member is not live is not lifted', async () => {
    const { service, row } = build(held(), {
      members: membersWhere({ disabled: true }),
    });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
      flagged: true,
    });
    expect(row().hold_release).toBeUndefined();
  });

  it.each(['accesstrade', 'optimise'] as const)(
    'N9: a %s pull for a live member with no click record stays held',
    async (source) => {
      const { service, row } = build(
        {
          ...held(),
          source,
          provider_conversion_id: '900003524',
        },
        { members: LIVE_MEMBERS },
      );

      await service.upsertFromAuthoritativePull(
        pull({ conversion_status: 'approved' }),
        source,
      );

      expect(row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
      });
      expect(row().hold_release).toBeUndefined();
    },
  );

  it('N10: a postback alone still holds a new order, whatever the switch says', async () => {
    const { service, row } = firstRead();

    await postback(service, 'pending');

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N10: a postback does not lift a held order', async () => {
    const { service, row } = build(held(), { members: LIVE_MEMBERS });

    await postback(service, 'approved');

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N10: the postback lane of the shared receipt path never accepts, even for an Involve tag', async () => {
    // upsertFromNetworkPostback shares the pull's receipt path with another
    // adapter. The adapter, not the network, must keep a notice out.
    const { service, row } = firstRead();

    await service.upsertFromNetworkPostback(
      pull({ conversion_status: 'pending' }),
      'involve',
    );

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N11: a click record still decides first, and writes no receipt', async () => {
    const { service, row, deeplinks } = firstRead();
    deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      raw: expect.objectContaining({ attribution_receipt_source: 'involve' }),
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N12: an amount out of range stays held, with no receipt', async () => {
    const { service, row } = firstRead();

    await pullWith(service, { payout: 20_000_000 });

    expect(row()).toMatchObject({
      conversion_status: 'quarantined',
      flag_reason: 'amount_out_of_range',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it('N13: after the pull accepts it, a postback cannot change the order but a rejection lands', async () => {
    const { service, row } = firstRead();
    await pullWith(service, { conversion_status: 'pending' });

    await expect(
      postback(service, 'approved', { payout: '9000000' }),
    ).resolves.toBe('skipped');
    expect(row()).toMatchObject({ conversion_status: 'pending', payout: 30 });

    await postback(service, 'rejected');
    expect(row().conversion_status).toBe('rejected');
  });

  it('N14: a second pull of an accepted order keeps its receipt as it was and still marks the source', async () => {
    const { service, row } = firstRead();
    await pullWith(service, { conversion_status: 'approved' });
    const receipt = row().hold_release;
    expect(receipt).toMatchObject(ACCEPTED_RECEIPT);

    await pullWith(service, { conversion_status: 'approved' });

    expect(row().hold_release).toBe(receipt);
    expect(row().conversion_status).toBe('approved');
    // The pull's `raw` replaces the stored one on every write, so the marker
    // is written again from the receipt, not carried from `raw`.
    expect(row().raw).toMatchObject({
      attribution_receipt_source: 'authoritative_pull_no_click',
    });
  });

  it('N16: an order held for another reason is not given the pull receipt', async () => {
    // The out-of-range hold is read fresh against each payload: with the
    // amounts back in range the pull moves the order, as it does for an order
    // with a click record (S9). Only the unmatched_attribution hold is the
    // rule's to end, so the receipt is not written.
    const { service, row } = build(
      { ...held(), flag_reason: 'amount_out_of_range' },
      { members: LIVE_MEMBERS },
    );

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      flagged: true,
      flag_reason: 'amount_out_of_range',
    });
    expect(row().hold_release).toBeUndefined();
  });

  it.each([
    [
      'with a Keep record',
      {
        hold_keep: {
          at: RELEASE_AT,
          by: 'ops@gogocash.co',
          note: 'The member looks wrong: kept for a check',
        },
      },
    ],
    [
      'with the stamp a Keep left before #5218',
      {
        raw: {
          original_conversion_status: 'approved',
          hold_kept_at: '2026-10-21T00:00:00.000Z',
          hold_kept_by: 'ops@gogocash.co',
          hold_kept_note: 'The member looks wrong: kept for a check',
        },
      },
    ],
  ])(
    'N19: an order a person Kept is not lifted, %s',
    async (_name, keptFields) => {
      // A Keep is a person's decision to keep the order held. No automatic
      // rule, this one included, may end it.
      const { service, row } = build(
        { ...held(), ...keptFields },
        { members: LIVE_MEMBERS },
      );

      await pullWith(service, { conversion_status: 'approved' });

      expect(row()).toMatchObject({
        conversion_status: 'quarantined',
        flag_reason: 'unmatched_attribution',
        flagged: true,
      });
      expect(row().hold_release).toBeUndefined();
    },
  );

  it('N18: a receipt a person wrote is never replaced by the pull', async () => {
    // A receipt on a row that names no member is no receipt for the member the
    // pull names (releaseReceiptFor), so the rule is asked. The receipt that
    // stands must still stand.
    const { service, row } = build(
      {
        ...HELD_ROW,
        conversion_status: 'approved',
        flagged: false,
        user_id: undefined,
        aff_sub1: undefined,
        hold_release: RECEIPT,
        raw: { original_conversion_status: 'approved' },
      },
      { members: LIVE_MEMBERS },
    );

    await pullWith(service, { conversion_status: 'approved' });

    expect(row().hold_release).toEqual(RECEIPT);
  });

  it('N17: a pull naming another live member does not take over an accepted order', async () => {
    const { service, row, quarantineModel } = firstRead();
    await pullWith(service, { conversion_status: 'approved' });
    const before = { ...row() };

    await pullWith(service, {
      conversion_status: 'approved',
      aff_sub1: `user_id:${OTHER_USER_ID}`,
    });

    expect(String(row().user_id)).toBe(USER_ID);
    expect(row().hold_release).toEqual(before.hold_release);
    expect(quarantineModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      parkedAs('immutable_attribution_conflict'),
      expect.anything(),
    );
  });

  it('N15: the member is read only when the order would otherwise be held', async () => {
    const asksIfLive = (calls: unknown[][]) =>
      calls.some(
        ([, projection]) =>
          typeof projection === 'object' &&
          projection !== null &&
          'anonymized_at' in projection,
      );

    // Off: the pull reads exactly what it read before.
    delete process.env[SWITCH];
    const off = firstRead();
    await pullWith(off.service, { conversion_status: 'approved' });
    expect(asksIfLive(off.findMember.mock.calls)).toBe(false);

    // On, but the partner turned the order down: nothing to accept.
    process.env[SWITCH] = '1';
    const turnedDown = firstRead();
    await pullWith(turnedDown.service, { conversion_status: 'rejected' });
    expect(asksIfLive(turnedDown.findMember.mock.calls)).toBe(false);

    // On, and a click record attributes it: nothing to accept.
    const minted = firstRead();
    minted.deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });
    await pullWith(minted.service, { conversion_status: 'approved' });
    expect(asksIfLive(minted.findMember.mock.calls)).toBe(false);

    // On, and it would be held: the member is read once to decide.
    const needed = firstRead();
    await pullWith(needed.service, { conversion_status: 'approved' });
    expect(asksIfLive(needed.findMember.mock.calls)).toBe(true);
  });

  it('#6772: a held unmatched_attribution order matched later by a new link clears flagged and writes a hold_release receipt', async () => {
    delete process.env[SWITCH];
    const { service, row, deeplinks } = build(held(), {
      members: LIVE_MEMBERS,
    });
    deeplinks.exists.mockResolvedValue({ _id: new Types.ObjectId() });

    await pullWith(service, { conversion_status: 'approved' });

    expect(row()).toMatchObject({
      conversion_status: 'approved',
      flagged: false,
      hold_release: {
        at: expect.any(Date),
        by: 'authoritative_pull',
        reason: 'unmatched_attribution',
      },
    });
  });
});
