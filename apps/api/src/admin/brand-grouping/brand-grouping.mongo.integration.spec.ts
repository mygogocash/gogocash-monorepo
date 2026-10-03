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
});
