import mongoose, { type Connection, type Model } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoDiscoverSectionAdapter } from './discover-section.mongo.adapter';
import { DiscoverService } from './discover.service';
import {
  DiscoverSection,
  DiscoverSectionSchema,
  type DiscoverSectionDocument,
} from './schemas/discover-section.schema';

/**
 * #6557 Q1B-2 review. The old reorder wrote nothing when the order was
 * already current, and a hydrated item hid a legacy `_id`, so the activity
 * row named the offer. These run on a real MongoDB.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const T0 = new Date('2026-11-15T05:00:00.000Z');
const ACTOR = { id: 'admin-1', label: 'Ops' };

type Replacement = { filter: Record<string, unknown> };

function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function setsWholeItems(update: unknown): boolean {
  if (!update || typeof update !== 'object') return false;
  const set = (update as { $set?: { items?: unknown } }).$set;
  return Array.isArray(set?.items);
}

describeLocalMongo(
  'DiscoverService reorder and add on a real MongoDB (#6557 Q1B-2 review)',
  () => {
    jest.setTimeout(60_000);
    const database = `discover_service_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sections: Model<DiscoverSectionDocument>;
    let service: DiscoverService;
    let activity: { append: jest.Mock };
    const replacements: Replacement[] = [];
    let listener:
      | ((event: {
          commandName: string;
          command: Record<string, unknown>;
        }) => void)
      | undefined;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      sections = connection.model(
        DiscoverSection.name,
        DiscoverSectionSchema,
      ) as never;
      await sections.createCollection();
      await sections.createIndexes();
      const collectionName = sections.collection.name;
      listener = (event) => {
        if (event.commandName !== 'update') return;
        if (event.command.update !== collectionName) return;
        const updates = event.command.updates;
        if (!Array.isArray(updates)) return;
        for (const entry of updates) {
          if (!entry || typeof entry !== 'object') continue;
          const update = (entry as { u?: unknown }).u;
          if (!setsWholeItems(update)) continue;
          replacements.push({
            filter: plain((entry as { q?: unknown }).q) as Record<
              string,
              unknown
            >,
          });
        }
      };
      connection.getClient().on('commandStarted', listener);
      activity = { append: jest.fn().mockResolvedValue(undefined) };
      service = new DiscoverService(
        new MongoDiscoverSectionAdapter(sections),
        activity as unknown as AdminActivityService,
      );
    });

    afterAll(async () => {
      if (listener) connection?.getClient().off('commandStarted', listener);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      replacements.length = 0;
      activity.append.mockClear();
      await sections.deleteMany({});
    });

    async function insert(doc: Record<string, unknown>): Promise<void> {
      await sections.collection.insertOne({
        type: 'trending_offer',
        title: 'trending_offer',
        sort_order: 0,
        is_active: true,
        createdAt: T0,
        updatedAt: T0,
        ...doc,
      });
    }

    async function stored(): Promise<Record<string, unknown>> {
      const row = await sections.collection.findOne({ type: 'trending_offer' });
      if (!row) throw new Error('trending section missing');
      return row as Record<string, unknown>;
    }

    it('sends no update when the reorder repeats the current order', async () => {
      await insert({
        __v: 1,
        items: [
          { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
          { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
        ],
      });
      replacements.length = 0;

      await expect(
        service.reorderItems(
          'trending_offer',
          ['offer-a', 'offer-b'],
          undefined,
          ACTOR,
        ),
      ).resolves.toEqual({ success: true });

      expect(replacements).toEqual([]);
      const row = await stored();
      expect(row.__v).toBe(1);
      expect(row.updatedAt).toEqual(T0);
      expect(row.items).toEqual([
        { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
        { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('keeps a legacy item _id when that order is sent again', async () => {
      await insert({
        __v: 1,
        items: [
          {
            _id: 'trend-1',
            offer_id: 'offer-t1',
            custom_title: 'One',
            sort_order: 0,
          },
          {
            _id: 'trend-2',
            offer_id: 'offer-t2',
            custom_title: 'Two',
            sort_order: 1,
          },
        ],
      });
      replacements.length = 0;

      await expect(
        service.reorderItems(
          'trending_offer',
          ['offer-t1', 'offer-t2'],
          undefined,
          ACTOR,
        ),
      ).resolves.toEqual({ success: true });

      expect(replacements).toEqual([]);
      const row = await stored();
      expect(row.__v).toBe(1);
      expect(row.updatedAt).toEqual(T0);
      expect(row.items).toEqual([
        {
          _id: 'trend-1',
          offer_id: 'offer-t1',
          custom_title: 'One',
          sort_order: 0,
        },
        {
          _id: 'trend-2',
          offer_id: 'offer-t2',
          custom_title: 'Two',
          sort_order: 1,
        },
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('keeps an add that lands after the read of an unchanged order and answers success', async () => {
      await insert({
        __v: 1,
        items: [
          { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
          { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
        ],
      });
      const original = sections.findOne.bind(sections);
      let armed = true;
      const spy = jest
        .spyOn(sections, 'findOne')
        .mockImplementation((...args) => {
          const query = original(...(args as Parameters<typeof original>));
          if (!armed) return query;
          const originalThen = query.then.bind(query);
          query.then = ((onFulfilled, onRejected) =>
            originalThen(async (doc) => {
              if (armed && doc?._id) {
                armed = false;
                // The model type rejects this pushed item. It is the add that
                // lands between the read and the reorder.
                const injected = {
                  $push: {
                    items: {
                      offer_id: 'offer-new',
                      custom_title: 'New',
                      sort_order: 999,
                    },
                  },
                  $inc: { __v: 1 },
                };
                await sections.collection.updateOne(
                  { _id: doc._id },
                  injected as never,
                );
              }
              return onFulfilled ? onFulfilled(doc) : doc;
            }, onRejected)) as typeof query.then;
          return query;
        });
      replacements.length = 0;

      try {
        await expect(
          service.reorderItems(
            'trending_offer',
            ['offer-a', 'offer-b'],
            undefined,
            ACTOR,
          ),
        ).resolves.toEqual({ success: true });
      } finally {
        spy.mockRestore();
      }

      expect(replacements).toEqual([]);
      const row = await stored();
      expect(row.__v).toBe(2);
      expect(row.updatedAt).toEqual(T0);
      expect(row.items).toEqual([
        { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
        { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
        { offer_id: 'offer-new', custom_title: 'New', sort_order: 999 },
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('logs the offer id when the added offer is already held by a legacy item', async () => {
      await insert({
        __v: 0,
        items: [
          {
            _id: 'trend-1',
            offer_id: 'offer-t1',
            custom_title: 'One',
            sort_order: 0,
          },
          {
            _id: 'trend-2',
            offer_id: 'offer-t2',
            custom_title: 'Two',
            sort_order: 1,
          },
        ],
      });

      await service.addItem(
        'trending_offer',
        { offer_id: 'offer-t1', custom_title: 'dup' },
        undefined,
        ACTOR,
      );

      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'discover_item.added',
          entity_type: 'discover_item',
          entity_id: 'offer-t1',
        }),
      );
    });

    it('matches a section with no version on id alone and repairs the version', async () => {
      await insert({
        items: [
          { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
          { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
        ],
      });
      replacements.length = 0;

      await expect(
        service.reorderItems(
          'trending_offer',
          ['offer-b', 'offer-a'],
          undefined,
          ACTOR,
        ),
      ).resolves.toEqual({ success: true });

      expect(replacements).toHaveLength(1);
      expect(Object.keys(replacements[0].filter).sort()).toEqual(['_id']);
      const repaired = await stored();
      expect(repaired.__v).toBe(1);
      expect(activity.append).toHaveBeenCalledTimes(1);

      replacements.length = 0;
      await expect(
        service.reorderItems(
          'trending_offer',
          ['offer-a', 'offer-b'],
          undefined,
          ACTOR,
        ),
      ).resolves.toEqual({ success: true });
      expect(replacements).toHaveLength(1);
      // The repaired version is 1, so the next reorder filters on it.
      expect(String(replacements[0].filter.__v)).toBe('1');
      expect((await stored()).__v).toBe(2);
    });

    it('answers success and writes nothing for an unchanged order when the section has no version', async () => {
      await insert({
        items: [
          { offer_id: 'offer-a', custom_title: 'A', sort_order: 0 },
          { offer_id: 'offer-b', custom_title: 'B', sort_order: 1 },
        ],
      });
      replacements.length = 0;

      await expect(
        service.reorderItems(
          'trending_offer',
          ['offer-a', 'offer-b'],
          undefined,
          ACTOR,
        ),
      ).resolves.toEqual({ success: true });

      expect(replacements).toEqual([]);
      const row = await stored();
      expect(row).not.toHaveProperty('__v');
      expect(row.updatedAt).toEqual(T0);
      expect(activity.append).not.toHaveBeenCalled();
    });
  },
);
