import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const SG_ONLY = {
  scope: { kind: 'country' },
  countrySet: ['SG'],
} as unknown as AdminGeoAccess;

const SHOPEE_TH = new Types.ObjectId();
const PROGRAMME = {
  _id: SHOPEE_TH,
  offer_name: 'Shopee TH - CPS',
  source: 'involve',
  countries_iso: ['TH'],
  merchant_domains: ['shopee.co.th'],
};

function xtraRow(shopId: number, slug: string, rate = 0.015) {
  return {
    shopId,
    shopName: `Shop ${slug}`,
    shopLink: `https://shopee.co.th/${slug}`,
    shopImage: `https://cf.shopee.co.th/file/${slug}`,
    cashbackRate: rate,
    periodStart: new Date('2026-07-01T00:00:00Z'),
    periodEnd: new Date('2099-12-31T00:00:00Z'),
    offerId: SHOPEE_TH,
  };
}

function lean<T>(value: T) {
  return { lean: jest.fn().mockResolvedValue(value) };
}

function makeService(
  opts: {
    sources?: Record<string, unknown>[];
    existing?: Record<string, unknown>[];
    bulkWrite?: jest.Mock;
    append?: jest.Mock;
  } = {},
) {
  const sources = opts.sources ?? [];
  const existing = opts.existing ?? [];
  const shopLinkModel = {
    find: jest.fn(() => lean(existing)),
    bulkWrite:
      opts.bulkWrite ??
      jest.fn(async (ops: Array<Record<string, unknown>>) => ({
        insertedCount: ops.filter((op) => op.insertOne).length,
        matchedCount: ops.filter((op) => op.updateOne).length,
      })),
  };
  const involveShopModel = { find: jest.fn(() => lean(sources)) };
  const offerModel = { find: jest.fn(() => lean([PROGRAMME])) };
  const activity = {
    appendRequired: opts.append ?? jest.fn().mockResolvedValue(undefined),
  };
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  const service = new ShopLinksXtraImportService(
    shopLinkModel as never,
    offerModel as never,
    involveShopModel as never,
    activity as never,
    connection as never,
  );
  return {
    service,
    shopLinkModel,
    involveShopModel,
    offerModel,
    activity,
    session,
    connection,
  };
}

