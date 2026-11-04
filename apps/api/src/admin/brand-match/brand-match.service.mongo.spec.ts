import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { brandNameKey, brandNameLookupPattern } from './brand-match.rule';
import { BrandMatchService } from './brand-match.service';

/**
 * #5486 slice B on a REAL MongoDB: the brand read's anchored,
 * case-insensitive pattern behaves in the server's regex engine as the rule
 * expects (spacing and punctuation between letters, no match mid-name), the
 * deleted brand is left out by the query itself, and the read uses the
 * `{ disabled, brand_name }` index rather than scanning the collection.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type AnyModel = Model<any>;

const id = () => new Types.ObjectId();

function stageNames(plan: unknown): string[] {
  const names: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.stage === 'string') names.push(record.stage);
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    }
  };
  walk(plan);
  return names;
}

describeLocalMongo(
  'BrandMatchService on a real MongoDB (#5486 slice B)',
  () => {
    jest.setTimeout(60_000);
    const database = `brand_match_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brandModel: AnyModel;
    let offerModel: AnyModel;
    let service: BrandMatchService;

    const shopee = id();
    const shopeeMall = id();
    const shopeeFood = id();
    const deletedShopee = id();
    const switchedOffShopee = id();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      if (connection.db.databaseName !== database) {
        throw new Error('refusing to run outside the throwaway database');
      }
      brandModel = connection.model(Brand.name, BrandSchema);
      offerModel = connection.model(Offer.name, OfferSchema);
      await brandModel.createCollection();
      await offerModel.createCollection();
      await brandModel.collection.createIndex({ disabled: 1, brand_name: 1 });
      await offerModel.collection.createIndex(
        { source: 1, offer_id: 1 },
        { unique: true },
      );
      await offerModel.collection.createIndex({ brand_id: 1 });

      const brand = (_id: Types.ObjectId, brand_name: string, more = {}) => ({
        _id,
        brand_name,
        brand_slug: `${brand_name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${String(_id)}`,
        description: '',
        disabled: false,
        ...more,
      });
      await brandModel.collection.insertMany([
        brand(shopee, 'Shopee', { logo: 'https://cdn.example/shopee.png' }),
        brand(shopeeMall, 'SHOPEE Mall'),
        brand(shopeeFood, 'Shopee-Food'),
        brand(id(), 'My Shopee'),
        brand(id(), 'Lazada'),
        brand(deletedShopee, 'Shopee', { disabled: true }),
        brand(switchedOffShopee, 'Shopee TH', {
          disabled: true,
          switched_off: {
            reason: 'Paused',
            by_id: 'admin-1',
            by: 'admin@gogocash.co',
            at: new Date('2026-11-01T00:00:00.000Z'),
            offer_ids: [],
          },
        }),
      ]);
      const program = (
        brand_id: Types.ObjectId,
        offer_id: number,
        more = {},
      ) => ({
        brand_id,
        source: 'involve',
        offer_id,
        merchant_id: offer_id,
        offer_name: `Program ${offer_id}`,
        countries_iso: ['TH'],
        merchant_domains: ['shopee.co.th'],
        ...more,
      });
      await offerModel.collection.insertMany([
        {
          source: 'involve',
          offer_id: 7208,
          merchant_id: 7208,
          offer_name: 'ShopeeFood - CPS',
          countries: 'Thailand',
          countries_iso: ['TH'],
          preview_url: 'https://shopee.co.th',
        },
        program(shopee, 1),
        program(shopee, 2, { source: 'accesstrade' }),
        program(shopeeMall, 3),
        program(shopeeFood, 4),
        program(deletedShopee, 5),
        program(switchedOffShopee, 6),
      ]);
      service = new BrandMatchService(offerModel as never, brandModel as never);
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    it('reads the matching brands with the real regex engine, deleted left out, switched off flagged', async () => {
      const answer = await service.match(
        { partner: 'involve', campaign_id: '7208', name: 'Shopee' },
        HQ_ACCESS,
      );
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.countries).toHaveLength(1);
      const th = answer.countries[0];
      if (!th.in_your_markets) throw new Error('TH must be in HQ markets');
      expect(
        th.candidates.map((c) => [
          c.brand_id,
          c.reason,
          c.recommended,
          c.programs_in_country,
          c.switched_off,
        ]),
      ).toEqual([
        [String(shopee), 'same_name_and_website', true, 2, false],
        [String(switchedOffShopee), 'same_name_and_website', false, 1, true],
        [String(shopeeMall), 'similar_name', false, 1, false],
        [String(shopeeFood), 'similar_name', false, 1, false],
      ]);
    });

    it("finds a spaced or hyphenated name for a compact one (the campaign's ShopeeFood)", async () => {
      const answer = await service.match(
        { partner: 'involve', campaign_id: '7208' },
        HQ_ACCESS,
      );
      if (answer.status !== 'matched') throw new Error(answer.status);
      expect(answer.from.name).toBe('ShopeeFood');
      const th = answer.countries[0];
      if (!th.in_your_markets) throw new Error('TH must be in HQ markets');
      expect(th.candidates.map((c) => [c.brand_id, c.reason])).toEqual([
        [String(shopeeFood), 'similar_name'],
      ]);
    });

    it('the brand read uses the { disabled, brand_name } index, never a collection scan', async () => {
      const pattern = brandNameLookupPattern(brandNameKey('Shopee'))!;
      const plan = await brandModel
        .find({
          brand_name: { $regex: pattern, $options: 'i' },
          $or: [
            { disabled: false },
            { disabled: true, switched_off: { $type: 'object' } },
          ],
        })
        .sort({ brand_name: 1 })
        .limit(50)
        .explain('queryPlanner');
      const stages = stageNames(plan);
      expect(stages).toContain('IXSCAN');
      expect(stages).not.toContain('COLLSCAN');
    });

    it('the campaign read uses the unique { source, offer_id } index', async () => {
      const plan = await offerModel
        .find({ source: { $in: ['involve', null] }, offer_id: 7208 })
        .limit(2)
        .explain('queryPlanner');
      const stages = stageNames(plan);
      expect(stages).toContain('IXSCAN');
      expect(stages).not.toContain('COLLSCAN');
      expect(JSON.stringify(plan)).toContain('source_1_offer_id_1');
    });
  },
);
