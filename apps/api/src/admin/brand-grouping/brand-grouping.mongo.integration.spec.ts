import { randomUUID } from 'node:crypto';

import mongoose, { type ClientSession, type Connection, Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { BrandGrouping, BrandGroupingSchema } from './brand-grouping.schema';
import { BrandGroupingService } from './brand-grouping.service';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const RACES = 5;

/**
 * Lets two units reach their last step before either commits, so both have
 * done every write first. It gives up after `ms`: a unit that is blocked by
 * the other's write conflict never arrives, and the waiting one must commit.
 */
function rendezvous(parties: number, ms: number) {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived >= parties) release();
    await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
  };
}

/**
 * #3112 (the second #2935 finding) against a real replica set: grouping
 * writes run in real transactions, and two of them racing must never leave a
 * link pointing at a brand that no longer exists, nor group a link twice.
 *
 * The integrity stub runs each unit in a plain transaction, without the
 * category-integrity fence document that production also writes, so the
 * service's own writes are what has to keep it safe.
 */
describeWithMongo('brand grouping real-Mongo concurrency (#3112)', () => {
  let connection: Connection;
  let service: BrandGroupingService;
  let gate: () => Promise<void>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_grouping_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    const offerModel = connection.model(Offer.name, OfferSchema);
    const brandModel = connection.model(Brand.name, BrandSchema);
    const groupingModel = connection.model(
      BrandGrouping.name,
      BrandGroupingSchema,
    );
    const routeModel = connection.model(BrandRoute.name, BrandRouteSchema);
    // Collections exist before any transaction, as they do in production.
    for (const model of [offerModel, brandModel, groupingModel, routeModel]) {
      await model.createCollection();
    }
    await brandModel.syncIndexes();
    await groupingModel.syncIndexes();

    const integrity = {
      withNormalWrite: ({ enforced }: { enforced: () => Promise<unknown> }) =>
        enforced(),
      withIntegrityMutation: async <T>(
        writer: (session: ClientSession) => Promise<T>,
      ): Promise<T> => {
        const session = await connection.startSession();
        let result: T | undefined;
        try {
          await session.withTransaction(async () => {
            result = await writer(session);
          });
        } finally {
          await session.endSession();
        }
        return result as T;
      },
    };
    service = new BrandGroupingService(
      offerModel as never,
      brandModel as never,
      groupingModel as never,
      routeModel as never,
      integrity as never,
      { touchAttachInSession: async () => ({ tracked: false }) } as never,
      { appendRequired: () => gate() } as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(() => {
    gate = rendezvous(2, 1_500);
  });

  const db = () => connection.db!;

  let nextOfferId = 1;
  function link(name: string, brandId: Types.ObjectId | null = null) {
    return {
      _id: new Types.ObjectId(),
      offer_id: nextOfferId++,
      offer_name: name,
      source: 'involve',
      countries_iso: ['TH'],
      commission_store: 1,
      ...(brandId ? { brand_id: brandId } : {}),
    };
  }

  /** Every link that names a brand names one that exists. */
  async function danglingLinks(ids: Types.ObjectId[]): Promise<string[]> {
    const rows = await db()
      .collection('offers')
      .find({ _id: { $in: ids }, brand_id: { $ne: null } })
      .toArray();
    const out: string[] = [];
    for (const row of rows) {
      const brand = await db()
        .collection('brands')
        .findOne({ _id: row.brand_id });
      if (!brand) out.push(String(row._id));
    }
    return out;
  }

  it('given an Undo removing the brand it created while an Apply joins a link into it > then no link is left pointing at a removed brand', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const brandId = new Types.ObjectId();
      const slug = `shopee_${race}_${randomUUID().slice(0, 8)}`;
      const grouped = [
        link('Shopee TH - CPS', brandId),
        link('Shopee KOL', brandId),
      ];
      const joining = link('Shopee Mall');
      await db()
        .collection('brands')
        .insertOne({
          _id: brandId,
          brand_name: `Shopee ${race}`,
          brand_slug: slug,
          default_country: 'TH',
          is_global: false,
        });
      await db()
        .collection('offers')
        .insertMany([...grouped, joining]);
      const groupingId = new Types.ObjectId();
      await db()
        .collection('brand_groupings')
        .insertOne({
          _id: groupingId,
          request_id: `req-undo-${race}-${randomUUID().slice(0, 8)}`,
          payload_hash: 'x',
          country: 'TH',
          brand_id: brandId,
          brand_created: true,
          links: grouped.map((g) => ({
            offer_id: g._id,
            before_brand_id: null,
          })),
          brand_before: null,
          brand_after: { brand_name: `Shopee ${race}`, brand_slug: slug },
          status: 'applied',
          applied_by: ACTOR,
          applied_at: new Date(),
        });

      const [undo, apply] = await Promise.allSettled([
        service.undo(String(groupingId), HQ_ACCESS, ACTOR),
        service.apply(
          {
            country: 'TH',
            offer_ids: [String(joining._id)],
            brand_id: String(brandId),
            request_id: `req-join-${race}-${randomUUID().slice(0, 8)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      expect(undo.status).toBe('fulfilled');
      await expect(
        danglingLinks([...grouped, joining].map((l) => l._id)),
      ).resolves.toEqual([]);
      const brandLeft = await db()
        .collection('brands')
        .findOne({ _id: brandId });
      const joined = await db()
        .collection('offers')
        .findOne({ _id: joining._id });
      if (apply.status === 'fulfilled') {
        // Apply won: the brand keeps the new link, and Undo says why.
        expect(brandLeft).not.toBeNull();
        expect(String(joined?.brand_id)).toBe(String(brandId));
      } else {
        // Undo won: the brand is gone and the link stayed loose.
        expect(brandLeft).toBeNull();
        expect(joined?.brand_id ?? null).toBeNull();
      }
    }
  }, 60_000);

  it('given a brand delete (switch-off) racing an Apply that joins a link into that brand > then no live link is left in the switched-off brand', async () => {
    /** The admin brand delete's transaction: switch the brand and its links off. */
    async function switchOff(brandId: Types.ObjectId) {
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          await db()
            .collection('brands')
            .updateOne(
              { _id: brandId },
              { $set: { disabled: true } },
              { session },
            );
          await db()
            .collection('offers')
            .updateMany(
              { brand_id: brandId },
              { $set: { disabled: true } },
              { session },
            );
          await gate();
        });
      } finally {
        await session.endSession();
      }
    }

    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const brandId = new Types.ObjectId();
      await db()
        .collection('brands')
        .insertOne({
          _id: brandId,
          brand_name: `Lazada off ${race}`,
          brand_slug: `lazada_off_${race}_${randomUUID().slice(0, 8)}`,
          default_country: 'TH',
          is_global: false,
          disabled: false,
        });
      const member = link('Lazada TH - CPS', brandId);
      const joining = link('Lazada KOL');
      await db().collection('offers').insertMany([member, joining]);

      const [deleted, apply] = await Promise.allSettled([
        switchOff(brandId),
        service.apply(
          {
            country: 'TH',
            offer_ids: [String(joining._id)],
            brand_id: String(brandId),
            request_id: `req-off-${race}-${randomUUID().slice(0, 8)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      expect(deleted.status).toBe('fulfilled');
      // Whichever committed first, the brand ends switched off with every
      // one of its links switched off too.
      await expect(
        db()
          .collection('offers')
          .countDocuments({ brand_id: brandId, disabled: { $ne: true } }),
      ).resolves.toBe(0);
      const joined = await db()
        .collection('offers')
        .findOne({ _id: joining._id });
      if (apply.status === 'rejected') {
        expect(String(apply.reason?.message)).toContain(
          'was deleted or switched off while you were grouping',
        );
        expect(joined?.brand_id ?? null).toBeNull();
      } else {
        expect(String(joined?.brand_id)).toBe(String(brandId));
      }
    }
  }, 60_000);

  it('given two Applies grouping the same links into different brands at once > then exactly one wins and every link is in its brand', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const existingId = new Types.ObjectId();
      await db()
        .collection('brands')
        .insertOne({
          _id: existingId,
          brand_name: `Lazada ${race}`,
          brand_slug: `lazada_${race}_${randomUUID().slice(0, 8)}`,
          default_country: 'TH',
          is_global: false,
        });
      const links = [link('Lazada TH - CPS'), link('Lazada KOL')];
      await db().collection('offers').insertMany(links);
      const ids = links.map((l) => String(l._id));
      const newName = `LazMall ${race} ${randomUUID().slice(0, 8)}`;

      const results = await Promise.allSettled([
        service.apply(
          {
            country: 'TH',
            offer_ids: ids,
            brand_name: newName,
            request_id: `req-new-${race}-${randomUUID().slice(0, 8)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
        service.apply(
          {
            country: 'TH',
            offer_ids: ids,
            brand_id: String(existingId),
            request_id: `req-old-${race}-${randomUUID().slice(0, 8)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      const won = results.filter((r) => r.status === 'fulfilled');
      expect(won).toHaveLength(1);
      const winner = (
        won[0] as PromiseFulfilledResult<{ grouping: { brand_id: string } }>
      ).value.grouping.brand_id;
      const rows = await db()
        .collection('offers')
        .find({ _id: { $in: links.map((l) => l._id) } })
        .toArray();
      expect(rows.map((r) => String(r.brand_id))).toEqual([winner, winner]);
      await expect(
        db()
          .collection('brand_groupings')
          .countDocuments({
            'links.offer_id': { $in: links.map((l) => l._id) },
          }),
      ).resolves.toBe(1);
      if (winner === String(existingId)) {
        // The losing new brand was rolled back with its transaction.
        await expect(
          db().collection('brands').countDocuments({ brand_name: newName }),
        ).resolves.toBe(0);
      }
      await expect(danglingLinks(links.map((l) => l._id))).resolves.toEqual([]);
    }
  }, 60_000);

  describe('moving links between brands (#2875 slice B)', () => {
    async function brand(name: string) {
      const _id = new Types.ObjectId();
      await db()
        .collection('brands')
        .insertOne({
          _id,
          brand_name: name,
          brand_slug: `${name.toLowerCase().replace(/\W+/g, '_')}_${randomUUID().slice(0, 8)}`,
          default_country: 'TH',
          is_global: false,
          disabled: false,
        });
      return _id;
    }

    /** Previews, then applies with the approved plan, as the admin does. */
    async function move(offerIds: Types.ObjectId[], brandId: Types.ObjectId) {
      const input = {
        country: 'TH',
        offer_ids: offerIds.map(String),
        brand_id: String(brandId),
      };
      const preview = await service.preview(input, HQ_ACCESS);
      return () =>
        service.apply(
          {
            ...input,
            request_id: `req-move-${randomUUID()}`,
            plan_hash: preview.plan_hash,
          },
          HQ_ACCESS,
          ACTOR,
        );
    }

    it('given two Applies moving the same link out of a brand into different brands at once > then exactly one wins and the brand it left is untouched', async () => {
      for (let race = 0; race < RACES; race += 1) {
        gate = rendezvous(2, 1_500);
        const mall = await brand(`Shopee Mall ${race}`);
        const [shopee, lazada] = [
          await brand(`Shopee ${race}`),
          await brand(`Lazada ${race}`),
        ];
        const moving = link('Shopee Mall TH - CPS', mall);
        const staying = link('Shopee Mall TH (KOL)', mall);
        await db().collection('offers').insertMany([moving, staying]);
        const mallBefore = await db()
          .collection('brands')
          .findOne({ _id: mall });

        const applies = [
          await move([moving._id], shopee),
          await move([moving._id], lazada),
        ];
        const results = await Promise.allSettled(applies.map((a) => a()));

        const won = results.filter((r) => r.status === 'fulfilled');
        expect(won).toHaveLength(1);
        const winner = (
          won[0] as PromiseFulfilledResult<{ grouping: { brand_id: string } }>
        ).value.grouping.brand_id;
        const row = await db()
          .collection('offers')
          .findOne({ _id: moving._id });
        expect(String(row?.brand_id)).toBe(winner);
        await expect(
          db()
            .collection('brand_groupings')
            .countDocuments({ 'links.offer_id': moving._id }),
        ).resolves.toBe(1);
        // The brand it left is never written: same document, other link kept.
        await expect(
          db().collection('brands').findOne({ _id: mall }),
        ).resolves.toEqual(mallBefore);
        const kept = await db()
          .collection('offers')
          .findOne({ _id: staying._id });
        expect(String(kept?.brand_id)).toBe(String(mall));
      }
    }, 60_000);

    it('given a move is undone > then the link is back in its brand and that brand is exactly as it was', async () => {
      gate = rendezvous(1, 0);
      const mall = await brand('Shopee Mall undo');
      const shopee = await brand('Shopee undo');
      const moving = link('Shopee Mall TH - CPS', mall);
      await db().collection('offers').insertOne(moving);
      await db()
        .collection('brands')
        .updateOne(
          { _id: mall },
          { $set: { main_links: [{ country: 'TH', offer_id: moving._id }] } },
        );
      const mallBefore = await db().collection('brands').findOne({ _id: mall });

      const { grouping } = await (await move([moving._id], shopee))();
      gate = rendezvous(1, 0);
      const undone = await service.undo(grouping._id, HQ_ACCESS, ACTOR);

      expect(undone.grouping.undo_result).toMatchObject({
        reverted: [String(moving._id)],
        skipped: [],
      });
      const row = await db().collection('offers').findOne({ _id: moving._id });
      expect(String(row?.brand_id)).toBe(String(mall));
      // Only the existence check's timestamp moves.
      const { updatedAt: _after, ...mallAfter } = (await db()
        .collection('brands')
        .findOne({ _id: mall }))!;
      const { updatedAt: _before, ...mallWas } = mallBefore!;
      expect(mallAfter).toEqual(mallWas);
    }, 30_000);

    it('given the brand a link left was deleted (switched off) before the Undo > then the link stays in the brand it joined and Undo says why', async () => {
      gate = rendezvous(1, 0);
      const mall = await brand('Shopee Mall deleted');
      const shopee = await brand('Shopee kept');
      const moving = link('Shopee Mall TH - CPS', mall);
      await db().collection('offers').insertOne(moving);

      const { grouping } = await (await move([moving._id], shopee))();
      // The admin's brand delete is a soft delete: the brand is switched off.
      await db()
        .collection('brands')
        .updateOne({ _id: mall }, { $set: { disabled: true } });
      gate = rendezvous(1, 0);
      const undone = await service.undo(grouping._id, HQ_ACCESS, ACTOR);

      expect(undone.grouping.undo_result).toMatchObject({
        reverted: [],
        skipped: [String(moving._id)],
        source_deleted: [String(moving._id)],
        notes: [
          '1 link stayed in Shopee kept because the brand it came from was deleted.',
        ],
      });
      const row = await db().collection('offers').findOne({ _id: moving._id });
      expect(String(row?.brand_id)).toBe(String(shopee));
    }, 30_000);

    it('given a grouping created a brand and a later one moved a link out of it > then undoing the first keeps the brand, and undoing the second puts the link back in it', async () => {
      const name = `Shopee new ${randomUUID().slice(0, 8)}`;
      const first = link('Shopee TH - CPS');
      const second = link('Shopee KOL');
      const lazada = await brand('Lazada later');
      await db().collection('offers').insertMany([first, second]);
      gate = rendezvous(1, 0);
      const created = await service.apply(
        {
          country: 'TH',
          offer_ids: [String(first._id), String(second._id)],
          brand_name: name,
          request_id: `req-created-${randomUUID()}`,
        },
        HQ_ACCESS,
        ACTOR,
      );
      const createdId = new Types.ObjectId(created.grouping.brand_id);
      gate = rendezvous(1, 0);
      const { grouping: later } = await (await move([first._id], lazada))();

      gate = rendezvous(1, 0);
      const undoFirst = await service.undo(
        created.grouping._id,
        HQ_ACCESS,
        ACTOR,
      );
      expect(undoFirst.grouping.undo_result).toMatchObject({
        reverted: [String(second._id)],
        skipped: [String(first._id)],
        brand_removed: false,
        notes: [
          'Another grouping moved links out of this brand, so it was kept. Undoing that grouping puts them back here.',
        ],
      });
      await expect(
        db().collection('brands').countDocuments({ _id: createdId }),
      ).resolves.toBe(1);

      gate = rendezvous(1, 0);
      const undoLater = await service.undo(later._id, HQ_ACCESS, ACTOR);
      expect(undoLater.grouping.undo_result).toMatchObject({
        reverted: [String(first._id)],
        skipped: [],
        source_deleted: [],
      });
      const row = await db().collection('offers').findOne({ _id: first._id });
      expect(String(row?.brand_id)).toBe(String(createdId));
    }, 30_000);
  });
});
