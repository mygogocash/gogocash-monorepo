import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { brandNameKey } from './brand-match.rule';
import {
  MongoBrandMatchAdapter,
  brandMatchReads,
} from './brand-match.mongo.adapter';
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
    // #5486 slice B review: accented, punctuated and crowded names.
    const cafeAmazon = id();
    const theGioiDiDong = id();
    const lancome = id();
    const atHome = id();
    const zalora = id();
    const zaloraDecoys = Array.from({ length: 120 }, () => id());
    // #5549: a same name stored with market text, behind 120 close names.
    const bodyShopTh = id();
    const theDecoys = Array.from({ length: 120 }, () => id());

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
        brand(cafeAmazon, 'Café Amazon'),
        brand(theGioiDiDong, 'Thế Giới Di Động'),
        brand(lancome, '«LANCÔME»'),
        brand(atHome, '@Home'),
        // Lower case sorts after every "Zalora Mall NNN" in the index.
        brand(zalora, 'zalora'),
        ...zaloraDecoys.map((decoy, index) =>
          brand(decoy, `Zalora Mall ${String(index + 1).padStart(3, '0')}`),
        ),
        brand(bodyShopTh, 'The Body Shop TH'),
        // "The Aardvark NNN" sorts before "The Body Shop TH" in the index.
        ...theDecoys.map((decoy, index) =>
          brand(decoy, `The Aardvark ${String(index + 1).padStart(3, '0')}`),
        ),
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
        program(cafeAmazon, 7, { merchant_domains: ['cafe-amazon.com'] }),
        program(theGioiDiDong, 8, {
          merchant_domains: ['thegioididong.com'],
        }),
        program(lancome, 9, { merchant_domains: ['lancome.co.th'] }),
        program(atHome, 10, { merchant_domains: ['athome.co.th'] }),
        program(zalora, 11, { merchant_domains: ['zalora.co.th'] }),
        ...zaloraDecoys.map((decoy, index) =>
          program(decoy, 100 + index, { merchant_domains: ['zalora.co.th'] }),
        ),
        program(bodyShopTh, 12, { merchant_domains: ['thebodyshop.co.th'] }),
        ...theDecoys.map((decoy, index) =>
          program(decoy, 300 + index, {
            merchant_domains: ['thebodyshop.co.th'],
          }),
        ),
      ]);
      service = new BrandMatchService(
        new MongoBrandMatchAdapter(offerModel as never, brandModel as never),
      );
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

    /** The Thailand candidates for a typed name and website (Create new). */
    async function typed(name: string, website: string) {
      const answer = await service.match(
        {
          partner: 'involve',
          campaign_id: '7208',
          name,
          websites: [website],
        },
        HQ_ACCESS,
      );
      if (answer.status !== 'matched') throw new Error(answer.status);
      const th = answer.countries[0];
      if (!th.in_your_markets) throw new Error('TH must be in HQ markets');
      return th.candidates.map((c) => [c.brand_id, c.reason, c.recommended]);
    }

    it('reads a stored name with an accented first word, typed with or without the accent', async () => {
      for (const name of ['Cafe Amazon', 'Café Amazon', 'CAFÉ AMAZON']) {
        expect(await typed(name, 'cafe-amazon.com')).toEqual([
          [String(cafeAmazon), 'same_name_and_website', true],
        ]);
      }
      for (const name of ['The Gioi Di Đong', 'Thế Giới Di Động']) {
        expect(await typed(name, 'thegioididong.com')).toEqual([
          [String(theGioiDiDong), 'same_name_and_website', true],
        ]);
      }
    });

    it('reads a stored name that starts with punctuation or a symbol', async () => {
      expect(await typed('Lancome', 'lancome.co.th')).toEqual([
        [String(lancome), 'same_name_and_website', true],
      ]);
      expect(await typed('Home', 'athome.co.th')).toEqual([
        [String(atHome), 'same_name_and_website', true],
      ]);
    });

    it('a same-name brand is never cut by 120 close names that sort before it', async () => {
      const candidates = await typed('Zalora', 'zalora.co.th');
      expect(candidates[0]).toEqual([
        String(zalora),
        'same_name_and_website',
        true,
      ]);
      expect(candidates).toHaveLength(10);
    });

    it('a same name stored with market text ("The Body Shop TH") stays Recommended for a Thailand team behind 120 close names (#5549)', async () => {
      const thailandTeam = {
        scope: { kind: 'country' as const, countryCodes: ['TH'] },
        countrySet: ['TH'],
      };
      for (const access of [HQ_ACCESS, thailandTeam]) {
        const answer = await service.match(
          {
            partner: 'involve',
            campaign_id: '7208',
            name: 'The Body Shop',
            websites: ['thebodyshop.co.th'],
          },
          access,
        );
        if (answer.status !== 'matched') throw new Error(answer.status);
        const th = answer.countries[0];
        if (!th.in_your_markets) throw new Error('TH must be in the markets');
        expect(th.candidates[0]).toMatchObject({
          brand_id: String(bodyShopTh),
          name: 'The Body Shop TH',
          reason: 'same_name_and_website',
          recommended: true,
        });
      }
    });

    it("the service's own brand reads use the { disabled, brand_name } index, never a collection scan, accented key included", async () => {
      for (const name of ['Shopee', 'Thế Giới Di Động']) {
        const reads = brandMatchReads(brandNameKey(name));
        expect(reads).toHaveLength(2);
        for (const read of reads) {
          const plan = await brandModel
            .find(read.filter)
            .sort(read.sort)
            .limit(read.limit)
            .explain('queryPlanner');
          const stages = stageNames(plan);
          expect(stages).toContain('IXSCAN');
          expect(stages).not.toContain('COLLSCAN');
          expect(JSON.stringify(plan)).toContain('disabled_1_brand_name_1');
        }
      }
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