describe('ShopLinksXtraImportService (#2835)', () => {
  describe('preview', () => {
    it('reads active Shopee Xtra rows for the country and lists what would change, writing nothing', async () => {
      const { service, involveShopModel, shopLinkModel, activity } =
        makeService({
          sources: [xtraRow(1, 'alpha'), xtraRow(2, 'product')],
        });

      const preview = await service.preview({ country: 'th' }, HQ_ACCESS);

      const [filter] = involveShopModel.find.mock.calls[0] as unknown as [
        Record<string, unknown>,
      ];
      expect(filter).toMatchObject({
        source: 'involve_shopeextra',
        marketplace: 'shopee',
        active: true,
      });
      expect((filter.country as RegExp).test('Thailand')).toBe(true);
      expect(shopLinkModel.find).toHaveBeenCalledWith(
        { marketplace: 'shopee', country: 'TH' },
        expect.any(String),
      );
      expect(preview).toMatchObject({
        country: 'TH',
        counts: { create: 1, update: 0, skip: 1 },
        skipped_by_reason: { invalid_link: 1 },
        truncated: false,
      });
      expect(preview.create).toEqual([
        {
          involve_shop_id: 1,
          shop_name: 'Shop alpha',
          shop_url: 'https://shopee.co.th/alpha',
          cashback_rate: 1.5,
          xtra_valid_until: '2099-12-31T00:00:00.000Z',
        },
      ]);
      expect(preview.plan_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(shopLinkModel.bulkWrite).not.toHaveBeenCalled();
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });

    it('given the partner does not allow cashback on the programme (#2879) > reads that field and skips the shop', async () => {
      const { service, offerModel } = makeService({
        sources: [xtraRow(1, 'alpha')],
      });
      offerModel.find.mockImplementation(() =>
        lean([{ ...PROGRAMME, cashback_allowed: false }]),
      );

      const preview = await service.preview({ country: 'TH' }, HQ_ACCESS);

      const projection = String(
        (offerModel.find.mock.calls as unknown as unknown[][])[0][1],
      ).split(' ');
      expect(projection).toContain('cashback_allowed');
      expect(preview).toMatchObject({
        counts: { create: 0, update: 0, skip: 1 },
        skipped_by_reason: { programme_not_live: 1 },
      });
    });

    it('refuses a country outside the admin scope', async () => {
      const { service } = makeService();
      await expect(
        service.preview({ country: 'TH' }, SG_ONLY),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('refuses a country Shopee has no site for', async () => {
      const { service } = makeService();
      await expect(
        service.preview({ country: 'US' }, HQ_ACCESS),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('apply', () => {
    it('given a confirmed, unchanged preview > writes new shops off, updates imported ones, and audits in one transaction', async () => {
      const current = {
        _id: new Types.ObjectId(),
        source: 'involve_xtra',
        involve_shop_id: 2,
        shop_key: 'shopee.co.th/beta',
        shop_name: 'Shop beta',
        shop_url: 'https://shopee.co.th/beta',
        offer_id: SHOPEE_TH,
        cashback_rate: 1,
        logo_url: 'https://cf.shopee.co.th/file/beta',
        xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
        xtra_valid_until: new Date('2099-12-31T00:00:00Z'),
        admin_edited_at: null,
      };
      const { service, shopLinkModel, activity, session } = makeService({
        sources: [xtraRow(1, 'alpha'), xtraRow(2, 'beta', 0.02)],
        existing: [current],
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      const result = await service.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toEqual({
        country: 'TH',
        created: 1,
        updated: 1,
        skipped: 0,
        plan_hash,
      });
      const [ops, options] = shopLinkModel.bulkWrite.mock
        .calls[0] as unknown as [
        Array<Record<string, any>>,
        Record<string, unknown>,
      ];
      expect(options).toEqual({ ordered: true, session });
      expect(ops[0].insertOne.document).toMatchObject({
        involve_shop_id: 1,
        shop_key: 'shopee.co.th/alpha',
        marketplace: 'shopee',
        country: 'TH',
        source: 'involve_xtra',
        enabled: false,
        admin_edited_at: null,
        created_by: 'admin-1',
      });
      expect(ops[1].updateOne.filter).toEqual({
        _id: current._id,
        source: 'involve_xtra',
        admin_edited_at: null,
      });
      expect(ops[1].updateOne.update.$set).toMatchObject({
        cashback_rate: 2,
        updated_by: 'admin-1',
      });
      expect(ops[1].updateOne.update.$set).not.toHaveProperty('enabled');
      expect(activity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'shop_link.xtra_imported',
          entity_type: 'shop_link',
          entity_id: 'xtra_import:TH',
          actor_id: 'admin-1',
          metadata: expect.objectContaining({
            plan_hash,
            created: 1,
            updated: 1,
            skipped: 0,
          }),
        }),
        session,
      );
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalled();
    });

    it('given nothing to write > still records the run and writes no shops', async () => {
      const { service, shopLinkModel, activity } = makeService({
        sources: [xtraRow(1, 'product')],
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      const result = await service.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toMatchObject({ created: 0, updated: 0, skipped: 1 });
      expect(shopLinkModel.bulkWrite).not.toHaveBeenCalled();
      expect(activity.appendRequired).toHaveBeenCalledTimes(1);
    });

    it('refuses without confirm', async () => {
      const { service, shopLinkModel } = makeService({
        sources: [xtraRow(1, 'alpha')],
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: false },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(shopLinkModel.bulkWrite).not.toHaveBeenCalled();
    });

    it('refuses when the plan changed since the preview', async () => {
      const sources = [xtraRow(1, 'alpha')];
      const { service, shopLinkModel, activity } = makeService({ sources });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);
      sources.push(xtraRow(2, 'beta'));

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(shopLinkModel.bulkWrite).not.toHaveBeenCalled();
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });

    it('given a parallel import added the same shop first > aborts with a conflict, not a duplicate', async () => {
      const bulkWrite = jest.fn().mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), {
          writeErrors: [{ code: 11000 }],
        }),
      );
      const { service, activity } = makeService({
        sources: [xtraRow(1, 'alpha')],
        bulkWrite,
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });

    it('given an admin edited a row during the import > aborts rather than overwriting it', async () => {
      const current = {
        _id: new Types.ObjectId(),
        source: 'involve_xtra',
        involve_shop_id: 1,
        shop_key: 'shopee.co.th/alpha',
        shop_name: 'Shop alpha',
        shop_url: 'https://shopee.co.th/alpha',
        offer_id: SHOPEE_TH,
        cashback_rate: 1,
        logo_url: 'https://cf.shopee.co.th/file/alpha',
        xtra_valid_from: new Date('2026-07-01T00:00:00Z'),
        xtra_valid_until: new Date('2099-12-31T00:00:00Z'),
        admin_edited_at: null,
      };
      // The update's guard no longer matches: the row was edited meanwhile.
      const bulkWrite = jest
        .fn()
        .mockResolvedValue({ insertedCount: 0, matchedCount: 0 });
      const { service, activity } = makeService({
        sources: [xtraRow(1, 'alpha')],
        existing: [current],
        bulkWrite,
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(activity.appendRequired).not.toHaveBeenCalled();
    });

    it('lets any other write error through unchanged', async () => {
      const boom = new Error('connection lost');
      const { service } = makeService({
        sources: [xtraRow(1, 'alpha')],
        bulkWrite: jest.fn().mockRejectedValue(boom),
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBe(boom);
    });

    it('given the audit write fails > the import fails with it, inside the transaction', async () => {
      const auditDown = new Error('activity write failed');
      const { service, session } = makeService({
        sources: [xtraRow(1, 'alpha')],
        append: jest.fn().mockRejectedValue(auditDown),
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      await expect(
        service.apply(
          { country: 'TH', plan_hash, confirm: true },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBe(auditDown);
      expect(session.endSession).toHaveBeenCalled();
    });
  });
});
