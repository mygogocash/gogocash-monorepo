import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Mongoose, Types } from 'mongoose';
import { BrandService } from './brand.service';
import { AFFILIATE_SYNC_FORBIDDEN_FIELDS } from 'src/affiliate/affiliate-commercial-sync';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  internalMediaFieldsIn,
  storedMediaAsset,
} from 'src/test-support/stored-media-asset';

function makeLeanQuery<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    session: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
  };
}

/**
 * A stored offer read that honours `.select()` as Mongoose does: `_id` plus
 * the projected keys. `makeLeanQuery` ignores the projection, so a key the
 * service stops selecting would otherwise go unseen by these tests. #5525: at
 * module level, so the member-rate refusal's read (`source`, P14) uses it too.
 */
function projectedOfferRead(stored: Record<string, unknown>) {
  let projected: string[] | null = null;
  const query = {
    select: jest.fn(),
    session: jest.fn().mockReturnThis(),
    lean: jest.fn(async () =>
      Object.fromEntries(
        Object.entries(stored).filter(
          ([key]) =>
            key === '_id' || projected === null || projected.includes(key),
        ),
      ),
    ),
  };
  query.select.mockImplementation((fields: string) => {
    projected = fields.split(/\s+/).filter(Boolean);
    return query;
  });
  return query;
}

/** Mongoose-style query that can be `await`ed directly (with optional `.session()`). */
function makeAwaitableQuery<T>(value: T) {
  const query: {
    session: jest.Mock;
    lean: jest.Mock;
    select: jest.Mock;
    then: Promise<T>['then'];
  } = {
    session: jest.fn(),
    lean: jest.fn().mockResolvedValue(value),
    select: jest.fn().mockReturnThis(),
    then: (onFulfilled, onRejected) =>
      Promise.resolve(value).then(onFulfilled, onRejected),
  };
  query.session.mockReturnValue(query);
  return query;
}

