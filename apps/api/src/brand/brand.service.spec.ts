import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';
import { BrandService } from './brand.service';
import { AFFILIATE_SYNC_FORBIDDEN_FIELDS } from 'src/affiliate/affiliate-commercial-sync';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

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
 * #3130 — `.select()` applied the way Mongo applies an exclusion projection,
 * so a test can prove a raw partner link never reaches a public response.
 */
function makeProjectingLeanQuery(rows: Record<string, unknown>[]) {
  let projection = '';
  const q = {
    select: jest.fn((value: unknown) => {
      projection = String(value ?? '');
      return q;
    }),
    sort: jest.fn().mockReturnThis(),
    lean: jest.fn(async () => {
      const excluded = projection
        .split(/\s+/)
        .filter((token) => token.startsWith('-'))
        .map((token) => token.slice(1));
      return rows.map((row) => {
        const kept = { ...row };
        for (const field of excluded) delete kept[field];
        return kept;
      });
    }),
  };
  return q;
}

const RAW_PARTNER_LINK = /invl\.(me|us)|invol\.co/;
const RAW_PARTNER_LINK_KEY =
  /"(tracking_link|directory_page|preview_url|shop_now_url|app_deeplink|merchant_domains)"/;

function rawLinkFields(): Record<string, unknown> {
  return {
    tracking_link: 'https://invl.me/x',
    directory_page: 'https://invl.us/y',
    preview_url: 'https://invol.co/z',
    shop_now_url: 'https://invl.me/shop',
    app_deeplink: 'https://invl.me/app',
    merchant_domains: ['shopee.co.th'],
  };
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
    service = new BrandService(
      brandModel as never,
      offerModel as never,
      brandRouteModel as never,
      productImportModel as never,
      catalogProductModel as never,
      catalogService as never,
      categoryIntegrity as never,
      mediaRegistry as never,
      policyMediaWrite as never,
      adminActivity as never,
      affiliateProviders as never,
      brandGroupingModel as never,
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
  });

  describe('softDelete', () => {
    it('softDelete > before activation > preserves the standalone legacy writes', async () => {
      categoryIntegrity.withNormalWrite.mockImplementation(({ legacy }) =>
        legacy(),
      );
      const brandId = new Types.ObjectId();
      const save = jest.fn().mockResolvedValue(undefined);
      brandModel.findById.mockResolvedValue({ _id: brandId, save });
      offerModel.updateMany.mockResolvedValue({ modifiedCount: 2 });

      await expect(service.softDelete(String(brandId))).resolves.toEqual({
        id: String(brandId),
        disabled: true,
      });

      expect(save).toHaveBeenCalledWith();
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
        { $set: { disabled: true } },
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

    it('resolveVariant > signed-out GET /brand/resolve/:slug > then the variant never carries a raw partner link (#3130)', async () => {
      const brandId = new Types.ObjectId();
      brandModel.findOne.mockReturnValue(
        makeLeanQuery({
          _id: brandId,
          brand_name: 'Shopee',
          brand_slug: 'shopee',
          default_country: 'Thailand',
          disabled: false,
        }),
      );
      offerModel.find.mockReturnValue(
        makeProjectingLeanQuery([
          {
            _id: new Types.ObjectId(),
            brand_id: brandId,
            offer_name: 'Shopee TH',
            countries: 'Thailand',
            countries_iso: ['TH'],
            disabled: false,
            status: 'approved',
            ...rawLinkFields(),
          },
        ]),
      );

      const resolved = await service.resolveVariant('shopee', 'TH');

      expect(resolved.variant.offer_name).toBe('Shopee TH');
      const json = JSON.stringify(resolved);
      expect(json).not.toMatch(RAW_PARTNER_LINK);
      expect(json).not.toMatch(RAW_PARTNER_LINK_KEY);
    });

    it('resolveVariant > route-priority Brand > then the variant never carries a raw partner link (#3130)', async () => {
      const brandId = new Types.ObjectId();
      const integrationId = new Types.ObjectId();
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
            integration_id: integrationId,
            country: 'Thailand',
            priority: 0,
            enabled: true,
          },
        ]),
      );
      offerModel.find.mockReturnValue(
        makeProjectingLeanQuery([
          {
            _id: integrationId,
            brand_id: brandId,
            offer_name: 'Klook TH',
            status: 'approved',
            disabled: false,
            ...rawLinkFields(),
          },
        ]),
      );

      const resolved = await service.resolveVariant('klook', 'TH');

      expect(resolved.variant._id).toEqual(integrationId);
      const json = JSON.stringify(resolved);
      expect(json).not.toMatch(RAW_PARTNER_LINK);
      expect(json).not.toMatch(RAW_PARTNER_LINK_KEY);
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
        }),
      );
      expect(document).not.toHaveProperty('provider_offer_id');
      expect(document).not.toHaveProperty('provider_merchant_id');
      // #2837: a link added with no cap starts with Max cap Off, never 0.
      expect(document.max_cap).toBeNull();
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
      offerModel.findOneAndUpdate.mockResolvedValue({
        _id: integrationId,
        partner_availability: 'available',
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
          partner_availability: 'available',
          partner_last_sync_state: 'succeeded',
        }),
      );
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
  });
});
