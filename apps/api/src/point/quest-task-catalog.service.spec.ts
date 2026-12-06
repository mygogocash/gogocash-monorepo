import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { ADMIN_GEO_OUT_OF_SCOPE } from 'src/admin/scope/admin-geo-scope';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

import { QUEST_BRAND_POPULARITY_PORT_PROVIDER } from './quest-brand-popularity.mongo.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { QUEST_TASK_CATALOG_PORT_PROVIDER } from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { Quest } from './schemas/quest.schema';
import { matchesMongoFilter } from 'src/test-support/matches-mongo-filter';

function query(result: unknown) {
  const value: Record<string, jest.Mock> = {};
  for (const method of ['select', 'sort', 'limit', 'lean']) {
    value[method] = jest.fn(() => value);
  }
  value.lean = jest.fn().mockResolvedValue(result);
  return value;
}

/**
 * Like {@link query}, but honours the inclusion projection handed to `.select()`
 * the way Mongo does — a field the service forgot to project simply is not on
 * the returned document. Use this whenever the assertion is about what the
 * service can still see after its own projection.
 */
function projectingQuery(rows: Record<string, unknown>[]) {
  const value: Record<string, jest.Mock> = {};
  let projection = '';
  for (const method of ['sort', 'limit']) {
    value[method] = jest.fn(() => value);
  }
  value.select = jest.fn((fields: string) => {
    projection = fields;
    return value;
  });
  value.lean = jest.fn(async () => {
    if (!projection) return rows;
    const keep = new Set(projection.split(/\s+/).filter(Boolean));
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(([key]) => key === '_id' || keep.has(key)),
      ),
    );
  });
  return value;
}

