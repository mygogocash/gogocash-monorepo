import { randomUUID } from 'node:crypto';

import { HttpException, Logger } from '@nestjs/common';
import mongoose, { type ClientSession, type Connection, Types } from 'mongoose';

import { BrandService } from 'src/brand/brand.service';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoBrandGroupingAdapter } from './brand-grouping.mongo.adapter';
import { BrandGrouping, BrandGroupingSchema } from './brand-grouping.schema';
import { BrandGroupingService } from './brand-grouping.service';
import { MongoBrandJoinAdapter } from './brand-join.mongo.adapter';
import { BrandJoin, BrandJoinSchema } from './brand-join.schema';
import { BrandJoinService } from './brand-join.service';
import { MongoBrandReadAdapter } from '../../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../../brand/brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from '../../brand/brand-routes.mongo.adapter';
import { MongoBrandOpsAdapter } from '../../brand/brand-ops.mongo.adapter';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const RACES = 5;

/**
 * Lets two units reach their last step before either commits, so both have
 * done every write first. It gives up after `ms`: a unit that is blocked by
 * the other's write conflict never arrives, and the waiting one must commit
 * (brand grouping's real-Mongo spec does the same).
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

function codeOf(reason: unknown): unknown {
  if (!(reason instanceof HttpException)) return undefined;
  const body = reason.getResponse();
  return typeof body === 'object' ? (body as { code?: unknown }).code : body;
}

/**
 * #5486 slice C against a real replica set: the join, its record and its
 * activity row commit together or not at all; two joins of one link, a join
 * and a grouping, a join and Attach's guarded write, and an Undo and a
 * grouping never both win; and Undo puts the program back exactly as it was.
 *
 * The integrity stub runs each unit in a plain transaction, without the
 * category-integrity fence document production also writes, so the
 * services' own conditional writes are what has to keep it safe. The
 * activity stub writes a real row in the unit's session, then waits at the
 * rendezvous, so a rolled-back unit leaves no row.
 */
