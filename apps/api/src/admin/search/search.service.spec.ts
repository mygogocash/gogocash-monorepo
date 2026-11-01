import { SearchService } from './search.service';

const OFFER_ID = '507f1f77bcf86cd799439011';
const RULE_ID = '507f1f77bcf86cd799439012';
const BLOCKED_RULE_ID = '507f1f77bcf86cd799439013';

const FEATURED_ID = '507f1f77bcf86cd799439014';
const BLACKLIST_ID = '507f1f77bcf86cd799439015';

describe('SearchService persistent rules', () => {
  const featuredModel = {
    create: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
    bulkWrite: jest.fn(),
  };
  const blacklistModel = {
    create: jest.fn(),
    findById: jest.fn(),
    findByIdAndDelete: jest.fn(),
    bulkWrite: jest.fn(),
  };
  const boostModel = {
    create: jest.fn(),
    find: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
  };
  const offerModel = {
    find: jest.fn(),
    findById: jest.fn(),
  };

  let service: SearchService;
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new SearchService(
      featuredModel as never,
      boostModel as never,
      blacklistModel as never,
      offerModel as never,
      adminActivity as never,
    );
  });

  it('normalizes and persists a DTO-aligned rule', async () => {
    boostModel.create.mockImplementation(async (value) => ({
      _id: RULE_ID,
      ...value,
    }));

    await service.createRule({
      offer_id: OFFER_ID,
      treatment: 'boost',
      keywords: ['  Travel ', 'travel', '', 'HOTEL'],
      weight: 7,
      is_active: true,
    });

    expect(boostModel.create).toHaveBeenCalledWith({
      offer_id: OFFER_ID,
      treatment: 'boost',
      keywords: ['travel', 'hotel'],
      weight: 7,
      boost_weight: 7,
      is_active: true,
    });
  });

  it('createRule > with actor > appends search_rule.created', async () => {
    boostModel.create.mockResolvedValue({
      _id: RULE_ID,
      offer_id: OFFER_ID,
      treatment: 'boost',
      keywords: ['travel'],
      weight: 1,
      is_active: true,
      toObject: () => ({
        offer_id: OFFER_ID,
        treatment: 'boost',
        keywords: ['travel'],
        weight: 1,
        is_active: true,
      }),
    });
    await service.createRule(
      {
        offer_id: OFFER_ID,
        treatment: 'boost',
        keywords: ['travel'],
        weight: 1,
        is_active: true,
      },
      undefined,
      { id: 'admin-1', label: 'Ops' },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'search_rule.created',
        entity_type: 'search_rule',
        metadata: expect.objectContaining({ changes: expect.any(Array) }),
      }),
    );
  });

  it('hydrates persisted and legacy boost rows with offer labels', async () => {
    const leanRules = jest.fn().mockResolvedValue([
      {
        _id: RULE_ID,
        offer_id: OFFER_ID,
        boost_weight: 5,
        is_active: true,
        createdAt: new Date('2026-07-15T00:00:00.000Z'),
        updatedAt: new Date('2026-07-15T01:00:00.000Z'),
      },
      {
        _id: BLOCKED_RULE_ID,
        offer_id: OFFER_ID,
        treatment: 'blocked',
        keywords: [' FRAUD '],
        boost_weight: 1,
        is_active: true,
      },
      {
        _id: 'legacy-rule',
        offer_id: 'legacy-non-object-id',
        boost_weight: 3,
        is_active: true,
      },
    ]);
    boostModel.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({ lean: leanRules }),
    });
    offerModel.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([
          {
            _id: OFFER_ID,
            offer_name: 'Klook Travel - CPS',
            offer_name_display: 'Klook Travel',
          },
        ]),
      }),
    });

    const result = await service.getRules();

    expect(result.data).toEqual([
      expect.objectContaining({
        id: RULE_ID,
        offer_id: OFFER_ID,
        offer_name: 'Klook Travel',
        treatment: 'boost',
        keywords: [],
        weight: 5,
        is_active: true,
      }),
      expect.objectContaining({
        id: BLOCKED_RULE_ID,
        treatment: 'blocked',
        keywords: ['fraud'],
        weight: undefined,
      }),
      expect.objectContaining({
        id: 'legacy-rule',
        offer_id: 'legacy-non-object-id',
        treatment: 'boost',
        weight: 3,
      }),
    ]);
    expect(offerModel.find).toHaveBeenCalledWith({
      _id: { $in: [OFFER_ID] },
    });
  });

  it('updates only supplied fields and normalizes keyword edits', async () => {
    boostModel.findById.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: RULE_ID,
          offer_id: OFFER_ID,
          treatment: 'boost',
          keywords: ['travel'],
          is_active: true,
        }),
      }),
    });
    boostModel.findByIdAndUpdate.mockResolvedValue({
      _id: RULE_ID,
      toObject: () => ({
        offer_id: OFFER_ID,
        treatment: 'blocked',
        keywords: ['scam', 'fraud'],
        is_active: false,
      }),
    });

    await service.updateRule(RULE_ID, {
      treatment: 'blocked',
      keywords: ['  SCAM ', 'scam', 'Fraud'],
      is_active: false,
    });

    expect(boostModel.findByIdAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      {
        $set: {
          treatment: 'blocked',
          keywords: ['scam', 'fraud'],
          is_active: false,
        },
      },
      { returnDocument: 'after' },
    );
  });

  it('deletes the persisted rule by validated id', async () => {
    boostModel.findById.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: RULE_ID,
          offer_id: OFFER_ID,
          treatment: 'boost',
          keywords: ['travel'],
          is_active: true,
        }),
      }),
    });
    boostModel.findByIdAndDelete.mockResolvedValue({ _id: RULE_ID });

    await expect(service.deleteRule(RULE_ID)).resolves.toEqual({
      success: true,
    });
    expect(boostModel.findByIdAndDelete).toHaveBeenCalledWith(
      expect.anything(),
    );
  });

  it('blocks a Thailand token from creating a Vietnam search rule', async () => {
    offerModel.findById.mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: OFFER_ID,
          countries_iso: ['VN'],
        }),
      }),
    });

    await expect(
      service.createRule(
        {
          offer_id: OFFER_ID,
          treatment: 'boost',
          keywords: ['hotel'],
          weight: 2,
          is_active: true,
        },
        {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        },
      ),
    ).rejects.toThrow('This record is outside your assigned markets.');
    expect(boostModel.create).not.toHaveBeenCalled();
  });

  it('createFeaturedTerm > with actor > appends search_featured_term.created (#3960)', async () => {
    featuredModel.create.mockResolvedValue({
      _id: FEATURED_ID,
      term: 'shopee',
      sort_order: 0,
      is_active: true,
      toObject: () => ({
        term: 'shopee',
        sort_order: 0,
        is_active: true,
      }),
    });
    await service.createFeaturedTerm(
      { term: 'shopee', sort_order: 0, is_active: true },
      undefined,
      { id: 'admin-1', label: 'Ops' },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'search_featured_term.created',
        entity_type: 'search_featured_term',
        metadata: expect.objectContaining({ changes: expect.any(Array) }),
      }),
    );
  });

  it('createBlacklistEntry > with actor > appends search_blacklist.created (#3960)', async () => {
    blacklistModel.create.mockResolvedValue({
      _id: BLACKLIST_ID,
      term: 'fraud',
      reason: 'abuse',
      toObject: () => ({ term: 'fraud', reason: 'abuse' }),
    });
    await service.createBlacklistEntry(
      { term: 'fraud', reason: 'abuse' },
      undefined,
      { id: 'admin-1', label: 'Ops' },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'search_blacklist.created',
        entity_type: 'search_blacklist',
        metadata: expect.objectContaining({ changes: expect.any(Array) }),
      }),
    );
  });
});
