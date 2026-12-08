import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import {
  mongoSessionOf,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoBrandGroupingAdapter } from './brand-grouping.mongo.adapter';
import { BrandGroupingService } from './brand-grouping.service';

/** The session of the unit's transaction: a stand-in the transaction bridge accepts. */
const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;
/**
 * A fresh token of that transaction for each test: a duplicate key poisons the
 * token it ends, as a run's token, so one test's duplicate must not reach the
 * next. The adapter reads `SESSION` from it.
 */
const freshToken = () => mongoTokenFor(SESSION);

const MEDIA = 'https://media.gogocash.co';
const CPS = new Types.ObjectId();
const KOL = new Types.ObjectId();
const SHOPEE = new Types.ObjectId();
const GROUPING = new Types.ObjectId();
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

/** A Mongoose query stand-in: chainable, resolving to `value`. */
function q<T>(value: T) {
  const query = {
    lean: jest.fn().mockResolvedValue(value),
    exec: jest.fn().mockResolvedValue(value),
    session: jest.fn(() => query),
    sort: jest.fn(() => query),
    limit: jest.fn(() => query),
    select: jest.fn(() => query),
  };
  return query;
}

const OFFERS = [
  {
    _id: CPS,
    offer_name: 'Shopee TH - CPS',
    offer_name_display: 'Shopee',
    source: 'involve',
    countries_iso: ['TH'],
    commission_store: 1.4,
    logo_desktop: `${MEDIA}/offers/shopee-cps.png`,
    banner: `${MEDIA}/banners/shopee-cps.jpg`,
  },
  {
    _id: KOL,
    offer_name: 'Shopee TH (KOL) - CPS',
    source: 'involve',
    countries_iso: ['TH'],
    commission_store: 0.42,
  },
];

const DTO = {
  country: 'th',
  offer_ids: [String(CPS), String(KOL)],
  brand_name: 'Shopee',
};