describeWithMongo('brand join real-Mongo (#5486 slice C)', () => {
  let connection: Connection;
  let joins: BrandJoinService;
  let groupings: BrandGroupingService;
  /**
   * A join whose campaign read is followed, before its write, by another
   * writer's change to the row (`afterCampaignRead`), as a save or a route
   * edit landing between the two.
   */
  let racedJoins: BrandJoinService;
  /** #5549: the join before integrity v2: compensated writes, no transaction. */
  let legacyJoins: BrandJoinService;
  /** #5549: the real Attach and brand switch, in the same transactions. */
  let brands: BrandService;
  let previousIndexesReady: string | undefined;
  let afterCampaignRead: (
    rows: Array<{ _id: Types.ObjectId }>,
  ) => Promise<void>;
  /** #5549: Undo's program read, followed by another writer's change. */
  let afterProgramRead: () => Promise<void>;
  let gate: () => Promise<void>;
  let failActivity: boolean;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_join_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    const offerModel = connection.model(Offer.name, OfferSchema);
    const brandModel = connection.model(Brand.name, BrandSchema);
    const groupingModel = connection.model(
      BrandGrouping.name,
      BrandGroupingSchema,
    );
    const joinModel = connection.model(BrandJoin.name, BrandJoinSchema);
    const routeModel = connection.model(BrandRoute.name, BrandRouteSchema);
    const models = [
      offerModel,
      brandModel,
      groupingModel,
      joinModel,
      routeModel,
    ];
    // Collections and indexes exist before any transaction, as in production.
    for (const model of models) await model.createCollection();
    await Promise.all(models.map((model) => model.init()));
    await connection.db!.createCollection('activity_rows');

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
      // Brand grouping (#6402 Part 37) and the brand join (Part 38) run in
      // the token's transaction; the real BrandService below (Attach, the
      // brand delete and switch-off) still runs in the session one above.
      withIntegrityMutationWithTx: <T>(
        fn: (tx: TransactionToken) => Promise<T>,
      ): Promise<T> => new MongoTransactionAdapter(connection).run(fn),
    };
    const activity = {
      appendRequired: async (
        input: { action: string; metadata?: Record<string, unknown> },
        session?: ClientSession,
      ) => {
        await connection
          .db!.collection('activity_rows')
          .insertOne(
            { action: input.action, metadata: input.metadata ?? {} },
            { session },
          );
        if (failActivity) throw new Error('audit down');
        await gate();
      },
      appendRequiredInTx: async (
        input: { action: string; metadata?: Record<string, unknown> },
        tx: TransactionToken | null,
      ) => {
        const session = tx ? mongoSessionOf(tx) : undefined;
        await connection
          .db!.collection('activity_rows')
          .insertOne(
            { action: input.action, metadata: input.metadata ?? {} },
            { session },
          );
        if (failActivity) throw new Error('audit down');
        await gate();
      },
    };
    joins = new BrandJoinService(
      new MongoBrandJoinAdapter(
        offerModel as never,
        brandModel as never,
        joinModel as never,
        routeModel as never,
      ),
      integrity as never,
      activity as never,
    );
    const racedOfferModel = new Proxy(offerModel, {
      get(target, prop, receiver) {
        if (prop === 'findById') {
          return (id: unknown) => {
            const query = target.findById(id);
            const exec = query.exec.bind(query);
            query.exec = (async () => {
              const row = await exec();
              const hook = afterProgramRead;
              afterProgramRead = async () => undefined;
              await hook();
              return row;
            }) as never;
            return query;
          };
        }
        if (prop !== 'find') return Reflect.get(target, prop, receiver);
        return (filter: Record<string, unknown>) => {
          const query = target.find(filter);
          if (!('offer_id' in filter)) return query;
          const exec = query.exec.bind(query);
          query.exec = (async () => {
            const rows = (await exec()) as unknown as Array<{
              _id: Types.ObjectId;
            }>;
            await afterCampaignRead(rows);
            return rows;
          }) as never;
          return query;
        };
      },
    });
    // The adapter holds the raced offer model, so its campaign and program
    // reads keep the hooks above.
    racedJoins = new BrandJoinService(
      new MongoBrandJoinAdapter(
        racedOfferModel as never,
        brandModel as never,
        joinModel as never,
        routeModel as never,
      ),
      integrity as never,
      activity as never,
    );
    groupings = new BrandGroupingService(
      new MongoBrandGroupingAdapter(
        offerModel as never,
        brandModel as never,
        groupingModel as never,
        routeModel as never,
      ),
      integrity as never,
      { touchAttachInSession: async () => ({ tracked: false }) } as never,
      activity as never,
    );
    legacyJoins = new BrandJoinService(
      new MongoBrandJoinAdapter(
        offerModel as never,
        brandModel as never,
        joinModel as never,
        routeModel as never,
      ),
      {
        withNormalWrite: ({ legacy }: { legacy: () => Promise<unknown> }) =>
          legacy(),
      } as never,
      activity as never,
    );
    // Attach is gated on the route index migration.
    previousIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
    const unused = {} as never;
    brands = new BrandService(
      unused, // CatalogService
      integrity as never,
      unused, // PolicyMediaAssetRegistryService
      unused, // PolicyMediaWriteService
      {
        append: activity.appendRequired,
        appendRequired: activity.appendRequired,
      } as never,
      unused, // AffiliateProviderRegistry
      // Going live needs a rules record; this spec is not about rules.
      { assertGoLiveAllowed: async () => undefined } as never,
      undefined, // BrandCategoryResolver
      // #6464 Part 4: the guards read through the port, over the same models.
      new MongoBrandReadAdapter(
        brandModel as never,
        offerModel as never,
        unused, // FeeRate
        routeModel as never,
      ),
      // #6464 Part 5: the brand create and media writes, over the same model.
      new MongoBrandWriteAdapter(brandModel as never),
      // #6464 Part 8: the route write path, over the same models.
      new MongoBrandRoutesAdapter(
        routeModel as never,
        brandModel as never,
        offerModel as never,
      ),
      new MongoBrandOpsAdapter(
        brandModel as never,
        offerModel as never,
        unused, // AffiliateProductImport
        unused, // CatalogProduct
        unused, // FeeRate
        groupingModel as never,
      ),
    );
  });

  afterAll(async () => {
    if (previousIndexesReady === undefined) {
      delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    } else {
      process.env.BRAND_AFFILIATE_INDEXES_READY = previousIndexesReady;
    }
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(() => {
    gate = rendezvous(2, 1_500);
    failActivity = false;
    afterCampaignRead = async () => undefined;
    afterProgramRead = async () => undefined;
  });

  const db = () => connection.db!;
  let nextOfferId = 70_000;

  /** A brand that is on, in Thailand. */
  async function brand(name: string): Promise<Types.ObjectId> {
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

  /** A synced Involve campaign row no brand holds yet, pending and hidden. */
  async function program(countries: string[] = ['TH'], more = {}) {
    const row = {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: nextOfferId++,
      offer_name: 'Shopee - CPS',
      countries: countries.join(', '),
      countries_iso: countries,
      status: 'pending_review',
      disabled: true,
      commission_store: 4.2,
      max_cap: 120,
      currency: 'THB',
      categories: 'Marketplace',
      tracking_link: 'https://invl.me/cl007208',
      // Attach puts it live, which needs the cashback answer.
      cashback_allowed: true,
      ...more,
    };
    await db().collection('offers').insertOne(row);
    return row;
  }

  /**
   * #5549: Involve's legacy row of the same campaign: no source, the same
   * offer id, made after the synced row (so the synced row is the one Find,
   * the brand match and the join read first).
   */
  async function legacyDuplicate(
    of: { offer_id: number },
    order: 'newer' | 'older' = 'newer',
  ) {
    // An older row: an id made an hour earlier (time first, then unique).
    const fresh = new Types.ObjectId().toHexString();
    const older = (Math.floor(Date.now() / 1000) - 3_600)
      .toString(16)
      .padStart(8, '0');
    const row = {
      _id:
        order === 'newer'
          ? new Types.ObjectId()
          : new Types.ObjectId(`${older}${fresh.slice(8)}`),
      offer_id: of.offer_id,
      offer_name: 'Shopee - CPS',
      countries: 'TH',
      countries_iso: ['TH'],
      status: 'pending_review',
      disabled: true,
      tracking_link: 'https://invl.me/cl007208',
    };
    await db().collection('offers').insertOne(row);
    return row;
  }

  /** The real managed Attach of a synced row to a brand, in Thailand. */
  const attach = (rowId: Types.ObjectId, brandId: Types.ObjectId) =>
    brands.attachIntegration(
      String(brandId),
      {
        source: 'involve',
        sync_mode: 'managed',
        integration_id: String(rowId),
        countries: ['TH'],
      } as never,
      ACTOR,
    );

  /** A grouping of rows into an existing brand, previewed then applied. */
  async function group(rowIds: Types.ObjectId[], brandId: Types.ObjectId) {
    const move = {
      country: 'TH',
      offer_ids: rowIds.map(String),
      brand_id: String(brandId),
    };
    const { plan_hash } = await groupings.preview(move, HQ_ACCESS);
    return groupings.apply(
      { ...move, plan_hash, request_id: `group-${randomUUID().slice(0, 12)}` },
      HQ_ACCESS,
      ACTOR,
    );
  }

  const joinBody = (
    row: { offer_id: number },
    brandId: Types.ObjectId,
    countries: string[] = ['TH'],
    requestId = `join-${randomUUID()}`,
  ) => ({
    partner: 'involve' as const,
    campaign_id: String(row.offer_id),
    picks: countries.map((country) => ({
      country,
      brand_id: String(brandId),
    })),
    request_id: requestId,
  });

  const offer = (id: Types.ObjectId) =>
    db().collection('offers').findOne({ _id: id });
  const joinsOf = (id: Types.ObjectId) =>
    db().collection('brand_joins').find({ program_id: id }).toArray();
  const activityOf = (id: Types.ObjectId) =>
    db()
      .collection('activity_rows')
      .find({ 'metadata.program_id': String(id) })
      .toArray();

  it('given the activity row cannot be written > then no brand, record or row is left; given it can > then all three are', async () => {
    const shopee = await brand('Shopee');
    const row = await program(['TH', 'SG', 'MY']);
    const before = await offer(row._id);

    failActivity = true;
    await expect(
      joins.join(joinBody(row, shopee, ['TH', 'SG', 'MY']), HQ_ACCESS, ACTOR),
    ).rejects.toThrow('audit down');
    expect(await offer(row._id)).toEqual(before);
    expect(await joinsOf(row._id)).toEqual([]);
    expect(await activityOf(row._id)).toEqual([]);

    failActivity = false;
    gate = async () => undefined;
    const result = await joins.join(
      joinBody(row, shopee, ['TH', 'SG', 'MY']),
      HQ_ACCESS,
      ACTOR,
    );

    const after = await offer(row._id);
    // Only brand_id (and Mongoose's updatedAt) changed: no rate, cap,
    // country, status or switch.
    const { brand_id, updatedAt, ...rest } = after!;
    expect(String(brand_id)).toBe(String(shopee));
    expect(updatedAt).toBeInstanceOf(Date);
    expect(rest).toEqual(before);
    expect(await joinsOf(row._id)).toHaveLength(1);
    expect((await activityOf(row._id)).map((a) => a.action)).toEqual([
      'brand.join.applied',
    ]);
    expect(result.join.countries).toEqual(['TH', 'SG', 'MY']);
  }, 30_000);

  it("given another campaign's join takes the request id between the read and the write > then the duplicate answers that winner (request id reused), and nothing of the loser is kept (#6402 Part 38)", async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee request taken');
    const lazada = await brand('Lazada request taken');
    const mine = await program(['TH']);
    const theirs = await program(['TH']);
    const requestId = `join-${randomUUID()}`;
    const before = await offer(mine._id);
    // After this join's own read of the request id and of its campaign, and
    // before its write: the winner's record holds the id, so the record this
    // join creates is a duplicate AND a winner is there to answer.
    afterCampaignRead = async () => {
      afterCampaignRead = async () => undefined;
      await joins.join(
        joinBody(theirs, lazada, ['TH'], requestId),
        HQ_ACCESS,
        ACTOR,
      );
    };

    const refused = await racedJoins
      .join(joinBody(mine, shopee, ['TH'], requestId), HQ_ACCESS, ACTOR)
      .catch((error: unknown) => error);

    expect(codeOf(refused)).toBe('BRAND_JOIN_REQUEST_REUSED');
    expect(await offer(mine._id)).toEqual(before);
    expect(await joinsOf(mine._id)).toEqual([]);
    expect(await activityOf(mine._id)).toEqual([]);
    expect(String((await offer(theirs._id))?.brand_id)).toBe(String(lazada));
  }, 30_000);

  it('given a program whose brand is null, not missing > then it is in no brand: it joins (#6402 Part 38)', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee null brand');
    const row = await program(['TH'], { brand_id: null });

    const result = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);

    expect(result.replayed).toBe(false);
    expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
    expect(await joinsOf(row._id)).toHaveLength(1);
  }, 30_000);

  it("given an Undo's activity row cannot be written > then the program keeps its brand, the record stays joined and no Undo row is left; given it can > then all three change (#6402 Part 38)", async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee undo rollback');
    const row = await program(['TH', 'SG']);
    const joined = await joins.join(
      joinBody(row, shopee, ['TH', 'SG']),
      HQ_ACCESS,
      ACTOR,
    );
    const joinedProgram = await offer(row._id);
    const [joinedRecord] = await joinsOf(row._id);
    expect(String(joinedProgram?.brand_id)).toBe(String(shopee));

    failActivity = true;
    await expect(
      joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
    ).rejects.toThrow('audit down');
    // The program write, the record's mark and the activity row were one
    // transaction: none of them is left.
    expect(await offer(row._id)).toEqual(joinedProgram);
    const [kept] = await joinsOf(row._id);
    expect(kept).toEqual(joinedRecord);
    expect(kept.status).toBe('joined');
    expect(kept.undone_at).toBeNull();
    expect((await activityOf(row._id)).map((a) => a.action)).toEqual([
      'brand.join.applied',
    ]);

    failActivity = false;
    await expect(
      joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
    ).resolves.toMatchObject({ replayed: false, join: { status: 'undone' } });
    expect(await offer(row._id)).not.toHaveProperty('brand_id');
    const [undone] = await joinsOf(row._id);
    expect(undone.status).toBe('undone');
    expect(undone.undone_at).toBeInstanceOf(Date);
    expect((await activityOf(row._id)).map((a) => a.action)).toEqual([
      'brand.join.applied',
      'brand.join.undone',
    ]);
  }, 30_000);

  it('given two joins of one link at once > then exactly one wins and the link is in that brand only', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee ${race}`);
      const lazada = await brand(`Lazada ${race}`);
      const row = await program();

      const results = await Promise.allSettled([
        joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
        joins.join(joinBody(row, lazada), HQ_ACCESS, ACTOR),
      ]);

      const won = results.filter((r) => r.status === 'fulfilled');
      const lost = results.filter((r) => r.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(['BRAND_JOIN_CHANGED', 'BRAND_JOIN_LINK_HELD']).toContain(
        codeOf((lost[0] as PromiseRejectedResult).reason),
      );
      const winner = (
        won[0] as PromiseFulfilledResult<{
          join: { brand_id: string };
        }>
      ).value.join.brand_id;
      expect(String((await offer(row._id))?.brand_id)).toBe(winner);
      const records = await joinsOf(row._id);
      expect(records.map((r) => String(r.brand_id))).toEqual([winner]);
      expect(await activityOf(row._id)).toHaveLength(1);
    }
  }, 60_000);

  it('given the same request id sent twice at once > then one join, and both answer the same undo id', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee twice ${race}`);
      const row = await program();
      const body = joinBody(row, shopee);

      const [a, b] = await Promise.all([
        joins.join(body, HQ_ACCESS, ACTOR),
        joins.join(body, HQ_ACCESS, ACTOR),
      ]);

      expect(a.join.undo_id).toBe(b.join.undo_id);
      expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
      expect(await joinsOf(row._id)).toHaveLength(1);
      expect(await activityOf(row._id)).toHaveLength(1);
    }
  }, 60_000);

  it('given a join and a grouping of the same link into another brand at once > then exactly one wins, with its own record', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee g ${race}`);
      const lazada = await brand(`Lazada g ${race}`);
      const row = await program();

      const [join, grouping] = await Promise.allSettled([
        joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
        groupings.apply(
          {
            country: 'TH',
            offer_ids: [String(row._id)],
            brand_id: String(lazada),
            request_id: `group-${randomUUID().slice(0, 12)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      expect(
        [join, grouping].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      const now = await offer(row._id);
      const applied = await db()
        .collection('brand_groupings')
        .find({ 'links.offer_id': row._id, status: 'applied' })
        .toArray();
      if (join.status === 'fulfilled') {
        expect(String(now?.brand_id)).toBe(String(shopee));
        expect(await joinsOf(row._id)).toHaveLength(1);
        expect(applied).toHaveLength(0);
      } else {
        expect(String(now?.brand_id)).toBe(String(lazada));
        expect(await joinsOf(row._id)).toHaveLength(0);
        expect(applied).toHaveLength(1);
      }
    }
  }, 60_000);

  it('given a join and the real Attach (BrandService) of the same link at once > then exactly one wins and nothing is lost', async () => {
    // #5549: driven through `BrandService.attachIntegration`, not a copy of
    // its filter; its activity entry waits at the rendezvous, as the join's.
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee a ${race}`);
      const lazada = await brand(`Lazada a ${race}`);
      const row = await program();

      const [join, attached] = await Promise.allSettled([
        joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
        attach(row._id, lazada),
      ]);

      expect(
        [join, attached].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      const now = await offer(row._id);
      if (join.status === 'fulfilled') {
        // The join's program as it left it: Attach wrote nothing.
        expect(String(now?.brand_id)).toBe(String(shopee));
        expect(now).toMatchObject({
          status: 'pending_review',
          disabled: true,
          offer_name: 'Shopee - CPS',
        });
        await expect(
          db()
            .collection('brand_routes')
            .countDocuments({ integration_id: row._id }),
        ).resolves.toBe(0);
      } else {
        expect(String(now?.brand_id)).toBe(String(lazada));
        expect(now).toMatchObject({
          status: 'approved',
          disabled: false,
          offer_name: `Lazada a ${race}`,
        });
        expect(await joinsOf(row._id)).toHaveLength(0);
        expect(await activityOf(row._id)).toEqual([]);
      }
    }
  }, 60_000);

  it('given a join nothing touched since > then Undo puts the program back exactly, and a second Undo answers it again', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee undo');
    const row = await program(['TH', 'SG']);
    const before = await offer(row._id);

    const joined = await joins.join(
      joinBody(row, shopee, ['TH', 'SG']),
      HQ_ACCESS,
      ACTOR,
    );
    const undone = await joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR);

    const after = await offer(row._id);
    const { updatedAt, ...rest } = after!;
    expect(updatedAt).toBeInstanceOf(Date);
    expect(rest).toEqual(before);
    expect(after).not.toHaveProperty('brand_id');
    expect(undone).toMatchObject({
      replayed: false,
      join: { status: 'undone', undo_id: joined.join.undo_id },
    });
    expect((await activityOf(row._id)).map((a) => a.action)).toEqual([
      'brand.join.applied',
      'brand.join.undone',
    ]);

    const again = await joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR);
    expect(again.replayed).toBe(true);
    expect(await activityOf(row._id)).toHaveLength(2);
    // The link is free again, so it can join (with a new request id).
    await expect(
      joins.join(joinBody(row, shopee, ['TH', 'SG']), HQ_ACCESS, ACTOR),
    ).resolves.toMatchObject({ replayed: false });
  }, 30_000);

  it('given a country added to the link between the read and the write > then nothing is joined (the write compares the countries as read)', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee vn');
    const row = await program(['TH']);
    afterCampaignRead = async () => {
      await db()
        .collection('offers')
        .updateOne(
          { _id: row._id },
          { $set: { countries: 'TH, VN', countries_iso: ['TH', 'VN'] } },
        );
    };

    const refused = await racedJoins
      .join(joinBody(row, shopee), HQ_ACCESS, ACTOR)
      .catch((error: unknown) => error);

    expect(codeOf(refused)).toBe('BRAND_JOIN_CHANGED');
    const now = await offer(row._id);
    expect(now).not.toHaveProperty('brand_id');
    expect(now?.countries_iso).toEqual(['TH', 'VN']);
    expect(await joinsOf(row._id)).toEqual([]);
    expect(await activityOf(row._id)).toEqual([]);

    // The same countries written again (no change) still join.
    afterCampaignRead = async () => undefined;
    await expect(
      racedJoins.join(joinBody(row, shopee, ['TH', 'VN']), HQ_ACCESS, ACTOR),
    ).resolves.toMatchObject({ replayed: false });
  }, 30_000);

  it('given the program went live since the join > then Undo refuses and changes nothing', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee live');
    const row = await program();
    const joined = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);
    await db()
      .collection('offers')
      .updateOne(
        { _id: row._id },
        { $set: { status: 'approved', disabled: false } },
      );
    const live = await offer(row._id);

    const refused = await joins
      .undo(joined.join.undo_id, HQ_ACCESS, ACTOR)
      .catch((error: unknown) => error);

    expect(codeOf(refused)).toBe('BRAND_JOIN_UNDO_CHANGED');
    expect(await offer(row._id)).toEqual(live);
    const [record] = await joinsOf(row._id);
    expect(record.status).toBe('joined');
    expect((await activityOf(row._id)).map((a) => a.action)).toEqual([
      'brand.join.applied',
    ]);
  }, 30_000);

  it('given an Undo and a grouping that moves the link to another brand at once > then exactly one wins', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = async () => undefined;
      const shopee = await brand(`Shopee m ${race}`);
      const lazada = await brand(`Lazada m ${race}`);
      const row = await program();
      const joined = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);
      const move = {
        country: 'TH',
        offer_ids: [String(row._id)],
        brand_id: String(lazada),
      };
      const { plan_hash } = await groupings.preview(move, HQ_ACCESS);

      gate = rendezvous(2, 1_500);
      const [undo, grouping] = await Promise.allSettled([
        joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
        groupings.apply(
          {
            ...move,
            plan_hash,
            request_id: `move-${randomUUID().slice(0, 12)}`,
          },
          HQ_ACCESS,
          ACTOR,
        ),
      ]);

      expect(
        [undo, grouping].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      const now = await offer(row._id);
      const [record] = await joinsOf(row._id);
      if (undo.status === 'fulfilled') {
        expect(now).not.toHaveProperty('brand_id');
        expect(record.status).toBe('undone');
      } else {
        expect(codeOf(undo.reason)).toBe('BRAND_JOIN_UNDO_CHANGED');
        expect(String(now?.brand_id)).toBe(String(lazada));
        expect(record.status).toBe('joined');
      }
    }
  }, 60_000);
  /* ---------- #5549 item 2: Involve's legacy duplicate row ---------- */

  it('given a join of the synced row > then grouping its legacy duplicate row into another brand is refused, and after Undo it is allowed (#5549)', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee dup');
    const lazada = await brand('Lazada dup');
    const row = await program();
    const duplicate = await legacyDuplicate(row);
    const joined = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);
    const duplicateBefore = await offer(duplicate._id);

    const preview = await groupings.preview(
      {
        country: 'TH',
        offer_ids: [String(duplicate._id)],
        brand_id: String(lazada),
      },
      HQ_ACCESS,
    );
    expect(preview.blockers).toEqual([
      expect.stringContaining('the same Involve campaign is in another brand'),
    ]);
    await expect(group([duplicate._id], lazada)).rejects.toMatchObject({
      status: 409,
    });
    // The campaign is in one brand only: the duplicate was not written.
    expect(await offer(duplicate._id)).toEqual(duplicateBefore);
    expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
    await expect(
      db()
        .collection('brand_groupings')
        .countDocuments({ 'links.offer_id': duplicate._id }),
    ).resolves.toBe(0);

    // Undo frees the synced row, so the duplicate may now be grouped.
    await joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR);
    await expect(group([duplicate._id], lazada)).resolves.toMatchObject({
      grouping: { brand_id: String(lazada) },
    });
    expect(String((await offer(duplicate._id))?.brand_id)).toBe(String(lazada));
    // And the join now refuses the campaign, as one of its rows is held.
    await expect(
      joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
    ).rejects.toMatchObject({ response: { code: 'BRAND_JOIN_LINK_HELD' } });
  }, 30_000);

  it('given both rows of the campaign grouped together > then they move as one (#5549)', async () => {
    gate = async () => undefined;
    const lazada = await brand('Lazada both');
    const row = await program();
    const duplicate = await legacyDuplicate(row);

    await group([row._id, duplicate._id], lazada);

    expect(String((await offer(row._id))?.brand_id)).toBe(String(lazada));
    expect(String((await offer(duplicate._id))?.brand_id)).toBe(String(lazada));
  }, 30_000);

  it.each(['newer', 'older'] as const)(
    'given a join of the campaign and a grouping of its other row into another brand at once, the legacy row %s > then exactly one wins and the campaign is never split (#5549)',
    async (order) => {
      for (let race = 0; race < RACES; race += 1) {
        gate = async () => undefined;
        const shopee = await brand(`Shopee dup race ${order} ${race}`);
        const lazada = await brand(`Lazada dup race ${order} ${race}`);
        const synced = await program();
        const legacy = await legacyDuplicate(synced, order);
        // The join takes the older row; the grouping moves the other one.
        const [row, duplicate] =
          order === 'newer' ? [synced, legacy] : [legacy, synced];
        const move = {
          country: 'TH',
          offer_ids: [String(duplicate._id)],
          brand_id: String(lazada),
        };
        const { plan_hash } = await groupings.preview(move, HQ_ACCESS);

        gate = rendezvous(2, 1_500);
        const [join, grouping] = await Promise.allSettled([
          joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
          groupings.apply(
            {
              ...move,
              plan_hash,
              request_id: `dup-${randomUUID().slice(0, 12)}`,
            },
            HQ_ACCESS,
            ACTOR,
          ),
        ]);

        expect(
          [join, grouping].filter((r) => r.status === 'fulfilled'),
        ).toHaveLength(1);
        const held = [
          (await offer(row._id))?.brand_id,
          (await offer(duplicate._id))?.brand_id,
        ].filter((id) => id !== undefined && id !== null);
        expect(held).toHaveLength(1);
        if (join.status === 'fulfilled') {
          expect(String(held[0])).toBe(String(shopee));
        } else {
          expect(String(held[0])).toBe(String(lazada));
          expect(await joinsOf(row._id)).toHaveLength(0);
        }
      }
    },
    60_000,
  );

  it('given the legacy duplicate row is in another brand > then the real Attach of the synced row is refused and writes nothing (#5549)', async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee attach dup');
    const lazada = await brand('Lazada attach dup');
    const row = await program();
    const duplicate = await legacyDuplicate(row);
    await group([duplicate._id], shopee);
    const before = await offer(row._id);

    await expect(attach(row._id, lazada)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('the same Involve campaign'),
    });
    expect(await offer(row._id)).toEqual(before);
    await expect(
      db()
        .collection('brand_routes')
        .countDocuments({ integration_id: row._id }),
    ).resolves.toBe(0);

    // Into the brand that holds the duplicate, Attach goes ahead.
    await attach(row._id, shopee);
    expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
  }, 30_000);

  /* ---------- #5549 item 3: join races and the legacy mode ---------- */

  it('given the real brand delete (BrandService.softDelete) racing a join into that brand > then exactly one wins: the join and a refused delete, or the delete and a refused join (#5549)', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee del ${race}`);
      // On, so a join that landed after the delete would be visible.
      const row = await program(['TH'], { disabled: false });

      const [deleted, join] = await Promise.allSettled([
        brands.softDelete(String(shopee), HQ_ACCESS, ACTOR),
        joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
      ]);

      expect(
        [deleted, join].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      const stored = await db().collection('brands').findOne({ _id: shopee });
      const now = await offer(row._id);
      if (join.status === 'fulfilled') {
        // The delete then saw a linked program and was refused (409).
        expect((deleted as PromiseRejectedResult).reason).toMatchObject({
          status: 409,
        });
        expect(stored?.disabled).toBe(false);
        expect(String(now?.brand_id)).toBe(String(shopee));
        expect(now?.disabled).toBe(false);
      } else {
        // The delete won. The join's write of the brand found it deleted
        // (BRAND_JOIN_CHANGED); a join that read the brand only after the
        // delete committed says so before writing (BRAND_JOIN_BRAND_NOT_FOUND).
        expect(['BRAND_JOIN_CHANGED', 'BRAND_JOIN_BRAND_NOT_FOUND']).toContain(
          codeOf(join.reason),
        );
        expect(stored?.disabled).toBe(true);
        expect(now).not.toHaveProperty('brand_id');
        expect(now?.disabled).toBe(false);
        expect(await joinsOf(row._id)).toEqual([]);
        expect(await activityOf(row._id)).toEqual([]);
      }
    }
  }, 60_000);

  it('given the real brand switch-off racing a join into that brand > then the switch-off names every live program, the joined one included when it won (#5549)', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = rendezvous(2, 1_500);
      const shopee = await brand(`Shopee off ${race}`);
      const row = await program(['TH'], { disabled: false });

      const [switched, join] = await Promise.allSettled([
        brands.switchBrand(
          String(shopee),
          { on: false, reason: 'Partner contract paused' },
          HQ_ACCESS,
          ACTOR,
        ),
        joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
      ]);

      expect(switched.status).toBe('fulfilled');
      const stored = await db().collection('brands').findOne({ _id: shopee });
      expect(stored?.disabled).toBe(true);
      await expect(
        db()
          .collection('offers')
          .countDocuments({ brand_id: shopee, disabled: { $ne: true } }),
      ).resolves.toBe(0);
      const now = await offer(row._id);
      const record = stored!.switched_off as { offer_ids: Types.ObjectId[] };
      const hidden = record.offer_ids.map(String);
      if (join.status === 'rejected') {
        expect([
          'BRAND_JOIN_CHANGED',
          'BRAND_JOIN_BRAND_SWITCHED_OFF',
        ]).toContain(codeOf(join.reason));
        expect(now).not.toHaveProperty('brand_id');
        expect(now?.disabled).toBe(false);
        expect(hidden).toEqual([]);
        expect(await joinsOf(row._id)).toEqual([]);
      } else {
        // Switching on again puts back exactly what the switch-off hid.
        expect(String(now?.brand_id)).toBe(String(shopee));
        expect(now?.disabled).toBe(true);
        expect(hidden).toEqual([String(row._id)]);
      }
    }
  }, 60_000);

  it('given two Undos of one join at once > then one undoes it, the other answers it, and one activity entry is written (#5549)', async () => {
    for (let race = 0; race < RACES; race += 1) {
      gate = async () => undefined;
      const shopee = await brand(`Shopee undo twice ${race}`);
      const row = await program();
      const before = await offer(row._id);
      const joined = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);

      gate = rendezvous(2, 1_500);
      const [a, b] = await Promise.all([
        joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
        joins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
      ]);

      expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
      expect(a.join).toEqual(b.join);
      expect(a.join.status).toBe('undone');
      const { updatedAt, ...rest } = (await offer(row._id))!;
      expect(updatedAt).toBeInstanceOf(Date);
      expect(rest).toEqual(before);
      expect((await activityOf(row._id)).map((x) => x.action)).toEqual([
        'brand.join.applied',
        'brand.join.undone',
      ]);
    }
  }, 60_000);

  describe('before integrity v2 (no transaction, compensated writes)', () => {
    it('given the activity entry cannot be written > then the join is put back: no brand, no record (#5549)', async () => {
      gate = async () => undefined;
      const shopee = await brand('Shopee legacy');
      const row = await program();
      const before = await offer(row._id);

      failActivity = true;
      await expect(
        legacyJoins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');
      const { updatedAt, ...rest } = (await offer(row._id))!;
      expect(updatedAt).toBeInstanceOf(Date);
      expect(rest).toEqual(before);
      expect(await joinsOf(row._id)).toEqual([]);

      failActivity = false;
      const joined = await legacyJoins.join(
        joinBody(row, shopee),
        HQ_ACCESS,
        ACTOR,
      );
      expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
      expect(await joinsOf(row._id)).toHaveLength(1);

      // Undo's activity entry fails: the program and the record go back.
      failActivity = true;
      await expect(
        legacyJoins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');
      expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
      const [kept] = await joinsOf(row._id);
      expect(kept.status).toBe('joined');
      expect(kept).not.toHaveProperty('undone_at');

      failActivity = false;
      await expect(
        legacyJoins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
      ).resolves.toMatchObject({ replayed: false, join: { status: 'undone' } });
      expect(await offer(row._id)).not.toHaveProperty('brand_id');
    }, 30_000);

    it('given the brand is switched off between the read and the write > then the program is put back and nothing is recorded (#5549)', async () => {
      gate = async () => undefined;
      const shopee = await brand('Shopee legacy off');
      const row = await program();
      const before = await offer(row._id);
      // Between the campaign read and the program write, as a delete would.
      const raced = new BrandJoinService(
        new MongoBrandJoinAdapter(
          connection.model(Offer.name) as never,
          connection.model(Brand.name) as never,
          connection.model(BrandJoin.name) as never,
          connection.model(BrandRoute.name) as never,
        ),
        {
          withNormalWrite: async ({
            legacy,
          }: {
            legacy: () => Promise<unknown>;
          }) => {
            await db()
              .collection('brands')
              .updateOne({ _id: shopee }, { $set: { disabled: true } });
            return legacy();
          },
        } as never,
        {
          appendRequiredInTx: async () => {
            throw new Error('no activity may be written');
          },
        } as never,
      );

      const refused = await raced
        .join(joinBody(row, shopee), HQ_ACCESS, ACTOR)
        .catch((error: unknown) => error);

      expect(codeOf(refused)).toBe('BRAND_JOIN_CHANGED');
      const { updatedAt, ...rest } = (await offer(row._id))!;
      expect(updatedAt).toBeInstanceOf(Date);
      expect(rest).toEqual(before);
      expect(await joinsOf(row._id)).toEqual([]);
    }, 30_000);
  });
  /* ---------- #5549 item 6: the join's fallback-mode leftovers ---------- */

  for (const stored of ['missing', 'empty'] as const) {
    it(`given countries_iso ${stored} (countries only in the text field) > then the join compares it as read: it joins, and a country added meanwhile refuses it (#5549)`, async () => {
      gate = async () => undefined;
      const shopee = await brand(`Shopee iso ${stored}`);
      const free = await program(['TH']);
      const raced = await program(['TH']);
      for (const row of [free, raced]) {
        await db()
          .collection('offers')
          .updateOne(
            { _id: row._id },
            stored === 'missing'
              ? { $unset: { countries_iso: 1 } }
              : { $set: { countries_iso: [] } },
          );
      }

      await expect(
        racedJoins.join(joinBody(free, shopee), HQ_ACCESS, ACTOR),
      ).resolves.toMatchObject({ join: { countries: ['TH'] } });
      expect(String((await offer(free._id))?.brand_id)).toBe(String(shopee));

      afterCampaignRead = async () => {
        await db()
          .collection('offers')
          .updateOne(
            { _id: raced._id },
            { $set: { countries_iso: ['TH', 'VN'] } },
          );
      };
      const refused = await racedJoins
        .join(joinBody(raced, shopee), HQ_ACCESS, ACTOR)
        .catch((error: unknown) => error);
      expect(codeOf(refused)).toBe('BRAND_JOIN_CHANGED');
      expect(await offer(raced._id)).not.toHaveProperty('brand_id');
      expect(await joinsOf(raced._id)).toEqual([]);
    }, 30_000);
  }

  it("given a country added to the program between Undo's read and its write > then the Undo refuses and the program stays joined (#5549)", async () => {
    gate = async () => undefined;
    const shopee = await brand('Shopee undo vn');
    const row = await program(['TH']);
    const joined = await joins.join(joinBody(row, shopee), HQ_ACCESS, ACTOR);
    afterProgramRead = async () => {
      await db()
        .collection('offers')
        .updateOne(
          { _id: row._id },
          { $set: { countries: 'TH, VN', countries_iso: ['TH', 'VN'] } },
        );
    };

    const refused = await racedJoins
      .undo(joined.join.undo_id, HQ_ACCESS, ACTOR)
      .catch((error: unknown) => error);

    expect(codeOf(refused)).toBe('BRAND_JOIN_UNDO_CHANGED');
    expect(String((await offer(row._id))?.brand_id)).toBe(String(shopee));
    const [record] = await joinsOf(row._id);
    expect(record.status).toBe('joined');

    // Read again, the Undo goes ahead.
    await expect(
      racedJoins.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
    ).resolves.toMatchObject({ replayed: false, join: { status: 'undone' } });
  }, 30_000);

  describe('before integrity v2: a put-back that matches nothing (#5549)', () => {
    /** A legacy join service whose activity entry approves the program, then fails. */
    function approvingThenFailing(action: string, programId: Types.ObjectId) {
      return new BrandJoinService(
        new MongoBrandJoinAdapter(
          connection.model(Offer.name) as never,
          connection.model(Brand.name) as never,
          connection.model(BrandJoin.name) as never,
          connection.model(BrandRoute.name) as never,
        ),
        {
          withNormalWrite: ({ legacy }: { legacy: () => Promise<unknown> }) =>
            legacy(),
        } as never,
        {
          appendRequiredInTx: async (input: { action: string }) => {
            if (input.action !== action) return;
            // Another admin approves the program meanwhile.
            await db()
              .collection('offers')
              .updateOne(
                { _id: programId },
                { $set: { status: 'approved', disabled: false } },
              );
            throw new Error('audit down');
          },
        } as never,
      );
    }

    it("given the program was approved before the join's put-back > then it stays in the brand, no record is kept, and the step is logged by its ids", async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const shopee = await brand('Shopee legacy approved');
        const row = await program();
        const service = approvingThenFailing('brand.join.applied', row._id);

        await expect(
          service.join(joinBody(row, shopee), HQ_ACCESS, ACTOR),
        ).rejects.toThrow('audit down');

        const now = await offer(row._id);
        expect(String(now?.brand_id)).toBe(String(shopee));
        expect(now?.status).toBe('approved');
        expect(await joinsOf(row._id)).toEqual([]);
        expect(warn.mock.calls.map(([m]) => String(m))).toEqual([
          `A put-back after a failed brand write matched nothing at join ${String(row._id)} into brand ${String(shopee)} (another writer changed it meanwhile); the write it undoes is left in place.`,
        ]);
      } finally {
        warn.mockRestore();
      }
    }, 30_000);

    it("given the program was approved before Undo's put-back > then the record stays undone, as the program is out of the brand", async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        gate = async () => undefined;
        const shopee = await brand('Shopee legacy undo approved');
        const row = await program();
        const joined = await legacyJoins.join(
          joinBody(row, shopee),
          HQ_ACCESS,
          ACTOR,
        );
        const service = approvingThenFailing('brand.join.undone', row._id);

        await expect(
          service.undo(joined.join.undo_id, HQ_ACCESS, ACTOR),
        ).rejects.toThrow('audit down');

        const now = await offer(row._id);
        expect(now).not.toHaveProperty('brand_id');
        expect(now?.status).toBe('approved');
        const [record] = await joinsOf(row._id);
        expect(record.status).toBe('undone');
        expect(warn).toHaveBeenCalledTimes(1);
      } finally {
        warn.mockRestore();
      }
    }, 30_000);
  });
  /* ---------- #5549 review: grouping Undo and legacy Attach ---------- */

  it.each(['in a transaction', 'before integrity v2 (compensated)'] as const)(
    'given D grouped into Y, then moved into X, then P grouped into X > then undoing the move refuses %s, naming the rows and brands and the ways out (#5549)',
    async (mode) => {
      gate = async () => undefined;
      const y = await brand(`Brand Y undo ${mode}`);
      const x = await brand(`Brand X undo ${mode}`);
      const p = await program();
      const d = await legacyDuplicate(p);

      await group([d._id], y);
      const moved = await group([d._id], x);
      await group([p._id], x);

      const service =
        mode === 'in a transaction'
          ? groupings
          : new BrandGroupingService(
              new MongoBrandGroupingAdapter(
                connection.model(Offer.name) as never,
                connection.model(Brand.name) as never,
                connection.model(BrandGrouping.name) as never,
                connection.model(BrandRoute.name) as never,
              ),
              {
                withNormalWrite: ({
                  legacy,
                }: {
                  legacy: () => Promise<unknown>;
                }) => legacy(),
              } as never,
              {
                touchAttachInSession: async () => ({ tracked: false }),
              } as never,
              { appendRequiredInTx: async () => undefined } as never,
            );
      const refused = await service
        .undo(moved.grouping._id, HQ_ACCESS, ACTOR)
        .catch((error: unknown) => error);

      expect(refused).toMatchObject({
        status: 409,
        response: {
          code: 'GROUPING_UNDO_SPLITS_CAMPAIGN',
          message:
            `Undoing this grouping would put link ${String(d._id)} back into brand ${String(y)}, ` +
            `while link ${String(p._id)} of the same Involve campaign is in brand ${String(x)}. ` +
            `Undo the later grouping that moved that link, or group both links into brand ${String(y)} together.`,
        },
      });
      expect(codeOf(refused)).toBe('GROUPING_UNDO_SPLITS_CAMPAIGN');
      // Nothing undone: D is back in X (compensated before integrity v2).
      expect(String((await offer(d._id))?.brand_id)).toBe(String(x));
      expect(String((await offer(p._id))?.brand_id)).toBe(String(x));
      const record = await db()
        .collection('brand_groupings')
        .findOne({ _id: new Types.ObjectId(moved.grouping._id) });
      expect(record?.status).toBe('applied');
      expect(record?.undo_result ?? null).toBeNull();
    },
    30_000,
  );

  it('given both rows moved together into X > then undoing that grouping puts both back in Y (#5549)', async () => {
    gate = async () => undefined;
    const y = await brand('Brand Y both undo');
    const x = await brand('Brand X both undo');
    const p = await program();
    const d = await legacyDuplicate(p);
    await group([p._id, d._id], y);
    const moved = await group([p._id, d._id], x);

    await groupings.undo(moved.grouping._id, HQ_ACCESS, ACTOR);

    expect(String((await offer(p._id))?.brand_id)).toBe(String(y));
    expect(String((await offer(d._id))?.brand_id)).toBe(String(y));
  }, 30_000);

  it("given legacy mode and a grouping that puts D in another brand between Attach's check and its write > then Attach puts P back and refuses (#5549)", async () => {
    gate = async () => undefined;
    const x = await brand('Brand X legacy attach');
    const other = await brand('Brand other legacy attach');
    const p = await program();
    const d = await legacyDuplicate(p);
    const before = await offer(p._id);
    const offerModel = connection.model(Offer.name);
    // The grouping lands between Attach's duplicate check and its write.
    const raced = new Proxy(offerModel, {
      get(target, prop, receiver) {
        if (prop !== 'findOneAndUpdate') {
          return Reflect.get(target, prop, receiver);
        }
        return async (...args: unknown[]) => {
          await db()
            .collection('offers')
            .updateOne({ _id: d._id }, { $set: { brand_id: other } });
          return (target.findOneAndUpdate as (...a: unknown[]) => unknown)(
            ...args,
          );
        };
      },
    });
    const unused = {} as never;
    const legacyBrands = new BrandService(
      unused,
      {
        withNormalWrite: ({ legacy }: { legacy: () => Promise<unknown> }) =>
          legacy(),
      } as never,
      unused,
      unused,
      {
        append: async () => undefined,
        appendRequired: async () => undefined,
      } as never,
      unused,
      { assertGoLiveAllowed: async () => undefined } as never,
      undefined,
      new MongoBrandReadAdapter(
        connection.model(Brand.name) as never,
        raced as never,
        unused,
        connection.model(BrandRoute.name) as never,
      ),
      // #6464 Part 5: the brand create and media writes, over the same model.
      new MongoBrandWriteAdapter(connection.model(Brand.name) as never),
      // #6464 Part 8: the route write path, over the same models.
      new MongoBrandRoutesAdapter(
        connection.model(BrandRoute.name) as never,
        connection.model(Brand.name) as never,
        raced as never,
      ),
      new MongoBrandOpsAdapter(
        connection.model(Brand.name) as never,
        raced as never,
        unused,
        unused,
        unused,
        connection.model(BrandGrouping.name) as never,
      ),
    );

    await expect(
      legacyBrands.attachIntegration(
        String(x),
        {
          source: 'involve',
          sync_mode: 'managed',
          integration_id: String(p._id),
          countries: ['TH'],
        } as never,
        ACTOR,
      ),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('the same Involve campaign'),
    });

    const { updatedAt, ...rest } = (await offer(p._id))!;
    expect(updatedAt).toBeInstanceOf(Date);
    const { updatedAt: _before, ...restBefore } = before!;
    expect(rest).toEqual(restBefore);
    await expect(
      db().collection('brand_routes').countDocuments({ integration_id: p._id }),
    ).resolves.toBe(0);
    expect(String((await offer(d._id))?.brand_id)).toBe(String(other));
  }, 30_000);
});
