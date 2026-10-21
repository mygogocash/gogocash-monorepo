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

function makeModel(row: Record<string, unknown> = canonicalClaim()) {
  const listQuery = queryReturning([row]);
  const detailQuery = queryReturning(row);
  const updateQuery = queryReturning(row);
  return {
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
    countDocuments: jest.fn((filter: { status?: string } = {}) =>
      queryReturning(
        filter.status === 'approved' ? 3 : filter.status === 'rejected' ? 1 : 1,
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

    expect(result).toMatchObject({
      userName: 'Customer',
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

  it('assign > given a New claim > then only records the assignee and leaves the status alone', async () => {
    const row = canonicalClaim({ status: 'pending', assigned_to: 'admin-7' });
    const model = makeModel(row);
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    const result = await service.assign(CLAIM_ID.toHexString(), 'admin-7');

    expect(model.findByIdAndUpdate).toHaveBeenCalledWith(
      CLAIM_ID,
      { $set: { assigned_to: 'admin-7' } },
      { returnDocument: 'after' },
    );
    expect(result).toMatchObject({
      id: CLAIM_ID.toHexString(),
      assignedTo: 'admin-7',
      status: 'pending',
    });
  });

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

  it('submit > given a New claim > then marks it Submitted with who, when and which partner', async () => {
    const submittedRow = canonicalClaim({
      status: 'under_review',
      partner_submitted_at: new Date('2026-07-03T03:20:00.000Z'),
      partner_submitted_by: 'admin-7',
      partner_submitted_by_name: 'Ploy',
      partner_submitted_to: 'Involve Asia',
    });
    const model = {
      ...makeModel(canonicalClaim()),
      findOneAndUpdate: jest.fn().mockReturnValue(queryReturning(submittedRow)),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
      undefined,
      makeTracer(TRACKING) as never,
    );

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
      { returnDocument: 'after' },
    );
    expect(result).toMatchObject({
      status: 'under_review',
      partnerSubmittedAt: '2026-07-03T03:20:00.000Z',
      partnerSubmittedByName: 'Ploy',
      partnerSubmittedTo: 'Involve Asia',
    });
  });

  it('submit > given a claim that is no longer New > then refuses with 409', async () => {
    const model = {
      ...makeModel(canonicalClaim({ status: 'under_review' })),
      findOneAndUpdate: jest.fn().mockReturnValue(queryReturning(null)),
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
    ).rejects.toMatchObject({ status: 409 });
  });

  it('unsubmit > given a Submitted claim > then returns it to New and clears who and when', async () => {
    const model = {
      ...makeModel(canonicalClaim({ status: 'under_review' })),
      findOneAndUpdate: jest
        .fn()
        .mockReturnValue(queryReturning(canonicalClaim({ status: 'pending' }))),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    const result = await service.unsubmit(CLAIM_ID.toHexString());

    expect(model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: CLAIM_ID, status: 'under_review' },
      {
        $set: {
          status: 'pending',
          partner_submitted_at: null,
          partner_submitted_by: null,
          partner_submitted_by_name: null,
          partner_submitted_to: null,
        },
      },
      { returnDocument: 'after' },
    );
    expect(result).toMatchObject({
      status: 'pending',
      partnerSubmittedAt: null,
      partnerSubmittedByName: null,
      partnerSubmittedTo: null,
    });
  });

  it('unsubmit > given a claim that is not Submitted > then refuses with 409', async () => {
    const model = {
      ...makeModel(canonicalClaim({ status: 'approved' })),
      findOneAndUpdate: jest.fn().mockReturnValue(queryReturning(null)),
    };
    const service = new MissingOrdersService(
      model as never,
      makeOfferModel() as never,
    );

    await expect(
      service.unsubmit(CLAIM_ID.toHexString()),
    ).rejects.toMatchObject({ status: 409 });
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
      // Scoped to the claimant: the other member's conversion is never read.
      const filter = conversionModel.find.mock.calls[0][0];
      expect(String(filter.user_id)).toBe(USER_ID.toHexString());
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

    it('findAll > never carries tracked conversions (list rows stay as they were)', async () => {
      const service = new MissingOrdersService(
        makeModel() as never,
        makeOfferModel() as never,
        undefined,
        undefined,
        conversionStore([trackedRow]) as never,
      );

      const result = await service.findAll({ page: '1', limit: '20' });

      expect(result.data[0]).not.toHaveProperty('trackedConversions');
    });

    it('submit > given the order is already tracked > then refuses with 409 naming the conversion and leaves the claim New', async () => {
      const model = {
        ...makeModel(canonicalClaim()),
        findOneAndUpdate: jest.fn(),
      };
      const service = new MissingOrdersService(
        model as never,
        makeOfferModel() as never,
        undefined,
        makeTracer(TRACKING) as never,
        conversionStore([trackedRow]) as never,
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
      { returnDocument: 'after' },
    );
    expect(result.notes).toEqual([
      expect.objectContaining({
        adminId: 'admin-1',
        note: 'Requested provider confirmation',
      }),
    ]);
  });
});