describe('QuestTaskCatalogService', () => {
  let service: QuestTaskCatalogService;
  let questModel: { findOne: jest.Mock; findById: jest.Mock };
  let offerModel: { find: jest.Mock };
  let brandModel: { find: jest.Mock };
  let revisionPreflight: { evaluate: jest.Mock };
  const originalEnv = process.env;

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      QUEST_REVISION_WORKFLOW_ENABLED: 'false',
      QUEST_TASK_V2_ENABLED: 'false',
      QUEST_REVISION_PUBLISH_READY: 'false',
    };
    questModel = {
      findOne: jest.fn(),
      findById: jest.fn(),
    };
    offerModel = { find: jest.fn() };
    brandModel = { find: jest.fn(() => query([])) };
    revisionPreflight = {
      evaluate: jest.fn().mockResolvedValue({ checked: true, blockers: [] }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuestTaskCatalogService,
        QUEST_TASK_CATALOG_PORT_PROVIDER,
        QuestEconomicMutationPolicy,
        {
          provide: QuestRevisionPreflightService,
          useValue: revisionPreflight,
        },
        { provide: getModelToken(Quest.name), useValue: questModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Brand.name), useValue: brandModel },
      ],
    }).compile();
    service = module.get(QuestTaskCatalogService);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('returns a versioned empty public catalog when there is no active quest', async () => {
    questModel.findOne.mockReturnValue(query(null));

    await expect(service.getPublicCatalog()).resolves.toEqual({
      contract_version: 1,
      quest_id: null,
      config_revision: null,
      catalog_source: 'none',
      tasks: [],
    });
    expect(questModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        publication_status: { $ne: 'draft' },
        status: { $ne: 'close' },
      }),
    );
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('resolves active empty legacy quests from offers plus the server-owned threshold rule', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'scheduled',
        publication_status: 'published',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      query([
        {
          _id: offerId,
          offer_name: 'Internal raw name',
          offer_name_display: 'Traveloka',
          logo_desktop: 'https://cdn.example/traveloka.png',
          extra_point: 50,
          tracking_link: 'https://secret-affiliate.example/click',
          commissions: [{ Commission: '10%' }],
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result).toEqual({
      contract_version: 1,
      quest_id: questId.toHexString(),
      config_revision: 3,
      catalog_source: 'legacy_compatibility',
      tasks: [
        {
          task_key: `legacy:offer:${offerId.toHexString()}`,
          task_kind: 'brand_purchase',
          points: 50,
          sort_order: 0,
          wording_en: 'Make an order on Traveloka',
          wording_th: 'สั่งซื้อที่ Traveloka',
          target: { kind: 'purchase', required_purchases: 1 },
          offer: {
            id: offerId.toHexString(),
            name: 'Traveloka',
            logo_uri: 'https://cdn.example/traveloka.png',
            href: `/shop/${offerId.toHexString()}`,
          },
        },
        {
          task_key: 'legacy:points-threshold:300',
          task_kind: 'points_threshold_bonus',
          points: 50,
          sort_order: 1,
          wording_en: 'Reach 300 quest points',
          wording_th: 'สะสมคะแนนเควสต์ให้ครบ 300 คะแนน',
          target: {
            kind: 'quest_points_threshold',
            threshold_points: 300,
          },
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('tracking_link');
    expect(JSON.stringify(result)).not.toContain('Commission');
    expect(offerModel.find.mock.results[0].value.limit).toHaveBeenCalledWith(
      100,
    );
  });

  it('given two qualifying brands, one the partner forbids cashback on > then only the other renders (#3118)', async () => {
    const flaggedOfferId = new Types.ObjectId();
    const shownOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    const offers = [
      {
        _id: flaggedOfferId,
        offer_name_display: 'Flagged',
        merchant_id: 10,
        extra_point: 50,
        cashback_allowed: false,
      },
      {
        _id: shownOfferId,
        offer_name_display: 'Shown',
        merchant_id: 20,
        extra_point: 50,
      },
    ];
    // Honours only the cashback clause the lookup sends.
    offerModel.find.mockImplementation((filter: Record<string, unknown>) =>
      query(
        offers.filter(
          (offer) =>
            !('cashback_allowed' in filter) ||
            matchesMongoFilter(
              { cashback_allowed: filter.cashback_allowed },
              offer,
            ),
        ),
      ),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      `legacy:offer:${shownOfferId.toHexString()}`,
      'legacy:points-threshold:300',
    ]);
    expect(JSON.stringify(result)).not.toContain(flaggedOfferId.toHexString());
  });

  it('given partner programme names > then the public catalogue shows the customer-facing shop name (#2839)', async () => {
    const questId = new Types.ObjectId();
    const plainId = new Types.ObjectId();
    const brandedId = new Types.ObjectId();
    const brandId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        publication_status: 'published',
        reward_model: 'legacy_v1',
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        { _id: plainId, offer_name: 'Adidas MY - CPS', extra_point: 50 },
        {
          _id: brandedId,
          offer_name: 'Shopee TH (KOL) - CPS',
          brand_id: brandId,
          extra_point: 40,
        },
      ]),
    );
    brandModel.find.mockReturnValue(
      query([{ _id: brandId, brand_name: 'Shopee Official' }]),
    );

    const result = await service.getPublicCatalog();

    const brandTasks = result.tasks.filter(
      (task) => task.task_kind === 'brand_purchase',
    );
    expect(brandTasks.map((task) => task.offer?.name)).toEqual([
      'Adidas',
      'Shopee Official',
    ]);
    expect(brandTasks.map((task) => task.wording_en)).toEqual([
      'Make an order on Adidas',
      'Make an order on Shopee Official',
    ]);
    expect(brandModel.find).toHaveBeenCalledWith({
      _id: { $in: [brandId.toHexString()] },
      disabled: { $ne: true },
    });
  });

  it('given partner programme names > then the admin catalogue keeps the stored names (#2839)', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findById.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_name: 'Adidas MY - CPS', extra_point: 50 }]),
    );

    const result = await service.getAdminCatalog(questId.toHexString());

    expect(result.tasks[0].offer?.name).toBe('Adidas MY - CPS');
    expect(brandModel.find).not.toHaveBeenCalled();
  });

  /**
   * The operator can switch a BACKUP brand off. Those rows are computed from
   * the Offer catalogue rather than stored on the Quest, so "remove" is a
   * per-Quest suppression list rather than a delete.
   *
   * These three cases pin the boundary of what the list may do: it hides
   * backup rows, it never touches a task the operator wrote, and it never
   * reaches the system bonus rule.
   */
  it('given a hidden backup brand > then it is not rendered to customers', async () => {
    const hiddenOfferId = new Types.ObjectId();
    const shownOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
        hidden_backup_offer_ids: [hiddenOfferId.toHexString()],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: hiddenOfferId,
          offer_name_display: 'Dropped',
          merchant_id: 10,
          extra_point: 50,
        },
        {
          _id: shownOfferId,
          offer_name_display: 'Kept',
          merchant_id: 20,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      `legacy:offer:${shownOfferId}`,
      'legacy:points-threshold:300',
    ]);
    // The seam still has to renumber, or the app renders two rows at index 1.
    expect(result.tasks.map((task) => task.sort_order)).toEqual([0, 1]);
  });

  it('given a hidden backup brand on a quest that also stores tasks > then only the backup row goes', async () => {
    const storedOfferId = new Types.ObjectId();
    const hiddenOfferId = new Types.ObjectId();
    const shownOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: storedOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
          },
        ],
        hidden_backup_offer_ids: [hiddenOfferId.toHexString()],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: storedOfferId,
          offer_name_display: 'Mine',
          merchant_id: 10,
          extra_point: 50,
        },
        {
          _id: hiddenOfferId,
          offer_name_display: 'Dropped',
          merchant_id: 20,
          extra_point: 50,
        },
        {
          _id: shownOfferId,
          offer_name_display: 'Kept',
          merchant_id: 30,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      `legacy:offer:${shownOfferId}`,
      'legacy:points-threshold:300',
    ]);
  });

  // Product rule, 6 Dec 2026: from the January 2027 GGQ only that month's task
  // brands give extra points, so members see no brand drawn from its own
  // extra_point. The 300-point bonus row is a separate rule and stays.
  describe('given the January 2027 quest running', () => {
    const januaryQuest = (tasks: unknown[]) => ({
      _id: new Types.ObjectId(),
      status: 'open',
      reward_model: 'legacy_v1',
      config_revision: 1,
      start_date: new Date('2026-12-31T17:00:00.000Z'),
      end_date: new Date('2027-01-31T16:59:59.999Z'),
      tasks,
    });

    beforeEach(() => {
      jest.useFakeTimers({
        now: new Date('2027-01-15T05:00:00.000Z'),
        doNotFake: [
          'nextTick',
          'setImmediate',
          'setTimeout',
          'setInterval',
          'queueMicrotask',
        ],
      });
    });
    afterEach(() => jest.useRealTimers());

    it('given stored task brands > then only those render, with no backup brand', async () => {
      const storedOfferId = new Types.ObjectId();
      const otherOfferId = new Types.ObjectId();
      questModel.findOne.mockReturnValue(
        query(
          januaryQuest([
            {
              task_key: 'task_brand_1',
              task_type: 'brand_purchase',
              offer: storedOfferId,
              offer_id: 1,
              merchant_id: 10,
              points: 200,
              sort_order: 0,
              enabled: true,
            },
          ]),
        ),
      );
      offerModel.find.mockReturnValue(
        projectingQuery([
          {
            _id: storedOfferId,
            offer_name_display: 'Shopee',
            merchant_id: 10,
            extra_point: 50,
          },
          {
            _id: otherOfferId,
            offer_name_display: 'Central',
            merchant_id: 30,
            extra_point: 150,
          },
        ]),
      );

      const result = await service.getPublicCatalog();

      expect(result.tasks.map((task) => task.task_key)).toEqual([
        'task_brand_1',
        'legacy:points-threshold:300',
      ]);
    });

    it('given no stored task brands > then no brand renders', async () => {
      questModel.findOne.mockReturnValue(query(januaryQuest([])));
      offerModel.find.mockReturnValue(
        projectingQuery([
          {
            _id: new Types.ObjectId(),
            offer_name_display: 'Central',
            merchant_id: 30,
            extra_point: 150,
          },
        ]),
      );

      const result = await service.getPublicCatalog();

      expect(result.tasks.map((task) => task.task_key)).toEqual([
        'legacy:points-threshold:300',
      ]);
      expect(offerModel.find).not.toHaveBeenCalled();
    });
  });

  it("given a hidden id that matches a stored task offer > then the operator's own task still renders", async () => {
    // Hiding is a statement about the BACKUP set. A stale entry left behind
    // after the operator adopted that brand must not delete their own work.
    const storedOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: storedOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
          },
        ],
        hidden_backup_offer_ids: [storedOfferId.toHexString()],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: storedOfferId,
          offer_name_display: 'Mine',
          merchant_id: 10,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      'legacy:points-threshold:300',
    ]);
  });

  /**
   * Until sponsor quests existed, "the customer catalogue" had one right
   * answer and the route needed no id. A sponsor quest can only be opened by
   * id, so the catalogue has to answer for a NAMED quest too.
   *
   * The id is the security boundary: it must resolve only quests that are
   * live right now. A draft, a future quest or a closed one is not the
   * customer's business, and an id-addressable route is exactly how that would
   * leak.
   */
  it('given a live sponsor quest id > then its catalogue is served', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        quest_type: 'sponsor',
        publication_status: 'published',
        reward_model: 'legacy_v1',
        config_revision: 2,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Sponsor brand',
          merchant_id: 10,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalogForQuest(
      questId.toHexString(),
    );

    expect(result.quest_id).toBe(questId.toHexString());
    expect(result.tasks.map((task) => task.task_key)).toEqual([
      `legacy:offer:${offerId}`,
      'legacy:points-threshold:300',
    ]);
  });

  it('given a quest that is not live > then it is not served', async () => {
    // The lookup itself carries the live filter, so a draft or a closed quest
    // simply does not match.
    questModel.findOne.mockReturnValue(query(null));

    await expect(
      service.getPublicCatalogForQuest(new Types.ObjectId().toHexString()),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('given an id that is not a quest id > then it is refused before any lookup', async () => {
    await expect(
      service.getPublicCatalogForQuest('not-an-id'),
    ).rejects.toMatchObject({ status: 400 });
    expect(questModel.findOne).not.toHaveBeenCalled();
  });

  it('does not fall back to offers for an empty task-v2 quest', async () => {
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'task_v2',
        config_revision: 1,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );

    await expect(service.getPublicCatalog()).resolves.toMatchObject({
      catalog_source: 'none',
      tasks: [],
    });
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('uses enabled canonical tasks instead of legacy offer fallback', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'task_v2',
        config_revision: 8,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 75,
            sort_order: 2,
            enabled: true,
            wording_en: 'Buy from Traveloka',
            wording_th: 'ซื้อสินค้าจาก Traveloka',
            notes: 'admin-only',
          },
          {
            task_key: 'task_disabled',
            task_type: 'friend_referral',
            points: 100,
            sort_order: 1,
            enabled: false,
            completion_rule: 'account_created',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      query([
        {
          _id: offerId,
          offer_name_display: 'Traveloka',
          extra_point: 999,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.catalog_source).toBe('canonical');
    expect(result.tasks).toEqual([
      expect.objectContaining({
        task_key: 'task_brand_1',
        points: 75,
        wording_en: 'Buy from Traveloka',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('admin-only');
    expect(result.tasks.every((task) => !('source' in task))).toBe(true);
    expect(result.tasks).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ task_kind: 'points_threshold_bonus' }),
      ]),
    );
  });

  it('given a sponsor quest opened by id with a stored brand task > then the task names its shop after its Brand', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const brandId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'task_v2',
        config_revision: 8,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_purchase_001',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 75,
            sort_order: 0,
            enabled: true,
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name: 'Shopee TH (KOL) - CPS',
          brand_id: brandId,
          merchant_id: 10,
          extra_point: 75,
        },
      ]),
    );
    brandModel.find.mockReturnValue(
      query([{ _id: brandId, brand_name: 'Shopee Official' }]),
    );

    const result = await service.getPublicCatalogForQuest(
      questId.toHexString(),
    );

    expect(result.tasks[0].offer?.name).toBe('Shopee Official');
    expect(result.tasks[0].wording_en).toBe('Make an order on Shopee Official');
    expect(brandModel.find).toHaveBeenCalledWith({
      _id: { $in: [brandId.toHexString()] },
      disabled: { $ne: true },
    });
  });

  /**
   * Scoring resolves brand bonuses PER MERCHANT (quest-merchant-bonus-overlay):
   * a stored task prices its own merchant and every other qualifying offer
   * keeps paying. The catalogue has to agree, or a brand pays without ever
   * appearing in the app.
   */
  it('given a legacy quest with partial task coverage > then uncovered brands still render alongside the stored task', async () => {
    const questId = new Types.ObjectId();
    const coveredOfferId = new Types.ObjectId();
    const uncoveredOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: coveredOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Covered',
            wording_th: 'ซื้อสินค้าจาก Covered',
          },
        ],
      }),
    );
    // projectingQuery, not query: if CATALOG_OFFER_SELECT stops projecting
    // merchant_id the service cannot dedupe by it, and Covered renders twice.
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: coveredOfferId,
          offer_name_display: 'Covered',
          merchant_id: 10,
          extra_point: 50,
        },
        {
          _id: uncoveredOfferId,
          offer_name_display: 'Uncovered',
          merchant_id: 20,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      `legacy:offer:${uncoveredOfferId}`,
      'legacy:points-threshold:300',
    ]);
    // The stored task keeps its admin-authored price; the offer keeps its own.
    expect(result.tasks[0]).toEqual(
      expect.objectContaining({ points: 70, wording_en: 'Buy from Covered' }),
    );
    expect(result.tasks[1]).toEqual(expect.objectContaining({ points: 50 }));
    // sort_order must stay strictly ascending across the merge seam.
    expect(result.tasks.map((task) => task.sort_order)).toEqual([0, 1, 2]);
  });

  /**
   * A brand can hold more than one qualifying Offer. Scoring prices that brand
   * ONCE, by `merchant_id`, so a second Offer for a merchant a task already
   * covers must not render its own row — the task's offer id alone cannot
   * catch it.
   */
  it('given a second offer for a merchant a task already covers > then it does not render a duplicate brand', async () => {
    const questId = new Types.ObjectId();
    const taskOfferId = new Types.ObjectId();
    const siblingOfferId = new Types.ObjectId();
    const otherBrandOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: taskOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Covered',
            wording_th: 'ซื้อสินค้าจาก Covered',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: taskOfferId,
          offer_name_display: 'Covered',
          merchant_id: 10,
          extra_point: 50,
        },
        {
          // Same brand, different offer document.
          _id: siblingOfferId,
          offer_name_display: 'Covered Outlet',
          merchant_id: 10,
          extra_point: 60,
        },
        {
          _id: otherBrandOfferId,
          offer_name_display: 'Other Brand',
          merchant_id: 30,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      `legacy:offer:${otherBrandOfferId}`,
      'legacy:points-threshold:300',
    ]);
  });

  /**
   * The overlay needs the canonical tasks' offers AND every qualifying offer.
   * Fetched naively that is two round trips on a customer read path. Seeding
   * points stored tasks at qualifying offers, so the qualifying fetch already
   * carries them and the second query is unnecessary.
   */
  it('given stored tasks pointing at qualifying offers > then only one offer query is issued', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Covered',
            wording_th: 'ซื้อสินค้าจาก Covered',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Covered',
          merchant_id: 10,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(offerModel.find).toHaveBeenCalledTimes(1);
    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      'legacy:points-threshold:300',
    ]);
  });

  it('given a stored brand task for a brand the partner forbids cashback on > then the task is not rendered (#3118)', async () => {
    const flaggedOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_flagged',
            task_type: 'brand_purchase',
            offer: flaggedOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Flagged',
            wording_th: 'ซื้อจาก Flagged',
          },
        ],
      }),
    );
    const offers = [
      {
        _id: flaggedOfferId,
        offer_name_display: 'Flagged',
        merchant_id: 10,
        extra_point: 50,
        cashback_allowed: false,
      },
    ];
    // Honours only the cashback clause the lookup sends, for both the
    // qualifying read and the stored-offer top-up.
    offerModel.find.mockImplementation((filter: Record<string, unknown>) =>
      query(
        offers.filter(
          (offer) =>
            !('cashback_allowed' in filter) ||
            matchesMongoFilter(
              { cashback_allowed: filter.cashback_allowed },
              offer,
            ),
        ),
      ),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'legacy:points-threshold:300',
    ]);
    expect(JSON.stringify(result)).not.toContain(flaggedOfferId.toHexString());
  });

  it('given a stored task pointing at a non-qualifying offer > then it tops up with a second query', async () => {
    const questId = new Types.ObjectId();
    const cheapOfferId = new Types.ObjectId();
    const qualifyingOfferId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            // extra_point <= 1, so it never appears in the qualifying set.
            offer: cheapOfferId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Cheap',
            wording_th: 'ซื้อจาก Cheap',
          },
        ],
      }),
    );
    offerModel.find
      .mockReturnValueOnce(
        projectingQuery([
          {
            _id: qualifyingOfferId,
            offer_name_display: 'Qualifying',
            merchant_id: 20,
            extra_point: 50,
          },
        ]),
      )
      .mockReturnValueOnce(
        projectingQuery([
          {
            _id: cheapOfferId,
            offer_name_display: 'Cheap',
            merchant_id: 10,
            extra_point: 1,
          },
        ]),
      );

    const result = await service.getPublicCatalog();

    expect(offerModel.find).toHaveBeenCalledTimes(2);
    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      `legacy:offer:${qualifyingOfferId}`,
      'legacy:points-threshold:300',
    ]);
  });

  it('given a legacy quest whose tasks cover every offer merchant > then no fallback brand is appended', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 70,
            sort_order: 0,
            enabled: true,
            wording_en: 'Buy from Covered',
            wording_th: 'ซื้อสินค้าจาก Covered',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Covered',
          merchant_id: 10,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.tasks.map((task) => task.task_key)).toEqual([
      'task_brand_1',
      'legacy:points-threshold:300',
    ]);
  });

  it('does not render the wide banner in a canonical quest brand tile when logo_circle duplicates it', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const banner = 'https://media.gogocash.co/offers/traveloka-banner.jpg';
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'task_v2',
        config_revision: 8,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 75,
            sort_order: 0,
            enabled: true,
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Traveloka',
          logo_circle: banner,
          banner,
          banner_mobile: banner,
          extra_point: 75,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    const [task] = result.tasks as { offer?: { logo_uri?: string } }[];
    expect(task.offer?.logo_uri).not.toBe(banner);
  });

  it('does not render the wide banner in a legacy fallback brand tile when logo_circle duplicates it', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const banner = 'https://media.gogocash.co/offers/agoda-banner.jpg';
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'scheduled',
        publication_status: 'published',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Agoda',
          logo_circle: banner,
          banner,
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    const [task] = result.tasks as { offer?: { logo_uri?: string } }[];
    expect(task.offer?.logo_uri).not.toBe(banner);
  });

  it('still resolves a genuine square logo_circle that is not a banner copy', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'scheduled',
        publication_status: 'published',
        reward_model: 'legacy_v1',
        config_revision: 3,
        start_date: new Date('2026-07-01T00:00:00.000Z'),
        end_date: new Date('2099-07-31T23:59:59.999Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Agoda',
          logo_circle: 'https://media.gogocash.co/offers/agoda-circle.png',
          banner: 'https://media.gogocash.co/offers/agoda-banner.jpg',
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    const [task] = result.tasks as { offer?: { logo_uri?: string } }[];
    expect(task.offer?.logo_uri).toBe(
      'https://media.gogocash.co/offers/agoda-circle.png',
    );
  });

  it('appends the server-owned threshold rule to stored legacy tasks', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 4,
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [
          {
            task_key: 'task_legacy_brand_1234',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 12,
            merchant_id: 34,
            points: 50,
            extra_point: 50,
            sort_order: 7,
            enabled: true,
            wording_en: 'Buy from Traveloka',
            wording_th: 'ซื้อสินค้าจาก Traveloka',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      query([
        {
          _id: offerId,
          offer_name_display: 'Traveloka',
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getPublicCatalog();

    expect(result.catalog_source).toBe('canonical');
    expect(result.tasks).toEqual([
      expect.objectContaining({
        task_key: 'task_legacy_brand_1234',
        task_kind: 'brand_purchase',
        sort_order: 7,
      }),
      expect.objectContaining({
        task_key: 'legacy:points-threshold:300',
        task_kind: 'points_threshold_bonus',
        sort_order: 8,
      }),
    ]);
    expect(result.tasks.every((task) => !('source' in task))).toBe(true);
  });

  /**
   * Expectation changed with the catalogue overlay, deliberately.
   *
   * This quest's only stored task is a DISABLED friend_referral, so no brand
   * task covers anything. `getQuestExtraPointTasksForRange` excludes non-brand
   * tasks, leaving its task list empty and paying out the entire qualifying
   * Offer catalogue. The old expectation — threshold rule only, offers never
   * queried — therefore meant "show nothing, pay everything".
   *
   * Display now mirrors payment. If "disable every task" should instead mean
   * "no brand bonuses", that is a change to BOTH layers, not to this one.
   */
  it('given every stored task disabled > then brands still render because they still pay', async () => {
    const offerId = new Types.ObjectId();
    questModel.findOne.mockReturnValue(
      query({
        _id: new Types.ObjectId(),
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 1,
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [
          {
            task_key: 'task_disabled_referral_1234',
            task_type: 'friend_referral',
            completion_rule: 'account_created',
            points: 50,
            enabled: false,
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      projectingQuery([
        {
          _id: offerId,
          offer_name_display: 'Still Paying',
          merchant_id: 20,
          extra_point: 50,
        },
      ]),
    );

    await expect(service.getPublicCatalog()).resolves.toMatchObject({
      catalog_source: 'canonical',
      tasks: [
        { task_key: `legacy:offer:${offerId}`, points: 50, sort_order: 0 },
        {
          task_key: 'legacy:points-threshold:300',
          task_kind: 'points_threshold_bonus',
          sort_order: 1,
        },
      ],
    });
  });

  it.each([
    {
      task_key: 'task_invalid_referral',
      task_type: 'friend_referral',
      points: 50,
      sort_order: 0,
      enabled: true,
    },
    {
      task_key: 'task_invalid_spend',
      task_type: 'spend_target',
      points: 50,
      sort_order: 0,
      enabled: true,
      spend_scope: 'any_shop_via_ggc',
      target_thb_minor: Number.NaN,
    },
  ])(
    'fails closed when a stored $task_type task violates its subtype contract',
    async (task) => {
      questModel.findOne.mockReturnValue(
        query({
          _id: new Types.ObjectId(),
          status: 'open',
          reward_model: 'task_v2',
          config_revision: 1,
          start_date: new Date('2020-01-01T00:00:00.000Z'),
          end_date: new Date('2099-01-01T00:00:00.000Z'),
          tasks: [task],
        }),
      );

      await expect(service.getPublicCatalog()).rejects.toMatchObject({
        status: 500,
        response: expect.objectContaining({
          code: 'QUEST_TASK_CATALOG_INVALID',
        }),
      });
    },
  );

  it('returns provenance and read-only capabilities for an active legacy quest', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findById.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 1,
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [],
      }),
    );
    offerModel.find.mockReturnValue(
      query([
        {
          _id: offerId,
          offer_name: 'Shopee',
          extra_point: 50,
        },
      ]),
    );

    const result = await service.getAdminCatalog(questId.toHexString());

    expect(result).toMatchObject({
      stored_task_count: 0,
      effective_task_count: 2,
      catalog_source: 'legacy_compatibility',
      capabilities: {
        can_edit_campaign_economics: false,
        can_edit_task_economics: false,
        can_edit_rewards: false,
        can_edit_presentation: true,
        can_create_revision: false,
        freeze_reason: 'QUEST_ALREADY_STARTED',
      },
      revision_workflow: {
        workflow_enabled: false,
        task_v2_enabled: false,
        publish_ready: false,
        can_create_revision: false,
        can_publish: false,
        blockers: expect.arrayContaining(['QUEST_REVISION_NOT_DRAFT']),
      },
    });
    expect(result.tasks.map((task) => task.source)).toEqual([
      'legacy_offer_fallback',
      'legacy_system_rule',
    ]);
    expect(
      result.tasks.every((task) => task.editable_fields.length === 0),
    ).toBe(true);
    expect(revisionPreflight.evaluate).not.toHaveBeenCalled();
  });

  /**
   * GGQ August 2026: an operator needed to swap out an offer the merchant had
   * paused mid-month, and the admin refused — every stored task advertised only
   * `wording_en, wording_th, notes` and a banner announced the task list as
   * frozen.
   *
   * The WRITE gate had already allowed it since #1313:
   * `assertTaskEconomicMutationAllowed` clears on `can_edit_task_economics_live`,
   * which stays true until the earning window closes, precisely so a task's
   * price and offer can move mid-flight. This READ contract never adopted it
   * and kept deriving editable_fields from the strict
   * `can_edit_task_economics`, false the moment a campaign starts.
   *
   * So the permission existed and the screen denied it — the operator cannot
   * tell those apart, and paused offers stayed on the board earning nothing.
   */
  it('given a running campaign > then stored tasks stay economically editable', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findById.mockReturnValue(
      query({
        _id: questId,
        status: 'open',
        reward_model: 'legacy_v1',
        config_revision: 1,
        // Started, window still open — exactly GGQ August's shape.
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2099-01-01T00:00:00.000Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 50,
            sort_order: 0,
            enabled: true,
            wording_en: 'Make an order on Agoda',
            wording_th: 'สั่งซื้อที่ Agoda',
            notes: '',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_name_display: 'Agoda', extra_point: 50 }]),
    );

    const result = await service.getAdminCatalog(questId.toHexString());

    // The capability the write gate honours is present and true...
    expect(result.capabilities).toMatchObject({
      can_edit_task_economics: false,
      can_edit_task_economics_live: true,
    });

    // ...so the read contract must not advertise the task as presentation-only.
    const stored = result.tasks.find(
      (task) => task.task_key === 'task_brand_1',
    );
    expect(stored?.editable_fields).toEqual(
      expect.arrayContaining([
        'offer',
        'points',
        'sort_order',
        'enabled',
        'wording_en',
      ]),
    );
  });

  /**
   * The other half of the same rule. After the earning window closes, rank
   * prizes are paid from final standings, so repricing a task then would change
   * who won after the fact. Live editing relaxes the START fence only.
   */
  it('given a closed earning window > then stored tasks are presentation-only', async () => {
    const questId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    questModel.findById.mockReturnValue(
      query({
        _id: questId,
        status: 'close',
        reward_model: 'legacy_v1',
        config_revision: 1,
        start_date: new Date('2020-01-01T00:00:00.000Z'),
        end_date: new Date('2020-02-01T00:00:00.000Z'),
        tasks: [
          {
            task_key: 'task_brand_1',
            task_type: 'brand_purchase',
            offer: offerId,
            offer_id: 1,
            merchant_id: 10,
            points: 50,
            sort_order: 0,
            enabled: true,
            wording_en: 'Make an order on Agoda',
            wording_th: 'สั่งซื้อที่ Agoda',
            notes: '',
          },
        ],
      }),
    );
    offerModel.find.mockReturnValue(
      query([{ _id: offerId, offer_name_display: 'Agoda', extra_point: 50 }]),
    );

    const result = await service.getAdminCatalog(questId.toHexString());

    const stored = result.tasks.find(
      (task) => task.task_key === 'task_brand_1',
    );
    expect(stored?.editable_fields ?? []).not.toEqual(
      expect.arrayContaining(['points']),
    );
  });

  it('uses the shared dynamic preflight before advertising a draft as publishable', async () => {
    process.env.QUEST_REVISION_WORKFLOW_ENABLED = 'true';
    process.env.QUEST_TASK_V2_ENABLED = 'true';
    process.env.QUEST_REVISION_PUBLISH_READY = 'true';
    const questId = new Types.ObjectId();
    questModel.findById.mockReturnValue(
      query({
        _id: questId,
        revision_of: new Types.ObjectId(),
        publication_status: 'draft',
        status: 'scheduled',
        reward_model: 'task_v2',
        config_revision: 1,
        start_date: new Date('2099-08-01T00:00:00.000Z'),
        end_date: new Date('2099-08-31T00:00:00.000Z'),
        tasks: [
          {
            task_key: 'task_referral_12345678',
            task_type: 'friend_referral',
            points: 50,
            enabled: true,
            wording_en: 'Invite an eligible friend',
            completion_rule: 'account_created',
          },
        ],
        rewards: [{ rank: 1, reward: 1200 }],
        banner_en: 'en',
        banner_th: 'th',
        sub_banner_en: 'sub-en',
        sub_banner_th: 'sub-th',
        blocked_decisions: [],
      }),
    );
    revisionPreflight.evaluate.mockResolvedValue({
      checked: true,
      blockers: ['QUEST_REVISION_WINDOW_OVERLAP'],
    });

    const result = await service.getAdminCatalog(questId.toHexString());

    expect(revisionPreflight.evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: questId }),
    );
    expect(result.revision_workflow).toMatchObject({
      can_publish: false,
      blockers: expect.arrayContaining(['QUEST_REVISION_WINDOW_OVERLAP']),
    });
  });

  it('blocks a Thailand token from reading a Vietnam quest catalog', async () => {
    const questId = new Types.ObjectId();
    questModel.findById.mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({
        _id: questId,
        tasks: [{ offer: { countries_iso: ['VN'] } }],
      }),
    });

    await expect(
      service.getAdminCatalog(questId.toHexString(), {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      }),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });
});

