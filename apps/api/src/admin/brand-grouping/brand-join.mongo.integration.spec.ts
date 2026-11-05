import { randomUUID } from 'node:crypto';

import { HttpException } from '@nestjs/common';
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
import { BrandJoin, BrandJoinSchema } from './brand-join.schema';
import { BrandJoinService } from './brand-join.service';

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
  let afterCampaignRead: (
    rows: Array<{ _id: Types.ObjectId }>,
  ) => Promise<void>;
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
    };
    joins = new BrandJoinService(
      offerModel as never,
      brandModel as never,
      joinModel as never,
      routeModel as never,
      integrity as never,
      activity as never,
    );
    const racedOfferModel = new Proxy(offerModel, {
      get(target, prop, receiver) {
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
    racedJoins = new BrandJoinService(
      racedOfferModel as never,
      brandModel as never,
      joinModel as never,
      routeModel as never,
      integrity as never,
      activity as never,
    );
    groupings = new BrandGroupingService(
      offerModel as never,
      brandModel as never,
      groupingModel as never,
      routeModel as never,
      integrity as never,
      { touchAttachInSession: async () => ({ tracked: false }) } as never,
      activity as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(() => {
    gate = rendezvous(2, 1_500);
    failActivity = false;
    afterCampaignRead = async () => undefined;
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
  async function program(countries: string[] = ['TH']) {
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
    };
    await db().collection('offers').insertOne(row);
    return row;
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

  it("given a join and Attach's guarded write of the same link at once > then exactly one wins and nothing is lost", async () => {
    /**
     * `BrandService.attachIntegrationInSession`'s write, in its own
     * transaction: it claims the row only while it is in no brand or
     * already in this one, and puts it live.
     */
    async function attach(rowId: Types.ObjectId, brandId: Types.ObjectId) {
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          const updated = await db()
            .collection('offers')
            .findOneAndUpdate(
              {
                _id: rowId,
                $or: [
                  { brand_id: { $exists: false } },
                  { brand_id: null },
                  { brand_id: brandId },
                ],
              },
              {
                $set: {
                  brand_id: brandId,
                  status: 'approved',
                  disabled: false,
                  offer_name: 'Lazada',
                },
              },
              { session, returnDocument: 'after' },
            );
          if (!updated) throw new Error('changed ownership');
          await gate();
        });
      } finally {
        await session.endSession();
      }
    }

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
      } else {
        expect(String(now?.brand_id)).toBe(String(lazada));
        expect(now?.status).toBe('approved');
        expect(await joinsOf(row._id)).toHaveLength(0);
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
});
