import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  SHOP_LINK_INDEXES_NOT_READY,
  SHOP_LINK_REQUIRED_INDEXES,
} from './shop-link-index.migration';
import { ShopLinksXtraImportService } from './shop-links-xtra-import.service';
import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';

/** What `listIndexes` returns once `migrate:shop-link-indexes` has run. */
const READY_INDEXES = [
  { name: '_id_', key: { _id: 1 } },
  ...SHOP_LINK_REQUIRED_INDEXES.map((index) => ({
    name: index.name,
    key: { ...index.key },
    ...(index.unique ? { unique: true } : {}),
    ...(index.partialFilterExpression
      ? { partialFilterExpression: { ...index.partialFilterExpression } }
      : {}),
  })),
];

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
    indexes?: Record<string, unknown>[];
  } = {},
) {
  const sources = opts.sources ?? [];
  const existing = opts.existing ?? [];
  const shopLinkModel = {
    collection: {
      indexes: jest.fn().mockResolvedValue(opts.indexes ?? READY_INDEXES),
    },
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
  const recordedSessions: unknown[] = [];
  const activity = {
    appendRequiredInTx:
      opts.append ??
      jest.fn(async (_entry: unknown, tx: unknown) => {
        if (tx && typeof tx === 'object' && 'kind' in tx) {
          recordedSessions.push(mongoSessionOf(tx as never));
        }
      }),
  };
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  // #6402 Part 30: the service reads and writes through the port's MongoDB
  // adapter over the same stand-ins, and runs an apply in the transaction
  // port over the connection stand-in, whose runs the spy counts.
  const transactions = new MongoTransactionAdapter(connection as never);
  jest.spyOn(transactions, 'run');
  const service = new ShopLinksXtraImportService(
    new MongoShopLinksAdapter(
      shopLinkModel as never,
      offerModel as never,
      {} as never,
      involveShopModel as never,
    ),
    activity as never,
    transactions,
  );
  return {
    service,
    shopLinkModel,
    involveShopModel,
    offerModel,
    activity,
    session,
    transactions,
    recordedSessions,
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
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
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
      const {
        service,
        shopLinkModel,
        activity,
        session,
        transactions,
        recordedSessions,
      } = makeService({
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
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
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
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions[0]).toBe(session);
      expect(transactions.run).toHaveBeenCalledTimes(1);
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
      expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
    });

    // #3130: the Xtra feed carries a pre-minted partner link with no member
    // tag. The import reads only the shop page; the member-tagged mint makes
    // the tracking link when a customer taps.
    it("never reads or copies the feed's untagged trackingLink", async () => {
      const { service, involveShopModel, shopLinkModel, offerModel } =
        makeService({
          sources: [
            {
              ...xtraRow(1, 'alpha'),
              trackingLink: 'https://invl.me/untagged-alpha',
            },
            {
              ...xtraRow(2, 'beta'),
              shopLink: 'https://invl.me/untagged-beta',
            },
          ],
        });
      const preview = await service.preview({ country: 'TH' }, HQ_ACCESS);
      await service.apply(
        { country: 'TH', plan_hash: preview.plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );

      const [, projection] = involveShopModel.find.mock.calls[0] as unknown as [
        unknown,
        string,
      ];
      expect(projection.split(/\s+/)).not.toContain('trackingLink');
      const [, programmeFields] = offerModel.find.mock.calls[0] as unknown as [
        unknown,
        string,
      ];
      // #2874: the cashback-allowed flag is read, so the plan can skip a
      // programme the mint would refuse.
      expect(programmeFields.split(/\s+/)).toContain('cashback_allowed');
      expect(preview.skip).toEqual([
        expect.objectContaining({ involve_shop_id: 2, reason: 'invalid_link' }),
      ]);
      const [ops] = shopLinkModel.bulkWrite.mock.calls[0] as unknown as [
        Array<Record<string, any>>,
      ];
      expect(ops).toHaveLength(1);
      expect(JSON.stringify(ops)).not.toMatch(/invl\.me|trackingLink/);
      expect(ops[0].insertOne.document.shop_url).toBe(
        'https://shopee.co.th/alpha',
      );
    });

    it('given the unique indexes are missing > refuses before any write or audit', async () => {
      const { service, shopLinkModel, activity, transactions } = makeService({
        sources: [xtraRow(1, 'alpha')],
        indexes: [{ name: '_id_', key: { _id: 1 } }],
      });
      const { plan_hash } = await service.preview({ country: 'TH' }, HQ_ACCESS);

      const attempt = service.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );
      await expect(attempt).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(attempt).rejects.toThrow(SHOP_LINK_INDEXES_NOT_READY);
      expect(transactions.run).not.toHaveBeenCalled();
      expect(shopLinkModel.bulkWrite).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('given the same feed imported twice > the second run adds nothing', async () => {
      const first = makeService({ sources: [xtraRow(1, 'alpha')] });
      const { plan_hash } = await first.service.preview(
        { country: 'TH' },
        HQ_ACCESS,
      );
      await first.service.apply(
        { country: 'TH', plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );
      const [ops] = first.shopLinkModel.bulkWrite.mock.calls[0] as unknown as [
        Array<Record<string, any>>,
      ];
      const stored = {
        _id: new Types.ObjectId(),
        ...ops[0].insertOne.document,
      };

      const second = makeService({
        sources: [xtraRow(1, 'alpha')],
        existing: [stored],
      });
      const again = await second.service.preview({ country: 'TH' }, HQ_ACCESS);
      const result = await second.service.apply(
        { country: 'TH', plan_hash: again.plan_hash, confirm: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toMatchObject({ created: 0, updated: 0, skipped: 1 });
      expect(again.skipped_by_reason).toEqual({ unchanged: 1 });
      expect(second.shopLinkModel.bulkWrite).not.toHaveBeenCalled();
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
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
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
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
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
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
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
