import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { TRACKED_ORDER_PROJECTION } from 'src/offer/missing-order-tracked-order';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';

import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';

/**
 * #6402 Parts 33 and 34: the calls `MongoMissingOrdersAdapter` sends, on
 * stand-ins that keep each call and chain step, in CI. The filters are
 * compared as JSON text, so their key order is the one the services built
 * before the move; the contract pins what the calls answer.
 */
const CLAIM = '6402330000000000000000c1';
const MEMBER = '6402330000000000000000a1';
const OFFER = '6402330000000000000000b1';
const AT = new Date('2026-11-15T05:00:00.000Z');
const FROM = new Date('2026-09-01T00:00:00.000Z');
const TO = new Date('2026-10-01T00:00:00.000Z');
const WINDOW = { from: FROM, to: TO };

type Step = [string, ...unknown[]];

/** A model stand-in: every call answers a chain that logs its steps and resolves `answer`. */
function standIn(answer: unknown = null) {
  const calls: Array<{ method: string; args: unknown[]; steps: Step[] }> = [];
  const model = new Proxy(
    {},
    {
      get:
        (_target, method) =>
        (...args: unknown[]) => {
          const call = { method: String(method), args, steps: [] as Step[] };
          calls.push(call);
          const query: Record<string, unknown> = {
            exec: async () => {
              call.steps.push(['exec']);
              return answer;
            },
          };
          for (const step of [
            'select',
            'sort',
            'skip',
            'limit',
            'maxTimeMS',
            'hint',
            'lean',
          ]) {
            query[step] = (...stepArgs: unknown[]) => {
              call.steps.push([step, ...stepArgs]);
              return query;
            };
          }
          return query;
        },
    },
  );
  return { model, calls };
}

const text = (value: unknown) => JSON.stringify(value);

function adapterOver(claimAnswer: unknown = null) {
  const claims = standIn(claimAnswer);
  const offers = standIn([]);
  const users = standIn([]);
  const conversions = standIn([]);
  const fees = standIn();
  const deeplinks = standIn([]);
  const activations = standIn([]);
  const taps = standIn(null);
  const adapter = new MongoMissingOrdersAdapter(
    claims.model as never,
    offers.model as never,
    users.model as never,
    conversions.model as never,
    fees.model as never,
    deeplinks.model as never,
    activations.model as never,
    taps.model as never,
  );
  return {
    adapter,
    claims,
    offers,
    users,
    conversions,
    fees,
    deeplinks,
    activations,
    taps,
  };
}

