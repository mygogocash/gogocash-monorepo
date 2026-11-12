import { ConflictException } from '@nestjs/common';
import { Mongoose, Types } from 'mongoose';

import { MissionOrderSchema } from 'src/offer/schemas/missing-order.schema';

import { MissingOrdersService } from './missing-orders.service';

const CLAIM_ID = new Types.ObjectId('507f1f77bcf86cd799439010');
const USER_ID = new Types.ObjectId('507f1f77bcf86cd799439011');
const OFFER_ID = new Types.ObjectId('507f1f77bcf86cd799439012');

function canonicalClaim(overrides: Record<string, unknown> = {}) {
  return {
    _id: CLAIM_ID,
    user_id: USER_ID,
    offer_id: OFFER_ID,
    customer_snapshot: {
      name: 'Claim Seeker',
      email: 'seeker@example.com',
      phone: '+66812345678',
    },
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 5031,
      name: 'Example Store',
    },
    order_id: 'ORDER-9',
    purchase_date: new Date('2026-07-01T00:00:00.000Z'),
    order_amount: 1299.5,
    currency: 'THB',
    remarks: 'Tracking was missing',
    evidence_refs: ['private://missing-orders/receipt.jpg'],
    status: 'pending',
    assigned_to: null,
    resolution_note: null,
    rejection_reason: null,
    resolved_at: null,
    notes: [
      {
        admin_id: 'admin-1',
        admin_name: 'Support One',
        text: 'Requested provider confirmation',
        created_at: new Date('2026-07-02T03:04:05.000Z'),
      },
    ],
    schema_version: 2,
    createdAt: new Date('2026-07-01T01:02:03.000Z'),
    updatedAt: new Date('2026-07-02T03:04:05.000Z'),
    ...overrides,
  };
}

function queryReturning(result: unknown) {
  const query: Record<string, jest.Mock> = {};
  for (const method of ['sort', 'skip', 'limit', 'lean']) {
    query[method] = jest.fn().mockReturnValue(query);
  }
  query.exec = jest.fn().mockResolvedValue(result);
  return query;
}