describe('BrandService', () => {
  let service: BrandService;
  let brandModel: {
    create: jest.Mock;
    find: jest.Mock;
    findById: jest.Mock;
    findOne: jest.Mock;
    countDocuments: jest.Mock;
    findByIdAndUpdate: jest.Mock;
  };
  let offerModel: {
    create: jest.Mock;
    find: jest.Mock;
    distinct: jest.Mock;
    findOne: jest.Mock;
    findByIdAndUpdate: jest.Mock;
    findOneAndUpdate: jest.Mock;
    updateMany: jest.Mock;
    countDocuments: jest.Mock;
  };
  let brandGroupingModel: { find: jest.Mock };
  let brandRouteModel: { find: jest.Mock; findOneAndUpdate: jest.Mock };
  let productImportModel: Record<string, jest.Mock>;
  let catalogProductModel: Record<string, jest.Mock>;
  let catalogService: { createProductInSession: jest.Mock };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutation: jest.Mock;
  };
  let mediaRegistry: { touchAttachInSession: jest.Mock };
  let policyMediaWrite: { execute: jest.Mock };
  let adminActivity: { append: jest.Mock; appendRequired: jest.Mock };
  let affiliateProviders: { providerFor: jest.Mock };
  let feeRateModel: { findOne: jest.Mock };
  /** #3130 slice D: the go-live gate; resolves (allowed) unless a test refuses. */
  let programmeRules: { assertGoLiveAllowed: jest.Mock };
  let priorBrandAffiliateIndexesReady: string | undefined;

  beforeEach(() => {
    priorBrandAffiliateIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
    brandModel = {
      create: jest.fn(),
      find: jest.fn(),
      findById: jest.fn(),
      findOne: jest.fn(),
      countDocuments: jest.fn(),
      findByIdAndUpdate: jest.fn(),
    };
    offerModel = {
      create: jest.fn(),
      find: jest.fn(),
      distinct: jest.fn(),
      findOne: jest.fn(),
      findByIdAndUpdate: jest.fn(),
      findOneAndUpdate: jest.fn(),
      updateMany: jest.fn(),
      // #2875 — no linked offers by default, so a delete is not blocked.
      countDocuments: jest.fn().mockResolvedValue(0),
    };
    brandGroupingModel = { find: jest.fn().mockReturnValue(makeLeanQuery([])) };
    brandRouteModel = {
      find: jest.fn().mockReturnValue(makeLeanQuery([])),
      findOneAndUpdate: jest.fn(),
    };
    productImportModel = { findOneAndUpdate: jest.fn() };
    catalogProductModel = {};
    catalogService = { createProductInSession: jest.fn() };
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ enforced }) => enforced()),
      withIntegrityMutation: jest.fn((writer) => writer({ id: 'session' })),
    };
    mediaRegistry = {
      touchAttachInSession: jest.fn().mockResolvedValue({ tracked: false }),
    };
    policyMediaWrite = { execute: jest.fn() };
    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequired: jest.fn().mockResolvedValue(undefined),
    };
    affiliateProviders = { providerFor: jest.fn() };
    programmeRules = {
      assertGoLiveAllowed: jest.fn().mockResolvedValue(undefined),
    };
    feeRateModel = {
      findOne: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue(makeLeanQuery({ system: 30 })),
      }),
    };
    service = new BrandService(
      brandModel as never,
      offerModel as never,
      brandRouteModel as never,
      productImportModel as never,
      catalogProductModel as never,
      feeRateModel as never,
      catalogService as never,
      categoryIntegrity as never,
      mediaRegistry as never,
      policyMediaWrite as never,
      adminActivity as never,
      affiliateProviders as never,
      brandGroupingModel as never,
      programmeRules as never,
    );
  });

  afterEach(() => {
    if (priorBrandAffiliateIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY =
        priorBrandAffiliateIndexesReady;
    }
  });

  describe('updateMedia', () => {
    it('updateMedia > given an admin saves a new cover for the whole brand > then who changed it is recorded', async () => {
      const brandId = new Types.ObjectId();
      policyMediaWrite.execute.mockResolvedValue({
        _id: brandId,
        brand_name: 'Shopee',
        default_country: 'TH',
        banner: 'https://media.gogocash.co/brand-banners/shopee.webp',
      });

      await service.updateMedia(
        String(brandId),
        { banner: [{ originalname: 'cover.webp' } as never] },
        undefined,
        undefined,
        { id: 'admin-1', label: 'ops@gogocash.co' },
      );

      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.media.updated',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.co',
          entity_type: 'brand',
          entity_id: String(brandId),
          summary: 'Changed the brand cover',
        }),
      );
    });

    describe('country admin on a worldwide brand (#2876)', () => {
      const thAccess = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      const brandId = new Types.ObjectId();
      const actor = { id: 'admin-th', label: 'th@gogocash.co' };

      beforeEach(() => {
        brandModel.findById.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Agoda',
            is_global: true,
            default_country: 'Thailand',
          }),
        );
        offerModel.find.mockReturnValue(
          makeLeanQuery([{ countries: 'INTERNATIONAL', countries_iso: [] }]),
        );
        policyMediaWrite.execute.mockResolvedValue({
          _id: brandId,
          brand_name: 'Agoda',
          is_global: true,
          default_country: 'Thailand',
        });
      });

      it('given a TH admin saves only a logo > then the brand-wide logo is saved and logged', async () => {
        await service.updateMedia(
          String(brandId),
          { logo: [{ originalname: 'logo.webp' } as never] },
          undefined,
          thAccess,
          actor,
        );

        expect(policyMediaWrite.execute).toHaveBeenCalledTimes(1);
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'brand.media.updated',
            actor_id: 'admin-th',
            summary: 'Changed the brand logo',
          }),
        );
      });

      it('given a TH admin also sends a cover > then nothing is saved and the reason is given', async () => {
        await expect(
          service.updateMedia(
            String(brandId),
            {
              logo: [{ originalname: 'logo.webp' } as never],
              banner: [{ originalname: 'cover.webp' } as never],
            },
            undefined,
            thAccess,
            actor,
          ),
        ).rejects.toThrow(
          'Country teams can change the logo of a worldwide brand, not its cover.',
        );
        expect(policyMediaWrite.execute).not.toHaveBeenCalled();
      });

      it('given the worldwide brand is not sold in their country > then even the logo is refused', async () => {
        offerModel.find.mockReturnValue(
          makeLeanQuery([{ countries: 'Singapore', countries_iso: ['SG'] }]),
        );
        brandModel.findById.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Agoda',
            is_global: true,
            default_country: 'Singapore',
          }),
        );

        await expect(
          service.updateMedia(
            String(brandId),
            { logo: [{ originalname: 'logo.webp' } as never] },
            undefined,
            thAccess,
            actor,
          ),
        ).rejects.toThrow('This record is outside your assigned markets.');
        expect(policyMediaWrite.execute).not.toHaveBeenCalled();
      });

      it('given the worldwide brand only defaults to TH and its links are MY-only > then even the logo is refused (#3112)', async () => {
        offerModel.find.mockReturnValue(
          makeLeanQuery([{ countries: 'Malaysia', countries_iso: ['MY'] }]),
        );

        await expect(
          service.updateMedia(
            String(brandId),
            { logo: [{ originalname: 'logo.webp' } as never] },
            undefined,
            thAccess,
            actor,
          ),
        ).rejects.toThrow('This record is outside your assigned markets.');
        expect(policyMediaWrite.execute).not.toHaveBeenCalled();
      });
    });
  });

  describe('create', () => {
    it('create > given a duplicate slug > then it rejects instead of creating a second brand', async () => {
      brandModel.findOne.mockReturnValue(makeLeanQuery({ _id: 'existing' }));

      await expect(
        service.create({ brand_name: 'Klook', brand_slug: 'klook' } as never),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(brandModel.create).not.toHaveBeenCalled();
    });

    it('create > given a global brand without a default country > then it rejects ambiguous routing', async () => {
      brandModel.findOne.mockReturnValue(makeLeanQuery(null));

      await expect(
        service.create({ brand_name: 'Klook', is_global: true } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('create > accepts authored Brand fields without a direct media URL', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      brandModel.findOne.mockReturnValue(makeLeanQuery(null));
      brandModel.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        brand_name: 'Klook',
        brand_slug: 'klook',
      });

      await service.create({
        brand_name: 'Klook',
        description: 'GoGo-authored copy',
      } as never);

      expect(brandModel.create).toHaveBeenCalledWith({
        brand_name: 'Klook',
        brand_slug: 'klook',
        description: 'GoGo-authored copy',
      });
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(mediaRegistry.touchAttachInSession).not.toHaveBeenCalled();
    });

    it('create > rejects caller-supplied media URLs so R2 proofs remain durable', async () => {
      await expect(
        service.create({
          brand_name: 'Klook',
          logo: 'https://partner.example/logo.png',
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(brandModel.create).not.toHaveBeenCalled();
    });
  });

  describe('affiliate product imports', () => {
    it('stageProductImport > keeps partner data in a private candidate and never creates a CatalogProduct', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({ _id: integrationId, brand_id: brandId }),
      );
      productImportModel.findOneAndUpdate = jest.fn().mockReturnValue(
        makeLeanQuery({
          _id: new Types.ObjectId(),
          brand_id: brandId,
          integration_id: integrationId,
          external_product_id: 'partner-sku-1',
          status: 'pending_review',
        }),
      );

      await expect(
        service.stageProductImport(String(brandId), {
          integration_id: String(integrationId),
          external_product_id: 'partner-sku-1',
          partner_title: 'Partner product title',
          partner_price_amount: 1234,
          partner_currency: 'thb',
          destination_url: 'https://partner.example/product',
        } as never),
      ).resolves.toEqual(expect.objectContaining({ status: 'pending_review' }));

      expect(productImportModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          brand_id: brandId,
          integration_id: integrationId,
          external_product_id: 'partner-sku-1',
        },
        expect.objectContaining({
          $set: expect.objectContaining({
            partner_title: 'Partner product title',
            partner_price_amount: 1234,
            partner_currency: 'THB',
          }),
          $setOnInsert: expect.objectContaining({
            status: 'pending_review',
          }),
        }),
        expect.objectContaining({ upsert: true }),
      );
      expect(catalogService.createProductInSession).not.toHaveBeenCalled();
    });

    it('reviewProductImport > creates only an admin-authored draft catalog product and atomically approves the candidate', async () => {
      const brandId = new Types.ObjectId();
      const importId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const catalogProductId = new Types.ObjectId();
      productImportModel.findOne = jest.fn().mockReturnValue(
        makeLeanQuery({
          _id: importId,
          brand_id: brandId,
          integration_id: integrationId,
          status: 'pending_review',
          partner_price_amount: 1234,
          partner_availability: 'available',
        }),
      );
      catalogService.createProductInSession.mockResolvedValue({
        _id: catalogProductId,
      });
      productImportModel.findOneAndUpdate = jest.fn().mockResolvedValue({
        _id: importId,
        status: 'approved',
        approved_catalog_product_id: catalogProductId,
      });

      await expect(
        service.reviewProductImport(
          String(brandId),
          String(importId),
          {
            action: 'approve',
            catalog_product: {
              title: 'GoGo product title',
              slug: 'gogo-product-title',
              default_sku: 'GGC-001',
              price_amount: 999,
              currency: 'THB',
              inventory_quantity: 5,
            },
          } as never,
          { id: 'approver-1', label: 'Approver' },
        ),
      ).resolves.toEqual(expect.objectContaining({ status: 'approved' }));

      expect(catalogService.createProductInSession).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'GoGo product title',
          brand_id: String(brandId),
          offer_id: String(integrationId),
          price_amount: 999,
          inventory_quantity: 5,
          status: 'draft',
        }),
        { userId: 'approver-1' },
        { id: 'session' },
      );
      expect(productImportModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: importId, brand_id: brandId, status: 'pending_review' },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: 'approved',
            approved_catalog_product_id: catalogProductId,
          }),
        }),
        { returnDocument: 'after', session: { id: 'session' } },
      );
      expect(adminActivity.appendRequired).toHaveBeenCalled();
    });

    it('reviewProductImport > refuses a requested direct publish before creating a product', async () => {
      const brandId = new Types.ObjectId();
      const importId = new Types.ObjectId();
      productImportModel.findOne = jest.fn().mockReturnValue(
        makeLeanQuery({
          _id: importId,
          brand_id: brandId,
          integration_id: new Types.ObjectId(),
          status: 'pending_review',
        }),
      );

      await expect(
        service.reviewProductImport(
          String(brandId),
          String(importId),
          {
            action: 'approve',
            catalog_product: {
              title: 'GoGo product title',
              slug: 'gogo-product-title',
              default_sku: 'GGC-001',
              price_amount: 999,
              currency: 'THB',
              inventory_quantity: 5,
              publish: true,
            },
          } as never,
          { id: 'approver-1', label: 'Approver' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(catalogService.createProductInSession).not.toHaveBeenCalled();
      expect(productImportModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('update > rejects a direct media URL and requires the multipart R2 path', async () => {
      await expect(
        service.update(String(new Types.ObjectId()), {
          banner: 'https://partner.example/banner.png',
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('update > before activation > then it preserves the standalone legacy writes', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      const updated = {
        _id: brandId,
        brand_name: 'Klook',
        is_global: true,
        logo: 'https://partner.example/logo.png',
      };
      brandModel.findByIdAndUpdate.mockResolvedValue(updated);
      offerModel.updateMany.mockResolvedValue({ modifiedCount: 2 });

      await expect(
        service.update(String(brandId), {
          is_global: true,
          default_country: 'TH',
        } as never),
      ).resolves.toEqual(
        expect.objectContaining({
          _id: brandId,
          brand_name: 'Klook',
          is_global: true,
          logo: '',
        }),
      );

      expect(brandModel.findByIdAndUpdate).toHaveBeenCalledWith(
        brandId,
        expect.any(Object),
        { returnDocument: 'after', runValidators: true },
      );
      expect(offerModel.updateMany).toHaveBeenCalledWith(
        { brand_id: brandId },
        { $set: { is_global: true, default_country: 'TH' } },
      );
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
      expect(mediaRegistry.touchAttachInSession).not.toHaveBeenCalled();
    });

    it('update > does not rewrite an unchanged legacy underscore shop_slug', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'AdGuard VPN',
          brand_slug: 'adguard_vpn',
          shop_slug: 'adguard_vpn',
        }),
      );
      brandModel.findByIdAndUpdate.mockResolvedValue({
        _id: brandId,
        brand_name: 'AdGuard VPN',
        brand_slug: 'adguard_vpn',
        shop_slug: 'adguard_vpn',
      });
      brandModel.findOne.mockReturnValue(makeLeanQuery(null));

      await service.update(String(brandId), {
        shop_slug: 'adguard_vpn',
        brand_name: 'AdGuard VPN',
      } as never);

      expect(brandModel.findByIdAndUpdate).toHaveBeenCalledWith(
        brandId,
        expect.objectContaining({
          $set: expect.not.objectContaining({
            shop_slug: expect.anything(),
            brand_slug: expect.anything(),
          }),
        }),
        expect.any(Object),
      );
    });

    it('update > kebab-normalizes shop_slug only when the value actually changes', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'AdGuard VPN',
          shop_slug: 'adguard_vpn',
        }),
      );
      brandModel.findOne.mockReturnValue(makeLeanQuery(null));
      brandModel.findByIdAndUpdate.mockResolvedValue({
        _id: brandId,
        shop_slug: 'adguard-vpn',
      });

      await service.update(String(brandId), {
        shop_slug: 'AdGuard VPN',
      } as never);

      expect(brandModel.findByIdAndUpdate).toHaveBeenCalledWith(
        brandId,
        expect.objectContaining({
          $set: expect.objectContaining({ shop_slug: 'adguard-vpn' }),
        }),
        expect.any(Object),
      );
    });
  });

  describe('softDelete', () => {
    it('softDelete > before activation > preserves the standalone legacy writes', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      const save = jest.fn().mockResolvedValue(undefined);
      const brand: Record<string, unknown> = {
        _id: brandId,
        save,
        switched_off: { reason: 'Contract paused', offer_ids: [] },
      };
      brandModel.findById.mockResolvedValue(brand);
      offerModel.updateMany.mockResolvedValue({ modifiedCount: 2 });

      await expect(service.softDelete(String(brandId))).resolves.toEqual({
        id: String(brandId),
        disabled: true,
      });

      expect(save).toHaveBeenCalledWith();
      expect(brand.disabled).toBe(true);
      // #3981 follow-up to #4910: a deleted brand keeps no switch-off record.
      expect(brand.switched_off).toBeUndefined();
      expect(offerModel.updateMany).toHaveBeenCalledWith(
        { brand_id: brandId },
        { $set: { disabled: true } },
      );
      expect(categoryIntegrity.withIntegrityMutation).not.toHaveBeenCalled();
    });

    it('softDelete > ready v2 > disables the brand and variants in one fenced transaction', async () => {
      const brandId = new Types.ObjectId();
      const session = { id: 'integrity-session' };
      categoryIntegrity.withIntegrityMutation.mockImplementation((writer) =>
        writer(session),
      );
      brandModel.findByIdAndUpdate.mockResolvedValue({ _id: brandId });
      offerModel.updateMany.mockResolvedValue({ modifiedCount: 2 });

      await expect(service.softDelete(String(brandId))).resolves.toEqual({
        id: String(brandId),
        disabled: true,
      });

      expect(brandModel.findByIdAndUpdate).toHaveBeenCalledWith(
        brandId,
        { $set: { disabled: true }, $unset: { switched_off: 1 } },
        { returnDocument: 'after', session },
      );
      expect(offerModel.updateMany).toHaveBeenCalledWith(
        { brand_id: brandId },
        { $set: { disabled: true } },
        { session },
      );
    });

    describe('#2875 delete guard', () => {
      const actor = { id: 'admin-1', label: 'root@gogocash.co' };

      it('softDelete > given linked offers > then it refuses with a 409 that says to unlink first, and writes nothing', async () => {
        const brandId = new Types.ObjectId();
        offerModel.countDocuments
          .mockResolvedValueOnce(3) // every linked offer
          .mockResolvedValueOnce(2); // the live ones

        const error = await service
          .softDelete(String(brandId), undefined, actor)
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        const body = (error as ConflictException).getResponse() as Record<
          string,
          unknown
        >;
        expect(body).toMatchObject({
          code: 'BRAND_DELETE_BLOCKED',
          linked_offer_count: 3,
          live_linked_offer_count: 2,
          active_grouping_ids: [],
        });
        expect(body.message).toContain('3 links (2 live)');
        expect(body.message).toContain('Unlink them from this brand first');
        expect(offerModel.countDocuments).toHaveBeenCalledWith(
          { brand_id: brandId },
          { session: { id: 'session' } },
        );
        expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(offerModel.updateMany).not.toHaveBeenCalled();
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });

      it('softDelete > given an active grouping > then it refuses and says to undo the grouping first', async () => {
        const brandId = new Types.ObjectId();
        const groupingId = new Types.ObjectId();
        brandGroupingModel.find.mockReturnValue(
          makeLeanQuery([{ _id: groupingId, country: 'TH' }]),
        );

        const error = await service
          .softDelete(String(brandId), undefined, actor)
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        const body = (error as ConflictException).getResponse() as Record<
          string,
          unknown
        >;
        expect(body.active_grouping_ids).toEqual([String(groupingId)]);
        expect(body.message).toContain('1 active grouping in TH');
        expect(body.message).toContain('Undo the grouping');
        // Only groupings that were not undone count.
        expect(brandGroupingModel.find).toHaveBeenCalledWith(
          { brand_id: brandId, status: 'applied' },
          '_id country',
          { session: { id: 'session' } },
        );
        expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
      });

      it('softDelete > before activation > still refuses a brand with links', async () => {
        categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
          legacy(),
        );
        offerModel.countDocuments.mockResolvedValue(1);

        await expect(
          service.softDelete(String(new Types.ObjectId()), undefined, actor),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(brandModel.findById).not.toHaveBeenCalled();
        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('softDelete > given force > then it deletes anyway and records the forced delete before any write', async () => {
        const brandId = new Types.ObjectId();
        const groupingId = new Types.ObjectId();
        const order: string[] = [];
        offerModel.countDocuments
          .mockResolvedValueOnce(4)
          .mockResolvedValueOnce(4);
        brandGroupingModel.find.mockReturnValue(
          makeLeanQuery([{ _id: groupingId, country: 'TH' }]),
        );
        brandModel.findById.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Shopee',
            default_country: 'TH',
          }),
        );
        adminActivity.appendRequired.mockImplementation(async () => {
          order.push('audit');
        });
        brandModel.findByIdAndUpdate.mockImplementation(async () => {
          order.push('brand');
          return { _id: brandId };
        });
        offerModel.updateMany.mockImplementation(async () => {
          order.push('offers');
          return { modifiedCount: 4 };
        });

        await expect(
          service.softDelete(String(brandId), undefined, actor, {
            force: true,
          }),
        ).resolves.toEqual({
          id: String(brandId),
          disabled: true,
          forced: true,
        });

        expect(order).toEqual(['audit', 'brand', 'offers']);
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'brand.disabled.forced',
            actor_id: 'admin-1',
            entity_id: String(brandId),
            metadata: expect.objectContaining({
              brand_name: 'Shopee',
              linked_offer_count: 4,
              live_linked_offer_count: 4,
              active_grouping_ids: [String(groupingId)],
            }),
          }),
          { id: 'session' },
        );
      });

      it('softDelete > given force without a recorded actor > then it is refused', async () => {
        await expect(
          service.softDelete(
            String(new Types.ObjectId()),
            undefined,
            undefined,
            {
              force: true,
            },
          ),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('softDelete > given force on a brand nothing blocks > then it is an ordinary delete', async () => {
        const brandId = new Types.ObjectId();
        brandModel.findByIdAndUpdate.mockResolvedValue({ _id: brandId });
        brandModel.findById.mockReturnValue(makeLeanQuery({ _id: brandId }));
        offerModel.updateMany.mockResolvedValue({ modifiedCount: 0 });

        await expect(
          service.softDelete(String(brandId), undefined, actor, {
            force: true,
          }),
        ).resolves.toEqual({ id: String(brandId), disabled: true });
        expect(adminActivity.appendRequired).not.toHaveBeenCalled();
      });
    });

    describe('deleteWarnings (#2875 slice B)', () => {
      it('given an applied grouping moved links out of the brand > then it warns, without blocking, that undoing it can no longer restore the brand exactly', async () => {
        const brandId = new Types.ObjectId();
        const groupingId = new Types.ObjectId();
        brandGroupingModel.find.mockReturnValue(
          makeLeanQuery([
            {
              _id: groupingId,
              country: 'TH',
              brand_after: { brand_name: 'Shopee' },
              links: [
                { offer_id: new Types.ObjectId(), before_brand_id: brandId },
                { offer_id: new Types.ObjectId(), before_brand_id: brandId },
                { offer_id: new Types.ObjectId(), before_brand_id: null },
              ],
            },
          ]),
        );

        await expect(service.deleteWarnings(String(brandId))).resolves.toEqual({
          warnings: [
            'Grouping into Shopee (TH) moved 2 links out of this brand. If you delete this brand, undoing that grouping leaves those links in Shopee, so this brand cannot be put back exactly.',
          ],
        });
        // Only groupings that were not undone, and only links that left
        // this brand.
        expect(brandGroupingModel.find).toHaveBeenCalledWith(
          { status: 'applied', 'links.before_brand_id': brandId },
          '_id country brand_after links',
        );
        expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(offerModel.updateMany).not.toHaveBeenCalled();
      });

      it('given no applied grouping moved links out of the brand > then there is nothing to warn about', async () => {
        await expect(
          service.deleteWarnings(String(new Types.ObjectId())),
        ).resolves.toEqual({ warnings: [] });
      });

      it('given an invalid brand id > then it is refused', async () => {
        await expect(service.deleteWarnings('nope')).rejects.toBeInstanceOf(
          BadRequestException,
        );
      });
    });

    it('softDelete > applying marker > blocks before any brand or offer write', async () => {
      categoryIntegrity.withNormalWrite.mockRejectedValue(
        new Error('integrity migration applying'),
      );

      await expect(
        service.softDelete(String(new Types.ObjectId())),
      ).rejects.toThrow('integrity migration applying');

      expect(brandModel.findById).not.toHaveBeenCalled();
      expect(brandModel.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(offerModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    /**
     * The country filter: the indexed `countries_iso` `$in` alone as of the
     * #1891 contract phase.
     *
     * It was briefly this shape BEFORE the production backfill, which emptied
     * the catalogue on 2026-08-16 when 0 of 262 offers carried the derived
     * field. #1943 added a legacy `countries` regex OR arm; the arm is gone now
     * that the backfill reached 262/262, both shapes were shown to return an
     * identical 144 rows live, and the last writer that could produce an
     * un-tokenised offer was fixed. Brand route variants are offers — this
     * service queries `offerModel` for both the eligibility `distinct` and the
     * variants themselves — so that one backfill covered this path too.
     */
    function variantCountryClause(callIndex = 0) {
      const variantFilter = offerModel.find.mock.calls[callIndex][0];
      return (variantFilter.$and ?? []).find((clause: any) =>
        JSON.stringify(clause).includes('countries_iso'),
      );
    }

    /**
     * Since the #2186 expand phase the clause is an `$or` of the `is_global`
     * flag and the token `$in`, so the token arm is picked out rather than read
     * off the top level.
     */
    function variantIsoTokens(callIndex = 0): string[] {
      const clause = variantCountryClause(callIndex);
      return (clause.$or ?? []).find((arm: any) => arm.countries_iso)
        .countries_iso.$in;
    }

    it('list > given regex metacharacters in search > then brand_name filter escapes literals', async () => {
      const brandQuery = makeLeanQuery([]);
      brandModel.find.mockReturnValue(brandQuery);
      brandModel.countDocuments.mockResolvedValue(0);
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      await service.list({ search: 'a.*', page: 1, limit: 20 } as never);

      expect(brandModel.find).toHaveBeenCalledWith({
        disabled: false,
        brand_name: { $regex: 'a\\.\\*', $options: 'i' },
      });
    });

    it('list > given regex metacharacters in country > then countries filter escapes literals', async () => {
      const brandId = new Types.ObjectId();
      const brandQuery = makeLeanQuery([
        { _id: brandId, brand_name: 'Klook', disabled: false },
      ]);
      brandModel.find.mockReturnValue(brandQuery);
      brandModel.countDocuments.mockResolvedValue(1);
      offerModel.distinct.mockResolvedValue([brandId]);
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      await service.list({ country: 'TH(+', page: 1, limit: 20 } as never);

      // Unknown spellings canonicalise to one literal token. No regex is built
      // from the country input any more (#1891 contract phase), so a
      // metacharacter cannot become a quantifier — the token is compared for
      // equality, which is the structural version of the old escaping rule.
      expect(variantIsoTokens()).toEqual(['TH(+', 'INTERNATIONAL', 'GLOBAL']);
      expect(JSON.stringify(variantCountryClause())).not.toContain('$regex');
    });

    it('list > given the ISO-2 country the app sends > then variant filter matches full country names', async () => {
      // Field bug 2026-07-10: same ISO-2 vs full-name mismatch as GET /offer —
      // country=MY matched no Involve variants ("Malaysia" has no "my" substring).
      const brandId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([{ _id: brandId, brand_name: 'Klook', disabled: false }]),
      );
      brandModel.countDocuments.mockResolvedValue(1);
      offerModel.distinct.mockResolvedValue([brandId]);
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      await service.list({ country: 'MY', page: 1, limit: 20 } as never);

      // Brand eligibility pre-resolution uses the SAME clause as the variant
      // filter (#1891). This `distinct` runs against the offers collection —
      // which is why the backfill had to reach every row before the fallback
      // was removed: an indexed read over un-stamped offers returns no brand ids
      // at all and every brand vanishes from the market.
      const [distinctField, distinctFilter] = offerModel.distinct.mock.calls[0];
      expect(distinctField).toBe('brand_id');
      expect(
        distinctFilter.$or.find((arm: any) => arm.countries_iso).countries_iso
          .$in,
      ).toEqual(['MY', 'INTERNATIONAL', 'GLOBAL']);
      // #2186 — a brand promoted to the flag must survive the eventual token
      // drop, so the flag arm rides along on the same eligibility read.
      expect(distinctFilter.$or).toContainEqual({ is_global: true });
      // Substring-matching Myanmar is structurally impossible now: whole-token
      // equality, no regex anywhere in the path.
      expect(variantIsoTokens()).toEqual(['MY', 'INTERNATIONAL', 'GLOBAL']);
      expect(variantIsoTokens()).not.toContain('MM');
    });

    it.each(['TH', 'PH'])(
      'list > given market iso2 %s > then the variant countries_iso $in covers the market plus both wildcards',
      async (market) => {
        const brandId = new Types.ObjectId();
        brandModel.find.mockReturnValue(
          makeLeanQuery([
            { _id: brandId, brand_name: 'Klook', disabled: false },
          ]),
        );
        brandModel.countDocuments.mockResolvedValue(1);
        offerModel.distinct.mockResolvedValue([brandId]);
        offerModel.find.mockReturnValue(makeLeanQuery([]));

        await service.list({ country: market, page: 1, limit: 20 } as never);

        // Acceptance (#1891): an International/Global offer must still match
        // EVERY market. The wildcards are query-side tokens now, so an offer
        // stamped `['INTERNATIONAL']` or `['GLOBAL']` intersects any market's
        // filter — the same #728 guarantee the legacy regex arm used to give.
        expect(variantIsoTokens()).toEqual(
          expect.arrayContaining([market, 'INTERNATIONAL', 'GLOBAL']),
        );
      },
    );

    it('list > given a whitespace-only country > then no country mode applies (no filter, real totals)', async () => {
      // Review find 2026-07-10: the variant filter is gated on
      // countryFilterRegex (null for blank input) but the zero-variant drop
      // and totals were still gated on raw dto.country truthiness — a
      // country=%20 request skipped the filter yet reported page-local totals.
      const brandId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([{ _id: brandId, brand_name: 'Klook', disabled: false }]),
      );
      brandModel.countDocuments.mockResolvedValue(5);
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      const result = await service.list({
        country: '  ',
        page: 1,
        limit: 20,
      } as never);

      const variantFilter = offerModel.find.mock.calls[0][0];
      expect(variantFilter.countries_iso).toBeUndefined();
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(5);
    });
  });

  describe('resolveVariant', () => {
    it('resolveVariant > given a variant carrying admin-only fields > then the unauthenticated response serves only the public offer contract', async () => {
      // GET /brand/resolve/:slug has no guard. It returned the raw Offer, so an
      // anonymous caller read the admin who applied tracking liveness, the
      // competitor rates and the partner sync errors.
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Agoda',
          brand_slug: 'agoda',
          disabled: false,
        }),
      );
      const variant = {
        _id: new Types.ObjectId(),
        offer_id: 42,
        brand_id: brandId,
        tracking_link: 'https://affiliate.example/track',
        countries: 'Thailand',
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
        tracking_liveness_applied_by_label: 'ops@gogocash.co',
        competitor_rates: [{ name: 'rival', rate: 7 }],
        provider_offer_id: 'p-1',
        partner_last_sync_error: 'upstream 500',
        reviewed_by: 'admin-1',
      };
      offerModel.find.mockReturnValue(makeLeanQuery([variant]));

      const resolved = await service.resolveVariant('agoda', 'TH');

      expect(resolved.variant).toMatchObject({
        _id: variant._id,
        offer_id: 42,
      });
      for (const field of [
        'tracking_liveness_applied_by_label',
        'competitor_rates',
        'provider_offer_id',
        'partner_last_sync_error',
        'reviewed_by',
      ]) {
        expect(resolved.variant).not.toHaveProperty(field);
      }
    });

    // #3130 — the variant is served signed-out. A raw partner link carries no
    // member tag, so a purchase through it credits no member; Shop Now mints a
    // member-tagged link instead.
    it.each(['default', 'route-priority'] as const)(
      'resolveVariant > given a %s variant storing raw partner links > then the unauthenticated response carries none of them',
      async (routeMode) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Agoda',
            brand_slug: 'agoda',
            default_country: 'Thailand',
            disabled: false,
            ...(routeMode === 'route-priority'
              ? { route_mode: 'route-priority' }
              : {}),
          }),
        );
        brandRouteModel.find.mockReturnValue(
          makeLeanQuery([
            {
              _id: new Types.ObjectId(),
              brand_id: brandId,
              integration_id: integrationId,
              country: 'Thailand',
              priority: 0,
              enabled: true,
            },
          ]),
        );
        offerModel.find.mockReturnValue(
          makeLeanQuery([
            {
              _id: integrationId,
              offer_id: 42,
              brand_id: brandId,
              countries_iso: ['TH'],
              status: 'approved',
              disabled: false,
              tracking_link: 'https://invl.me/raw-track',
              directory_page: 'https://invl.me/raw-directory',
              preview_url: 'https://invl.me/raw-preview',
              shop_now_url: 'https://invl.me/raw-shop-now',
              app_deeplink: 'https://invl.me/raw-app',
            },
          ]),
        );

        const resolved = await service.resolveVariant('agoda', 'TH');

        expect(resolved.variant).toMatchObject({
          _id: integrationId,
          offer_id: 42,
        });
        for (const field of [
          'tracking_link',
          'directory_page',
          'preview_url',
          'shop_now_url',
          'app_deeplink',
        ]) {
          expect(resolved.variant).not.toHaveProperty(field);
        }
        expect(JSON.stringify(resolved)).not.toContain('invl.me');
      },
    );

    it('resolveVariant > given Brand and variant media assets as stored > then the unauthenticated response carries no storage, owner or token field', async () => {
      // Follow-up to #2842: the Brand half of GET /brand/resolve/:slug spread
      // each stored asset whole, owner_attempt_token included.
      const logo = 'https://media.gogocash.co/brands/agoda.webp';
      const circle = 'https://media.gogocash.co/brands/agoda-circle.webp';
      const cover = 'https://media.gogocash.co/brand-banners/agoda.webp';
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Agoda',
          brand_slug: 'agoda',
          disabled: false,
          logo,
          logo_asset: storedMediaAsset(logo),
          logo_circle: circle,
          logo_circle_asset: storedMediaAsset(circle),
          banner: cover,
          banner_asset: storedMediaAsset(cover),
        }),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            offer_id: 42,
            brand_id: brandId,
            tracking_link: 'https://affiliate.example/track',
            countries_iso: ['TH'],
            logo_asset: storedMediaAsset(
              'https://media.gogocash.co/offers/agoda.webp',
            ),
          },
        ]),
      );

      const resolved = await service.resolveVariant('agoda', 'TH');

      expect(internalMediaFieldsIn(resolved)).toEqual([]);
      expect(resolved.brand).toMatchObject({
        brand_name: 'Agoda',
        logo,
        logo_circle: circle,
        banner: cover,
        logo_asset: { url: logo, content_type: 'image/webp' },
        logo_circle_asset: { url: circle, content_type: 'image/webp' },
        banner_asset: { url: cover, content_type: 'image/webp' },
      });
      expect(resolved.variant).toMatchObject({
        offer_id: 42,
        logo,
        logo_circle: circle,
        banner: cover,
      });
      expect(resolved.variant).not.toHaveProperty('tracking_link');
    });

    it('resolveVariant > given a variant stored under the comma-containing "Korea, Republic of" spelling > then country=KR still matches it', async () => {
      // Review find 2026-07-10: the token matcher split the stored countries
      // on ',' so LABEL_TO_ISO2's own 'korea, republic of' expansion could
      // never match — the list regex matched it but resolveVariant fell
      // through to the first variant. Both paths must share one matcher.
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'KFood',
          brand_slug: 'kfood',
          disabled: false,
        }),
      );
      const sgVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Singapore',
        countries_iso: ['SG'],
        disabled: false,
        status: 'approved',
      };
      const krVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Korea, Republic of',
        countries_iso: ['KR'],
        disabled: false,
        status: 'approved',
      };
      offerModel.find.mockReturnValue(makeLeanQuery([sgVariant, krVariant]));

      const resolved = await service.resolveVariant('kfood', 'KR');

      expect(resolved.variant._id).toEqual(krVariant._id);
    });

    it('resolveVariant > given the ISO-2 country the app sends > then picks the matching full-name variant, not the fallback', async () => {
      // Field bug 2026-07-10: variant selection compared the raw request
      // country against lowercased full-name tokens, so `country=TH` never
      // matched "Thailand" and silently fell through to the first variant.
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Expedia',
          brand_slug: 'expedia',
          disabled: false,
        }),
      );
      const sgVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Singapore',
        countries_iso: ['SG'],
        disabled: false,
        status: 'approved',
      };
      const thVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Australia, Malaysia, Thailand',
        countries_iso: ['AU', 'MY', 'TH'],
        disabled: false,
        status: 'approved',
      };
      offerModel.find.mockReturnValue(makeLeanQuery([sgVariant, thVariant]));

      const resolved = await service.resolveVariant('expedia', 'TH');

      expect(resolved.variant._id).toEqual(thVariant._id);
    });

    it('resolveVariant > given an ISO-2 default_country on the brand > then the default fallback still matches full-name variants', async () => {
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Expedia',
          brand_slug: 'expedia',
          default_country: 'TH',
          disabled: false,
        }),
      );
      const sgVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Singapore',
        countries_iso: ['SG'],
        disabled: false,
        status: 'approved',
      };
      const thVariant = {
        _id: new Types.ObjectId(),
        brand_id: brandId,
        countries: 'Thailand',
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
      };
      offerModel.find.mockReturnValue(makeLeanQuery([sgVariant, thVariant]));

      const resolved = await service.resolveVariant('expedia', null);

      expect(resolved.variant._id).toEqual(thVariant._id);
    });

    it('resolveVariant > given pending and rejected variants > then it queries only active approved variants', async () => {
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          disabled: false,
        }),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            countries: 'Thailand',
            countries_iso: ['TH'],
            disabled: false,
            status: 'approved',
          },
        ]),
      );

      await service.resolveVariant('klook', 'Thailand');

      expect(offerModel.find).toHaveBeenCalledWith({
        brand_id: brandId,
        ...ACTIVE_OFFER_FILTER,
      });
    });

    it('resolveVariant > route-priority Brand > keeps canonical R2 presentation while choosing the first available country route', async () => {
      const brandId = new Types.ObjectId();
      const firstIntegrationId = new Types.ObjectId();
      const secondIntegrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          default_country: 'Thailand',
          route_mode: 'route-priority',
          logo: 'https://media.gogocash.co/brands/klook-square.png',
          logo_asset: {
            provider: 'r2',
            ownership: 'command-owned',
            url: 'https://media.gogocash.co/brands/klook-square.png',
          },
        }),
      );
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            integration_id: firstIntegrationId,
            country: 'Thailand',
            priority: 0,
            enabled: true,
          },
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            integration_id: secondIntegrationId,
            country: 'Thailand',
            priority: 10,
            enabled: true,
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: firstIntegrationId,
            brand_id: brandId,
            status: 'approved',
            disabled: false,
            partner_availability: 'available',
            tracking_link: 'https://partner.example/first',
            logo: 'https://partner.example/logo.png',
          },
          {
            _id: secondIntegrationId,
            brand_id: brandId,
            status: 'approved',
            disabled: false,
            partner_availability: 'available',
            tracking_link: 'https://partner.example/second',
          },
        ]),
      );

      const resolved = await service.resolveVariant('klook', 'TH');

      expect(resolved.variant._id).toEqual(firstIntegrationId);
      expect(resolved.variant.logo).toBe(
        'https://media.gogocash.co/brands/klook-square.png',
      );
      expect(resolved.variant.logo).not.toContain('partner.example');
      expect(offerModel.find).toHaveBeenCalledWith({
        _id: { $in: [firstIntegrationId, secondIntegrationId] },
        brand_id: brandId,
        ...ACTIVE_OFFER_FILTER,
      });
    });

    it('resolveVariant > route-priority Brand > then the integration query never matches status or disabled by equality', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'HomePro',
          brand_slug: 'homepro',
          default_country: 'Thailand',
          route_mode: 'route-priority',
        }),
      );
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            integration_id: integrationId,
            country: 'Thailand',
            priority: 0,
            enabled: true,
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            brand_id: brandId,
            tracking_link: 'https://partner.example/homepro',
          },
        ]),
      );

      await service.resolveVariant('homepro', 'TH');

      const filter = offerModel.find.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      // Equality would delist every Involve/Impact row that predates the field.
      expect(filter.status).not.toBe('approved');
      expect(filter.disabled).not.toBe(false);
      expect(filter.status).toEqual(ACTIVE_OFFER_FILTER.status);
      expect(filter.disabled).toEqual(ACTIVE_OFFER_FILTER.disabled);
      expect(filter.partner_availability).toEqual(
        ACTIVE_OFFER_FILTER.partner_availability,
      );
    });

    it('resolveVariant > route-priority Brand whose integration has no status or disabled > then it still resolves', async () => {
      // The mock ignores the Mongo filter; missing-field admission is locked by
      // the query-shape test above. This only proves the JS loop does not
      // drop a row Mongo would return.
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'HomePro',
          brand_slug: 'homepro',
          default_country: 'Thailand',
          route_mode: 'route-priority',
        }),
      );
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            integration_id: integrationId,
            country: 'Thailand',
            priority: 0,
            enabled: true,
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            brand_id: brandId,
            tracking_link: 'https://partner.example/homepro',
          },
        ]),
      );

      const resolved = await service.resolveVariant('homepro', 'TH');

      expect(resolved.variant._id).toEqual(integrationId);
    });

    it('resolveVariant > route-priority Brand with no requested/default route > fails closed', async () => {
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          default_country: 'Thailand',
          route_mode: 'route-priority',
        }),
      );
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            integration_id: new Types.ObjectId(),
            country: 'Singapore',
            priority: 0,
            enabled: true,
          },
        ]),
      );

      await expect(
        service.resolveVariant('klook', 'TH'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(offerModel.find).not.toHaveBeenCalled();
    });
  });

  // #2837 slice 1: a negative Max cap is refused before any read or write.
  describe('negative Max cap refusal (#2837)', () => {
    const adminActor = { id: 'admin-1', label: 'Admin' };

    function mockManualAttach(
      brandId: Types.ObjectId,
      integrationId: Types.ObjectId,
    ) {
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          is_global: false,
        }),
      );
      offerModel.create.mockResolvedValue([
        { _id: integrationId, source: 'manual' },
      ]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: false,
            status: 'approved',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
    }

    it('attachIntegration > manual URL with max_cap -5 > rejects before any read or write', async () => {
      const brandId = new Types.ObjectId();
      mockManualAttach(brandId, new Types.ObjectId());

      const failure = await service
        .attachIntegration(
          String(brandId),
          {
            source: 'manual',
            sync_mode: 'manual',
            tracking_link: 'https://affiliate.example/track',
            countries: ['Thailand'],
            max_cap: -5,
          } as never,
          adminActor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({ message: 'Max cap cannot be negative' });
      expect(brandModel.findOne).not.toHaveBeenCalled();
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('attachIntegration > manual URL without max_cap > saves max_cap 0', async () => {
      const brandId = new Types.ObjectId();
      mockManualAttach(brandId, new Types.ObjectId());

      await service.attachIntegration(
        String(brandId),
        {
          source: 'manual',
          sync_mode: 'manual',
          tracking_link: 'https://affiliate.example/track',
          countries: ['Thailand'],
        } as never,
        adminActor,
      );

      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({ max_cap: 0 }),
      );
    });

    it('attachIntegration > Impact paste URL with max_cap -5 > rejects before any read or write', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Envato',
          brand_slug: 'envato',
          is_global: false,
          default_country: 'Thailand',
        }),
      );
      offerModel.findOne.mockReturnValue(makeAwaitableQuery(null));
      offerModel.create.mockResolvedValue([
        { _id: integrationId, source: 'impact' },
      ]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: true,
            status: 'pending_review',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      const failure = await service
        .attachIntegration(
          String(brandId),
          {
            source: 'impact',
            sync_mode: 'manual',
            tracking_link: 'https://1.envato.market/c/6999675/298927/4662',
            countries: ['Thailand'],
            max_cap: -5,
          } as never,
          adminActor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({ message: 'Max cap cannot be negative' });
      expect(brandModel.findOne).not.toHaveBeenCalled();
      expect(offerModel.create).not.toHaveBeenCalled();
    });

    it('updateIntegration > given max_cap -5 > rejects before any read or write', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          logo: 'https://media.gogocash.co/brands/acme.png',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
      });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { max_cap: -5 } as never,
          adminActor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({ message: 'Max cap cannot be negative' });
      expect(brandModel.findById).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateIntegration > given max_cap 0 > then sets max_cap to 0', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          logo: 'https://media.gogocash.co/brands/acme.png',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
      });
      // #5438 slice 2: a cap save reads the program for the caps currency rule.
      offerModel.findOne.mockImplementation(() =>
        projectedOfferRead({ _id: integrationId, source: 'manual' }),
      );

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { max_cap: 0 } as never,
        adminActor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { max_cap: 0 } },
        { returnDocument: 'after', runValidators: true },
      );
    });
  });

  describe('updateIntegration > brand-terms history (#3106)', () => {
    const brandId = new Types.ObjectId();
    const integrationId = new Types.ObjectId();
    const admin = { id: 'admin-7', label: 'ploy.k' };

    /**
     * The service with the full constructor argument list. The brand-terms
     * model is the last argument and is @Optional(): a positional build that
     * stops short of it would silently skip the history under test.
     */
    function serviceWithHistory(termsVersion: { create: jest.Mock }) {
      return new BrandService(
        brandModel as never,
        offerModel as never,
        brandRouteModel as never,
        productImportModel as never,
        catalogProductModel as never,
        feeRateModel as never,
        catalogService as never,
        categoryIntegrity as never,
        mediaRegistry as never,
        policyMediaWrite as never,
        adminActivity as never,
        affiliateProviders as never,
        brandGroupingModel as never,
        programmeRules as never,
        termsVersion as never,
      );
    }

    /** One brand save: the offer as stored before the write, and as the write returns it. */
    function arrangeSave(
      before: Record<string, unknown>,
      after: Record<string, unknown>,
    ) {
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          logo: 'https://media.gogocash.co/brands/acme.png',
        }),
      );
      offerModel.findOne.mockImplementation(() =>
        projectedOfferRead({ _id: integrationId, ...before }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        ...after,
      });
    }

    describe('the caps currency rule (#5438 slice 2, review round 2, N5)', () => {
      const GUARD = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
      let previous: string | undefined;
      beforeEach(() => {
        previous = process.env[GUARD];
      });
      afterEach(() => {
        if (previous === undefined) delete process.env[GUARD];
        else process.env[GUARD] = previous;
      });
      const moved = {
        source: 'involve',
        offer_id: 42,
        max_cap: 500,
        commission_store: 3,
        currency: 'USD',
        cap_currency: 'THB',
      };

      it('with the guard at 1, a new cap on a program whose caps keep another currency is refused, and nothing is written', async () => {
        process.env[GUARD] = '1';
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeSave(moved, moved);

        await expect(
          serviceWithHistory(termsVersion).updateIntegration(
            String(brandId),
            String(integrationId),
            { max_cap: 15 } as never,
            admin,
          ),
        ).rejects.toThrow(
          'This program is now in USD, but its caps were typed in THB. Clear both caps and save, then type them again in USD.',
        );
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(termsVersion.create).not.toHaveBeenCalled();
      });

      it.each([undefined, 'dry-run'])(
        'with the guard %p, saves the cap, clears the record in the same write, and the version records each side in its currency',
        async (value) => {
          if (value === undefined) delete process.env[GUARD];
          else process.env[GUARD] = value;
          const termsVersion = { create: jest.fn().mockResolvedValue([]) };
          arrangeSave(moved, { ...moved, max_cap: 15, cap_currency: null });

          await serviceWithHistory(termsVersion).updateIntegration(
            String(brandId),
            String(integrationId),
            { max_cap: 15 } as never,
            admin,
          );

          expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
            { _id: integrationId, brand_id: brandId },
            { $set: { max_cap: 15, cap_currency: null } },
            { returnDocument: 'after', runValidators: true },
          );
          expect(termsVersion.create).toHaveBeenCalledWith([
            expect.objectContaining({
              before: { max_cap: 500, member_rate: 3, cap_currency: 'THB' },
              after: { max_cap: 15, member_rate: 3, cap_currency: 'USD' },
            }),
          ]);
        },
      );

      it.each([undefined, 'dry-run', '1'])(
        'with the guard %p, Max cap set to 0 while the stored upsize cap remains keeps the record: the read includes the upsize cap (review r3 P2)',
        async (value) => {
          if (value === undefined) delete process.env[GUARD];
          else process.env[GUARD] = value;
          const termsVersion = { create: jest.fn().mockResolvedValue([]) };
          const withUpsize = { ...moved, upsize_max_cap: 300 };
          arrangeSave(withUpsize, { ...withUpsize, max_cap: 0 });

          await serviceWithHistory(termsVersion).updateIntegration(
            String(brandId),
            String(integrationId),
            { max_cap: 0 } as never,
            admin,
          );

          expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
            { _id: integrationId, brand_id: brandId },
            { $set: { max_cap: 0 } },
            { returnDocument: 'after', runValidators: true },
          );
        },
      );
    });

    it('given the Max cap switched on > then one brand-terms version records the change and who saved it', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeSave(
        { source: 'involve', offer_id: 42, max_cap: 0, commission_store: 2.94 },
        {
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        },
      );

      const t0 = Date.now();
      await serviceWithHistory(termsVersion).updateIntegration(
        String(brandId),
        String(integrationId),
        { max_cap: 10 } as never,
        admin,
      );
      const t1 = Date.now();

      expect(offerModel.findOne).toHaveBeenCalledWith({
        _id: integrationId,
        brand_id: brandId,
      });
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      // #3106: the version takes effect at the save, not a later instant.
      const at = (
        termsVersion.create.mock.calls[0][0][0].effective_from as Date
      ).getTime();
      expect(at).toBeGreaterThanOrEqual(t0);
      expect(at).toBeLessThanOrEqual(t1);
      expect(termsVersion.create.mock.calls[0]).toEqual([
        [
          expect.objectContaining({
            scope: 'offer',
            offer_ref: integrationId,
            offer_source: 'involve',
            offer_id: 42,
            before: { max_cap: 0, member_rate: 2.94, cap_currency: null },
            after: { max_cap: 10, member_rate: 2.94, cap_currency: null },
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            effective_from: expect.any(Date),
          }),
        ],
      ]);
    });

    it('given an AccessTrade integration whose Max cap is switched on > then the version is keyed to AccessTrade, not Involve', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeSave(
        {
          source: 'accesstrade',
          offer_id: 42,
          max_cap: 0,
          commission_store: 2.94,
        },
        {
          source: 'accesstrade',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        },
      );

      await serviceWithHistory(termsVersion).updateIntegration(
        String(brandId),
        String(integrationId),
        { max_cap: 10 } as never,
        admin,
      );

      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
        offer_source: 'accesstrade',
        offer_id: 42,
      });
    });

    it('given a save that moves neither the Max cap nor the member rate > then no version is recorded', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeSave(
        {
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        },
        {
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: 2.94,
        },
      );

      await serviceWithHistory(termsVersion).updateIntegration(
        String(brandId),
        String(integrationId),
        { max_cap: 10 } as never,
        admin,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(termsVersion.create).not.toHaveBeenCalled();
    });

    describe('a link that stores its rate or Max cap as text (#4785)', () => {
      /**
       * Mongoose's own cast, with no database: `hydrate` turns a stored
       * document into the one a `findOneAndUpdate` without `.lean()` returns.
       */
      const castOffers = new Mongoose().model(Offer.name, OfferSchema);

      /**
       * One brand save against the offer exactly as `stored` holds it (an
       * older link can hold "5" as its rate). The raw reads see it as stored;
       * the write answers as Mongoose does: the stored row plus the `$set` the
       * service sent, cast to the Offer schema.
       */
      function arrangeStoredSave(stored: Record<string, unknown>) {
        brandModel.findById.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            logo: 'https://media.gogocash.co/brands/acme.png',
          }),
        );
        offerModel.findOne.mockImplementation(() =>
          projectedOfferRead({
            _id: integrationId,
            brand_id: brandId,
            ...stored,
          }),
        );
        offerModel.findOneAndUpdate.mockImplementation(
          async (_filter: unknown, update: { $set: Record<string, unknown> }) =>
            castOffers.hydrate({
              _id: integrationId,
              brand_id: brandId,
              ...stored,
              ...update.$set,
            }),
        );
      }

      it('given a rate stored as text "5" and a save that only switches Enabled off > then no version is recorded', async () => {
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeStoredSave({
          source: 'involve',
          offer_id: 42,
          status: 'approved',
          disabled: false,
          cashback_allowed: true,
          max_cap: 10,
          commission_store: '5',
        });

        await serviceWithHistory(termsVersion).updateIntegration(
          String(brandId),
          String(integrationId),
          { enabled: false } as never,
          admin,
        );

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: integrationId, brand_id: brandId },
          { $set: { disabled: true } },
          expect.anything(),
        );
        expect(termsVersion.create).not.toHaveBeenCalled();
      });

      it('given a Max cap stored as text "12" and a save that only changes the tracking link > then no version is recorded', async () => {
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeStoredSave({
          source: 'involve',
          offer_id: 42,
          max_cap: '12',
          commission_store: 2.94,
          tracking_link: 'https://affiliate.example/track-1',
        });

        await serviceWithHistory(termsVersion).updateIntegration(
          String(brandId),
          String(integrationId),
          { tracking_link: 'https://affiliate.example/track-2' } as never,
          admin,
        );

        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(termsVersion.create).not.toHaveBeenCalled();
      });

      it('given a rate stored as text "5" and a save that sets the rate to 7 > then exactly one version records the saved rate and keeps the cap', async () => {
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeStoredSave({
          source: 'involve',
          offer_id: 42,
          max_cap: 10,
          commission_store: '5',
        });

        await serviceWithHistory(termsVersion).updateIntegration(
          String(brandId),
          String(integrationId),
          { commission_store: 7 } as never,
          admin,
        );

        expect(termsVersion.create).toHaveBeenCalledTimes(1);
        expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
          offer_id: 42,
          before: { max_cap: 10, member_rate: null, cap_currency: null },
          after: { max_cap: 10, member_rate: 7, cap_currency: null },
          actor_id: 'admin-7',
        });
      });

      it('given a Max cap stored as text "12" and a save that sets it to 20 > then exactly one version records the saved cap and keeps the rate', async () => {
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeStoredSave({
          source: 'involve',
          offer_id: 42,
          max_cap: '12',
          commission_store: 2.94,
        });

        await serviceWithHistory(termsVersion).updateIntegration(
          String(brandId),
          String(integrationId),
          { max_cap: 20 } as never,
          admin,
        );

        expect(termsVersion.create).toHaveBeenCalledTimes(1);
        expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
          before: { max_cap: null, member_rate: 2.94, cap_currency: null },
          after: { max_cap: 20, member_rate: 2.94, cap_currency: null },
        });
      });

      // The wallet reads a text cap as no cap (a number only), so saving the
      // same digits as a number is a real change to the cap it applies.
      it('given a Max cap stored as text "12" and a save of the number 12 > then one version records none to 12', async () => {
        const termsVersion = { create: jest.fn().mockResolvedValue([]) };
        arrangeStoredSave({
          source: 'involve',
          offer_id: 42,
          max_cap: '12',
          commission_store: 2.94,
        });

        await serviceWithHistory(termsVersion).updateIntegration(
          String(brandId),
          String(integrationId),
          { max_cap: 12 } as never,
          admin,
        );

        expect(termsVersion.create).toHaveBeenCalledTimes(1);
        expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
          before: { max_cap: null, member_rate: 2.94, cap_currency: null },
          after: { max_cap: 12, member_rate: 2.94, cap_currency: null },
        });
      });
    });

    it('given another save moves the Max cap between the read and this Enabled-only write > then this save records no version for it', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeSave(
        {
          source: 'involve',
          offer_id: 42,
          status: 'approved',
          disabled: false,
          cashback_allowed: true,
          max_cap: 10,
          commission_store: 2.94,
        },
        {
          source: 'involve',
          offer_id: 42,
          status: 'approved',
          disabled: true,
          cashback_allowed: true,
          max_cap: 15,
          commission_store: 2.94,
        },
      );

      await serviceWithHistory(termsVersion).updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: false } as never,
        admin,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(termsVersion.create).not.toHaveBeenCalled();
    });

    it('given the version cannot be written > then the save stands and the failure is logged', async () => {
      const termsVersion = {
        create: jest.fn().mockRejectedValue(new Error('version write failed')),
      };
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        arrangeSave(
          {
            source: 'involve',
            offer_id: 42,
            max_cap: 0,
            commission_store: 2.94,
          },
          {
            source: 'involve',
            offer_id: 42,
            max_cap: 10,
            commission_store: 2.94,
          },
        );

        await expect(
          serviceWithHistory(termsVersion).updateIntegration(
            String(brandId),
            String(integrationId),
            { max_cap: 10 } as never,
            admin,
          ),
        ).resolves.toBeDefined();
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledWith(
          expect.stringContaining('brand_terms_version_not_recorded'),
        );
      } finally {
        errorLog.mockRestore();
      }
    });
  });

  describe('attachIntegration', () => {
    it('attachIntegration > manual URL > creates a manual Offer and route without inventing provider ids', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          is_global: false,
        }),
      );
      const integration = { _id: integrationId, source: 'manual' };
      offerModel.create.mockResolvedValue([integration]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: false,
            status: 'approved',
          },
          {
            _id: new Types.ObjectId(),
            countries: 'Singapore',
            disabled: false,
            status: 'approved',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'manual',
            sync_mode: 'manual',
            tracking_link: 'https://affiliate.example/track',
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).resolves.toEqual(expect.objectContaining(integration));

      const document = offerModel.create.mock.calls[0][0][0];
      expect(document).toEqual(
        expect.objectContaining({
          source: 'manual',
          sync_mode: 'manual',
          tracking_link: 'https://affiliate.example/track',
          brand_id: brandId,
          disabled: true,
          status: 'pending_review',
        }),
      );
      expect(document).not.toHaveProperty('provider_offer_id');
      expect(document).not.toHaveProperty('provider_merchant_id');
      expect(brandRouteModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          brand_id: brandId,
          integration_id: integrationId,
          country: 'Thailand',
        },
        expect.any(Object),
        expect.objectContaining({ upsert: true }),
      );
      expect(brandRouteModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          brand_id: brandId,
          country: 'Singapore',
        }),
        expect.objectContaining({
          $setOnInsert: expect.objectContaining({ priority: 1000 }),
        }),
        expect.objectContaining({ upsert: true }),
      );
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { countries: 'Thailand', countries_iso: ['TH'] } },
        { returnDocument: 'after', session: { id: 'session' } },
      );
    });

    // Stubs the manual attach's writes so an allowed link resolves, so a
    // refusal is the only thing that can change the outcome.
    function stubManualAttachWrites(brandId: Types.ObjectId) {
      const integration = { _id: new Types.ObjectId(), source: 'manual' };
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Klook',
          brand_slug: 'klook',
          is_global: false,
        }),
      );
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );
      offerModel.create.mockResolvedValue([integration]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integration._id,
            countries: 'Thailand',
            disabled: false,
            status: 'approved',
          },
          {
            _id: new Types.ObjectId(),
            countries: 'Singapore',
            disabled: false,
            status: 'approved',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      return integration;
    }

    it.each([
      ['an AccessTrade redirect host', 'https://atth.me/abc123'],
      ['an AccessTrade regional host', 'https://click.accesstrade.in.th/x'],
    ])(
      'attachIntegration > manual link on %s (#3808) > refuses it as untaggable before any write',
      async (_label, trackingLink) => {
        const brandId = new Types.ObjectId();
        stubManualAttachWrites(brandId);

        await expect(
          service.attachIntegration(
            String(brandId),
            {
              source: 'manual',
              sync_mode: 'manual',
              tracking_link: trackingLink,
              countries: ['Thailand'],
            } as never,
            { id: 'admin-1', label: 'Admin' },
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.create).not.toHaveBeenCalled();
        expect(brandRouteModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('attachIntegration > manual Involve link (#3808) > still attaches', async () => {
      const brandId = new Types.ObjectId();
      const integration = stubManualAttachWrites(brandId);

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'manual',
            sync_mode: 'manual',
            tracking_link: 'https://invl.me/xyz',
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).resolves.toEqual(expect.objectContaining(integration));
      expect(offerModel.create.mock.calls[0][0][0]).toEqual(
        expect.objectContaining({
          source: 'manual',
          tracking_link: 'https://invl.me/xyz',
        }),
      );
    });

    // #4939 AC 7: a paste attach stores no partner rate (`commissions: []`),
    // so its member rate has nothing to be held to and is never refused.
    it('attachIntegration > manual paste with Cashback 4.9 while the ceiling refusal is on > still attaches with the rate (#4939)', async () => {
      const previous = process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
      process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = '1';
      try {
        const brandId = new Types.ObjectId();
        const integration = stubManualAttachWrites(brandId);

        await expect(
          service.attachIntegration(
            String(brandId),
            {
              source: 'manual',
              sync_mode: 'manual',
              tracking_link: 'https://invl.me/xyz',
              countries: ['Thailand'],
              commission_store: 4.9,
            } as never,
            { id: 'admin-1', label: 'Admin' },
          ),
        ).resolves.toEqual(expect.objectContaining(integration));
        expect(offerModel.create.mock.calls[0][0][0]).toEqual(
          expect.objectContaining({ commission_store: 4.9, commissions: [] }),
        );
      } finally {
        if (previous === undefined)
          delete process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED;
        else process.env.MEMBER_RATE_CEILING_REFUSE_ENABLED = previous;
      }
    });

    it('attachIntegration > managed candidate > claims ownership and writes Brand-authored catalog identity', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const updated = {
        _id: integrationId,
        source: 'optimise',
        sync_mode: 'managed',
        logo: 'https://partner.example/logo.png',
        banner: 'https://partner.example/banner.png',
        partner_display_name: 'Provider Acme',
      };
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Acme',
          brand_slug: 'acme',
          logo: 'https://media.gogocash.co/brands/acme.png',
          logo_asset: {
            url: 'https://media.gogocash.co/brands/acme.png',
          },
          description: 'GoGo-authored description',
          categories: ['Travel'],
          route_mode: 'legacy',
        }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          source: 'optimise',
          offer_id: 42,
          provider_external_id: 'campaign-42',
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          tracking_link: 'https://partner.example/track',
          preview_url: 'https://partner.example/store',
          cashback_allowed: true,
          // #3112 S4: attaching puts it live, which needs a member rate.
          commission_store: 2.8,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue(updated);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: false,
            status: 'approved',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      const response = await service.attachIntegration(
        String(brandId),
        {
          source: 'optimise',
          sync_mode: 'managed',
          integration_id: String(integrationId),
          countries: ['Thailand'],
        } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(response).toEqual(
        expect.objectContaining({
          _id: integrationId,
          source: 'optimise',
          logo: 'https://media.gogocash.co/brands/acme.png',
          banner: '',
        }),
      );
      expect(response).not.toHaveProperty('partner_display_name');
      expect(JSON.stringify(response)).not.toContain(
        'partner.example/logo.png',
      );
      expect(JSON.stringify(response)).not.toContain(
        'partner.example/banner.png',
      );

      const [claimFilter, claimUpdate] =
        offerModel.findOneAndUpdate.mock.calls[0];
      expect(claimFilter).toEqual(
        expect.objectContaining({
          _id: integrationId,
          source: 'optimise',
          partner_availability: { $ne: 'unavailable' },
        }),
      );
      expect(claimFilter.$or).toEqual(
        expect.arrayContaining([{ brand_id: brandId }]),
      );
      expect(claimUpdate.$set).toEqual(
        expect.objectContaining({
          brand_id: brandId,
          offer_name: 'Acme',
          offer_name_display: 'Acme',
          description: 'GoGo-authored description',
          categories: 'Travel',
          lookup_value: 'acme',
          status: 'approved',
          disabled: false,
        }),
      );
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'brand.integration.attached' }),
        { id: 'session' },
      );
    });

    /**
     * #5549: Attach holds the candidate's Involve duplicate row for the brand
     * (a write that matches only while the duplicate is in no brand or in
     * this one), in the write unit's session when there is one.
     */
    it.each([
      ['an integrity write unit', 'enforced', { id: 'session' }],
      ['legacy mode', 'legacy', undefined],
    ] as const)(
      'attachIntegration > %s, the Involve duplicate row is held by another brand > reads it, tries the hold in the session and refuses before the claim',
      async (_label, mode, session) => {
        categoryIntegrity.withNormalWrite.mockImplementation((arms) =>
          arms[mode](),
        );
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        const duplicateId = new Types.ObjectId();
        brandModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Acme',
            brand_slug: 'acme',
            description: 'GoGo-authored description',
            categories: ['Travel'],
            route_mode: 'legacy',
          }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: integrationId,
            source: 'involve',
            offer_id: 7208,
            offer_name: 'Acme - CPS',
            sync_mode: 'managed',
            status: 'pending_review',
            disabled: true,
            partner_availability: 'available',
            tracking_link: 'https://invl.me/cl007208',
            cashback_allowed: true,
            commission_store: 2.8,
          }),
        );
        const chain: string[] = [];
        const find = jest.fn((_filter: Record<string, unknown>) => {
          const query = {
            select: jest.fn((fields: string) => {
              chain.push(`select ${fields}`);
              return query;
            }),
            session: jest.fn((value: unknown) => {
              chain.push(`session ${JSON.stringify(value)}`);
              return query;
            }),
            lean: jest.fn(() => {
              chain.push('lean');
              return query;
            }),
            exec: jest.fn(() => {
              chain.push('exec');
              return Promise.resolve([{ _id: duplicateId }]);
            }),
          };
          return query;
        });
        offerModel.find.mockImplementation(find);
        const updateOne = jest.fn().mockResolvedValue({ matchedCount: 0 });
        (offerModel as Record<string, unknown>).updateOne = updateOne;

        await expect(
          service.attachIntegration(
            String(brandId),
            {
              source: 'involve',
              sync_mode: 'managed',
              integration_id: String(integrationId),
              countries: ['Thailand'],
            } as never,
            { id: 'admin-1', label: 'Admin' },
          ),
        ).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining('the same Involve campaign'),
        });

        expect(chain).toEqual([
          'select _id',
          `session ${JSON.stringify(session ?? null)}`,
          'lean',
          'exec',
        ]);
        expect(find.mock.calls[0][0]).toEqual({
          source: { $in: ['involve', null] },
          offer_id: { $in: [7208] },
          _id: { $nin: [integrationId] },
        });
        expect(updateOne).toHaveBeenCalledTimes(1);
        expect(updateOne.mock.calls[0]).toEqual([
          { _id: duplicateId, brand_id: { $in: [null, brandId] } },
          { $set: { updatedAt: expect.any(Date) } },
          session ? { session } : undefined,
        ]);
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('holdInvolveDuplicates > holds the duplicate only while it is in no brand or in this one, in the given session', async () => {
      const brandId = new Types.ObjectId();
      const rowId = new Types.ObjectId();
      const duplicateId = new Types.ObjectId();
      const query = {
        select: jest.fn(() => query),
        session: jest.fn(() => query),
        lean: jest.fn(() => query),
        exec: jest.fn().mockResolvedValue([{ _id: duplicateId }]),
      };
      offerModel.find.mockReturnValue(query);
      const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
      (offerModel as Record<string, unknown>).updateOne = updateOne;
      const hold = (
        service as unknown as {
          holdInvolveDuplicates(
            row: unknown,
            brand: Types.ObjectId,
            session?: unknown,
          ): Promise<boolean>;
        }
      ).holdInvolveDuplicates.bind(service);
      const row = { _id: rowId, source: 'involve', offer_id: 7208 };

      await expect(hold(row, brandId, 's1')).resolves.toBe(true);
      expect(query.session).toHaveBeenCalledWith('s1');
      expect(updateOne).toHaveBeenCalledWith(
        { _id: duplicateId, brand_id: { $in: [null, brandId] } },
        { $set: { updatedAt: expect.any(Date) } },
        { session: 's1' },
      );

      updateOne.mockResolvedValue({ matchedCount: 0 });
      await expect(hold(row, brandId)).resolves.toBe(false);
    });

    /**
     * #5549 review: before integrity v2 the duplicate hold is only a check.
     * A grouping that puts the Involve campaign's other row in another brand
     * between the check and the write is caught by a second look after it.
     */
    it('attachIntegration > legacy mode, the Involve duplicate row taken by another brand after the check > puts the row back as read and refuses before any route', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      const otherBrand = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const duplicateId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Acme',
          brand_slug: 'acme',
          description: 'GoGo-authored description',
          categories: ['Travel'],
          route_mode: 'legacy',
        }),
      );
      const candidate = {
        _id: integrationId,
        source: 'involve',
        offer_id: 7208,
        offer_name: 'Acme - CPS',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        partner_availability: 'available',
        tracking_link: 'https://invl.me/cl007208',
        cashback_allowed: true,
        commission_store: 2.8,
      };
      offerModel.findOne.mockReturnValue(makeLeanQuery(candidate));
      /** The duplicate: free at the check, in another brand after the write. */
      let duplicateReads = 0;
      const duplicateChains: string[] = [];
      offerModel.find.mockImplementation((filter: Record<string, unknown>) => {
        if (!('offer_id' in filter)) return makeLeanQuery([]);
        duplicateReads += 1;
        const rows =
          duplicateReads === 1
            ? [{ _id: duplicateId }]
            : [{ _id: duplicateId, offer_id: 7208, brand_id: otherBrand }];
        const query = {
          select: jest.fn((fields: string) => {
            duplicateChains.push(`select ${fields}`);
            return query;
          }),
          session: jest.fn(() => query),
          lean: jest.fn(() => {
            duplicateChains.push('lean');
            return query;
          }),
          exec: jest.fn().mockResolvedValue(rows),
        };
        return query;
      });
      const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      (offerModel as Record<string, unknown>).updateOne = updateOne;
      const attachedAt = new Date('2026-11-05T06:00:00.123Z');
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...candidate,
        brand_id: brandId,
        status: 'approved',
        disabled: false,
        updatedAt: attachedAt,
      });

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'involve',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('the same Involve campaign'),
      });

      expect(duplicateReads).toBe(2);
      expect(duplicateChains).toEqual([
        'select _id',
        'lean',
        'select offer_id brand_id',
        'lean',
      ]);
      // The put-back: guarded on the row as this Attach left it, every
      // field it wrote back to its value as read (or removed).
      const [filter, update] =
        updateOne.mock.calls[updateOne.mock.calls.length - 1];
      // Only the exact state Attach left (its updatedAt), so a concurrent
      // edit (countries, a partner sync's link) is never reverted.
      expect(filter).toEqual({
        _id: integrationId,
        brand_id: brandId,
        status: 'approved',
        disabled: false,
        updatedAt: attachedAt,
      });
      expect(update.$set).toEqual(
        expect.objectContaining({
          offer_name: 'Acme - CPS',
          status: 'pending_review',
          disabled: true,
          tracking_link: 'https://invl.me/cl007208',
        }),
      );
      expect(update.$unset).toEqual(
        expect.objectContaining({ brand_id: 1, offer_name_display: 1 }),
      );
      expect(brandRouteModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('attachIntegration > legacy mode, the put-back finds the row changed by another writer > leaves it, logs the step by its ids and still refuses', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      const otherBrand = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const duplicateId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Acme',
          brand_slug: 'acme',
          description: 'GoGo-authored description',
          categories: ['Travel'],
          route_mode: 'legacy',
        }),
      );
      const candidate = {
        _id: integrationId,
        source: 'involve',
        offer_id: 7208,
        offer_name: 'Acme - CPS',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        partner_availability: 'available',
        tracking_link: 'https://invl.me/cl007208',
        cashback_allowed: true,
        commission_store: 2.8,
      };
      offerModel.findOne.mockReturnValue(makeLeanQuery(candidate));
      /** The duplicate: free at the check, in another brand after the write. */
      let duplicateReads = 0;
      offerModel.find.mockImplementation((filter: Record<string, unknown>) => {
        if (!('offer_id' in filter)) return makeLeanQuery([]);
        duplicateReads += 1;
        const rows =
          duplicateReads === 1
            ? [{ _id: duplicateId }]
            : [{ _id: duplicateId, offer_id: 7208, brand_id: otherBrand }];
        const query = {
          select: jest.fn(() => query),
          session: jest.fn(() => query),
          lean: jest.fn(() => query),
          exec: jest.fn().mockResolvedValue(rows),
        };
        return query;
      });
      // The duplicate check's hold matches; the put-back then does not.
      const updateOne = jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 1 })
        .mockResolvedValueOnce({ matchedCount: 0 });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      (offerModel as Record<string, unknown>).updateOne = updateOne;
      const attachedAt = new Date('2026-11-05T06:00:00.123Z');
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...candidate,
        brand_id: brandId,
        status: 'approved',
        disabled: false,
        updatedAt: attachedAt,
      });

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'involve',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('the same Involve campaign'),
      });

      try {
        expect(warn.mock.calls.map(([message]) => String(message))).toEqual([
          `Attach put-back matched nothing at attach of offer ${String(integrationId)} to brand ${String(brandId)} (another writer changed it meanwhile); the row is left as that writer left it.`,
        ]);
        expect(brandRouteModel.findOneAndUpdate).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    // #3808: attaching puts a managed programme live with the candidate's own
    // tracking link. A candidate that is not an AccessTrade programme but stores an
    // AccessTrade link cannot go live, so the attach is refused before the claim.
    describe('attachIntegration > AccessTrade link on a non-AccessTrade candidate (#3808)', () => {
      const candidateRow = (integrationId: Types.ObjectId, source: string) => ({
        _id: integrationId,
        source,
        offer_id: 42,
        provider_external_id: 'campaign-42',
        sync_mode: 'managed',
        partner_availability: 'available',
        tracking_link: 'https://atth.me/x',
        preview_url: 'https://partner.example/store',
        cashback_allowed: true,
        commission_store: 2.8,
      });

      /** The mocks the managed attach test sets up, so the attach runs to its claim write. */
      function arrangeAttach(
        brandId: Types.ObjectId,
        candidate: ReturnType<typeof candidateRow> & Record<string, unknown>,
      ) {
        brandModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: brandId,
            brand_name: 'Acme',
            brand_slug: 'acme',
            logo: 'https://media.gogocash.co/brands/acme.png',
            logo_asset: {
              url: 'https://media.gogocash.co/brands/acme.png',
            },
            description: 'GoGo-authored description',
            categories: ['Travel'],
            route_mode: 'legacy',
          }),
        );
        offerModel.findOne.mockReturnValue(makeLeanQuery(candidate));
        offerModel.findOneAndUpdate.mockResolvedValue({
          _id: candidate._id,
          source: candidate.source,
          sync_mode: 'managed',
          logo: 'https://partner.example/logo.png',
          banner: 'https://partner.example/banner.png',
          partner_display_name: 'Provider Acme',
        });
        offerModel.find.mockReturnValue(
          makeLeanQuery([
            {
              _id: candidate._id,
              countries: 'Thailand',
              disabled: false,
              status: 'approved',
            },
          ]),
        );
        brandRouteModel.findOneAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue({}),
        });
        brandRouteModel.find.mockReturnValue(
          makeLeanQuery([{ country: 'Thailand' }]),
        );
        brandModel.findByIdAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue({}),
        });
      }

      const attachDto = (integrationId: Types.ObjectId, source: string) =>
        ({
          source,
          sync_mode: 'managed',
          integration_id: String(integrationId),
          countries: ['Thailand'],
        }) as never;

      it.each([
        ['pending review', { status: 'pending_review' }],
        ['switched off', { status: 'approved', disabled: true }],
      ])(
        'attachIntegration > non-AccessTrade candidate that stores an AccessTrade link, %s (#3808) > refuses it with 422 before the claim write',
        async (_label, state) => {
          const brandId = new Types.ObjectId();
          const integrationId = new Types.ObjectId();
          arrangeAttach(brandId, {
            ...candidateRow(integrationId, 'involve'),
            ...state,
            brand_id: brandId,
          });

          await expect(
            service.attachIntegration(
              String(brandId),
              attachDto(integrationId, 'involve'),
              { id: 'admin-1', label: 'Admin' },
            ),
          ).rejects.toMatchObject({
            status: 422,
            response: expect.objectContaining({
              code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
            }),
          });
          expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
        },
      );

      it('attachIntegration > AccessTrade candidate that stores an AccessTrade link (#3808) > is not refused by this check', async () => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        arrangeAttach(brandId, {
          ...candidateRow(integrationId, 'accesstrade'),
          status: 'pending_review',
        });

        await service.attachIntegration(
          String(brandId),
          attachDto(integrationId, 'accesstrade'),
          { id: 'admin-1', label: 'Admin' },
        );

        // The first write is the claim; a later one syncs the route countries.
        expect(offerModel.findOneAndUpdate.mock.calls[0][0]).toEqual(
          expect.objectContaining({
            _id: integrationId,
            source: 'accesstrade',
          }),
        );
      });
    });

    it('updateIntegration > returns canonical Brand media instead of a provider logo', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          logo: 'https://media.gogocash.co/brands/acme.png',
          logo_asset: {
            url: 'https://media.gogocash.co/brands/acme.png',
          },
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'optimise',
        tracking_link: 'https://partner.example/track',
        logo: 'https://partner.example/logo.png',
        logo_asset: { url: 'https://partner.example/logo.png' },
      });

      const response = await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 5 } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(response.logo).toBe('https://media.gogocash.co/brands/acme.png');
      expect(response.logo_asset).toEqual({
        url: 'https://media.gogocash.co/brands/acme.png',
      });
      expect(response.tracking_link).toBe('https://partner.example/track');
      expect(JSON.stringify(response)).not.toContain(
        'partner.example/logo.png',
      );
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { commission_store: 5 } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > tracking_link edit does not mirror into the partner preview or presentation page', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme', brand_slug: 'acme' }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        tracking_link: 'https://provider.example/new-track',
        preview_url: 'https://partner.example/store',
        directory_page: 'https://directory.example/acme',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { tracking_link: 'https://provider.example/new-track' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual({
        tracking_link: 'https://provider.example/new-track',
      });
      expect(update.$set).not.toHaveProperty('preview_url');
      expect(update.$set).not.toHaveProperty('directory_page');
    });

    // #3808: a manual integration cannot take an AccessTrade link (it cannot
    // carry the member tag), so the edit is refused before any write. The row's
    // source decides it: an AccessTrade row keeps its link, and a manual row
    // keeps an Involve link.
    it('updateIntegration > manual integration given an AccessTrade link (#3808) > refuses it with 422 and writes nothing', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
        tracking_link: 'https://atth.me/x',
      });

      await expect(
        service.updateIntegration(
          String(brandId),
          String(integrationId),
          { tracking_link: 'https://atth.me/x' } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: expect.objectContaining({
          code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
        }),
      });
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    it.each([
      ['impact', 'https://atth.me/x'],
      ['involve', 'https://click.accesstrade.in.th/x'],
    ])(
      'updateIntegration > %s integration given an AccessTrade link (#3808) > refuses it with 422 and writes nothing',
      async (source, trackingLink) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findById.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({ _id: integrationId, brand_id: brandId, source }),
        );
        offerModel.findOneAndUpdate.mockResolvedValue({
          _id: integrationId,
          brand_id: brandId,
          source,
          tracking_link: trackingLink,
        });

        await expect(
          service.updateIntegration(
            String(brandId),
            String(integrationId),
            { tracking_link: trackingLink } as never,
            { id: 'admin-1', label: 'Admin' },
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      },
    );

    it('updateIntegration > no integration row > keeps the not-found answer, not the member-tag refusal', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(makeLeanQuery(null));
      offerModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(
        service.updateIntegration(
          String(brandId),
          String(integrationId),
          { tracking_link: 'https://atth.me/x' } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('updateIntegration > AccessTrade integration given an AccessTrade link (#3808) > still saves it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'accesstrade',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'accesstrade',
        tracking_link: 'https://atth.me/x',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { tracking_link: 'https://atth.me/x' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { tracking_link: 'https://atth.me/x' } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > manual integration given an Involve link (#3808) > still saves it without reading the row for the AccessTrade check', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
        tracking_link: 'https://invl.me/x',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { tracking_link: 'https://invl.me/x' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOne).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { tracking_link: 'https://invl.me/x' } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // #3808: a programme that goes live must carry the member tag. A row that is
    // not an AccessTrade programme but already stores an AccessTrade link cannot,
    // so switching it on or showing it is refused before any write. The read keeps
    // only the fields its `.select()` names, as Mongoose does, so a `source` or
    // `tracking_link` missing from that projection fails these tests.
    const projectedLeanRead = (row: Record<string, unknown>) => ({
      select: jest.fn((fields: string) =>
        makeLeanQuery(
          Object.fromEntries(
            Object.entries(row).filter(([key]) =>
              ['_id', ...fields.split(' ')].includes(key),
            ),
          ),
        ),
      ),
    });

    it.each([
      ['switched on', { enabled: true }, { disabled: true }],
      [
        'shown',
        { partner_availability: 'available' },
        { partner_availability: 'unavailable' },
      ],
    ])(
      'updateIntegration > manual integration that stores an AccessTrade link, %s (#3808) > refuses it with 422 and writes nothing',
      async (_label, dto, hidden) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findById.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          projectedLeanRead({
            _id: integrationId,
            brand_id: brandId,
            source: 'manual',
            status: 'approved',
            disabled: false,
            partner_availability: 'available',
            cashback_allowed: true,
            commission_store: 2.8,
            tracking_link: 'https://atth.me/x',
            ...hidden,
          }),
        );
        offerModel.findOneAndUpdate.mockResolvedValue({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
        });

        await expect(
          service.updateIntegration(
            String(brandId),
            String(integrationId),
            dto as never,
            { id: 'admin-1', label: 'Admin' },
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
      },
    );

    // #4108: showing a link clears its saved hide reason, and hiding one never
    // keeps an automatic reason, so the auto-return cannot revive an admin hide.
    it('updateIntegration > given partner_availability available on a link with a saved hide reason > then clears that reason with the other hide fields (#4108)', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        projectedLeanRead({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
          commission_store: 2.8,
          tracking_link: 'https://invl.me/x',
          partner_hidden_reason: 'partner_dropped',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { partner_availability: 'available' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        {
          $set: expect.objectContaining({
            partner_availability: 'available',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
          }),
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > given partner_availability unavailable on a link a stale partner_dropped reason still marks > then clears all five saved-reason fields, so the admin hide is not auto-returned (#4108)', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        projectedLeanRead({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          cashback_allowed: true,
          commission_store: 2.8,
          tracking_link: 'https://invl.me/x',
          partner_hidden_reason: 'partner_dropped',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'manual',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { partner_availability: 'unavailable' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        {
          $set: expect.objectContaining({
            partner_availability: 'unavailable',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
          }),
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > AccessTrade integration that stores an AccessTrade link, switched on (#3808) > still saves it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        projectedLeanRead({
          _id: integrationId,
          brand_id: brandId,
          source: 'accesstrade',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
          cashback_allowed: true,
          commission_store: 2.8,
          tracking_link: 'https://atth.me/x',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        disabled: false,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: true } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { disabled: false } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // #3808: the link the PATCH sends is the link the write stores, so switching on
    // with a non-AccessTrade link is not refused, even on a row that stores one.
    it('updateIntegration > switching on a manual integration that stores an AccessTrade link and sends an Involve link (#3808) > saves it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        projectedLeanRead({
          _id: integrationId,
          brand_id: brandId,
          source: 'manual',
          status: 'approved',
          disabled: true,
          partner_availability: 'available',
          cashback_allowed: true,
          commission_store: 2.8,
          tracking_link: 'https://atth.me/x',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        disabled: false,
        tracking_link: 'https://invl.me/new',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: true, tracking_link: 'https://invl.me/new' } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { tracking_link: 'https://invl.me/new', disabled: false } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // #3112: attaching a managed candidate approves it and switches it on, so
    // "Partner allows cashback" must be answered first.
    it.each([
      ['null', { cashback_allowed: null }],
      ['missing', {}],
    ])(
      'attachIntegration > managed candidate whose cashback answer is %s > refuses with 409 before claiming it',
      async (_label, answer) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findOne.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: integrationId,
            source: 'optimise',
            offer_id: 42,
            sync_mode: 'managed',
            status: 'pending_review',
            partner_availability: 'available',
            tracking_link: 'https://partner.example/track',
            ...answer,
          }),
        );

        const failure = await service
          .attachIntegration(
            String(brandId),
            {
              source: 'optimise',
              sync_mode: 'managed',
              integration_id: String(integrationId),
              countries: ['Thailand'],
            } as never,
            { id: 'admin-1', label: 'Admin' },
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'CASHBACK_ALLOWED_UNANSWERED',
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    // #3112 review: the Create Brand form shows a candidate's stored answer
    // (read only) and asks only when it is unanswered.
    it('listIntegrationCandidates > returns each candidate\'s "Partner allows cashback" answer', async () => {
      const query = makeLeanQuery([]);
      offerModel.find.mockReturnValue(query);

      await service.listIntegrationCandidates('optimise');

      const fields = String(query.select.mock.calls[0]?.[0] ?? '').split(' ');
      expect(fields).toContain('cashback_allowed');
    });

    // #3112 review: the Create Brand form answers "Partner allows cashback"
    // for a managed candidate. Like approve, attach may save it only while
    // the candidate is unanswered, and the claim matches only such a row.
    describe('attachIntegration > partner allows cashback sent with a managed attach (#3112)', () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const candidate = (answer: Record<string, unknown>) => ({
        _id: integrationId,
        source: 'optimise',
        offer_id: 42,
        sync_mode: 'managed',
        status: 'pending_review',
        partner_availability: 'available',
        tracking_link: 'https://partner.example/track',
        // #3112 S4: attaching puts it live, which needs a member rate.
        commission_store: 2.8,
        ...answer,
      });
      const attach = (cashbackAllowed: boolean) =>
        service
          .attachIntegration(
            String(brandId),
            {
              source: 'optimise',
              sync_mode: 'managed',
              integration_id: String(integrationId),
              countries: ['Thailand'],
              cashback_allowed: cashbackAllowed,
            } as never,
            { id: 'admin-1', label: 'Admin' },
          )
          .catch((error: unknown) => error);

      beforeEach(() => {
        brandModel.findOne.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        // The claim loses a race, so each case stops right after it and the
        // claim's filter and update can be read without the route writes.
        offerModel.findOneAndUpdate.mockResolvedValue(null);
      });

      it.each([
        [true, 'null', { cashback_allowed: null }],
        [false, 'null', { cashback_allowed: null }],
        [true, 'missing', {}],
      ])(
        'given %p sent and a stored answer that is %s > then the claim saves it and matches only an unanswered row',
        async (answer, _label, stored) => {
          offerModel.findOne.mockReturnValue(makeLeanQuery(candidate(stored)));

          await attach(answer);

          const [filter, update] = offerModel.findOneAndUpdate.mock.calls[0];
          expect(filter).toMatchObject({ cashback_allowed: null });
          expect(update.$set).toMatchObject({
            status: 'approved',
            disabled: false,
            cashback_allowed: answer,
          });
        },
      );

      it.each([
        [true, false],
        [false, true],
      ])(
        'given %p sent and a different stored answer %p > then it refuses with 409 and claims nothing',
        async (answer, stored) => {
          offerModel.findOne.mockReturnValue(
            makeLeanQuery(candidate({ cashback_allowed: stored })),
          );

          const failure = await attach(answer);

          expect(failure).toBeInstanceOf(ConflictException);
          expect((failure as ConflictException).getResponse()).toMatchObject({
            code: 'CASHBACK_ALLOWED_ALREADY_ANSWERED',
          });
          expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
        },
      );

      it('given an answer saved by the attach > then the attach activity records it', async () => {
        offerModel.findOne.mockReturnValue(
          makeLeanQuery(candidate({ cashback_allowed: null })),
        );
        offerModel.findOneAndUpdate.mockResolvedValue({
          _id: integrationId,
          source: 'optimise',
          sync_mode: 'managed',
          cashback_allowed: false,
        });
        offerModel.find.mockReturnValue(
          makeLeanQuery([
            {
              _id: integrationId,
              countries: 'Thailand',
              disabled: false,
              status: 'approved',
            },
          ]),
        );
        brandRouteModel.findOneAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue({}),
        });
        brandRouteModel.find.mockReturnValue(
          makeLeanQuery([{ country: 'Thailand' }]),
        );
        brandModel.findByIdAndUpdate.mockReturnValue({
          exec: jest.fn().mockResolvedValue({}),
        });

        const result = await attach(false);

        expect(result).not.toBeInstanceOf(Error);
        expect(adminActivity.appendRequired).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'brand.integration.attached',
            metadata: expect.objectContaining({ cashback_allowed: false }),
          }),
          { id: 'session' },
        );
      });

      it('given the stored answer sent again > then the claim leaves the answer alone', async () => {
        offerModel.findOne.mockReturnValue(
          makeLeanQuery(candidate({ cashback_allowed: true })),
        );

        await attach(true);

        const [filter, update] = offerModel.findOneAndUpdate.mock.calls[0];
        expect(filter).not.toHaveProperty('cashback_allowed');
        expect(update.$set).not.toHaveProperty('cashback_allowed');
      });
    });

    // #3112: re-attaching a link that is already live on this brand puts
    // nothing live, so a legacy row with no answer is not blocked by it.
    it('attachIntegration > re-attaching a link already live on this brand with no cashback answer > is not refused for it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'optimise',
          offer_id: 42,
          sync_mode: 'managed',
          status: 'approved',
          disabled: false,
          partner_availability: 'available',
          tracking_link: 'https://partner.example/track',
        }),
      );
      // The claim itself loses a race here, so the call stops right after
      // the cashback gate without the route and brand writes.
      offerModel.findOneAndUpdate.mockResolvedValue(null);

      const failure = await service
        .attachIntegration(
          String(brandId),
          {
            source: 'optimise',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        )
        .catch((error: unknown) => error);

      expect(offerModel.findOneAndUpdate).toHaveBeenCalled();
      expect((failure as ConflictException).getResponse()).not.toMatchObject({
        code: 'CASHBACK_ALLOWED_UNANSWERED',
      });
    });

    it.each([
      [
        'approving a pending link',
        { approved: true },
        { status: 'pending_review' },
      ],
      ['switching on an off link', { enabled: true }, { disabled: true }],
    ])(
      'updateIntegration > %s with no cashback answer > refuses with 409 and saves nothing',
      async (_label, dto, stored) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findById.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: integrationId,
            brand_id: brandId,
            cashback_allowed: null,
            ...stored,
          }),
        );

        const failure = await service
          .updateIntegration(
            String(brandId),
            String(integrationId),
            dto as never,
            {
              id: 'admin-1',
              label: 'Admin',
            },
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'CASHBACK_ALLOWED_UNANSWERED',
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('updateIntegration > switching on a link already answered Yes > saves', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          disabled: true,
          cashback_allowed: true,
          // #3112 S4: switching on also needs a member rate.
          commission_store: 2.8,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        disabled: false,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: true } as never,
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { disabled: false } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('attachIntegration > unavailable managed candidate > rejects before claiming or enabling it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          source: 'optimise',
          sync_mode: 'managed',
          partner_availability: 'unavailable',
        }),
      );

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'optimise',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('attachIntegration > Impact paste URL > creates a hidden impact Offer with campaign id from path', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
        enforced(),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Envato',
          brand_slug: 'envato',
          is_global: false,
          default_country: 'Thailand',
        }),
      );
      // Idempotency lookup — no existing Impact offer.
      offerModel.findOne.mockReturnValue(makeAwaitableQuery(null));
      const integration = {
        _id: integrationId,
        source: 'impact',
        disabled: true,
        status: 'pending_review',
      };
      offerModel.create.mockResolvedValue([integration]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: true,
            status: 'pending_review',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'impact',
            sync_mode: 'manual',
            tracking_link: 'https://1.envato.market/c/6999675/298927/4662',
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).resolves.toEqual(expect.objectContaining(integration));

      const document = offerModel.create.mock.calls[0][0][0];
      expect(document).toEqual(
        expect.objectContaining({
          source: 'impact',
          sync_mode: 'manual',
          offer_id: 4662,
          merchant_id: 4662,
          provider_external_id: '4662',
          tracking_link: 'https://1.envato.market/c/6999675/298927/4662',
          brand_id: brandId,
          disabled: true,
          status: 'pending_review',
          affiliate_network_id: 'impact',
        }),
      );
    });

    it('attachIntegration > Impact paste URL > rejects wrong partner account or non-click URLs', async () => {
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Evil',
          brand_slug: 'evil',
        }),
      );

      await expect(
        service.attachIntegration(
          String(brandId),
          {
            source: 'impact',
            sync_mode: 'manual',
            tracking_link: 'https://evil.example/c/1111111/1/2',
            countries: ['Thailand'],
          } as never,
          { id: 'admin-1', label: 'Admin' },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(offerModel.create).not.toHaveBeenCalled();
    });
  });

  describe('bulk Impact attach', () => {
    it('previewBulkImpactAttach > classifies matched / unmatched / already-has-link', async () => {
      const brandId = new Types.ObjectId();
      const existingOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: existingOfferId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );

      const preview = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 50849,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            match_confidence: 'high',
          },
          {
            brand_name: 'Missing Brand',
            campaign_id: 1,
            tracking_link: 'https://x.sjv.io/c/6999675/1/1',
            match_confidence: 'low',
          },
          {
            brand_name: 'OPPO',
            campaign_id: 99999,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/111/99999',
            match_confidence: 'medium',
          },
        ],
      });

      expect(preview.summary).toEqual({
        total: 3,
        matched: 1,
        unmatched: 1,
        already_has_link: 1,
        commission_update: 0,
        invalid: 0,
        slug_blocked_visible: 0,
        slug_conflict: 0,
        slug_updates: 0,
      });
      expect(preview.already_has_link[0]).toEqual(
        expect.objectContaining({
          brand_name: 'OPPO',
          campaign_id: 50849,
          status: 'already-has-link',
        }),
      );
      expect(preview.unmatched[0]?.brand_name).toBe('Missing Brand');
      expect(preview.matched[0]).toEqual(
        expect.objectContaining({
          brand_name: 'OPPO',
          campaign_id: 99999,
          status: 'matched',
          brand_id: String(brandId),
        }),
      );
    });

    it('previewBulkImpactAttach > blocks slug overwrite on Visible shops without confirm', async () => {
      const brandId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: brandId,
            brand_name: 'AdGuard VPN',
            shop_slug: 'adguard_vpn',
            shop_visible: true,
            default_country: 'Thailand',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeLeanQuery([]));
      brandModel.findOne.mockReturnValue(makeLeanQuery(null));

      const blocked = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'AdGuard VPN',
            slug: 'adguard-vpn',
          },
        ],
      });
      expect(blocked.summary.slug_blocked_visible).toBe(1);
      expect(blocked.slug_blocked_visible[0]).toEqual(
        expect.objectContaining({
          status: 'slug_blocked_visible',
          proposed_shop_slug: 'adguard-vpn',
          current_shop_slug: 'adguard_vpn',
        }),
      );

      const allowed = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'AdGuard VPN',
            slug: 'adguard-vpn',
          },
        ],
        confirm_visible_slug_overwrite: true,
      });
      expect(allowed.summary.slug_updates).toBe(1);
      expect(allowed.matched[0]).toEqual(
        expect.objectContaining({
          will_update_slug: true,
          proposed_shop_slug: 'adguard-vpn',
        }),
      );
    });

    it('previewBulkImpactAttach > treats disabled-brand slug owners as conflicts (same as commit)', async () => {
      const brandId = new Types.ObjectId();
      const otherId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: brandId,
            brand_name: 'Baby Deep Sleep',
            shop_slug: 'old-slug',
            shop_visible: false,
            default_country: 'Thailand',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeLeanQuery([]));
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: otherId,
          disabled: true,
          shop_slug: 'baby-deep-sleep',
        }),
      );

      const preview = await service.previewBulkImpactAttach({
        rows: [{ brand_name: 'Baby Deep Sleep', slug: 'baby-deep-sleep' }],
      });
      expect(preview.summary.slug_conflict).toBe(1);
      expect(preview.slug_conflict[0]).toEqual(
        expect.objectContaining({
          status: 'slug_conflict',
          reason: 'shop_slug_already_used',
        }),
      );
    });

    it('commitBulkImpactAttach > records per-row errors without aborting later rows', async () => {
      const brandA = new Types.ObjectId();
      const brandB = new Types.ObjectId();
      const integrationB = new Types.ObjectId();
      const brandsById: Record<string, Record<string, unknown>> = {
        [String(brandA)]: {
          _id: brandA,
          brand_name: 'FailBrand',
          brand_slug: 'failbrand',
          default_country: 'Thailand',
        },
        [String(brandB)]: {
          _id: brandB,
          brand_name: 'OkBrand',
          brand_slug: 'okbrand',
          default_country: 'Thailand',
        },
      };
      brandModel.find.mockReturnValue(makeLeanQuery(Object.values(brandsById)));
      offerModel.find.mockReturnValue(makeLeanQuery([]));
      brandModel.findById.mockImplementation((id: Types.ObjectId) =>
        makeLeanQuery(brandsById[String(id)] ?? null),
      );
      brandModel.findOne.mockImplementation(
        (query: { _id?: Types.ObjectId; shop_slug?: string }) => {
          if (query?.shop_slug) return makeLeanQuery(null);
          const found = query?._id ? brandsById[String(query._id)] : null;
          return makeLeanQuery(found ?? null);
        },
      );
      offerModel.findOne.mockReturnValue(makeAwaitableQuery(null));
      offerModel.create
        .mockRejectedValueOnce(new Error('simulated attach failure'))
        .mockResolvedValueOnce([{ _id: integrationB, source: 'impact' }]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationB,
            countries: 'Thailand',
            disabled: true,
            status: 'pending_review',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      const result = await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'FailBrand',
              campaign_id: 111,
              tracking_link: 'https://x.sjv.io/c/6999675/1/111',
            },
            {
              brand_name: 'OkBrand',
              campaign_id: 222,
              tracking_link: 'https://y.sjv.io/c/6999675/2/222',
            },
          ],
          countries: ['Thailand'],
        },
        { id: 'admin-1', label: 'Admin' },
      );

      expect(result.errors).toEqual([
        expect.objectContaining({
          brand_name: 'FailBrand',
          reason: 'simulated attach failure',
        }),
      ]);
      expect(result.attached).toEqual([
        expect.objectContaining({
          brand_name: 'OkBrand',
          campaign_id: 222,
        }),
      ]);
    });

    it('commitBulkImpactAttach > attaches only matched rows and stays idempotent on re-preview', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: brandId,
            brand_name: 'InVideo',
            default_country: 'Thailand',
          },
        ]),
      );
      offerModel.find.mockReturnValue(makeLeanQuery([]));
      brandModel.findById.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          default_country: 'Thailand',
        }),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'InVideo',
          brand_slug: 'invideo',
          default_country: 'Thailand',
        }),
      );
      offerModel.findOne.mockReturnValue(makeAwaitableQuery(null));
      offerModel.create.mockResolvedValue([
        { _id: integrationId, source: 'impact' },
      ]);
      // classify existing impact, then writeRoutes country sync lookups
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: integrationId,
            countries: 'Thailand',
            disabled: true,
            status: 'pending_review',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });

      const result = await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'InVideo',
              campaign_id: 12258,
              tracking_link: 'https://invideo.sjv.io/c/6999675/883681/12258',
              match_confidence: 'high',
            },
          ],
          countries: ['Thailand'],
        },
        { id: 'admin-1', label: 'Admin' },
      );

      expect(result.attached).toEqual([
        expect.objectContaining({
          brand_id: String(brandId),
          brand_name: 'InVideo',
          campaign_id: 12258,
          integration_id: String(integrationId),
        }),
      ]);
      expect(offerModel.create).toHaveBeenCalled();
    });

    it('previewBulkImpactAttach > percent commission on already-attached → commission_update bucket + fee math', async () => {
      const brandId = new Types.ObjectId();
      const existingOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: existingOfferId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );

      const preview = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 50849,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            commission_type: 'percent',
            default_rate: 10,
            max_rate: 15,
          },
        ],
      });

      expect(preview.summary.commission_update).toBe(1);
      expect(preview.summary.already_has_link).toBe(0);
      expect(preview.commission_update[0]).toEqual(
        expect.objectContaining({
          status: 'commission-update',
          will_update_commission: true,
          commission_type: 'percent',
          proposed_commission_store: 7,
          fee_percent: 30,
          proposed_commissions: [{ Commission: '10%' }],
          proposed_max_rate: 15,
          existing_integration_id: String(existingOfferId),
        }),
      );
    });

    it('previewBulkImpactAttach > flat commission flags flat – manual and leaves store unset', async () => {
      const brandId = new Types.ObjectId();
      const existingOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: existingOfferId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );

      const preview = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 50849,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            commission_type: 'flat',
            default_rate: 12,
            currency: 'USD',
          },
        ],
      });

      expect(preview.commission_update[0]).toEqual(
        expect.objectContaining({
          commission_type: 'flat',
          commission_note: 'flat – manual',
          // #5176: the amount form the member-rate rule reads.
          proposed_commissions: [{ Commission: 'USD 12.00' }],
        }),
      );
      expect(
        preview.commission_update[0]?.proposed_commission_store,
      ).toBeUndefined();
    });

    it('previewBulkImpactAttach > percent rate > 100 is a per-row invalid, not a batch abort', async () => {
      const brandId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      const preview = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 99999,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/111/99999',
            commission_type: 'percent',
            default_rate: 150,
          },
          {
            brand_name: 'OPPO',
            campaign_id: 88888,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/222/88888',
          },
        ],
      });

      expect(preview.summary.invalid).toBe(1);
      expect(preview.invalid[0]).toEqual(
        expect.objectContaining({
          status: 'invalid_commission',
          reason: 'percent_default_rate_must_be_0_to_100',
        }),
      );
      expect(preview.summary.matched).toBe(1);
    });

    // #5176: a flat amount with no currency used to be stored as a bare "5",
    // which the member-rate rule read as a 5% partner rate (#5491 review
    // round 2: on an Impact row it is no percent now).
    it('previewBulkImpactAttach > given a flat 5 with no currency > then the row is invalid and nothing is proposed for it', async () => {
      const brandId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(makeLeanQuery([]));

      const preview = await service.previewBulkImpactAttach({
        rows: [
          {
            brand_name: 'OPPO',
            campaign_id: 99999,
            tracking_link: 'https://oppoth.pxf.io/c/6999675/111/99999',
            commission_type: 'flat',
            default_rate: 5,
          },
        ],
      });

      expect(preview.summary.invalid).toBe(1);
      expect(preview.invalid[0]).toEqual(
        expect.objectContaining({
          status: 'invalid_commission',
          reason: 'flat_currency_must_be_3_letter_code',
        }),
      );
      expect(preview.invalid[0]?.proposed_commissions).toBeUndefined();
      expect(preview.summary.matched).toBe(0);
    });

    it('commitBulkImpactAttach > re-run updates commission without creating a second Impact offer', async () => {
      const brandId = new Types.ObjectId();
      const existingOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: existingOfferId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );
      offerModel.findOneAndUpdate.mockReturnValue(
        makeAwaitableQuery({
          _id: existingOfferId,
          commissions: [{ Commission: '10%' }],
          commission_store: 7,
        }),
      );

      const result = await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'OPPO',
              campaign_id: 50849,
              tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
              commission_type: 'percent',
              default_rate: 10,
            },
          ],
        },
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.create).not.toHaveBeenCalled();
      expect(result.attached).toEqual([]);
      expect(result.commission_updated).toEqual([
        expect.objectContaining({
          brand_id: String(brandId),
          integration_id: String(existingOfferId),
          commission_type: 'percent',
          commission_store: 7,
          commissions: [{ Commission: '10%' }],
        }),
      ]);
      // Commission-updated rows must not also appear under skipped.
      expect(result.skipped.some((row) => row.row_index === 0)).toBe(false);
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'impact' }),
        {
          $set: {
            commissions: [{ Commission: '10%' }],
            commission_store: 7,
          },
        },
        expect.any(Object),
      );
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.integration.updated',
          entity_type: 'affiliate_integration',
          entity_id: String(existingOfferId),
          metadata: expect.objectContaining({
            brand_id: String(brandId),
            fields: ['commission_store', 'commissions'],
            source: 'impact_bulk_csv',
          }),
        }),
      );
    });

    it('commitBulkImpactAttach > flat commission does not write commission_store', async () => {
      const brandId = new Types.ObjectId();
      const existingOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: existingOfferId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );
      offerModel.findOneAndUpdate.mockReturnValue(
        makeAwaitableQuery({ _id: existingOfferId }),
      );

      await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'OPPO',
              campaign_id: 50849,
              tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
              commission_type: 'flat',
              default_rate: 5,
              currency: 'THB',
            },
          ],
        },
        { id: 'admin-1', label: 'Admin' },
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'impact' }),
        {
          $set: {
            commissions: [{ Commission: 'THB 5.00' }],
          },
        },
        expect.any(Object),
      );
    });
  });

  describe('commitBulkImpactAttach > brand-terms history (#4554)', () => {
    const brandId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const importer = { id: 'admin-9', label: 'bulk.ops@gogocash.co' };
    const oppoLink = 'https://oppoth.pxf.io/c/6999675/3845909/50849';
    /** A 10% partner rate: member rate 7 at the 30% Fee Structure fee. */
    const percentRow = {
      brand_name: 'OPPO',
      campaign_id: 50849,
      tracking_link: oppoLink,
      commission_type: 'percent' as const,
      default_rate: 10,
    };

    /**
     * The service with the full constructor argument list. The brand-terms
     * model is the last argument and is @Optional(): a positional build that
     * stops short of it would silently skip the history under test.
     */
    function serviceWithHistory(termsVersion: { create: jest.Mock }) {
      return new BrandService(
        brandModel as never,
        offerModel as never,
        brandRouteModel as never,
        productImportModel as never,
        catalogProductModel as never,
        feeRateModel as never,
        catalogService as never,
        categoryIntegrity as never,
        mediaRegistry as never,
        policyMediaWrite as never,
        adminActivity as never,
        affiliateProviders as never,
        brandGroupingModel as never,
        programmeRules as never,
        termsVersion as never,
      );
    }

    /**
     * What an await without `.lean()` gets: Mongoose hydrates the document
     * and casts each Number path the version reads, as its castNumber does:
     * '12' -> 12, true -> 1, '' -> null. `.lean()` skips this.
     */
    function hydrated(stored: Record<string, unknown>) {
      const out = { ...stored };
      for (const key of ['offer_id', 'max_cap', 'commission_store']) {
        const value = out[key];
        if (typeof value === 'string' || typeof value === 'boolean') {
          out[key] = value === '' ? null : Number(value);
        }
      }
      return out;
    }

    /**
     * One stored offer behind a findOneAndUpdate that answers as Mongoose
     * does: every filter key must match, `$set` is applied, and the answer is
     * the document as it was before the write unless `returnDocument: 'after'`
     * (or `new: true`) asks for the one after. Awaited as it is, the query
     * answers the hydrated document; through `.lean()`, the stored one.
     */
    function storeOffer(initial: Record<string, unknown>) {
      let doc: Record<string, unknown> = { ...initial };
      offerModel.findOneAndUpdate.mockImplementation(
        (
          filter: Record<string, unknown>,
          update: { $set?: Record<string, unknown> },
          options: { returnDocument?: string; new?: boolean } = {},
        ) => {
          const matches = Object.entries(filter).every(
            ([key, value]) => String(doc[key]) === String(value),
          );
          if (!matches) return makeAwaitableQuery(null);
          const found = { ...doc };
          doc = { ...doc, ...(update.$set ?? {}) };
          const wantsAfter =
            options.returnDocument === 'after' || options.new === true;
          const answer = wantsAfter ? { ...doc } : found;
          const query = makeAwaitableQuery(hydrated(answer));
          query.lean.mockResolvedValue(answer);
          return query;
        },
      );
      return { stored: () => doc };
    }

    /** The OPPO Impact link as stored: Max cap 12, member rate 5. */
    function storedOppo(overrides: Record<string, unknown> = {}) {
      return {
        _id: offerId,
        brand_id: brandId,
        source: 'impact',
        offer_id: 50849,
        max_cap: 12,
        commission_store: 5,
        ...overrides,
      };
    }

    /** The preview reads: one OPPO brand whose Impact link is attached. */
    function arrangeAttachedOppo() {
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'OPPO', default_country: 'Thailand' },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: offerId,
            brand_id: brandId,
            source: 'impact',
            tracking_link: oppoLink,
            provider_external_id: '50849',
            offer_id: 50849,
          },
        ]),
      );
    }

    it('given a CSV row that moves the member rate > then one version records the rate before and after, who ran the import and when', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeAttachedOppo();
      storeOffer(storedOppo());

      const t0 = Date.now();
      const result = await serviceWithHistory(
        termsVersion,
      ).commitBulkImpactAttach({ rows: [percentRow] }, importer);
      const t1 = Date.now();

      expect(result.errors).toEqual([]);
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      const record = termsVersion.create.mock.calls[0][0][0];
      expect(record).toEqual({
        scope: 'offer',
        effective_from: expect.any(Date),
        before: { max_cap: 12, member_rate: 5, cap_currency: null },
        after: { max_cap: 12, member_rate: 7, cap_currency: null },
        actor_id: 'admin-9',
        actor_label: 'bulk.ops@gogocash.co',
        actor_role: null,
        offer_ref: offerId,
        offer_source: 'impact',
        offer_id: 50849,
      });
      // The version takes effect at the import, not a later instant.
      const at = (record.effective_from as Date).getTime();
      expect(at).toBeGreaterThanOrEqual(t0);
      expect(at).toBeLessThanOrEqual(t1);
    });

    it('given the same CSV committed twice > then only the first commit records a version, and the second still writes the row', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeAttachedOppo();
      const offer = storeOffer(storedOppo());
      const service = serviceWithHistory(termsVersion);

      await service.commitBulkImpactAttach({ rows: [percentRow] }, importer);
      const rerun = await service.commitBulkImpactAttach(
        { rows: [percentRow] },
        importer,
      );

      expect(offer.stored().commission_store).toBe(7);
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
      expect(rerun.errors).toEqual([]);
      expect(rerun.commission_updated).toEqual([
        expect.objectContaining({
          integration_id: String(offerId),
          commission_store: 7,
        }),
      ]);
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
    });

    it('given the version cannot be written > then the row stands and the failure is logged without who ran it', async () => {
      const termsVersion = {
        create: jest.fn().mockRejectedValue(new Error('version write failed')),
      };
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        arrangeAttachedOppo();
        const offer = storeOffer(storedOppo());

        const result = await serviceWithHistory(
          termsVersion,
        ).commitBulkImpactAttach({ rows: [percentRow] }, importer);

        expect(result.errors).toEqual([]);
        expect(result.commission_updated).toEqual([
          expect.objectContaining({
            integration_id: String(offerId),
            commission_store: 7,
          }),
        ]);
        expect(offer.stored().commission_store).toBe(7);
        expect(adminActivity.append).toHaveBeenCalledWith(
          expect.objectContaining({
            entity_id: String(offerId),
            metadata: expect.objectContaining({ source: 'impact_bulk_csv' }),
          }),
        );
        expect(errorLog).toHaveBeenCalledWith(
          `brand_terms_version_not_recorded offer=${String(offerId)} reason=Error`,
        );
      } finally {
        errorLog.mockRestore();
      }
    });

    it('given another save moved the Max cap after an earlier read of the link > then the version names the document this write replaced', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeAttachedOppo();
      // A read made before the write still sees Max cap 12, but a brand-page
      // save set it to 20 before this write landed.
      offerModel.findOne.mockReturnValue(makeLeanQuery(storedOppo()));
      storeOffer(storedOppo({ max_cap: 20 }));

      await serviceWithHistory(termsVersion).commitBulkImpactAttach(
        { rows: [percentRow] },
        importer,
      );

      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
        before: { max_cap: 20, member_rate: 5, cap_currency: null },
        after: { max_cap: 20, member_rate: 7, cap_currency: null },
      });
    });

    it('given a row that attaches a new Impact link and sets its rate > then the version records the rate set on the new link', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      const newOfferId = new Types.ObjectId();
      brandModel.find.mockReturnValue(
        makeLeanQuery([
          { _id: brandId, brand_name: 'InVideo', default_country: 'Thailand' },
        ]),
      );
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, default_country: 'Thailand' }),
      );
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'InVideo',
          brand_slug: 'invideo',
          default_country: 'Thailand',
        }),
      );
      offerModel.findOne.mockReturnValue(makeAwaitableQuery(null));
      offerModel.create.mockResolvedValue([
        { _id: newOfferId, source: 'impact' },
      ]);
      offerModel.find.mockReturnValue(
        makeLeanQuery([
          {
            _id: newOfferId,
            countries: 'Thailand',
            disabled: true,
            status: 'pending_review',
          },
        ]),
      );
      brandRouteModel.findOneAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      brandRouteModel.find.mockReturnValue(
        makeLeanQuery([{ country: 'Thailand' }]),
      );
      brandModel.findByIdAndUpdate.mockReturnValue({
        exec: jest.fn().mockResolvedValue({}),
      });
      // The new link as the attach stores it: member rate 0, Max cap 0.
      storeOffer({
        _id: newOfferId,
        brand_id: brandId,
        source: 'impact',
        offer_id: 12258,
        max_cap: 0,
        commission_store: 0,
      });

      const result = await serviceWithHistory(
        termsVersion,
      ).commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'InVideo',
              campaign_id: 12258,
              tracking_link: 'https://invideo.sjv.io/c/6999675/883681/12258',
              commission_type: 'percent',
              default_rate: 10,
            },
          ],
          countries: ['Thailand'],
        },
        importer,
      );

      expect(result.attached).toEqual([
        expect.objectContaining({ integration_id: String(newOfferId) }),
      ]);
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
        offer_ref: newOfferId,
        offer_source: 'impact',
        offer_id: 12258,
        before: { max_cap: 0, member_rate: 0, cap_currency: null },
        after: { max_cap: 0, member_rate: 7, cap_currency: null },
        actor_id: 'admin-9',
      });
    });

    it('given a flat-rate CSV row > then no version is recorded, as the member rate is left as stored', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeAttachedOppo();
      const offer = storeOffer(storedOppo());

      const result = await serviceWithHistory(
        termsVersion,
      ).commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'OPPO',
              campaign_id: 50849,
              tracking_link: oppoLink,
              commission_type: 'flat',
              default_rate: 5,
              currency: 'THB',
            },
          ],
        },
        importer,
      );

      expect(result.commission_updated).toHaveLength(1);
      expect(offer.stored().commission_store).toBe(5);
      expect(termsVersion.create).not.toHaveBeenCalled();
    });

    it('given a link whose stored Max cap is a string > then the write reads it raw, and the version records no Max cap on either side, as the live cap reader does', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      arrangeAttachedOppo();
      storeOffer(storedOppo({ max_cap: '12' }));

      const result = await serviceWithHistory(
        termsVersion,
      ).commitBulkImpactAttach({ rows: [percentRow] }, importer);

      expect(result.errors).toEqual([]);
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      // Hydration would cast '12' to 12. The live cap reader reads the link
      // raw and keeps only a number, so it sees no Max cap here either.
      expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
        before: { max_cap: null, member_rate: 5, cap_currency: null },
        after: { max_cap: null, member_rate: 7, cap_currency: null },
      });
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const write = offerModel.findOneAndUpdate.mock.results[0].value;
      expect(write.lean).toHaveBeenCalledTimes(1);
    });

    it('given the activity entry cannot be written > then the version is still recorded, as the rate write stands', async () => {
      const termsVersion = { create: jest.fn().mockResolvedValue([]) };
      adminActivity.append.mockRejectedValueOnce(new Error('activity down'));
      arrangeAttachedOppo();
      const offer = storeOffer(storedOppo());

      const result = await serviceWithHistory(
        termsVersion,
      ).commitBulkImpactAttach({ rows: [percentRow] }, importer);

      // The row is reported, but its rate write stands. A re-run finds rate 7
      // and records nothing, so the version must exist already.
      expect(result.errors).toEqual([
        expect.objectContaining({
          brand_name: 'OPPO',
          reason: 'activity down',
        }),
      ]);
      expect(offer.stored().commission_store).toBe(7);
      expect(termsVersion.create).toHaveBeenCalledTimes(1);
      expect(termsVersion.create.mock.calls[0][0][0]).toMatchObject({
        before: { max_cap: 12, member_rate: 5, cap_currency: null },
        after: { max_cap: 12, member_rate: 7, cap_currency: null },
      });
    });
  });

  describe('syncIntegration', () => {
    it('syncIntegration > updates only confirmed commercial fields for a managed provider integration', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const syncedAt = new Date('2026-08-02T02:00:00.000Z');
      const provider = {
        isEnabled: jest.fn(() => true),
        refreshOffer: jest.fn().mockResolvedValue({
          tracking_link: 'https://partner.example/new-track',
          commissions: [{ commission: '7%' }],
          logo: 'https://partner.example/logo.png',
          countries: 'Thailand',
          status: 'approved',
        }),
      };
      affiliateProviders.providerFor.mockReturnValue(provider);
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'optimise',
          sync_mode: 'managed',
          partner_availability: 'unknown',
        }),
      );
      // The success write sets no availability, so the stored value is unchanged.
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_availability: 'unknown',
        partner_last_synced_at: syncedAt,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
      });

      await expect(
        service.syncIntegration(String(brandId), String(integrationId), {
          id: 'admin-1',
          label: 'Admin',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          integration_id: String(integrationId),
          source: 'optimise',
          partner_availability: 'unknown',
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          // #1331 — a managed refresh reports commissions/rates only; the
          // admin-owned tracking_link is fenced out even when the provider
          // returns one, so it can never revert an operator's manual URL.
          commercial_fields_updated: ['commissions'],
        }),
      );

      expect(affiliateProviders.providerFor).toHaveBeenCalledWith('optimise');
      expect(provider.refreshOffer).toHaveBeenCalledWith(
        expect.objectContaining({ _id: integrationId }),
      );
      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual(
        expect.objectContaining({
          commissions: [{ commission: '7%' }],
          partner_last_sync_state: 'succeeded',
        }),
      );
      expect(update.$set).not.toHaveProperty('partner_availability');
      // #1331 — the partner's canonical link is fenced out of a refresh $set.
      expect(update.$set).not.toHaveProperty('tracking_link');
      for (const field of AFFILIATE_SYNC_FORBIDDEN_FIELDS) {
        expect(update.$set).not.toHaveProperty(field);
      }
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'brand.integration.sync_succeeded' }),
        { id: 'session' },
      );
    });

    it('syncIntegration > keeps the route available when a provider is not configured', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const provider = {
        isEnabled: jest.fn(() => false),
        refreshOffer: jest.fn(),
      };
      affiliateProviders.providerFor.mockReturnValue(provider);
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'accesstrade',
          sync_mode: 'managed',
          partner_availability: 'available',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_availability: 'available',
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_not_configured',
      });

      await expect(
        service.syncIntegration(String(brandId), String(integrationId), {
          id: 'admin-1',
          label: 'Admin',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          partner_availability: 'available',
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_not_configured',
          commercial_fields_updated: [],
        }),
      );

      expect(provider.refreshOffer).not.toHaveBeenCalled();
      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('partner_availability');
      expect(update.$set).toEqual(
        expect.objectContaining({
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_not_configured',
        }),
      );
    });

    it('syncIntegration > given the integration row is hidden > then the success write does not revive it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const provider = {
        isEnabled: jest.fn(() => true),
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ commission: '7%' }],
        }),
      };
      affiliateProviders.providerFor.mockReturnValue(provider);
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'optimise',
          sync_mode: 'managed',
          partner_availability: 'unavailable',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_availability: 'unavailable',
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
      });

      await expect(
        service.syncIntegration(String(brandId), String(integrationId), {
          id: 'admin-1',
          label: 'Admin',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          partner_availability: 'unavailable',
          partner_last_sync_state: 'succeeded',
        }),
      );

      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).toEqual(
        expect.objectContaining({
          commissions: [{ commission: '7%' }],
          partner_last_sync_state: 'succeeded',
        }),
      );
      expect(update.$set).not.toHaveProperty('partner_availability');
    });

    it('syncIntegration > given the saved row carries no availability > then reports unknown rather than available', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      const provider = {
        isEnabled: jest.fn(() => true),
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ commission: '7%' }],
        }),
      };
      affiliateProviders.providerFor.mockReturnValue(provider);
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          source: 'optimise',
          sync_mode: 'managed',
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
      });

      await expect(
        service.syncIntegration(String(brandId), String(integrationId), {
          id: 'admin-1',
          label: 'Admin',
        }),
      ).resolves.toEqual(
        expect.objectContaining({
          partner_availability: 'unknown',
          partner_last_sync_state: 'succeeded',
        }),
      );

      const [, update] = offerModel.findOneAndUpdate.mock.calls[0];
      expect(update.$set).not.toHaveProperty('partner_availability');
    });
  });

  describe('programme rules gate (#3130 slice D)', () => {
    const actor = { id: 'admin-1', label: 'Admin' };
    const refusal = () =>
      new ConflictException({
        statusCode: 409,
        code: 'PROGRAMME_RULES_MISSING',
        message: 'Record this programme rules first.',
      });

    it('attachIntegration > a ready managed candidate with no rules record > refuses with 409 before claiming it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          source: 'optimise',
          offer_id: 42,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          tracking_link: 'https://partner.example/track',
          cashback_allowed: true,
          commission_store: 2.8,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue(null);
      programmeRules.assertGoLiveAllowed.mockRejectedValue(refusal());

      const failure = await service
        .attachIntegration(
          String(brandId),
          {
            source: 'optimise',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'PROGRAMME_RULES_MISSING',
      });
      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
        integrationId,
      );
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each([
      [
        'switching on an approved off link',
        { enabled: true },
        { status: 'approved', disabled: true },
      ],
      [
        'approving a pending link that is on',
        { approved: true },
        { status: 'pending_review', disabled: false },
      ],
    ])(
      'updateIntegration > %s with no rules record > refuses with 409 and saves nothing',
      async (_label, dto, stored) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findById.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: integrationId,
            brand_id: brandId,
            cashback_allowed: true,
            commission_store: 2.8,
            ...stored,
          }),
        );
        offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });
        programmeRules.assertGoLiveAllowed.mockRejectedValue(refusal());

        const failure = await service
          .updateIntegration(
            String(brandId),
            String(integrationId),
            dto as never,
            actor,
          )
          .catch((error: unknown) => error);

        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'PROGRAMME_RULES_MISSING',
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('updateIntegration > switching a live link off > never asks for rules', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: false,
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        disabled: true,
      });
      programmeRules.assertGoLiveAllowed.mockRejectedValue(refusal());

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: false } as never,
        actor,
      );

      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).toHaveBeenCalled();
    });
  });

  describe('member rate rule (#3112 S4)', () => {
    const actor = { id: 'admin-1', label: 'Admin' };

    it('attachIntegration > an answered managed candidate with no member rate > refuses with 409 MEMBER_RATE_MISSING before claiming it', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          source: 'optimise',
          offer_id: 42,
          sync_mode: 'managed',
          status: 'pending_review',
          partner_availability: 'available',
          tracking_link: 'https://partner.example/track',
          cashback_allowed: true,
          commissions: [{ Commission: '4%' }],
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue(null);

      const failure = await service
        .attachIntegration(
          String(brandId),
          {
            source: 'optimise',
            sync_mode: 'managed',
            integration_id: String(integrationId),
            countries: ['Thailand'],
          } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'MEMBER_RATE_MISSING',
      });
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it.each([
      [
        'switching on an approved off link',
        { enabled: true },
        { status: 'approved', disabled: true },
      ],
      [
        'approving a pending link that is on',
        { approved: true },
        { status: 'pending_review', disabled: false },
      ],
    ])(
      'updateIntegration > %s with no member rate > refuses with 409 MEMBER_RATE_MISSING and saves nothing',
      async (_label, dto, stored) => {
        const brandId = new Types.ObjectId();
        const integrationId = new Types.ObjectId();
        brandModel.findById.mockReturnValue(
          makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
        );
        offerModel.findOne.mockReturnValue(
          makeLeanQuery({
            _id: integrationId,
            brand_id: brandId,
            cashback_allowed: true,
            ...stored,
          }),
        );
        offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

        const failure = await service
          .updateIntegration(
            String(brandId),
            String(integrationId),
            dto as never,
            actor,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as ConflictException).getResponse()).toMatchObject({
          code: 'MEMBER_RATE_MISSING',
        });
        expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    it('updateIntegration > a member rate sent with the switch-on > saves', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: true,
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        disabled: false,
        commission_store: 2.8,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { enabled: true, commission_store: 2.8 } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { commission_store: 2.8, disabled: false } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > approving a pending link that stays off > is not refused (it does not go live)', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'pending_review',
          disabled: true,
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { approved: true } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('updateIntegration > a member rate above partner x 70% > is saved as typed and flagged in the activity log', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        source: 'optimise',
        offer_id: 42,
        countries_iso: ['TH'],
        commission_store: 4.9,
        commissions: [{ Commission: '4.2%' }],
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 4.9 } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { commission_store: 4.9 } },
        { returnDocument: 'after', runValidators: true },
      );
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: 'offer.member_rate.above_partner',
          entity_type: 'offer',
          entity_id: String(integrationId),
          summary: 'Saved a member rate above partner x 70% (over_ceiling)',
          metadata: expect.objectContaining({
            brand_id: String(brandId),
            fee_percent: 30,
            status: 'over_ceiling',
            percent_ceiling: 2.94,
            findings: [
              {
                field: 'commission_store',
                member: '4.9%',
                ceiling: '2.94%',
              },
            ],
          }),
        }),
      );
    });

    it('updateIntegration > a member rate within partner x 70% > is not flagged', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        commission_store: 2.94,
        commissions: [{ Commission: '4.2%' }],
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 2.94 } as never,
        actor,
      );

      expect(adminActivity.append).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: 'offer.member_rate.above_partner' }),
      );
    });

    it('listIntegrationCandidates > tells Create Brand whether each candidate has a member rate', async () => {
      const selectChain = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            commission_store: 2.8,
            product_type: [],
          },
          { _id: new Types.ObjectId(), commission_store: 0, product_type: [] },
        ]),
      };
      const select = jest.fn().mockReturnValue(selectChain);
      offerModel.find.mockReturnValue({ select });

      const result = await service.listIntegrationCandidates('involve');

      const fields = String(select.mock.calls[0]?.[0] ?? '').split(' ');
      expect(fields).toEqual(
        expect.arrayContaining(['commission_store', 'product_type']),
      );
      expect(result.map((row) => row.has_member_rate)).toEqual([true, false]);
      // Only the answer leaves the API, not the rows it was read from.
      expect(result[0]).not.toHaveProperty('product_type');
    });

    // #3825: a PATCH that shows a hidden link puts it live when the row is on
    // and approved. That is a go-live, so it needs the same member rate and
    // rules as a switch-on. A PATCH that leaves the row off is never blocked.
    it('updateIntegration > showing a hidden, enabled, approved link with no member rate > refuses with 409 MEMBER_RATE_MISSING and saves nothing', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      const current = makeLeanQuery({
        _id: integrationId,
        brand_id: brandId,
        status: 'approved',
        disabled: false,
        partner_availability: 'unavailable',
        cashback_allowed: true,
      });
      offerModel.findOne.mockReturnValue(current);
      offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { partner_availability: 'available' } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'MEMBER_RATE_MISSING',
      });
      // The gate can only see a hidden row if the read asks for its availability.
      const fields = String(current.select.mock.calls[0]?.[0] ?? '').split(' ');
      expect(fields).toContain('partner_availability');
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // #3825: "unknown" is not "unavailable", so showing a hidden link as unknown
    // makes it live too. The gate must see it, not only "available".
    it('updateIntegration > showing a hidden, enabled, approved link as unknown with no member rate > refuses with 409 MEMBER_RATE_MISSING and saves nothing', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { partner_availability: 'unknown' } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'MEMBER_RATE_MISSING',
      });
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // #3825: null is a value, not "left out". A null availability is not
    // "unavailable", so it shows the link; the gate must refuse it.
    it('updateIntegration > showing a hidden, enabled, approved link as null with no member rate > refuses with 409 MEMBER_RATE_MISSING and saves nothing', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { partner_availability: null } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'MEMBER_RATE_MISSING',
      });
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    // #3825: a null member rate sent with the show is no member rate, even when
    // the stored rate is set. The check must read the sent null, not the stored rate.
    it('updateIntegration > showing a hidden, enabled, approved link while clearing its member rate (null) > refuses with 409 MEMBER_RATE_MISSING and saves nothing', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
          commission_store: 2.8,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({ _id: integrationId });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          {
            partner_availability: 'available',
            commission_store: null,
          } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toMatchObject({
        code: 'MEMBER_RATE_MISSING',
      });
      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateIntegration > showing a hidden, enabled, approved link with a member rate and rules that allow cashback > saves', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: false,
          partner_availability: 'unavailable',
          cashback_allowed: true,
          commission_store: 2.8,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        partner_availability: 'available',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { partner_availability: 'available' } as never,
        actor,
      );

      expect(programmeRules.assertGoLiveAllowed).toHaveBeenCalledWith(
        integrationId,
      );
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        {
          $set: {
            partner_availability: 'available',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
            // #4108 N1: every availability write clears the was-live marker too.
            partner_hidden_was_live: null,
          },
        },
        { returnDocument: 'after', runValidators: true },
      );
    });

    // Guard: a link that stays off (disabled) is not a go-live, so showing it
    // saves with no member rate and no rules check.
    it('updateIntegration > showing a link that stays off with no member rate > saves with no check', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: integrationId,
          brand_id: brandId,
          status: 'approved',
          disabled: true,
          partner_availability: 'unavailable',
          cashback_allowed: true,
        }),
      );
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        brand_id: brandId,
        partner_availability: 'available',
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { partner_availability: 'available' } as never,
        actor,
      );

      expect(programmeRules.assertGoLiveAllowed).not.toHaveBeenCalled();
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        {
          $set: {
            partner_availability: 'available',
            partner_hidden_reason: null,
            partner_hidden_at: null,
            partner_hidden_by_type: null,
            partner_hidden_by_id: null,
            partner_hidden_by_label: null,
            // #4108 N1: every availability write clears the was-live marker too.
            partner_hidden_was_live: null,
          },
        },
        { returnDocument: 'after', runValidators: true },
      );
    });
  });

  // #4939 (D10): behind MEMBER_RATE_CEILING_REFUSE_ENABLED, an integration
  // PATCH or a bulk Impact commit that raises a member rate above partner x
  // (1 - fee), cut, is refused before it is written.
  describe('member rate ceiling refusal (#4939)', () => {
    const ENV = 'MEMBER_RATE_CEILING_REFUSE_ENABLED';
    const previous = process.env[ENV];
    const actor = { id: 'admin-1', label: 'Admin' };
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      logSpy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      logSpy.mockRestore();
      if (previous === undefined) delete process.env[ENV];
      else process.env[ENV] = previous;
    });

    function arrangeIntegration(stored: Record<string, unknown> = {}) {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      const row = {
        _id: integrationId,
        brand_id: brandId,
        source: 'optimise',
        offer_id: 42,
        commissions: [{ Commission: '4.2%' }],
        commission_store: 2.94,
        ...stored,
      };
      offerModel.findOne.mockReturnValue(makeLeanQuery(row));
      return { brandId, integrationId, row };
    }

    it('updateIntegration > given 1 and 4.9 on a 4.2% partner rate > then 409 MEMBER_RATE_ABOVE_PARTNER and nothing is written (AC 8)', async () => {
      process.env[ENV] = '1';
      const { brandId, integrationId, row } = arrangeIntegration();
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...row,
        commission_store: 4.9,
      });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { commission_store: 4.9 } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        code: 'MEMBER_RATE_ABOVE_PARTNER',
        message:
          'Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
      });
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
    });

    // #5525 (P14 in #5498's review): the refusal reads the stored row
    // through a projection, and the limit reads each partner value on the
    // row's network (`source`, #5491). With `source` dropped from the
    // projection, the AccessTrade live row's limit was 70 again and every
    // spec passed, because `makeLeanQuery` answers every field.
    // `projectedOfferRead` answers only the selected ones, as Mongo does.
    it('updateIntegration > given 1 and the AccessTrade live row with Cashback raised to 4 > then the refusal reads its network and refuses at 3.5 (#5525, P14)', async () => {
      process.env[ENV] = '1';
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
      brandModel.findById.mockReturnValue(
        makeLeanQuery({ _id: brandId, brand_name: 'Acme' }),
      );
      const row = {
        _id: integrationId,
        brand_id: brandId,
        source: 'accesstrade',
        offer_id: 7001,
        commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
        commission_store: 3,
      };
      offerModel.findOne.mockImplementation(() => projectedOfferRead(row));
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...row,
        commission_store: 4,
      });

      const failure = await service
        .updateIntegration(
          String(brandId),
          String(integrationId),
          { commission_store: 4 } as never,
          actor,
        )
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as ConflictException).getResponse()).toEqual({
        statusCode: 409,
        code: 'MEMBER_RATE_ABOVE_PARTNER',
        message:
          'Cashback 4% is above what the partner pays after our 30% fee. Set it to at most 3.5%.',
      });
      expect(offerModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('updateIntegration > given 1 and the limit 2.94 > then it saves (AC 8)', async () => {
      process.env[ENV] = '1';
      const { brandId, integrationId, row } = arrangeIntegration({
        commission_store: 2.5,
      });
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...row,
        commission_store: 2.94,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 2.94 } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: integrationId, brand_id: brandId },
        { $set: { commission_store: 2.94 } },
        { returnDocument: 'after', runValidators: true },
      );
    });

    it('updateIntegration > given 1 and 4.9 lowered to 3.5 > then it saves and is still flagged (AC 6)', async () => {
      process.env[ENV] = '1';
      const { brandId, integrationId, row } = arrangeIntegration({
        commission_store: 4.9,
      });
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...row,
        commission_store: 3.5,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 3.5 } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalled();
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'offer.member_rate.above_partner' }),
      );
    });

    it('updateIntegration > given dry-run > then 4.9 saves, the would-be refusal is logged and the flag says would_refuse (AC 11)', async () => {
      process.env[ENV] = 'dry-run';
      const { brandId, integrationId, row } = arrangeIntegration();
      offerModel.findOneAndUpdate.mockResolvedValue({
        ...row,
        commission_store: 4.9,
      });

      await service.updateIntegration(
        String(brandId),
        String(integrationId),
        { commission_store: 4.9 } as never,
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        `member_rate_refuse_dry_run offer=${String(integrationId)} path=integration-patch fields=commission_store`,
      );
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'offer.member_rate.above_partner',
          metadata: expect.objectContaining({ would_refuse: true }),
        }),
      );
    });

    // #5176 (review L4 of #5142): off is today's save, pinned on purpose
    // rather than by a bare mock that would throw if the check ran.
    it.each([[undefined], ['0'], ['true'], ['']])(
      'updateIntegration > given the switch %j (off) and 4.9 on a 4.2% partner rate > then it saves, reads no stored row, logs nothing and flags without would_refuse',
      async (value) => {
        if (value === undefined) delete process.env[ENV];
        else process.env[ENV] = value;
        const { brandId, integrationId, row } = arrangeIntegration();
        offerModel.findOneAndUpdate.mockResolvedValue({
          ...row,
          commission_store: 4.9,
        });

        await service.updateIntegration(
          String(brandId),
          String(integrationId),
          { commission_store: 4.9 } as never,
          actor,
        );

        expect(offerModel.findOne).not.toHaveBeenCalled();
        expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
          { _id: integrationId, brand_id: brandId },
          { $set: { commission_store: 4.9 } },
          { returnDocument: 'after', runValidators: true },
        );
        expect(logSpy).not.toHaveBeenCalled();
        const flag = adminActivity.append.mock.calls
          .map(([entry]) => entry as { action: string; metadata: object })
          .find((entry) => entry.action === 'offer.member_rate.above_partner');
        expect(flag?.metadata).toEqual(
          expect.objectContaining({
            status: 'over_ceiling',
            findings: [
              { field: 'commission_store', member: '4.9%', ceiling: '2.94%' },
            ],
          }),
        );
        expect(flag?.metadata).not.toHaveProperty('would_refuse');
      },
    );

    function arrangeBulk(
      brands: Array<{ name: string; campaignId: number }>,
    ): Array<{ brandId: Types.ObjectId; integrationId: Types.ObjectId }> {
      const ids = brands.map(() => ({
        brandId: new Types.ObjectId(),
        integrationId: new Types.ObjectId(),
      }));
      brandModel.find.mockReturnValue(
        makeLeanQuery(
          brands.map((brand, index) => ({
            _id: ids[index]!.brandId,
            brand_name: brand.name,
            default_country: 'Thailand',
          })),
        ),
      );
      offerModel.find.mockReturnValue(
        makeLeanQuery(
          brands.map((brand, index) => ({
            _id: ids[index]!.integrationId,
            brand_id: ids[index]!.brandId,
            source: 'impact',
            tracking_link: `https://oppoth.pxf.io/c/6999675/3845909/${brand.campaignId}`,
            provider_external_id: String(brand.campaignId),
            offer_id: brand.campaignId,
          })),
        ),
      );
      return ids;
    }

    it('commitBulkImpactAttach > given a 4.259% row and the switch unset > then it stores 4.25% and the member rate 2.97 (AC 9, #5126)', async () => {
      const [ids] = arrangeBulk([{ name: 'OPPO', campaignId: 50849 }]);
      offerModel.findOneAndUpdate.mockReturnValue(
        makeAwaitableQuery({ _id: ids!.integrationId, commission_store: 2 }),
      );

      const result = await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'OPPO',
              campaign_id: 50849,
              tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
              commission_type: 'percent',
              default_rate: 4.259,
            },
          ],
        },
        actor,
      );

      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'impact' }),
        {
          $set: {
            commissions: [{ Commission: '4.25%' }],
            commission_store: 2.97,
          },
        },
        expect.any(Object),
      );
      expect(result.commission_updated).toEqual([
        expect.objectContaining({ commission_store: 2.97 }),
      ]);
    });

    it('commitBulkImpactAttach > given 1 and a row above the limit (Fee Structure raised mid-commit) > then that row goes to errors unwritten and the next row goes on (AC 9)', async () => {
      process.env[ENV] = '1';
      const [oppo, vivo] = arrangeBulk([
        { name: 'OPPO', campaignId: 50849 },
        { name: 'VIVO', campaignId: 60001 },
      ]);
      // The import's own fee read (preview) sees 0%; the rule's read, a moment
      // later, sees 30%. The 4% row then stores 4, above the 2.8 limit.
      feeRateModel.findOne.mockReturnValueOnce({
        select: jest.fn().mockReturnValue(makeLeanQuery({ system: 0 })),
      });
      offerModel.findOne.mockReturnValue(
        makeLeanQuery({
          source: 'impact',
          commissions: [{ Commission: '10%' }],
          commission_store: 2,
        }),
      );
      offerModel.findOneAndUpdate.mockReturnValue(
        makeAwaitableQuery({ _id: vivo!.integrationId }),
      );

      const result = await service.commitBulkImpactAttach(
        {
          rows: [
            {
              brand_name: 'OPPO',
              campaign_id: 50849,
              tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/50849',
              commission_type: 'percent',
              default_rate: 4,
            },
            {
              brand_name: 'VIVO',
              campaign_id: 60001,
              tracking_link: 'https://oppoth.pxf.io/c/6999675/3845909/60001',
              commission_type: 'flat',
              default_rate: 5,
              currency: 'THB',
            },
          ],
        },
        actor,
      );

      expect(result.errors).toEqual([
        {
          row_index: 0,
          brand_id: String(oppo!.brandId),
          brand_name: 'OPPO',
          reason:
            'Cashback 4% is above what the partner pays after our 30% fee. Set it to at most 2.8%.',
        },
      ]);
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(offerModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: vivo!.integrationId }),
        { $set: { commissions: [{ Commission: 'THB 5.00' }] } },
        expect.any(Object),
      );
      expect(result.commission_updated).toEqual([
        expect.objectContaining({ brand_name: 'VIVO' }),
      ]);
    });
  });

  describe('listIntegrationCandidates', () => {
    it('listIntegrationCandidates > filters to pending_review attachable candidates and normalizes display name', async () => {
      const selectChain = {
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            source: 'involve',
            offer_id: 4208,
            merchant_id: 103054,
            partner_display_name: 'Apple Products TH - CPS',
            countries: 'Thailand',
            status: 'pending_review',
            partner_availability: 'available',
          },
        ]),
      };
      offerModel.find.mockReturnValue({
        select: jest.fn().mockReturnValue(selectChain),
      });

      const result = await service.listIntegrationCandidates(
        'involve',
        'Apple',
      );

      expect(offerModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'involve',
          sync_mode: { $ne: 'manual' },
          status: 'pending_review',
          partner_availability: { $ne: 'unavailable' },
        }),
      );
      expect(selectChain.limit).toHaveBeenCalledWith(500);
      expect(result).toEqual([
        expect.objectContaining({
          offer_id: 4208,
          partner_display_name: 'Apple Products TH - CPS',
        }),
      ]);
    });
  });
});