describe('MongoMissingOrdersAdapter calls (#6402 Parts 33 and 34)', () => {
  it("builds the list's filter in the service's order, every criterion given", async () => {
    const { adapter, claims } = adapterOver();
    await adapter.countClaims({
      member: MEMBER,
      offerId: OFFER,
      partner: 'involve',
      statuses: ['under_review', 'investigating'],
      unansweredAsOf: AT,
      search: { text: MEMBER, memberId: MEMBER },
      filedFrom: AT,
      filedTo: AT,
    });
    const [filter] = claims.calls[0].args as [Record<string, unknown>];
    expect(text(filter)).toBe(
      text({
        user_id: MEMBER,
        offer_id: OFFER,
        'offer_snapshot.source': 'involve',
        status: { $in: ['under_review', 'investigating'] },
        partner_submitted_at: {
          $type: 'date',
          $lte: new Date('2026-10-16T05:00:00.000Z'),
        },
        partner_record_status: null,
        $or: [
          { order_id: { $regex: MEMBER, $options: 'i' } },
          { 'customer_snapshot.name': { $regex: MEMBER, $options: 'i' } },
          { 'customer_snapshot.email': { $regex: MEMBER, $options: 'i' } },
          { 'offer_snapshot.name': { $regex: MEMBER, $options: 'i' } },
          { user_id: MEMBER },
        ],
        createdAt: { $gte: AT, $lte: AT },
      }),
    );
    expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(filter.offer_id).toBeInstanceOf(Types.ObjectId);
    expect(
      ((filter.$or as Record<string, unknown>[])[4] as { user_id: unknown })
        .user_id,
    ).toBeInstanceOf(Types.ObjectId);
    expect(claims.calls[0].steps).toEqual([['exec']]);
  });

  it('sends a member list as ids and one status as itself', async () => {
    const { adapter, claims } = adapterOver();
    await adapter.listNewestClaims(
      { memberIds: [MEMBER], statuses: ['approved'] },
      200,
    );
    const [filter] = claims.calls[0].args as [Record<string, unknown>];
    expect(text(filter)).toBe(
      text({ user_id: { $in: [MEMBER] }, status: 'approved' }),
    );
    expect((filter.user_id as { $in: unknown[] }).$in[0]).toBeInstanceOf(
      Types.ObjectId,
    );
    expect(claims.calls[0].steps).toEqual([
      ['sort', { createdAt: -1 }],
      ['limit', 200],
      ['lean'],
      ['exec'],
    ]);
  });

  it.each([
    ['newest-filed', { createdAt: -1 }],
    ['longest-unanswered', { partner_submitted_at: 1, _id: 1 }],
  ] as const)('pages the list %s', async (order, sort) => {
    const { adapter, claims } = adapterOver();
    await adapter.listClaimsPage({}, order, { skip: 40, limit: 20 });
    expect(text(claims.calls[0].args)).toBe(text([{}]));
    expect(claims.calls[0].steps).toEqual([
      ['sort', sort],
      ['skip', 40],
      ['limit', 20],
      ['lean'],
      ['exec'],
    ]);
    expect(text(claims.calls[0].steps[0][1])).toBe(text(sort));
  });

  it('answers each stats aggregation as the model answers it, not awaited, so it starts when the stats await it', () => {
    const { adapter, claims } = adapterOver();
    const status = adapter.countClaimsByStatus([MEMBER]);
    const average = adapter.averageResolutionHours(null);
    expect(claims.calls.map((call) => call.method)).toEqual([
      'aggregate',
      'aggregate',
    ]);
    expect(claims.calls[0].steps).toEqual([]);
    expect(status).toHaveProperty('exec');
    expect(average).toHaveProperty('exec');
    expect(text(claims.calls[0].args)).toBe(
      text([
        [
          { $match: { user_id: { $in: [MEMBER] } } },
          {
            $group: {
              _id: '$status',
              count: { $sum: 1 },
              oldestCreatedAt: { $min: '$createdAt' },
            },
          },
        ],
      ]),
    );
    expect(text(claims.calls[1].args)).toBe(
      text([
        [
          { $match: { resolved_at: { $ne: null } } },
          {
            $project: {
              resolutionHours: {
                $divide: [
                  { $subtract: ['$resolved_at', '$createdAt'] },
                  3600000,
                ],
              },
            },
          },
          { $group: { _id: null, avgHours: { $avg: '$resolutionHours' } } },
        ],
      ]),
    );
  });

  it('counts the week and the no-answer frame with the filters the service sent', async () => {
    const { adapter, claims } = adapterOver();
    await adapter.countResolvedSince(null, 'rejected', AT);
    await adapter.countUnanswered([MEMBER], AT);
    expect(text(claims.calls[0].args)).toBe(
      text([{ status: 'rejected', resolved_at: { $gte: AT } }]),
    );
    expect(text(claims.calls[1].args)).toBe(
      text([
        {
          user_id: { $in: [MEMBER] },
          status: { $in: ['under_review', 'investigating'] },
          partner_submitted_at: {
            $type: 'date',
            $lte: new Date('2026-10-16T05:00:00.000Z'),
          },
          partner_record_status: null,
        },
      ]),
    );
  });

  it('sends both claim writes on the run session, guarded on New for the hand-off', async () => {
    const { adapter, claims } = adapterOver();
    const session = {
      withTransaction: async (work: () => Promise<unknown>) => work(),
      endSession: async () => undefined,
    };
    const transactions = new MongoTransactionAdapter({
      startSession: async () => session,
    } as never);
    await transactions.run(async (tx) => {
      await adapter.markSubmitted(
        CLAIM,
        { at: AT, by: 'admin-1', byName: 'Ops', to: null },
        tx,
      );
      await adapter.appendNote(
        CLAIM,
        { adminId: 'admin-1', adminName: 'Ops', text: 'x', at: AT },
        tx,
      );
    });
    const [submit, note] = claims.calls;
    expect(submit.method).toBe('findOneAndUpdate');
    expect(submit.args[2]).toEqual({ returnDocument: 'after', session });
    expect((submit.args[2] as { session: unknown }).session).toBe(session);
    expect(text(submit.args.slice(0, 2))).toBe(
      text([
        { _id: CLAIM, status: 'pending' },
        {
          $set: {
            status: 'under_review',
            partner_submitted_at: AT,
            partner_submitted_by: 'admin-1',
            partner_submitted_by_name: 'Ops',
            partner_submitted_to: null,
          },
        },
      ]),
    );
    expect(note.method).toBe('findByIdAndUpdate');
    expect(note.args[0]).toBeInstanceOf(Types.ObjectId);
    expect((note.args[2] as { session: unknown }).session).toBe(session);
    expect(text(note.args.slice(0, 2))).toBe(
      text([
        CLAIM,
        {
          $push: {
            notes: {
              admin_id: 'admin-1',
              admin_name: 'Ops',
              text: 'x',
              created_at: AT,
            },
          },
        },
      ]),
    );
    for (const call of [submit, note]) {
      expect(call.steps).toEqual([['lean'], ['exec']]);
    }
  });

  it("reads a member's market by the member id exactly as the claim holds it", async () => {
    const { adapter, users } = adapterOver();
    const held = { _id: new Types.ObjectId(MEMBER), name: 'a legacy row' };
    await adapter.findMemberMarket(held);
    expect(users.calls[0].method).toBe('findById');
    expect(users.calls[0].args).toHaveLength(1);
    expect(users.calls[0].args[0]).toBe(held);
    expect(users.calls[0].steps).toEqual([
      ['select', 'market'],
      ['lean'],
      ['exec'],
    ]);
  });

  it("scopes the member reads to the admin's markets, the home market with the members who have none", async () => {
    const { adapter, users } = adapterOver();
    await adapter.memberInScope(MEMBER, ['TH']);
    await adapter.listMemberIdsInScope(['VN']);
    expect(text(users.calls[0].args)).toBe(
      text([{ _id: MEMBER, market: { $in: ['TH', null] } }]),
    );
    expect(users.calls[0].method).toBe('findOne');
    expect(text(users.calls[1].args)).toBe(text([{ market: { $in: ['VN'] } }]));
    for (const call of users.calls) {
      expect(call.steps).toEqual([['select', '_id'], ['lean'], ['exec']]);
    }
  });

  it('reads the programmes, the conversions and the fee rate with their projections', async () => {
    const { adapter, offers, conversions, fees } = adapterOver();
    await adapter.findOfferNames([OFFER]);
    await adapter.findCashbackOffers([
      { source: 'involve', offer_id: 6101 },
      { source: 'manual', offer_id: 6105 },
    ]);
    await adapter.findTrackedConversions(MEMBER, 'ORD-1', 20);
    await adapter.findLiveFee();
    expect(text(offers.calls[0].args)).toBe(text([{ _id: { $in: [OFFER] } }]));
    expect(offers.calls[0].steps[0]).toEqual([
      'select',
      'offer_name offer_name_display',
    ]);
    expect(text(offers.calls[1].args)).toBe(
      text([
        {
          $or: [
            { source: 'involve', offer_id: 6101 },
            { source: 'manual', offer_id: 6105 },
          ],
        },
      ]),
    );
    expect(offers.calls[1].steps[0]).toEqual([
      'select',
      'source offer_id max_cap upsize_max_cap upsize_start_date upsize_end_date upsize_start_time upsize_end_time',
    ]);
    const [filter] = conversions.calls[0].args as [Record<string, unknown>];
    expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(Object.keys(filter)).toEqual(['user_id', '$or']);
    expect(conversions.calls[0].steps.map(([step]) => step)).toEqual([
      'select',
      'sort',
      'limit',
      'lean',
      'exec',
    ]);
    expect(conversions.calls[0].steps[1]).toEqual([
      'sort',
      { datetime_conversion: -1 },
    ]);
    expect(conversions.calls[0].steps[2]).toEqual(['limit', 20]);
    expect(String(conversions.calls[0].steps[0][1]).split(' ')).toEqual(
      expect.arrayContaining([
        'adv_sub1',
        'adv_sub5',
        'merchant_id',
        'datetime_conversion',
        'locked_cashback',
        'partner_reversal_open_at',
        'raw.partner_payment_status',
      ]),
    );
    expect(fees.calls[0]).toMatchObject({ method: 'findOne', args: [] });
    expect(fees.calls[0].steps).toEqual([
      ['select', 'system max_cap'],
      ['lean'],
      ['exec'],
    ]);
  });

  it('answers as the service did without the member, conversion and fee models, and sends nothing', async () => {
    const claims = standIn();
    const offers = standIn([]);
    const adapter = new MongoMissingOrdersAdapter(
      claims.model as never,
      offers.model as never,
    );
    await expect(adapter.findMemberMarket(MEMBER)).resolves.toBeNull();
    await expect(adapter.memberInScope(MEMBER, ['VN'])).resolves.toBe(false);
    await expect(adapter.listMemberIdsInScope(['VN'])).resolves.toEqual([]);
    expect(adapter.keepsConversions()).toBe(false);
    await expect(
      adapter.findTrackedConversions(MEMBER, 'ORD-1', 20),
    ).resolves.toEqual([]);
    await expect(adapter.findLiveFee()).resolves.toBeNull();
    expect(claims.calls).toEqual([]);
    expect(offers.calls).toEqual([]);
  });

  it('keeps conversions when it holds the conversion model', () => {
    expect(adapterOver().adapter.keepsConversions()).toBe(true);
  });

  // ---- the partner tracer's reads (#6402 Part 34) ---------------------------

  const TRACE_FIELDS =
    '_id offer_id source offer_name offer_name_display provider_offer_id affiliate_network_id brand_id tracking_period_mode tracking_mode tracking_days validation_terms';

  it("reads a claim's programme by the id exactly as the claim holds it, trace fields only", async () => {
    const { adapter, offers } = adapterOver();
    const held = new Types.ObjectId(OFFER);
    await adapter.findOfferForTrace(held);
    await adapter.findOfferForTrace('not an id');
    expect(offers.calls.map((call) => call.method)).toEqual([
      'findById',
      'findById',
    ]);
    expect(offers.calls[0].args).toHaveLength(1);
    expect(offers.calls[0].args[0]).toBe(held);
    expect(offers.calls[1].args[0]).toBe('not an id');
    for (const call of offers.calls) {
      expect(call.steps).toEqual([
        ['select', TRACE_FIELDS],
        ['lean'],
        ['exec'],
      ]);
    }
  });

  it('asks for the programmes of each offer number once, on any network, trace fields only', async () => {
    const { adapter, offers } = adapterOver();
    await adapter.findOffersByProviderIds([6101, 6102, 6101]);
    expect(offers.calls[0].method).toBe('find');
    expect(text(offers.calls[0].args)).toBe(
      text([{ offer_id: { $in: [6101, 6102] } }]),
    );
    expect(offers.calls[0].steps).toEqual([
      ['select', TRACE_FIELDS],
      ['lean'],
      ['exec'],
    ]);
  });

  it("reads a member's tracking links with a click inside the window or made inside it", async () => {
    const { adapter, deeplinks } = adapterOver();
    await adapter.findMemberLinkTaps(MEMBER, WINDOW);
    expect(deeplinks.calls[0].method).toBe('find');
    const [filter] = deeplinks.calls[0].args as [Record<string, unknown>];
    expect(text(filter)).toBe(
      text({
        user_id: MEMBER,
        $or: [
          { click_date: { $elemMatch: { $gte: FROM, $lt: TO } } },
          { createdAt: { $gte: FROM, $lt: TO } },
        ],
      }),
    );
    expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(deeplinks.calls[0].steps).toEqual([
      ['select', 'source offer_id click_date createdAt'],
      ['lean'],
      ['exec'],
    ]);
  });

  it("reads a member's activation receipts by the member's id as text, not as an ObjectId", async () => {
    const { adapter, activations } = adapterOver();
    await adapter.findMemberActivations(MEMBER, WINDOW);
    expect(activations.calls[0].method).toBe('find');
    const [filter] = activations.calls[0].args as [Record<string, unknown>];
    expect(text(filter)).toBe(
      text({ user_id: MEMBER, createdAt: { $gte: FROM, $lt: TO } }),
    );
    expect(filter.user_id).toBe(MEMBER);
    expect(activations.calls[0].steps).toEqual([
      ['select', 'offer_id catalog_offer_id catalog_offer_source createdAt'],
      ['lean'],
      ['exec'],
    ]);
  });

  it("reads a member's failed taps time-boxed, hinted to the member index, newest first, up to the limit it is given", async () => {
    const { adapter, taps } = adapterOver();
    await adapter.findMemberFailedTaps(MEMBER, WINDOW, 200);
    await adapter.findMemberFailedTaps(MEMBER, WINDOW, 7);
    expect(taps.calls.map((call) => call.method)).toEqual(['find', 'find']);
    const [filter] = taps.calls[0].args as [Record<string, unknown>];
    expect(text(filter)).toBe(
      text({
        user_id: MEMBER,
        result: 'failure',
        occurred_at: { $gte: FROM, $lt: TO },
      }),
    );
    expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
    const steps = (limit: number) => [
      ['select', 'partner offer_id failure_code occurred_at'],
      ['sort', { occurred_at: -1 }],
      ['limit', limit],
      ['maxTimeMS', 2000],
      ['hint', TRACKING_TAP_MEMBER_OFFER_TIME_INDEX],
      ['lean'],
      ['exec'],
    ];
    expect(taps.calls[0].steps).toEqual(steps(200));
    expect(taps.calls[1].steps).toEqual(steps(7));
    expect(text(taps.calls[0].steps[1][1])).toBe(text({ occurred_at: -1 }));
  });

  it("reads the tap log's oldest row time-boxed and hinted to the result and time index", async () => {
    const { adapter, taps } = adapterOver();
    await adapter.findOldestTap();
    expect(taps.calls[0].method).toBe('findOne');
    expect(text(taps.calls[0].args)).toBe(
      text([{ result: { $in: ['success', 'failure'] } }]),
    );
    expect(taps.calls[0].steps).toEqual([
      ['sort', { occurred_at: 1 }],
      ['select', 'occurred_at'],
      ['maxTimeMS', 2000],
      ['hint', TRACKING_TAP_RESULT_TIME_INDEX],
      ['lean'],
      ['exec'],
    ]);
  });

  // ---- the partner-record sync (#6402 Part 34) ------------------------------

  it('reads the open claims oldest filed first with the sync fields, one more than the cap it is given', async () => {
    const { adapter, claims } = adapterOver();
    await adapter.listOpenClaims(
      ['pending', 'under_review', 'investigating'],
      1001,
    );
    expect(claims.calls[0].method).toBe('find');
    expect(text(claims.calls[0].args)).toBe(
      text([{ status: { $in: ['pending', 'under_review', 'investigating'] } }]),
    );
    expect(claims.calls[0].steps).toEqual([
      [
        'select',
        '_id user_id order_id orderId status partner_record_status partner_record_conversion_ids partner_record_linked_at',
      ],
      ['sort', { createdAt: 1 }],
      ['limit', 1001],
      ['lean'],
      ['exec'],
    ]);
  });

  it('sends the compare-and-set as one updateOne, the claim id as an ObjectId, the fields as one $set, and answers whether a claim matched', async () => {
    const fields = {
      status: 'approved',
      resolved_at: AT,
      partner_record_status: 'approved',
    };
    const matched = adapterOver({ matchedCount: 1, modifiedCount: 1 });
    await expect(
      matched.adapter.applyPartnerRecord(CLAIM, 'under_review', fields),
    ).resolves.toBe(true);
    const [call] = matched.claims.calls;
    expect(call.method).toBe('updateOne');
    expect(text(call.args)).toBe(
      text([{ _id: CLAIM, status: 'under_review' }, { $set: fields }]),
    );
    const [filter, update] = call.args as [
      Record<string, unknown>,
      { $set: unknown },
    ];
    expect(Object.keys(filter)).toEqual(['_id', 'status']);
    expect(filter._id).toBeInstanceOf(Types.ObjectId);
    expect(update.$set).toBe(fields);
    expect(call.steps).toEqual([['exec']]);
    const raced = adapterOver({ matchedCount: 0, modifiedCount: 0 });
    await expect(
      raced.adapter.applyPartnerRecord(CLAIM, 'under_review', fields),
    ).resolves.toBe(false);
  });

  it("reads the partner record's conversions with the identity fields and the rejection reason, not the settlement fields", async () => {
    const { adapter, conversions } = adapterOver();
    await adapter.findPartnerRecordConversions(MEMBER, 'ORD-1', 20);
    await adapter.findTrackedConversions(MEMBER, 'ORD-1', 20);
    const [filter] = conversions.calls[0].args as [Record<string, unknown>];
    expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
    expect(Object.keys(filter)).toEqual(['user_id', '$or']);
    expect(conversions.calls[0].steps).toEqual([
      ['select', `${TRACKED_ORDER_PROJECTION} rejection_reason_type`],
      ['sort', { datetime_conversion: -1 }],
      ['limit', 20],
      ['lean'],
      ['exec'],
    ]);
    expect(text(conversions.calls[0].args)).toBe(
      text(conversions.calls[1].args),
    );
    expect(conversions.calls[1].steps[0][1]).not.toBe(
      conversions.calls[0].steps[0][1],
    );
  });
});