/** A Mongo session whose transaction runs the work once, like a clean commit. */
function makeSession() {
  return {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => {
      await work();
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

function makeActivity() {
  return { appendRequired: jest.fn().mockResolvedValue(undefined) };
}

/** The claimant's user row, read for the market the audit row is scoped to. */
function makeUserModel(market: string | null) {
  const query: Record<string, jest.Mock> = {};
  query.select = jest.fn(() => query);
  query.lean = jest.fn(() => query);
  query.exec = jest
    .fn()
    .mockResolvedValue(market === null ? null : { _id: USER_ID, market });
  return { findById: jest.fn(() => query) };
}

function makeModel(row: Record<string, unknown> = canonicalClaim()) {
  const listQuery = queryReturning([row]);
  const detailQuery = queryReturning(row);
  const updateQuery = queryReturning(row);
  const session = makeSession();
  return {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    session,
    aggregate: jest
      .fn()
      .mockResolvedValueOnce([
        {
          _id: 'pending',
          count: 2,
          oldestCreatedAt: new Date('2026-07-03T08:00:00.000Z'),
        },
        {
          _id: 'investigating',
          count: 1,
          oldestCreatedAt: new Date('2026-06-01T00:00:00.000Z'),
        },
        {
          _id: 'approved',
          count: 3,
          oldestCreatedAt: new Date('2026-05-01T00:00:00.000Z'),
        },
        { _id: 'rejected', count: 1 },
      ])
      .mockResolvedValueOnce([{ avgHours: 6.5 }]),
    // #3115 (D27): the no-answer count (its filter has partner_submitted_at) is 2.
    countDocuments: jest.fn((filter: Record<string, unknown> = {}) =>
      queryReturning(
        filter.partner_submitted_at
          ? 2
          : filter.status === 'approved'
            ? 3
            : filter.status === 'rejected'
              ? 1
              : 1,
      ),
    ),
    find: jest.fn().mockReturnValue(listQuery),
    findById: jest.fn().mockReturnValue(detailQuery),
    findByIdAndUpdate: jest.fn().mockReturnValue(updateQuery),
    listQuery,
    detailQuery,
    updateQuery,
  };
}

describe('MissingOrdersService canonical MissionOrder contract', () => {
  it('registers the canonical model in missionorders with normalized status and immutable provenance indexes', () => {
    expect(MissionOrderSchema.get('collection')).toBe('missionorders');
    expect(MissionOrderSchema.path('status').options.enum).toEqual([
      'pending',
      'under_review',
      'approved',
      'rejected',
    ]);

    const indexes = MissionOrderSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { legacy_collection: 1, legacy_id: 1 },
          expect.objectContaining({
            unique: true,
            partialFilterExpression: {
              legacy_collection: { $exists: true },
              legacy_id: { $exists: true },
            },
          }),
        ],
        [
          { dedupe_key: 1 },
          expect.objectContaining({
            unique: true,
            partialFilterExpression: { dedupe_key: { $type: 'string' } },
          }),
        ],
      ]),
    );
  });

  function makeOfferModel(
    rows: Array<{
      _id: Types.ObjectId;
      offer_name?: string;
      offer_name_display?: string;
    }> = [],
  ) {
    return {
      find: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(rows),
          }),
        }),
      }),
    };
  }

  it('maps a customer-submitted canonical row to the explicit Admin claim DTO', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    const result = await service.findAll({ page: '1', limit: '20' });

    expect(result.data).toEqual([
      {
        id: CLAIM_ID.toHexString(),
        userId: USER_ID.toHexString(),
        userName: 'Claim Seeker',
        email: 'seeker@example.com',
        phone: '+66812345678',
        merchantId: OFFER_ID.toHexString(),
        merchantName: 'Example Store',
        offerSource: 'involve',
        providerOfferId: 5031,
        orderId: 'ORDER-9',
        orderAmount: 1299.5,
        currency: 'THB',
        purchaseDate: '2026-07-01T00:00:00.000Z',
        expectedCashback: null,
        overrideCashback: null,
        submittedDate: '2026-07-01T01:02:03.000Z',
        remarks: 'Tracking was missing',
        status: 'pending',
        assignedTo: null,
        evidence: ['private://missing-orders/receipt.jpg'],
        notes: [
          {
            adminId: 'admin-1',
            adminName: 'Support One',
            note: 'Requested provider confirmation',
            timestamp: '2026-07-02T03:04:05.000Z',
          },
        ],
        resolutionNote: null,
        rejectionReason: null,
        resolvedAt: null,
        schemaVersion: 2,
        partnerTracking: null,
        partnerSubmittedAt: null,
        partnerSubmittedByName: null,
        partnerSubmittedTo: null,
        partnerRecord: null,
        partnerSettlement: null,
        resolvedBy: null,
      },
    ]);
    expect(result).toMatchObject({
      meta: { limit: 20, page: 1, total: 1, totalPages: 1 },
    });
  });

  it('#3115 > maps the partner record the sync linked, admin only', async () => {
    const model = makeModel(
      canonicalClaim({
        status: 'approved',
        resolved_by: 'partner_record',
        partner_record_status: 'approved',
        partner_record_conversion_ids: ['676970821'],
        partner_record_linked_at: new Date('2026-10-21T05:20:00.000Z'),
      }),
    );
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    const result = await service.findAll({ page: '1', limit: '20' });

    expect(result.data[0]).toMatchObject({
      status: 'approved',
      resolvedBy: 'partner_record',
      partnerRecord: {
        status: 'approved',
        conversionIds: ['676970821'],
        linkedAt: '2026-10-21T05:20:00.000Z',
      },
    });
  });

  it('accepts a phone-only Firebase customer snapshot and maps missing identity fields safely', async () => {
    const isolatedMongoose = new Mongoose();
    const PhoneOnlyMissionOrder = isolatedMongoose.model(
      'PhoneOnlyMissionOrder',
      MissionOrderSchema.clone(),
    );
    const phoneOnly = new PhoneOnlyMissionOrder(
      canonicalClaim({
        customer_snapshot: {
          name: null,
          email: null,
          phone: '+66812345678',
        },
      }),
    );

    await expect(phoneOnly.validate()).resolves.toBeUndefined();

    const model = makeModel(
      phoneOnly.toObject() as unknown as Record<string, unknown>,
    );
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );
    const result = await service.findOne(CLAIM_ID.toHexString());

    // D3 (#3667): no username is an empty name, never a placeholder.
    expect(result).toMatchObject({
      userName: '',
      email: null,
      phone: '+66812345678',
    });
    expect(result).not.toHaveProperty('dedupeKey');
    expect(result).not.toHaveProperty('migrationChecksum');
  });

  it('#474 > given blank offer_snapshot.name > then fills merchantName from live offer', async () => {
    const model = makeModel(
      canonicalClaim({
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 5031,
          name: '',
        },
      }),
    );
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel([
        {
          _id: OFFER_ID,
          offer_name: 'OPPO Affiliate',
          offer_name_display: 'OPPO',
        },
      ]) as never,
    );

    const result = await service.findAll({ page: '1', limit: '20' });
    expect(result.data[0]?.merchantName).toBe('OPPO');
  });

  it('given a date range > then the filter it sends survives connection sanitizeFilter (#6198)', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await service.findAll({
      page: '1',
      limit: '20',
      from: '2026-07-01',
      to: '2026-07-31',
    } as never);

    // The production connection sanitizes filters; an untrusted range would
    // be cast as a literal value and fail with "Cast to date failed".
    const sanitized = new Mongoose();
    sanitized.set('sanitizeFilter', true);
    const query = sanitized
      .model('MissingOrderSanitizeProbe', MissionOrderSchema.clone())
      .find(model.find.mock.calls[0][0] as Record<string, unknown>);
    (query as unknown as { _castConditions(): void })._castConditions();
    expect(query.error()?.message).toBeUndefined();
    expect(query.getFilter().createdAt).toEqual({
      $gte: new Date('2026-07-01T00:00:00.000Z'),
      $lte: new Date('2026-07-31T23:59:59.999Z'),
    });
  });

  it('applies the Admin date range and escaped search to canonical fields', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await service.findAll({
      page: '1',
      limit: '20',
      search: 'ORDER.*(',
      from: '2026-07-01',
      to: '2026-07-31',
    } as never);

    expect(model.find).toHaveBeenCalledWith({
      createdAt: {
        $gte: new Date('2026-07-01T00:00:00.000Z'),
        $lte: new Date('2026-07-31T23:59:59.999Z'),
      },
      $or: [
        { order_id: { $regex: 'ORDER\\.\\*\\(', $options: 'i' } },
        {
          'customer_snapshot.name': {
            $regex: 'ORDER\\.\\*\\(',
            $options: 'i',
          },
        },
        {
          'customer_snapshot.email': {
            $regex: 'ORDER\\.\\*\\(',
            $options: 'i',
          },
        },
        {
          'offer_snapshot.name': {
            $regex: 'ORDER\\.\\*\\(',
            $options: 'i',
          },
        },
      ],
    });
  });

  it('filters claims by offerId when a valid Mongo id is provided', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await service.findAll({
      page: '1',
      limit: '20',
      offerId: OFFER_ID.toHexString(),
    });

    expect(model.find).toHaveBeenCalledWith({
      offer_id: OFFER_ID,
    });
  });

  it('rejects an invalid offerId instead of silently dropping the filter', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await expect(
      service.findAll({ page: '1', limit: '20', offerId: 'not-an-id' }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'The offerId you provided is not valid.',
    });
    expect(model.find).not.toHaveBeenCalled();
  });

  it('normalizes investigating in stats and exposes the shape consumed by Admin', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await expect(service.getStats()).resolves.toEqual({
      byStatus: {
        pending: 2,
        under_review: 1,
        approved: 3,
        rejected: 1,
      },
      totalOpen: 3,
      pendingReview: 3,
      approvedWeek: 3,
      rejectedWeek: 1,
      avgResolutionHours: 6.5,
      // Only New claims count: the older Submitted and Approved rows above
      // are not waiting to be sent to the partner.
      oldestPendingAt: '2026-07-03T08:00:00.000Z',
      byStage: {
        toSend: 2,
        submitted: 1,
        approved: 3,
        paid: 0,
        rejected: 1,
        noAnswer: 2,
      },
      stageCountCapped: false,
    });
  });

  it('stats > given New claims under several stored statuses > then the oldest filed date is the earliest of them', async () => {
    const model = makeModel();
    // An unrecognised legacy status reads as New (normalizeMissionOrderStatus),
    // so its claims are still to send and its date counts.
    model.aggregate = jest
      .fn()
      .mockResolvedValueOnce([
        {
          _id: 'pending',
          count: 4,
          oldestCreatedAt: new Date('2026-10-14T02:00:00.000Z'),
        },
        {
          _id: 'legacy-open',
          count: 3,
          oldestCreatedAt: new Date('2026-10-12T14:33:00.000Z'),
        },
        {
          _id: 'under_review',
          count: 1,
          oldestCreatedAt: new Date('2026-09-01T00:00:00.000Z'),
        },
      ])
      .mockResolvedValueOnce([]);
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    const stats = await service.getStats();

    expect(stats.byStatus.pending).toBe(7);
    expect(stats.oldestPendingAt).toBe('2026-10-12T14:33:00.000Z');
    const statusPipeline = model.aggregate.mock.calls[0][0];
    expect(statusPipeline).toEqual([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          oldestCreatedAt: { $min: '$createdAt' },
        },
      },
    ]);
  });

  it('stats > given no claims still to send > then the oldest filed date is null', async () => {
    const model = makeModel();
    model.aggregate = jest
      .fn()
      .mockResolvedValueOnce([
        {
          _id: 'approved',
          count: 2,
          oldestCreatedAt: new Date('2026-08-01T00:00:00.000Z'),
        },
        // A New group with no usable date must not invent one.
        { _id: 'pending', count: 1, oldestCreatedAt: null },
      ])
      .mockResolvedValueOnce([]);
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await expect(service.getStats()).resolves.toMatchObject({
      oldestPendingAt: null,
    });
  });

  it('stats > given a country admin > then the oldest filed date comes from claims in their markets only', async () => {
    const model = makeModel();
    const userModel = {
      find: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([{ _id: USER_ID }]),
          }),
        }),
      }),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      userModel as never,
    );

    const stats = await service.getStats({
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    });

    expect(userModel.find).toHaveBeenCalledWith({ market: { $in: ['VN'] } });
    expect(model.aggregate.mock.calls[0][0][0]).toEqual({
      $match: { user_id: { $in: [USER_ID] } },
    });
    expect(stats.oldestPendingAt).toBe('2026-07-03T08:00:00.000Z');
  });

  it('stats > given a country admin with no members in their markets > then the oldest filed date is null', async () => {
    const model = makeModel();
    const userModel = {
      find: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      }),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      userModel as never,
    );

    await expect(
      service.getStats({
        scope: { kind: 'country', countryCodes: ['LA'] },
        countrySet: ['LA'],
      }),
    ).resolves.toMatchObject({ totalOpen: 0, oldestPendingAt: null });
    expect(model.aggregate).not.toHaveBeenCalled();
  });

  /*
   * #3503 (owner decision 15 Oct 2026): Submit is one-way. A submitted claim
   * cannot be moved back to New, and nobody is assigned a claim, so the
   * service has no way to do either.
   */
  it.each(['unsubmit', 'assign'])(
    '#3503 > %s > is gone: a submit cannot be undone and nobody is assigned',
    (method) => {
      const service = new MissingOrdersService(
        makeModel() as never,
        makeOfferModel() as never,
      );

      expect((service as unknown as Record<string, unknown>)[method]).toBe(
        undefined,
      );
    },
  );

  it('schema > declares the partner submission fields so a save is not silently dropped', () => {
    for (const path of [
      'partner_submitted_at',
      'partner_submitted_by',
      'partner_submitted_by_name',
      'partner_submitted_to',
    ]) {
      expect(MissionOrderSchema.path(path)).toBeDefined();
    }
  });

  function makeTracer(tracking: Record<string, unknown>) {
    return { traceClaim: jest.fn().mockResolvedValue(tracking) };
  }

  const TRACKING = {
    found: true,
    partner: 'Involve Asia',
    partnerSource: 'involve',
    programme: 'Shopee TH - CPS',
    providerOfferId: 5031,
    lastTapAt: '2026-06-30T07:03:00.000Z',
    tapCount: 1,
    programmeTaps: [
      {
        partner: 'Involve Asia',
        programme: 'Shopee TH - CPS',
        lastTapAt: '2026-06-30T07:03:00.000Z',
      },
    ],
  };

  const SUBMITTED_ROW = canonicalClaim({
    status: 'under_review',
    partner_submitted_at: new Date('2026-07-03T03:20:00.000Z'),
    partner_submitted_by: 'admin-7',
    partner_submitted_by_name: 'Ploy',
    partner_submitted_to: 'Involve Asia',
  });

  function submitFixture(
    options: {
      updated?: Record<string, unknown> | null;
      market?: string | null;
    } = {},
  ) {
    const model = {
      ...makeModel(canonicalClaim()),
      findOneAndUpdate: jest
        .fn()
        .mockReturnValue(
          queryReturning(
            options.updated === undefined ? SUBMITTED_ROW : options.updated,
          ),
        ),
    };
    const activity = makeActivity();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      makeUserModel(options.market ?? 'TH') as never,
      makeTracer(TRACKING) as never,
      undefined,
      activity as never,
    );
    return { model, activity, service, session: model.session };
  }

  it('submit > given a New claim > then marks it Submitted with who, when and which partner, in one transaction', async () => {
    const { model, service, session } = submitFixture();

    const result = await service.submit(CLAIM_ID.toHexString(), {
      adminId: 'admin-7',
      adminName: 'Ploy',
    });

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: CLAIM_ID, status: 'pending' },
      {
        $set: {
          status: 'under_review',
          partner_submitted_at: expect.any(Date),
          partner_submitted_by: 'admin-7',
          partner_submitted_by_name: 'Ploy',
          partner_submitted_to: 'Involve Asia',
        },
      },
      { returnDocument: 'after', session },
    );
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: 'under_review',
      partnerSubmittedAt: '2026-07-03T03:20:00.000Z',
      partnerSubmittedByName: 'Ploy',
      partnerSubmittedTo: 'Involve Asia',
    });
  });

  // #3503: each hand-off to a partner leaves a permanent admin activity row,
  // written in the same transaction as the status change.
  it('submit > given a New claim > then records who sent it to which partner in admin activity, without member PII', async () => {
    const { activity, service, session } = submitFixture();

    await service.submit(CLAIM_ID.toHexString(), {
      adminId: 'admin-7',
      adminName: 'Ploy',
    });

    expect(activity.appendRequired).toHaveBeenCalledTimes(1);
    expect(activity.appendRequired).toHaveBeenCalledWith(
      {
        actor_type: 'admin',
        actor_id: 'admin-7',
        actor_label: 'Ploy',
        action: 'missing_order.submitted',
        entity_type: 'missing_order',
        entity_id: CLAIM_ID.toHexString(),
        summary: `Submitted missing-order claim ${CLAIM_ID.toHexString()} to Involve Asia`,
        metadata: {
          order_id: 'ORDER-9',
          partner: 'Involve Asia',
          market: 'TH',
          subject_ids: [USER_ID.toHexString()],
        },
      },
      session,
    );
    expect(JSON.stringify(activity.appendRequired.mock.calls)).not.toMatch(
      /Claim Seeker|seeker@example\.com|\+66812345678|receipt\.jpg/,
    );
  });

  it('submit > given the activity row cannot be written > then the submit fails inside the transaction and the session still ends', async () => {
    const { activity, model, service, session } = submitFixture();
    activity.appendRequired.mockRejectedValueOnce(new Error('audit offline'));

    await expect(
      service.submit(CLAIM_ID.toHexString(), {
        adminId: 'admin-7',
        adminName: 'Ploy',
      }),
    ).rejects.toThrow('audit offline');
    // The status write and the audit row share the one transaction, so a lost
    // audit row aborts the status change with it.
    expect(model.findOneAndUpdate.mock.calls[0]?.[2]).toEqual({
      returnDocument: 'after',
      session,
    });
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('submit > given no admin activity store > then refuses before writing anything', async () => {
    const model = {
      ...makeModel(canonicalClaim()),
      findOneAndUpdate: jest.fn(),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      undefined,
      makeTracer(TRACKING) as never,
    );

    await expect(
      service.submit(CLAIM_ID.toHexString(), {
        adminId: 'admin-7',
        adminName: 'Ploy',
      }),
    ).rejects.toMatchObject({ status: 503 });
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('submit > given a blank submitter name > then records the admin id, never an empty name', async () => {
    const { model, activity, service } = submitFixture();

    await service.submit(CLAIM_ID.toHexString(), {
      adminId: 'admin-7',
      adminName: '  ',
    });

    expect(model.findOneAndUpdate.mock.calls[0]?.[1]).toMatchObject({
      $set: { partner_submitted_by_name: 'admin-7' },
    });
    expect(activity.appendRequired.mock.calls[0]?.[0]).toMatchObject({
      actor_label: 'admin-7',
    });
  });

  it('submit > given a claim that is no longer New > then refuses with 409 and records nothing', async () => {
    const { activity, service } = submitFixture({ updated: null });

    await expect(
      service.submit(CLAIM_ID.toHexString(), {
        adminId: 'admin-7',
        adminName: 'Ploy',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(activity.appendRequired).not.toHaveBeenCalled();
  });

  it('findOne > given a partner tracer > then attaches the partner tracking for the claim', async () => {
    const model = makeModel();
    const tracer = makeTracer(TRACKING);
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      undefined,
      tracer as never,
    );

    const result = await service.findOne(CLAIM_ID.toHexString());

    expect(tracer.traceClaim).toHaveBeenCalledWith(
      expect.objectContaining({ _id: CLAIM_ID, user_id: USER_ID }),
    );
    expect(result.partnerTracking).toEqual(TRACKING);
  });

  it('findAll > given a partner tracer > then attaches partner tracking to every row', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      undefined,
      makeTracer(TRACKING) as never,
    );

    const result = await service.findAll({ page: '1', limit: '20' });

    expect(result.data[0]?.partnerTracking).toEqual(TRACKING);
  });

  /**
   * #3094 — the claimant's own conversions that already are the claim's
   * order, read through the merchant-order identity (#3093). Admin only;
   * Submit is refused while any exist.
   */
  describe('#3094 tracked conversions', () => {
    const otherUserId = new Types.ObjectId('507f1f77bcf86cd799439099');

    /**
     * Answers the service's filter like Mongo (user_id plus the per-field
     * regexes) and returns only the selected fields, so a projection that
     * drops a field the identity needs fails here.
     */
    function conversionStore(rows: Record<string, unknown>[]) {
      return {
        find: jest.fn((filter: Record<string, any>) => {
          const matches = rows.filter(
            (row) =>
              String(row.user_id) === String(filter.user_id) &&
              (filter.$or as Record<string, any>[]).some((clause) => {
                const [field, value] = Object.entries(clause)[0];
                return (
                  typeof row[field] === 'string' &&
                  new RegExp(value.$regex, value.$options).test(
                    row[field] as string,
                  )
                );
              }),
          );
          let fields: string[] | null = null;
          let limit = Number.POSITIVE_INFINITY;
          const query: Record<string, jest.Mock> = {};
          query.select = jest.fn((projection: string) => {
            fields = projection.split(/\s+/);
            return query;
          });
          query.sort = jest.fn(() => query);
          query.limit = jest.fn((count: number) => {
            limit = count;
            return query;
          });
          query.lean = jest.fn(() => query);
          query.exec = jest.fn(async () =>
            matches
              .slice(0, limit)
              .map((row) =>
                fields
                  ? Object.fromEntries(
                      Object.entries(row).filter(([key]) =>
                        fields!.includes(key),
                      ),
                    )
                  : row,
              ),
          );
          return query;
        }),
      };
    }

    /** The claim's order ORDER-9 as one Shopee order line (#3093). */
    const trackedRow = {
      user_id: USER_ID,
      merchant_id: 101,
      conversion_id: 676970821,
      conversion_status: 'paid',
      offer_name: 'Shopee TH - CPS',
      adv_sub1: '112233445566 | order-9',
      adv_sub2: 'Popular phone case',
      datetime_conversion: new Date('2026-06-24T10:00:00.000Z'),
    };

    it('findOne > given the claimant already has the order as a conversion > then lists it, admin only', async () => {
      const conversionModel = conversionStore([
        trackedRow,
        { ...trackedRow, user_id: otherUserId, conversion_id: 1 },
      ]);
      const service = new MissingOrdersService(
        makeModel() as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionModel as never,
      );

      const result = await service.findOne(CLAIM_ID.toHexString());

      expect(result.trackedConversions).toEqual([
        {
          conversionId: '676970821',
          status: 'approved',
          offerName: 'Shopee TH - CPS',
          convertedAt: '2026-06-24T10:00:00.000Z',
        },
      ]);
      // #3502 — stored `paid` is still canonical `approved` on the line, and
      // the settlement keeps the partner's paid word.
      expect(result.partnerSettlement).toMatchObject({
        payment: 'paid',
        paymentKnown: true,
        partnerPaid: true,
        conversionIds: ['676970821'],
        withdrawable: true,
      });
      expect(result.expectedCashback).toBeNull();
      // Scoped to the claimant: the other member's conversion is never read.
      const filter = conversionModel.find.mock.calls[0][0];
      expect(String(filter.user_id)).toBe(USER_ID.toHexString());
    });

    describe('#3107 D3 paid-only cut-over through the claim projection', () => {
      const CUT_OVER = '2026-11-10T00:00:00+07:00';
      const BEFORE = new Date('2026-11-01T03:00:00.000Z');
      const AFTER = new Date('2026-11-20T03:00:00.000Z');
      const previous = process.env.PAID_ONLY_WITHDRAW_FROM;

      beforeEach(() => {
        process.env.PAID_ONLY_WITHDRAW_FROM = CUT_OVER;
      });

      afterEach(() => {
        if (previous === undefined) {
          delete process.env.PAID_ONLY_WITHDRAW_FROM;
        } else {
          process.env.PAID_ONLY_WITHDRAW_FROM = previous;
        }
      });

      /**
       * The claim's withdrawable flag, read through the same restricted
       * projection the claim view uses, so a field the projection drops is missing.
       */
      async function claimWithdrawable(row: Record<string, unknown>) {
        const service = new MissingOrdersService(
          makeModel() as never,
          makeOfferModel() as never,
          undefined,
          undefined,
          conversionStore([{ ...trackedRow, ...row }]) as never,
        );
        const result = await service.findOne(CLAIM_ID.toHexString());
        return result.partnerSettlement?.withdrawable;
      }

      it('given a partner-paid order bought after the cut-over > then the claim view reads the paid time and says withdrawable', async () => {
        expect(
          await claimWithdrawable({
            conversion_status: 'approved',
            datetime_conversion: AFTER,
            partner_paid_at: AFTER,
          }),
        ).toBe(true);
      });

      it('given an order approved after the cut-over but bought before it > then the claim view reads the approval time and waits', async () => {
        expect(
          await claimWithdrawable({
            conversion_status: 'approved',
            datetime_conversion: BEFORE,
            partner_approved_at: AFTER,
          }),
        ).toBe(false);
      });

      it('given an order bought after the cut-over and not paid > then the claim view waits', async () => {
        expect(
          await claimWithdrawable({
            conversion_status: 'approved',
            datetime_conversion: AFTER,
          }),
        ).toBe(false);
      });

      it('given an order approved after the cut-over and not paid, with an open take-back > then the claim view still says withdrawable, as the gate counts it', async () => {
        expect(
          await claimWithdrawable({
            conversion_status: 'approved',
            datetime_conversion: AFTER,
            partner_approved_at: AFTER,
            partner_reversal_open_at: AFTER,
          }),
        ).toBe(true);
      });

      it('given an order bought after the cut-over whose partner word is paid > then the claim view says withdrawable', async () => {
        expect(
          await claimWithdrawable({
            conversion_status: 'approved',
            datetime_conversion: AFTER,
            partner_status: 'paid',
          }),
        ).toBe(true);
      });
    });

    describe('#3106 lock at Confirmed through the claim projection', () => {
      const previous = process.env.CASHBACK_LOCK_ENABLED;
      afterEach(() => {
        if (previous === undefined) delete process.env.CASHBACK_LOCK_ENABLED;
        else process.env.CASHBACK_LOCK_ENABLED = previous;
      });

      /**
       * The claim's member cashback, read through the same restricted
       * projection the claim view uses, so a field the projection drops is missing.
       */
      async function claimCashback(row: Record<string, unknown>) {
        const service = new MissingOrdersService(
          makeModel() as never,
          makeOfferModel() as never,
          undefined,
          undefined,
          conversionStore([{ ...trackedRow, ...row }]) as never,
        );
        const result = await service.findOne(CLAIM_ID.toHexString());
        return result.partnerSettlement?.cashback;
      }
      const lockedLine = {
        conversion_status: 'approved',
        currency: 'THB',
        payout: 30,
        terms_fee_percent: 30,
        locked_cashback: 28,
      };

      it('findOne > #3106 > given an order locked at Confirmed and the switch on > then the claim view shows the locked cashback, read through its projection', async () => {
        process.env.CASHBACK_LOCK_ENABLED = '1';
        expect(await claimCashback(lockedLine)).toBe(28);
      });

      it('findOne > #3106 > given the switch off > then the claim view prices the partner amount on the saved terms', async () => {
        delete process.env.CASHBACK_LOCK_ENABLED;
        expect(await claimCashback(lockedLine)).toBe(21);
      });
    });

    it('findOne > given only a sibling order of the same checkout, or the checkout id itself > then an empty list', async () => {
      const service = new MissingOrdersService(
        makeModel(canonicalClaim({ order_id: '112233445566' })) as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionStore([
          trackedRow,
          {
            ...trackedRow,
            conversion_id: 2,
            adv_sub1: '112233445566 | ORDER-8',
          },
        ]) as never,
      );

      const result = await service.findOne(CLAIM_ID.toHexString());

      expect(result.trackedConversions).toEqual([]);
    });

    it('findOne > given no matching conversion > then an empty list', async () => {
      const service = new MissingOrdersService(
        makeModel() as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionStore([]) as never,
      );

      const result = await service.findOne(CLAIM_ID.toHexString());

      expect(result.trackedConversions).toEqual([]);
    });

    it("findAll > given a row whose order is the claimant's own conversion > then it carries it, and a row without one carries an empty list (#3502)", async () => {
      // The claimant's claim for another order, and another member's claim
      // for this same order number: neither row may show the conversion.
      const otherOrder = canonicalClaim({
        _id: new Types.ObjectId('507f1f77bcf86cd799439013'),
        order_id: 'ORDER-10',
      });
      const otherMember = canonicalClaim({
        _id: new Types.ObjectId('507f1f77bcf86cd799439014'),
        user_id: otherUserId,
      });
      const model = makeModel();
      model.find.mockReturnValue(
        queryReturning([canonicalClaim(), otherOrder, otherMember]),
      );
      const conversionModel = conversionStore([trackedRow]);
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionModel as never,
      );

      const result = await service.findAll({ page: '1', limit: '20' });

      expect(result.data.map((claim) => claim.trackedConversions)).toEqual([
        [
          {
            conversionId: '676970821',
            status: 'approved',
            offerName: 'Shopee TH - CPS',
            convertedAt: '2026-06-24T10:00:00.000Z',
          },
        ],
        [],
        [],
      ]);
      // Each row reads only its own claimant's conversions.
      expect(
        conversionModel.find.mock.calls.map(([filter]) =>
          String(filter.user_id),
        ),
      ).toEqual([
        USER_ID.toHexString(),
        USER_ID.toHexString(),
        otherUserId.toHexString(),
      ]);
      // Paid and the member net still travel on partnerSettlement.
      expect(result.data[0]?.partnerSettlement).toMatchObject({
        partnerPaid: true,
        payment: 'paid',
        conversionIds: ['676970821'],
      });
      expect(result.data[2]?.partnerSettlement).toBeNull();
    });

    it('findAll > given stage=paid > then each row of the frame carries its own tracked conversions (#3502)', async () => {
      const model = makeModel(canonicalClaim({ status: 'approved' }));
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionStore([trackedRow]) as never,
      );

      const result = await service.findAll({
        page: '1',
        limit: '20',
        stage: 'paid',
      });

      expect(result.data.map((claim) => claim.trackedConversions)).toEqual([
        [
          {
            conversionId: '676970821',
            status: 'approved',
            offerName: 'Shopee TH - CPS',
            convertedAt: '2026-06-24T10:00:00.000Z',
          },
        ],
      ]);
      expect(result.data[0]?.partnerSettlement?.partnerPaid).toBe(true);
      // The Paid frame's own read (the newest 200 approved claims, never
      // skipped), so the row came through the frame and not the plain list.
      expect(model.find).toHaveBeenCalledWith({ status: 'approved' });
      expect(model.listQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
      expect(model.listQuery.limit).toHaveBeenCalledWith(200);
      expect(model.listQuery.lean).toHaveBeenCalled();
      expect(model.listQuery.skip).not.toHaveBeenCalled();
    });

    it('submit > given the order is already tracked > then refuses with 409 naming the conversion and leaves the claim New', async () => {
      const model = {
        ...makeModel(canonicalClaim()),
        findOneAndUpdate: jest.fn(),
      };
      const activity = makeActivity();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        undefined,
        makeTracer(TRACKING) as never,
        conversionStore([trackedRow]) as never,
        activity as never,
      );

      const error = await service
        .submit(CLAIM_ID.toHexString(), {
          adminId: 'admin-7',
          adminName: 'Ploy',
        })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toBe(
        'This order is already tracked as conversion 676970821 (approved). Do not send it to the partner again.',
      );
      expect(model.findOneAndUpdate).not.toHaveBeenCalled();
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });

    it('submit > given only another member has the order as a conversion > then submits as before', async () => {
      const submittedRow = canonicalClaim({ status: 'under_review' });
      const model = {
        ...makeModel(canonicalClaim()),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(queryReturning(submittedRow)),
      };
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        undefined,
        makeTracer(TRACKING) as never,
        conversionStore([{ ...trackedRow, user_id: otherUserId }]) as never,
        makeActivity() as never,
      );

      const result = await service.submit(CLAIM_ID.toHexString(), {
        adminId: 'admin-7',
        adminName: 'Ploy',
      });

      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('under_review');
    });
  });

  /*
   * #3115 (owner decision 2 Oct 2026): admin never approves or rejects a
   * claim. Only the partner's own record decides, through the partner-record
   * sync, so the service has no way to set either status by hand.
   */
  it.each(['approve', 'reject'])(
    '#3115 > %s > is gone: admin cannot decide a claim',
    (method) => {
      const service = new MissingOrdersService(
        makeModel() as never,
        makeOfferModel() as never,
      );

      expect((service as unknown as Record<string, unknown>)[method]).toBe(
        undefined,
      );
    },
  );

  it('persists a durable note and returns the mapped note history', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      undefined,
      undefined,
      undefined,
      makeActivity() as never,
    );

    const result = await service.addNote(
      CLAIM_ID.toHexString(),
      'admin-1',
      'Support One',
      'Requested provider confirmation',
    );

    expect(model.findByIdAndUpdate).toHaveBeenCalledWith(
      CLAIM_ID,
      {
        $push: {
          notes: {
            admin_id: 'admin-1',
            admin_name: 'Support One',
            text: 'Requested provider confirmation',
            created_at: expect.any(Date),
          },
        },
      },
      { returnDocument: 'after', session: model.session },
    );
    expect(result.notes).toEqual([
      expect.objectContaining({
        adminId: 'admin-1',
        note: 'Requested provider confirmation',
      }),
    ]);
  });

  // #3503: a note is case work on a money path, so it leaves an admin
  // activity row too. The note text can carry member details, so the row
  // names the claim and the member id only.
  it('addNote > records who wrote a note on which claim in admin activity, never the note text', async () => {
    const model = makeModel();
    const activity = makeActivity();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      makeUserModel('VN') as never,
      undefined,
      undefined,
      activity as never,
    );

    await service.addNote(
      CLAIM_ID.toHexString(),
      'admin-1',
      'Support One',
      'Called seeker@example.com about the receipt',
    );

    expect(activity.appendRequired).toHaveBeenCalledWith(
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'Support One',
        action: 'missing_order.note_added',
        entity_type: 'missing_order',
        entity_id: CLAIM_ID.toHexString(),
        summary: `Added a note to missing-order claim ${CLAIM_ID.toHexString()}`,
        metadata: {
          market: 'VN',
          subject_ids: [USER_ID.toHexString()],
        },
      },
      model.session,
    );
    expect(JSON.stringify(activity.appendRequired.mock.calls)).not.toMatch(
      /seeker@example\.com|receipt/,
    );
  });

  it('addNote > given no admin activity store > then refuses before writing the note', async () => {
    const model = makeModel();
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await expect(
      service.addNote(CLAIM_ID.toHexString(), 'admin-1', 'Support One', 'x'),
    ).rejects.toMatchObject({ status: 503 });
    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  /*
   * #3481 — the member page lists one member's open claims: a `userId`
   * filter and a status list, in one page.
   */
  describe('#3481 member filter and status list', () => {
    /** Answers the scope read like Mongo: in scope only for these markets. */
    function scopedUserModel(memberMarket: string | null) {
      const findOne = jest.fn((filter: Record<string, any>) => {
        const query: Record<string, jest.Mock> = {};
        query.select = jest.fn(() => query);
        query.lean = jest.fn(() => query);
        const markets: string[] = filter.market?.$in ?? [];
        query.exec = jest
          .fn()
          .mockResolvedValue(
            memberMarket && markets.includes(memberMarket)
              ? { _id: filter._id }
              : null,
          );
        return query;
      });
      return { findOne, find: jest.fn() };
    }

    it('findAll > given a userId > then filters user_id exactly and counts only that member', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const result = await service.findAll({
        page: '1',
        limit: '20',
        userId: USER_ID.toHexString(),
      });

      expect(model.find).toHaveBeenCalledWith({ user_id: USER_ID });
      expect(model.countDocuments).toHaveBeenCalledWith({ user_id: USER_ID });
      expect(result.meta.total).toBe(1);
    });

    it('findAll > given an invalid userId > then 400, and nothing is read', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await expect(
        service.findAll({ page: '1', limit: '20', userId: 'not-an-id' }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'The userId you provided is not valid.',
      });
      expect(model.find).not.toHaveBeenCalled();
    });

    it('findAll > given a country admin and a member outside their markets > then an empty page', async () => {
      const model = makeModel();
      const userModel = scopedUserModel('VN');
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      const result = await service.findAll(
        { page: '2', limit: '10', userId: USER_ID.toHexString() },
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      );

      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 2, limit: 10, totalPages: 0 },
      });
      expect(model.find).not.toHaveBeenCalled();
      // One read of the member, not every member in the market.
      expect(userModel.find).not.toHaveBeenCalled();
    });

    it("findAll > given a country admin and a member inside their markets > then that member's claims", async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        scopedUserModel('TH') as never,
      );

      await service.findAll(
        { page: '1', limit: '20', userId: USER_ID.toHexString() },
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      );

      expect(model.find).toHaveBeenCalledWith({ user_id: USER_ID });
    });

    it('findAll > given status=pending,under_review > then New and Submitted in one page, a legacy investigating claim included, newest first', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({
        page: '1',
        limit: '20',
        status: 'pending,under_review',
        userId: USER_ID.toHexString(),
      });

      expect(model.find).toHaveBeenCalledWith({
        user_id: USER_ID,
        status: { $in: ['pending', 'under_review', 'investigating'] },
      });
      expect(model.listQuery.sort).toHaveBeenCalledWith({ createdAt: -1 });
    });

    it('findAll > given status=under_review alone > then a legacy investigating claim is found too', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({ page: '1', limit: '20', status: 'under_review' });

      expect(model.find).toHaveBeenCalledWith({
        status: { $in: ['under_review', 'investigating'] },
      });
    });

    it.each(['pending', 'approved', 'rejected'])(
      'findAll > given status=%s alone > then the same exact match as before',
      async (status) => {
        const model = makeModel();
        const service = new MissingOrdersService(
          model as never,
          makeOfferModel() as never,
        );

        await service.findAll({ page: '1', limit: '20', status });

        expect(model.find).toHaveBeenCalledWith({ status });
      },
    );

    it('findAll > given status=approved,rejected,approved > then each status once', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({
        page: '1',
        limit: '20',
        status: 'approved,rejected,approved',
      });

      expect(model.find).toHaveBeenCalledWith({
        status: { $in: ['approved', 'rejected'] },
      });
    });

    it('findAll > given a country admin with no markets assigned and a userId > then an empty page', async () => {
      const model = makeModel();
      const userModel = scopedUserModel('TH');
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      const result = await service.findAll(
        { page: '1', limit: '20', userId: USER_ID.toHexString() },
        { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
      );

      expect(result.data).toEqual([]);
      expect(userModel.findOne).not.toHaveBeenCalled();
      expect(model.find).not.toHaveBeenCalled();
    });

    it.each(['pending,paid', 'pending,', 'investigating', 'Pending'])(
      'findAll > given status=%s > then 400, nothing silently dropped',
      async (status) => {
        const model = makeModel();
        const service = new MissingOrdersService(
          model as never,
          makeOfferModel() as never,
        );

        await expect(
          service.findAll({ page: '1', limit: '20', status }),
        ).rejects.toMatchObject({ status: 400 });
        expect(model.find).not.toHaveBeenCalled();
      },
    );
  });

  describe('#3502 partner filter, search and frames', () => {
    it('findAll > given a search that is a member id > then matches that user_id exactly', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({
        page: '1',
        limit: '20',
        search: USER_ID.toHexString(),
      });

      const filter = model.find.mock.calls[0][0] as {
        $or: Array<{ user_id?: Types.ObjectId }>;
      };
      const member = filter.$or.find((clause) => clause.user_id);
      expect(String(member?.user_id)).toBe(USER_ID.toHexString());
    });

    it('findAll > given partner=involve > then filters the offer snapshot source', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({ page: '1', limit: '20', partner: 'involve' });

      expect(model.find).toHaveBeenCalledWith({
        'offer_snapshot.source': 'involve',
      });
    });

    it('findAll > given an unknown partner > then 400', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await expect(
        service.findAll({ page: '1', limit: '20', partner: 'shopback' }),
      ).rejects.toMatchObject({
        status: 400,
        message: 'The partner you provided is not valid.',
      });
      expect(model.find).not.toHaveBeenCalled();
    });

    it('findAll > given stage=to_send > then only New claims', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      await service.findAll({ page: '1', limit: '20', stage: 'to_send' });

      expect(model.find).toHaveBeenCalledWith({ status: 'pending' });
    });

    it('findAll > given stage=paid and a status that is not approved > then an empty page', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const result = await service.findAll({
        page: '1',
        limit: '20',
        stage: 'paid',
        status: 'pending',
      });

      expect(result.data).toEqual([]);
      expect(model.find).not.toHaveBeenCalled();
    });
  });

  /*
   * #3115 (D27): claims sent to the partner 30 or more days ago that still have
   * no partner record. The list's no_answer frame and its count read one filter.
   */
  describe('#3115 no partner answer (D27)', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;

    it('findAll > given stage=no_answer > then claims sent to the partner 30 or more days ago with no partner record, oldest send first', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const before = Date.now();
      await service.findAll({ page: '1', limit: '20', stage: 'no_answer' });
      const after = Date.now();

      const filter = model.find.mock.calls[0]?.[0] as
        Record<string, any> | undefined;
      expect(Object.keys(filter ?? {}).sort()).toEqual([
        'partner_record_status',
        'partner_submitted_at',
        'status',
      ]);
      expect(filter?.status).toEqual({
        $in: ['under_review', 'investigating'],
      });
      expect(filter?.partner_record_status).toBeNull();
      expect(Object.keys(filter?.partner_submitted_at ?? {}).sort()).toEqual([
        '$lte',
        '$type',
      ]);
      expect(filter?.partner_submitted_at?.$type).toBe('date');
      const cutoff = (
        filter?.partner_submitted_at?.$lte as Date | undefined
      )?.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 30 * DAY_MS);
      expect(cutoff).toBeLessThanOrEqual(after - 30 * DAY_MS);
      expect(model.listQuery.sort).toHaveBeenCalledWith({
        partner_submitted_at: 1,
        _id: 1,
      });
    });

    it('findAll > given stage=no_answer and status=pending > then an empty page', async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const result = await service.findAll({
        page: '1',
        limit: '20',
        stage: 'no_answer',
        status: 'pending',
      });

      expect(result.data).toEqual([]);
      expect(model.find).not.toHaveBeenCalled();
    });

    it("stats > counts the claims with no partner answer with the list's filter", async () => {
      const model = makeModel();
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const before = Date.now();
      const stats = await service.getStats();
      const after = Date.now();

      const call = model.countDocuments.mock.calls.find(
        ([filter]) => (filter as Record<string, unknown>)?.partner_submitted_at,
      );
      const filter = call?.[0] as Record<string, any> | undefined;
      expect(Object.keys(filter ?? {}).sort()).toEqual([
        'partner_record_status',
        'partner_submitted_at',
        'status',
      ]);
      expect(filter?.status).toEqual({
        $in: ['under_review', 'investigating'],
      });
      expect(filter?.partner_record_status).toBeNull();
      expect(Object.keys(filter?.partner_submitted_at ?? {}).sort()).toEqual([
        '$lte',
        '$type',
      ]);
      expect(filter?.partner_submitted_at?.$type).toBe('date');
      const cutoff = (
        filter?.partner_submitted_at?.$lte as Date | undefined
      )?.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 30 * DAY_MS);
      expect(cutoff).toBeLessThanOrEqual(after - 30 * DAY_MS);
      expect(stats.byStage.noAnswer).toBe(2);
    });

    it('stats > given a country admin > then the no-answer count reads only claims in their markets', async () => {
      const model = makeModel();
      const userModel = {
        find: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue([{ _id: USER_ID }]),
            }),
          }),
        }),
      };
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      await service.getStats({
        scope: { kind: 'country', countryCodes: ['VN'] },
        countrySet: ['VN'],
      });

      const call = model.countDocuments.mock.calls.find(
        ([filter]) => (filter as Record<string, unknown>)?.partner_submitted_at,
      );
      expect(
        (call?.[0] as Record<string, unknown> | undefined)?.user_id,
      ).toEqual({ $in: [USER_ID] });
    });

    it('stats > given a country admin with no members in their markets > then noAnswer is 0', async () => {
      const model = makeModel();
      const userModel = {
        find: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue([]),
            }),
          }),
        }),
      };
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      await expect(
        service.getStats({
          scope: { kind: 'country', countryCodes: ['LA'] },
          countrySet: ['LA'],
        }),
      ).resolves.toMatchObject({ byStage: { noAnswer: 0 } });
      expect(model.countDocuments).not.toHaveBeenCalled();
    });

    /** Dates by instant, ObjectIds by bytes. String(date) is not chronological. */
    function compareSortValue(left: unknown, right: unknown): number {
      if (left instanceof Date && right instanceof Date) {
        return left.getTime() - right.getTime();
      }
      const leftText =
        left instanceof Types.ObjectId ? left.toHexString() : String(left);
      const rightText =
        right instanceof Types.ObjectId ? right.toHexString() : String(right);
      if (leftText < rightText) return -1;
      if (leftText > rightText) return 1;
      return 0;
    }

    /**
     * Members the scope read would return. A query with no market clause
     * returns every member, so a list that forgot the country filter fails.
     */
    function usersInMarkets(
      members: Array<{ _id: Types.ObjectId; market: string }>,
    ) {
      return {
        find: jest.fn((filter: Record<string, any>) => {
          const markets = filter?.market?.$in as string[] | undefined;
          const matched = markets
            ? members.filter((member) => markets.includes(member.market))
            : members;
          const query: Record<string, jest.Mock> = {};
          query.select = jest.fn(() => query);
          query.lean = jest.fn(() => query);
          query.exec = jest
            .fn()
            .mockResolvedValue(matched.map((member) => ({ _id: member._id })));
          return query;
        }),
      };
    }

    it('findAll > given stage=no_answer and a country admin > then the list reads only claims in their markets', async () => {
      const vnUser = USER_ID;
      const thUser = new Types.ObjectId('507f1f77bcf86cd799439099');
      const model = makeModel();
      const userModel = usersInMarkets([
        { _id: vnUser, market: 'VN' },
        { _id: thUser, market: 'TH' },
      ]);
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      await service.findAll(
        { page: '1', limit: '20', stage: 'no_answer' },
        {
          scope: { kind: 'country', countryCodes: ['VN'] },
          countrySet: ['VN'],
        },
      );

      expect(userModel.find).toHaveBeenCalledWith(
        expect.objectContaining({ market: { $in: ['VN'] } }),
      );
      const filter = model.find.mock.calls[0]?.[0] as
        Record<string, any> | undefined;
      expect(filter?.user_id).toEqual({ $in: [vnUser] });
      expect(filter?.user_id.$in).not.toContainEqual(thUser);
      expect(filter?.status).toEqual({
        $in: ['under_review', 'investigating'],
      });
      expect(filter?.partner_record_status).toBeNull();
      expect(model.countDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: { $in: [vnUser] } }),
      );
    });

    it('findAll > given stage=no_answer and a country admin with no members in their markets > then an empty page', async () => {
      const model = makeModel();
      const userModel = usersInMarkets([{ _id: USER_ID, market: 'TH' }]);
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        userModel as never,
      );

      const result = await service.findAll(
        { page: '1', limit: '20', stage: 'no_answer' },
        {
          scope: { kind: 'country', countryCodes: ['LA'] },
          countrySet: ['LA'],
        },
      );

      expect(result).toEqual({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });
      expect(model.find).not.toHaveBeenCalled();
      expect(model.countDocuments).not.toHaveBeenCalled();
    });

    it('findAll > given stage=no_answer > then the cutoff is exactly 30 days ago and a send at that instant is included', async () => {
      const now = new Date('2026-10-28T00:00:00.000Z');
      const boundary = new Date(now.getTime() - 30 * DAY_MS);
      jest.useFakeTimers({ now });
      try {
        const model = makeModel();
        const service = new MissingOrdersService(
          model as never,
          makeOfferModel() as never,
        );

        await service.findAll({ page: '1', limit: '20', stage: 'no_answer' });

        const filter = model.find.mock.calls[0]?.[0] as
          Record<string, any> | undefined;
        // 28 Oct minus 30 days is 28 Sep. $lte keeps a send at that instant.
        expect(boundary.toISOString()).toBe('2026-09-28T00:00:00.000Z');
        expect(filter?.partner_submitted_at).toEqual({
          $type: 'date',
          $lte: boundary,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('findAll > given stage=no_answer > then the page is oldest send first, with _id breaking a tie', async () => {
      const sameSend = new Date('2026-08-01T00:00:00.000Z');
      const olderTie = new Types.ObjectId('507f1f77bcf86cd799439021');
      const newerTie = new Types.ObjectId('507f1f77bcf86cd799439022');
      const oldest = new Types.ObjectId('507f1f77bcf86cd799439030');
      const rows = [
        canonicalClaim({
          _id: newerTie,
          partner_submitted_at: sameSend,
          createdAt: new Date('2026-09-01T00:00:00.000Z'),
          order_id: 'NEWER-TIE',
        }),
        canonicalClaim({
          _id: oldest,
          partner_submitted_at: new Date('2026-07-01T00:00:00.000Z'),
          createdAt: new Date('2026-09-02T00:00:00.000Z'),
          order_id: 'OLDEST',
        }),
        canonicalClaim({
          _id: olderTie,
          partner_submitted_at: sameSend,
          createdAt: new Date('2026-08-15T00:00:00.000Z'),
          order_id: 'OLDER-TIE',
        }),
      ];
      let sortSpec: Record<string, number> = {};
      const listQuery: Record<string, jest.Mock> = {};
      listQuery.sort = jest.fn((spec: Record<string, number>) => {
        sortSpec = spec;
        return listQuery;
      });
      for (const method of ['skip', 'limit', 'lean']) {
        listQuery[method] = jest.fn().mockReturnValue(listQuery);
      }
      listQuery.exec = jest.fn(async () =>
        [...rows].sort((left, right) => {
          for (const [key, direction] of Object.entries(sortSpec)) {
            const compared = compareSortValue(left[key], right[key]);
            if (compared !== 0) return compared * direction;
          }
          return 0;
        }),
      );
      const model = makeModel();
      model.find.mockReturnValue(listQuery);
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
      );

      const result = await service.findAll({
        page: '1',
        limit: '20',
        stage: 'no_answer',
      });

      expect(listQuery.sort).toHaveBeenCalledWith({
        partner_submitted_at: 1,
        _id: 1,
      });
      expect(result.data.map((claim) => claim.id)).toEqual([
        oldest.toHexString(),
        olderTie.toHexString(),
        newerTie.toHexString(),
      ]);
      expect(result.data.map((claim) => claim.partnerSubmittedAt)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z',
      ]);
    });
  });
});