/**
 * The fallback brand list used to be ordered by `extra_point` — how much a
 * brand pays per order. That is willingness to pay, not what members actually
 * shop, so a brand paying well but converting rarely could take a quest slot
 * from one members use constantly. Ordering is now by approved conversions,
 * all time.
 *
 * The eligible SET is deliberately unchanged: a paying brand must still
 * appear, which is the whole reason this fallback exists.
 */
describe('QuestTaskCatalogService brand ordering', () => {
  const questModel = { findOne: jest.fn(), findById: jest.fn() };
  const offerModel = { find: jest.fn() };
  const conversionModel = { aggregate: jest.fn() };
  const revisionPreflight = {
    evaluate: jest.fn().mockResolvedValue({ checked: true, blockers: [] }),
  };

  /** Offers come back from Mongo in the OLD (pay-ranked) order. */
  const payRankedOffers = [
    { _id: 'o-pays-most', merchant_id: 1, offer_name: 'PaysMost' },
    { _id: 'o-middle', merchant_id: 2, offer_name: 'Middle' },
    { _id: 'o-popular', merchant_id: 3, offer_name: 'Popular' },
    { _id: 'o-unranked', merchant_id: 4, offer_name: 'NoHistory' },
  ];

  function buildService(aggregateImpl: jest.Mock) {
    offerModel.find.mockReturnValue({
      select: () => ({
        sort: () => ({
          limit: () => ({ lean: async () => payRankedOffers }),
        }),
      }),
    });
    conversionModel.aggregate = aggregateImpl;
    return Test.createTestingModule({
      providers: [
        QuestTaskCatalogService,
        QUEST_TASK_CATALOG_PORT_PROVIDER,
        QuestEconomicMutationPolicy,
        { provide: QuestRevisionPreflightService, useValue: revisionPreflight },
        { provide: getModelToken(Quest.name), useValue: questModel },
        { provide: getModelToken(Offer.name), useValue: offerModel },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        // #6403 Part 2a: the ranking reads the stand-in through the real adapter.
        QUEST_BRAND_POPULARITY_PORT_PROVIDER,
      ],
    }).compile();
  }

  /**
   * `qualifyingLegacyOffers` is private; exercised through its own name. The
   * names choice is required (#2839), and these ordering tests read the stored
   * `offer_name`, so they pass the stored names.
   */
  const orderedNames = async (service: QuestTaskCatalogService) =>
    (
      await (
        service as unknown as {
          qualifyingLegacyOffers: (names: {
            customerNames: boolean;
          }) => Promise<{ offer_name: string }[]>;
        }
      ).qualifyingLegacyOffers({ customerNames: false })
    ).map((offer) => offer.offer_name);

  it('given conversion history > then the most-shopped brand leads, not the best payer', async () => {
    const module = await buildService(
      jest.fn().mockReturnValue({
        exec: async () => [
          { _id: 3, conversions: 900 },
          { _id: 2, conversions: 100 },
        ],
      }),
    );
    const service = module.get(QuestTaskCatalogService);

    expect(await orderedNames(service)).toEqual([
      'Popular',
      'Middle',
      // Unranked brands keep the order the database already applied rather
      // than disappearing for lack of history.
      'PaysMost',
      'NoHistory',
    ]);
  });

  it('given the ranking cannot be computed > then the catalogue still renders in the old order', async () => {
    const module = await buildService(
      jest.fn().mockReturnValue({
        exec: async () => {
          throw new Error('aggregation unavailable');
        },
      }),
    );
    const service = module.get(QuestTaskCatalogService);

    // A customer-facing catalogue must not fail because a ranking could not be
    // computed; the same brands in a less useful order beats an error.
    expect(await orderedNames(service)).toEqual([
      'PaysMost',
      'Middle',
      'Popular',
      'NoHistory',
    ]);
  });

  it('given a second call > then the ranking is served from cache, not recomputed', async () => {
    const aggregate = jest.fn().mockReturnValue({
      exec: async () => [{ _id: 3, conversions: 900 }],
    });
    const module = await buildService(aggregate);
    const service = module.get(QuestTaskCatalogService);

    await orderedNames(service);
    await orderedNames(service);

    // The public catalogue is a hot path and this ranking is all-time, so
    // recomputing per request would be pure waste.
    expect(aggregate).toHaveBeenCalledTimes(1);
  });
});