describe('BrandGroupingService (#2875)', () => {
  let offerModel: Record<string, jest.Mock>;
  let brandModel: {
    find: jest.Mock;
    findById: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    updateOne: jest.Mock;
    deleteOne: jest.Mock;
    collection: { insertOne: jest.Mock };
  };
  let groupingModel: Record<string, jest.Mock>;
  let routeModel: Record<string, jest.Mock>;
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let mediaRegistry: { touchAttachInSession: jest.Mock };
  let activity: { appendRequiredInTx: jest.Mock };
  let service: BrandGroupingService;

  const useLegacyWrites = () =>
    categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
      legacy(),
    );

  beforeEach(() => {
    offerModel = {
      find: jest.fn((filter: { brand_id?: unknown }) =>
        q(filter?.brand_id ? [] : OFFERS),
      ),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      countDocuments: jest.fn(() => q(0)),
    };
    brandModel = {
      find: jest.fn(() => q([])),
      findById: jest.fn(() => q(null)),
      findOne: jest.fn(() => q(null)),
      create: jest.fn(async (docs: unknown[]) => docs),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      collection: { insertOne: jest.fn().mockResolvedValue({}) },
    };
    groupingModel = {
      findOne: jest.fn(() => q(null)),
      findById: jest.fn(() => q(null)),
      find: jest.fn(() => q([])),
      create: jest.fn(async (docs: Array<Record<string, unknown>>) =>
        docs.map((d) => ({
          ...d,
          _id: GROUPING,
          toObject() {
            return { ...d, _id: GROUPING };
          },
        })),
      ),
      findOneAndUpdate: jest.fn(),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
      countDocuments: jest.fn(() => q(0)),
    };
    routeModel = {
      countDocuments: jest.fn(() => q(0)),
      find: jest.fn(() => q([])),
    };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      withIntegrityMutationWithTx: jest.fn((work) => work(freshToken())),
    };
    mediaRegistry = {
      touchAttachInSession: jest.fn().mockResolvedValue({ tracked: false }),
    };
    activity = { appendRequiredInTx: jest.fn().mockResolvedValue(undefined) };
    service = new BrandGroupingService(
      new MongoBrandGroupingAdapter(
        offerModel as never,
        brandModel as never,
        groupingModel as never,
        routeModel as never,
      ),
      categoryIntegrity as never,
      mediaRegistry as never,
      activity as never,
    );
  });

  describe('preview', () => {
    it('given two loose links and a new name > then it previews without writing anything', async () => {
      const preview = await service.preview(DTO, HQ_ACCESS);

      expect(preview.country).toBe('TH');
      expect(preview.blockers).toEqual([]);
      expect(preview.brand).toMatchObject({ name: 'Shopee', is_new: true });
      expect(brandModel.create).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(groupingModel.create).not.toHaveBeenCalled();
    });

    it('given both an existing brand and a new name > then it is refused', async () => {
      await expect(
        service.preview({ ...DTO, brand_id: String(SHOPEE) }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('given an admin whose markets do not include the country > then it is refused', async () => {
      await expect(service.preview(DTO, VN_ONLY)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('given the new name is already a brand > then the preview blocks and names it', async () => {
      brandModel.findOne.mockReturnValue(
        q({ _id: SHOPEE, brand_name: 'Shopee' }),
      );

      const preview = await service.preview(DTO, HQ_ACCESS);

      expect(preview.blockers).toEqual([
        'A brand called "Shopee" already exists. Join that brand instead of creating a second one.',
      ]);
    });
  });

  describe('apply', () => {
    const APPLY = { ...DTO, request_id: 'req-12345678' };

    it('given a new brand > then the brand, the links and the grouping record are written in one transaction and audited', async () => {
      const result = await service.apply(APPLY, HQ_ACCESS, ACTOR);

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      const [brandDocs, brandOpts] = brandModel.create.mock.calls[0];
      expect(brandOpts).toEqual({ session: SESSION });
      expect(brandDocs[0]).toMatchObject({
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        default_country: 'TH',
        is_global: false,
        logo: `${MEDIA}/offers/shopee-cps.png`,
        banner: `${MEDIA}/banners/shopee-cps.jpg`,
      });
      expect(brandDocs[0]).not.toHaveProperty('route_mode', 'route-priority');
      const brandId = brandDocs[0]._id;

      // Each link moves only if it still has no brand.
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: CPS, brand_id: null },
        { $set: { brand_id: brandId } },
        { session: SESSION },
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: KOL, brand_id: null },
        { $set: { brand_id: brandId } },
        { session: SESSION },
      );

      const [records, recordOpts] = groupingModel.create.mock.calls[0];
      expect(recordOpts).toEqual({ session: SESSION });
      expect(records[0]).toMatchObject({
        request_id: 'req-12345678',
        country: 'TH',
        brand_id: brandId,
        brand_created: true,
        brand_before: null,
        brand_after: {
          brand_name: 'Shopee',
          brand_slug: 'shopee',
          logo: `${MEDIA}/offers/shopee-cps.png`,
          banner: `${MEDIA}/banners/shopee-cps.jpg`,
        },
        links: [
          { offer_id: CPS, before_brand_id: null },
          { offer_id: KOL, before_brand_id: null },
        ],
        status: 'applied',
        applied_by: ACTOR,
      });
      expect(records[0].applied_at).toBeInstanceOf(Date);

      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: 'brand.grouping.applied',
          entity_type: 'brand',
          entity_id: String(brandId),
          metadata: expect.objectContaining({
            grouping_id: String(GROUPING),
            country: 'TH',
            offer_ids: [String(CPS), String(KOL)],
            brand_before: null,
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(mongoSessionOf(activity.appendRequiredInTx.mock.calls[0][1])).toBe(
        SESSION,
      );
      expect(result.grouping).toMatchObject({
        _id: String(GROUPING),
        status: 'applied',
        brand_name: 'Shopee',
      });
    });

    it('given a blocked preview > then nothing is written and the reasons are returned', async () => {
      await expect(
        service.apply({ ...APPLY, offer_ids: [String(CPS)] }, HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(brandModel.create).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the same request id again > then the first result comes back and nothing is grouped twice', async () => {
      await service.apply(APPLY, HQ_ACCESS, ACTOR);
      const first = groupingModel.create.mock.calls[0][0][0];
      groupingModel.findOne.mockReturnValue(q({ ...first, _id: GROUPING }));
      brandModel.create.mockClear();
      offerModel.updateOne.mockClear();

      const again = await service.apply(APPLY, HQ_ACCESS, ACTOR);

      expect(again.replayed).toBe(true);
      expect(again.grouping._id).toBe(String(GROUPING));
      expect(brandModel.create).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a request id reused for other links > then it is refused', async () => {
      await service.apply(APPLY, HQ_ACCESS, ACTOR);
      const first = groupingModel.create.mock.calls[0][0][0];
      groupingModel.findOne.mockReturnValue(q({ ...first, _id: GROUPING }));

      await expect(
        service.apply(
          { ...APPLY, brand_name: 'Shopee Mall' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('given no transactions yet and a link changes mid-way > then what was written is put back and nothing is recorded', async () => {
      useLegacyWrites();
      offerModel.updateOne
        .mockResolvedValueOnce({ matchedCount: 1 })
        .mockResolvedValueOnce({ matchedCount: 0 });

      await expect(service.apply(APPLY, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'Shopee TH (KOL) - CPS changed while you were grouping. Preview again.',
      );

      const brandId = brandModel.create.mock.calls[0][0][0]._id;
      // The first link goes back to no brand, then the new brand is removed.
      expect(offerModel.updateOne).toHaveBeenLastCalledWith(
        { _id: CPS, brand_id: brandId },
        { $unset: { brand_id: 1 } },
      );
      expect(brandModel.deleteOne).toHaveBeenCalledWith({ _id: brandId });
      expect(groupingModel.create).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given the plan changed since the approved preview > then Apply is refused before writing', async () => {
      await expect(
        service.apply(
          { ...APPLY, plan_hash: 'b'.repeat(64) },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Something changed since the preview. Preview again before applying.',
      );
      expect(brandModel.create).not.toHaveBeenCalled();
    });

    it('given the approved preview still matches > then Apply goes ahead', async () => {
      const preview = await service.preview(DTO, HQ_ACCESS);

      await service.apply(
        { ...APPLY, plan_hash: preview.plan_hash },
        HQ_ACCESS,
        ACTOR,
      );

      expect(groupingModel.create).toHaveBeenCalledTimes(1);
    });

    it('given a concurrent Apply with the same id won and this one hit a moved link > then the winner comes back, not an error', async () => {
      // The winner's record, as the first Apply wrote it.
      await service.apply(APPLY, HQ_ACCESS, ACTOR);
      const winner = {
        ...groupingModel.create.mock.calls[0][0][0],
        _id: GROUPING,
      };
      groupingModel.create.mockClear();
      // This Apply sees no record up front, then loses on the link filter.
      groupingModel.findOne
        .mockReturnValueOnce(q(null))
        .mockReturnValue(q(winner));
      offerModel.updateOne.mockResolvedValueOnce({ matchedCount: 0 });

      const result = await service.apply(APPLY, HQ_ACCESS, ACTOR);

      expect(result.replayed).toBe(true);
      expect(result.grouping._id).toBe(String(GROUPING));
      expect(groupingModel.create).not.toHaveBeenCalled();
    });

    it('given another admin creates a brand with the same name at the same moment > then it is refused in words, not a server error', async () => {
      brandModel.create.mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );

      await expect(service.apply(APPLY, HQ_ACCESS, ACTOR)).rejects.toThrow(
        'A brand called "Shopee" was just created. Preview again.',
      );
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given joining an existing brand with a picked cover > then only the cover changes, and only if nobody changed it meanwhile', async () => {
      const brand = {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        logo: `${MEDIA}/brands/shopee.png`,
      };
      brandModel.findById.mockReturnValue(q(brand));
      offerModel.find.mockImplementation((filter: { brand_id?: unknown }) =>
        q(
          filter?.brand_id
            ? [{ ...OFFERS[0], brand_id: SHOPEE }]
            : [OFFERS[1], { ...OFFERS[0], brand_id: SHOPEE }],
        ),
      );

      await service.apply(
        {
          country: 'TH',
          offer_ids: [String(KOL), String(CPS)],
          brand_id: String(SHOPEE),
          cover_offer_id: String(CPS),
          request_id: 'req-join-0001',
        },
        HQ_ACCESS,
        ACTOR,
      );

      expect(brandModel.create).not.toHaveBeenCalled();
      expect(brandModel.updateOne).toHaveBeenCalledWith(
        { _id: SHOPEE, banner: null },
        {
          $set: {
            banner: `${MEDIA}/banners/shopee-cps.jpg`,
            banner_asset: null,
          },
        },
        { session: SESSION },
      );
      expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: KOL, brand_id: null },
        { $set: { brand_id: SHOPEE } },
        { session: SESSION },
      );
      const record = groupingModel.create.mock.calls[0][0][0];
      expect(record.brand_created).toBe(false);
      expect(record.brand_before).toEqual({
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        logo: `${MEDIA}/brands/shopee.png`,
        logo_asset: null,
        banner: null,
        banner_asset: null,
      });
      expect(record.brand_after.banner).toBe(`${MEDIA}/banners/shopee-cps.jpg`);
    });

    describe('the brand being joined is removed meanwhile (#3112)', () => {
      // A brand with its own logo and cover, so joining it changes no media
      // and the media write cannot be what notices the brand is gone.
      const brand = {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        logo: `${MEDIA}/brands/shopee.png`,
        banner: `${MEDIA}/brand-banners/shopee.webp`,
      };
      const JOIN = {
        country: 'TH',
        offer_ids: [String(KOL)],
        brand_id: String(SHOPEE),
        request_id: 'req-join-0002',
      };

      beforeEach(() => {
        brandModel.findById.mockReturnValue(q(brand));
        offerModel.find.mockImplementation((filter: { brand_id?: unknown }) =>
          q(
            filter?.brand_id
              ? [{ ...OFFERS[0], brand_id: SHOPEE }]
              : [OFFERS[1]],
          ),
        );
      });

      it('given a concurrent Undo removed the brand after the preview > then Apply is refused inside the unit and nothing is recorded', async () => {
        brandModel.updateOne.mockResolvedValue({ matchedCount: 0 });

        await expect(service.apply(JOIN, HQ_ACCESS, ACTOR)).rejects.toThrow(
          'Shopee was deleted or switched off while you were grouping. Preview again.',
        );
        expect(brandModel.updateOne).toHaveBeenCalledWith(
          { _id: SHOPEE, disabled: { $ne: true } },
          { $set: { updatedAt: expect.any(Date) } },
          { session: SESSION },
        );
        expect(groupingModel.create).not.toHaveBeenCalled();
        expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
      });

      it('given the brand was deleted (switched off) between the preview and the unit > then Apply is refused inside the unit and nothing is recorded', async () => {
        // A delete only switches a brand off: the document is still there,
        // so only a write that requires "not switched off" notices it.
        brandModel.updateOne.mockImplementation(
          async (filter: { disabled?: unknown }) => ({
            matchedCount: filter.disabled ? 0 : 1,
          }),
        );

        await expect(service.apply(JOIN, HQ_ACCESS, ACTOR)).rejects.toThrow(
          'Shopee was deleted or switched off while you were grouping. Preview again.',
        );
        expect(groupingModel.create).not.toHaveBeenCalled();
        expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
      });

      it('given no transactions yet > then the brand is checked after the links move, and the links go back if it is gone', async () => {
        useLegacyWrites();
        brandModel.updateOne.mockResolvedValue({ matchedCount: 0 });

        await expect(service.apply(JOIN, HQ_ACCESS, ACTOR)).rejects.toThrow(
          'Shopee was deleted or switched off while you were grouping. Preview again.',
        );
        // Checked after the link write: a delete that lands between the two
        // is still caught, and Undo's own recount covers the other order.
        expect(offerModel.updateOne.mock.invocationCallOrder[0]).toBeLessThan(
          brandModel.updateOne.mock.invocationCallOrder[0],
        );
        expect(offerModel.updateOne).toHaveBeenLastCalledWith(
          { _id: KOL, brand_id: SHOPEE },
          { $unset: { brand_id: 1 } },
        );
        expect(groupingModel.create).not.toHaveBeenCalled();
      });
    });
  });

  describe('undo', () => {
    const applied = {
      _id: GROUPING,
      request_id: 'req-12345678',
      payload_hash: 'x',
      country: 'TH',
      brand_id: SHOPEE,
      brand_created: true,
      links: [
        { offer_id: CPS, before_brand_id: null },
        { offer_id: KOL, before_brand_id: null },
      ],
      brand_before: null,
      brand_after: { brand_name: 'Shopee', brand_slug: 'shopee' },
      status: 'applied',
      applied_by: ACTOR,
      applied_at: new Date('2026-09-28T03:00:00Z'),
    };

    beforeEach(() => {
      groupingModel.findById.mockReturnValue(q(applied));
      brandModel.findById.mockReturnValue(
        q({ _id: SHOPEE, brand_name: 'Shopee', brand_slug: 'shopee' }),
      );
      groupingModel.findOneAndUpdate.mockImplementation(
        (_filter: unknown, update: { $set: Record<string, unknown> }) =>
          q({ ...applied, ...update.$set }),
      );
    });

    it('given a grouping that created its brand > then the links lose the brand, the empty brand is removed, and it is recorded and audited', async () => {
      const result = await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: CPS, brand_id: SHOPEE },
        { $unset: { brand_id: 1 } },
        { session: SESSION },
      );
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: KOL, brand_id: SHOPEE },
        { $unset: { brand_id: 1 } },
        { session: SESSION },
      );
      expect(brandModel.deleteOne).toHaveBeenCalledWith(
        { _id: SHOPEE },
        { session: SESSION },
      );
      const [filter, update] = groupingModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({ _id: GROUPING, status: 'applied' });
      expect(update.$set).toMatchObject({
        status: 'undone',
        undone_by: ACTOR,
        undo_result: {
          reverted: [String(CPS), String(KOL)],
          skipped: [],
          source_deleted: [],
          brand_removed: true,
          media_restored: false,
          notes: [],
        },
      });
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.grouping.undone',
          entity_id: String(SHOPEE),
          metadata: expect.objectContaining({
            grouping_id: String(GROUPING),
            reverted: [String(CPS), String(KOL)],
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(mongoSessionOf(activity.appendRequiredInTx.mock.calls[0][1])).toBe(
        SESSION,
      );
      expect(result.grouping.status).toBe('undone');
    });

    it('given it was already undone > then it returns the record and changes nothing', async () => {
      groupingModel.findById.mockReturnValue(
        q({ ...applied, status: 'undone' }),
      );

      const result = await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(result.grouping.status).toBe('undone');
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(brandModel.deleteOne).not.toHaveBeenCalled();
    });

    it('given a link moved to another brand since > then it is left alone and the brand stays while it has links', async () => {
      offerModel.updateOne
        .mockResolvedValueOnce({ matchedCount: 1 })
        .mockResolvedValueOnce({ matchedCount: 0 });
      offerModel.countDocuments.mockReturnValue(q(1));

      await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(brandModel.deleteOne).not.toHaveBeenCalled();
      const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set.undo_result).toEqual({
        reverted: [String(CPS)],
        skipped: [String(KOL)],
        source_deleted: [],
        brand_removed: false,
        media_restored: false,
        notes: [
          'The brand still has 1 link added after grouping, so it was kept.',
        ],
      });
    });

    it('given no transactions yet and an Apply adds a link while the brand is being removed > then the brand is put back and kept (#3112)', async () => {
      useLegacyWrites();
      // No links before the delete; the racing Apply's link is there after.
      offerModel.countDocuments
        .mockReturnValueOnce(q(0))
        .mockReturnValueOnce(q(1));

      await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(brandModel.deleteOne.mock.calls[0][0]).toEqual({ _id: SHOPEE });
      expect(brandModel.collection.insertOne).toHaveBeenCalledWith(
        { _id: SHOPEE, brand_name: 'Shopee', brand_slug: 'shopee' },
        undefined,
      );
      const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set.undo_result).toMatchObject({
        brand_removed: false,
        notes: [
          'A link was added to the brand while it was being undone, so the brand was kept.',
        ],
      });
    });

    it('given a later applied grouping moved links out of the created brand > then the brand is kept, so undoing that grouping can still put them back', async () => {
      groupingModel.countDocuments.mockReturnValue(q(1));

      await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(groupingModel.countDocuments).toHaveBeenCalledWith({
        status: 'applied',
        'links.before_brand_id': SHOPEE,
      });
      expect(brandModel.deleteOne).not.toHaveBeenCalled();
      const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
      expect(update.$set.undo_result).toMatchObject({
        brand_removed: false,
        notes: [
          'Another grouping moved links out of this brand, so it was kept. Undoing that grouping puts them back here.',
        ],
      });
    });

    it('given someone undid it at the same moment > then this undo is refused inside the transaction', async () => {
      groupingModel.findOneAndUpdate.mockReturnValue(q(null));

      await expect(
        service.undo(String(GROUPING), HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given a grouping that changed an existing brand’s cover > then the old cover is put back if it is still the grouped one', async () => {
      groupingModel.findById.mockReturnValue(
        q({
          ...applied,
          brand_created: false,
          links: [{ offer_id: KOL, before_brand_id: null }],
          brand_before: {
            brand_name: 'Shopee',
            brand_slug: 'shopee',
            logo: `${MEDIA}/brands/shopee.png`,
            logo_asset: null,
            banner: null,
            banner_asset: null,
          },
          brand_after: {
            brand_name: 'Shopee',
            brand_slug: 'shopee',
            logo: `${MEDIA}/brands/shopee.png`,
            logo_asset: null,
            banner: `${MEDIA}/banners/shopee-cps.jpg`,
            banner_asset: null,
          },
        }),
      );

      await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

      expect(brandModel.updateOne).toHaveBeenCalledWith(
        { _id: SHOPEE, banner: `${MEDIA}/banners/shopee-cps.jpg` },
        { $unset: { banner: 1, banner_asset: 1 } },
        { session: SESSION },
      );
      expect(brandModel.deleteOne).not.toHaveBeenCalled();
    });

    it('given a TH admin undoing a grouping into a worldwide brand > then undo is refused, because it would put back that brand’s logo and cover', async () => {
      const thOnly: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      groupingModel.findById.mockReturnValue(
        q({ ...applied, brand_created: false }),
      );
      brandModel.findById.mockReturnValue(
        q({ _id: SHOPEE, brand_name: 'Shopee', is_global: true }),
      );
      offerModel.find.mockImplementation(() => q([{ countries_iso: ['TH'] }]));

      await expect(
        service.undo(String(GROUPING), thOnly, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    it('given an admin outside the grouping’s market > then undo is refused', async () => {
      await expect(
        service.undo(String(GROUPING), VN_ONLY, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('moving links between brands (#2875 slice B)', () => {
    const MALL = new Types.ObjectId();
    const MALL_LINK = new Types.ObjectId();
    const MALL_KOL = new Types.ObjectId();
    const mallBrand = {
      _id: MALL,
      brand_name: 'Shopee Mall',
      brand_slug: 'shopee_mall',
      default_country: 'TH',
      main_links: [{ country: 'TH', offer_id: MALL_LINK }],
    };
    const mallLink = {
      _id: MALL_LINK,
      offer_name: 'Shopee Mall TH - CPS',
      source: 'involve',
      countries_iso: ['TH'],
      commission_store: 2,
      brand_id: MALL,
    };
    const mallKol = {
      _id: MALL_KOL,
      offer_name: 'Shopee Mall TH (KOL)',
      source: 'involve',
      countries_iso: ['TH'],
      commission_store: 1,
      brand_id: MALL,
    };
    const MOVE = {
      country: 'TH',
      offer_ids: [String(CPS), String(MALL_LINK)],
      brand_name: 'Shopee',
    };

    beforeEach(() => {
      offerModel.find.mockImplementation(
        (filter: { _id?: unknown; brand_id?: unknown }) =>
          q(filter?.brand_id ? [mallLink, mallKol] : [OFFERS[0], mallLink]),
      );
      brandModel.find.mockReturnValue(q([mallBrand]));
    });

    it('given a link in another brand > then the preview says Move from that brand and what that brand loses', async () => {
      const preview = await service.preview(MOVE, HQ_ACCESS);

      expect(preview.blockers).toEqual([]);
      expect(
        preview.links.find((l) => l.offer_id === String(MALL_LINK))?.move_from,
      ).toEqual({ brand_id: String(MALL), brand_name: 'Shopee Mall' });
      expect(preview.sources[0]).toMatchObject({
        brand_id: String(MALL),
        links_left: 1,
        consequences: [
          "Shopee Mall TH (KOL) becomes Shopee Mall's main link in TH.",
        ],
      });
      // The source brand's own links are read to say what it loses.
      expect(offerModel.find).toHaveBeenCalledWith(
        { brand_id: { $in: [MALL] } },
        expect.any(String),
      );
      expect(routeModel.find).toHaveBeenCalledWith(
        { brand_id: { $in: [MALL] }, integration_id: { $in: [MALL_LINK] } },
        'brand_id integration_id',
      );
    });

    it('given a brand route of the source brand points at the link > then the preview blocks the move', async () => {
      routeModel.find.mockReturnValue(
        q([{ brand_id: MALL, integration_id: MALL_LINK }]),
      );

      const preview = await service.preview(MOVE, HQ_ACCESS);

      expect(preview.blockers).toEqual([
        'Shopee Mall TH - CPS is a brand route of Shopee Mall. Remove that route on Shopee Mall first.',
      ]);
    });

    it('given a TH admin moving a link out of a worldwide brand they cannot change > then it is refused', async () => {
      const thOnly: AdminGeoAccess = {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      brandModel.find.mockReturnValue(q([{ ...mallBrand, is_global: true }]));

      await expect(service.preview(MOVE, thOnly)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('given an approved move > then the link moves only if it is still in its brand, the source brand is never written, and the move is recorded for Undo', async () => {
      const preview = await service.preview(MOVE, HQ_ACCESS);

      await service.apply(
        { ...MOVE, request_id: 'req-move-0001', plan_hash: preview.plan_hash },
        HQ_ACCESS,
        ACTOR,
      );

      const brandId = brandModel.create.mock.calls[0][0][0]._id;
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: MALL_LINK, brand_id: MALL },
        { $set: { brand_id: brandId } },
        { session: SESSION },
      );
      for (const call of [
        ...brandModel.updateOne.mock.calls,
        ...brandModel.deleteOne.mock.calls,
      ]) {
        expect(String((call[0] as { _id: unknown })._id)).not.toBe(
          String(MALL),
        );
      }
      const record = groupingModel.create.mock.calls[0][0][0];
      expect(record.links).toEqual([
        { offer_id: CPS, before_brand_id: null },
        { offer_id: MALL_LINK, before_brand_id: MALL },
      ]);
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          summary:
            'Grouped 2 links into Shopee (TH), 1 moved from another brand',
          metadata: expect.objectContaining({
            moved_from: [
              { offer_id: String(MALL_LINK), brand_id: String(MALL) },
            ],
          }),
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(mongoSessionOf(activity.appendRequiredInTx.mock.calls[0][1])).toBe(
        SESSION,
      );
    });

    it('given a brand route of the source brand starts pointing at the link after the preview > then Apply is refused inside the unit before that link moves', async () => {
      const preview = await service.preview(MOVE, HQ_ACCESS);
      const routes = q(1);
      routeModel.countDocuments.mockReturnValue(routes);

      await expect(
        service.apply(
          {
            ...MOVE,
            request_id: 'req-move-0003',
            plan_hash: preview.plan_hash,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Shopee Mall TH - CPS is now a brand route of Shopee Mall. Preview again.',
      );
      // Counted in the unit, only for the link that leaves another brand.
      expect(routeModel.countDocuments).toHaveBeenCalledTimes(1);
      expect(routeModel.countDocuments).toHaveBeenCalledWith({
        brand_id: MALL,
        integration_id: MALL_LINK,
      });
      expect(routes.session).toHaveBeenCalledWith(SESSION);
      expect(offerModel.updateOne).not.toHaveBeenCalledWith(
        { _id: MALL_LINK, brand_id: MALL },
        expect.anything(),
        expect.anything(),
      );
      expect(groupingModel.create).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given a move applied without the approved preview > then it is refused before writing', async () => {
      await expect(
        service.apply(
          { ...MOVE, request_id: 'req-move-0002' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Moving a link out of another brand needs the preview you approved. Preview again, then Apply.',
      );
      expect(brandModel.create).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
    });

    describe('undo of a move', () => {
      const moved = {
        _id: GROUPING,
        request_id: 'req-move-0001',
        payload_hash: 'x',
        country: 'TH',
        brand_id: SHOPEE,
        brand_created: false,
        links: [{ offer_id: MALL_LINK, before_brand_id: MALL }],
        brand_before: { brand_name: 'Shopee', brand_slug: 'shopee' },
        brand_after: { brand_name: 'Shopee', brand_slug: 'shopee' },
        status: 'applied',
        applied_by: ACTOR,
        applied_at: new Date('2026-10-03T03:00:00Z'),
      };

      beforeEach(() => {
        groupingModel.findById.mockReturnValue(q(moved));
        groupingModel.findOneAndUpdate.mockImplementation(
          (_filter: unknown, update: { $set: Record<string, unknown> }) =>
            q({ ...moved, ...update.$set }),
        );
      });

      it('given the source brand still exists > then the link goes back to it and nothing else of that brand is written', async () => {
        await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

        expect(offerModel.updateOne).toHaveBeenCalledTimes(1);
        expect(offerModel.updateOne).toHaveBeenCalledWith(
          { _id: MALL_LINK, brand_id: SHOPEE },
          { $set: { brand_id: MALL } },
          { session: SESSION },
        );
        // Only the existence check touches the source brand. A deleted brand
        // is only switched off, so "still there" means not switched off.
        expect(brandModel.updateOne).toHaveBeenCalledWith(
          { _id: MALL, disabled: { $ne: true } },
          { $set: { updatedAt: expect.any(Date) } },
          { session: SESSION },
        );
        expect(brandModel.deleteOne).not.toHaveBeenCalled();
        const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
        expect(update.$set.undo_result).toMatchObject({
          reverted: [String(MALL_LINK)],
          skipped: [],
          notes: [],
        });
      });

      it('given the source brand was deleted since (switched off, or removed) > then the link stays where it is and Undo says why', async () => {
        brandModel.updateOne.mockResolvedValue({ matchedCount: 0 });

        await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

        // Put straight back into the grouped brand, in the same unit.
        expect(offerModel.updateOne).toHaveBeenLastCalledWith(
          { _id: MALL_LINK, brand_id: MALL },
          { $set: { brand_id: SHOPEE } },
          { session: SESSION },
        );
        const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
        expect(update.$set.undo_result).toMatchObject({
          reverted: [],
          skipped: [String(MALL_LINK)],
          source_deleted: [String(MALL_LINK)],
          notes: [
            '1 link stayed in Shopee because the brand it came from was deleted.',
          ],
        });
      });

      it('given a grouping that created its brand and a source deleted since > then the link that stayed is not counted as added after grouping', async () => {
        groupingModel.findById.mockReturnValue(
          q({
            ...moved,
            brand_created: true,
            brand_before: null,
            links: [
              { offer_id: CPS, before_brand_id: null },
              { offer_id: MALL_LINK, before_brand_id: MALL },
            ],
          }),
        );
        brandModel.updateOne.mockResolvedValue({ matchedCount: 0 });
        // The only link left in the brand is the one that stayed.
        offerModel.countDocuments.mockReturnValue(q(1));

        await service.undo(String(GROUPING), HQ_ACCESS, ACTOR);

        expect(brandModel.deleteOne).not.toHaveBeenCalled();
        const update = groupingModel.findOneAndUpdate.mock.calls[0][1];
        expect(update.$set.undo_result).toEqual({
          reverted: [String(CPS)],
          skipped: [String(MALL_LINK)],
          source_deleted: [String(MALL_LINK)],
          brand_removed: false,
          media_restored: false,
          notes: [
            '1 link stayed in Shopee because the brand it came from was deleted.',
            'The brand was kept for the link that stayed.',
          ],
        });
      });

      it('given a TH admin undoing their move out of a brand left with no TH link > then undo is allowed, as Apply was', async () => {
        const thOnly: AdminGeoAccess = {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        };
        // A MY brand whose only TH link was the one moved out.
        brandModel.findById.mockImplementation((id: unknown) =>
          q(
            String(id) === String(MALL)
              ? { ...mallBrand, default_country: 'MY' }
              : { _id: SHOPEE, brand_name: 'Shopee', default_country: 'TH' },
          ),
        );
        offerModel.find.mockImplementation((filter: { brand_id?: unknown }) =>
          q(
            filter?.brand_id && String(filter.brand_id) === String(MALL)
              ? [{ ...mallKol, countries_iso: ['MY'] }]
              : [{ ...mallLink, brand_id: SHOPEE }],
          ),
        );

        await service.undo(String(GROUPING), thOnly, ACTOR);

        expect(offerModel.updateOne).toHaveBeenCalledWith(
          { _id: MALL_LINK, brand_id: SHOPEE },
          { $set: { brand_id: MALL } },
          { session: SESSION },
        );
      });

      it('given a TH admin who cannot change the source brand > then undo is refused', async () => {
        const thOnly: AdminGeoAccess = {
          scope: { kind: 'country', countryCodes: ['TH'] },
          countrySet: ['TH'],
        };
        brandModel.findById.mockImplementation((id: unknown) =>
          q(
            String(id) === String(MALL)
              ? { ...mallBrand, is_global: true }
              : { _id: SHOPEE, brand_name: 'Shopee', default_country: 'TH' },
          ),
        );
        offerModel.find.mockImplementation(() =>
          q([{ ...mallLink, countries_iso: ['TH'] }]),
        );

        await expect(
          service.undo(String(GROUPING), thOnly, ACTOR),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(offerModel.updateOne).not.toHaveBeenCalled();
      });
    });
  });

  describe('list', () => {
    it('given a country admin > then only groupings in their markets are listed', async () => {
      await service.list({}, VN_ONLY);

      expect(groupingModel.find).toHaveBeenCalledWith({
        country: { $in: ['VN'] },
      });
    });

    it('given HQ asking for Thailand > then Thai groupings are listed, newest first', async () => {
      const query = q([]);
      groupingModel.find.mockReturnValue(query);

      await service.list({ country: 'th', limit: 5 }, HQ_ACCESS);

      expect(groupingModel.find).toHaveBeenCalledWith({ country: 'TH' });
      expect(query.sort).toHaveBeenCalledWith({ applied_at: -1 });
      expect(query.limit).toHaveBeenCalledWith(5);
    });
  });
});
