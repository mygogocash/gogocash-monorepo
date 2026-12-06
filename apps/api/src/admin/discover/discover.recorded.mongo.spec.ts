import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { DiscoverController } from './discover.controller';
import { DISCOVER_SECTION_PORT_PROVIDER } from './discover-section.mongo.adapter';
import { DiscoverService } from './discover.service';
import {
  DiscoverSection,
  DiscoverSectionSchema,
} from './schemas/discover-section.schema';

/**
 * #6557 Q1B-1. Records what `admin/discover` answers, and which rows each
 * step changes, on the code before the data-access move. No other file reads
 * the discover-section collection (the only `DiscoverSection` model is this
 * module), so there is no public route to record beside these five.
 *
 * The version conflict is forced inside the reorder request: `findOne`
 * returns the section, then a second write directly against the collection
 * increments `__v` without touching `updatedAt`, and only then does `save()`
 * run. The in-memory document still carries the version it read, so the
 * save's filter matches nothing and the route answers 409. The bump touches
 * only `__v`, which the row effect ignores, so the conflict's stored rows
 * stay empty.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DiscoverSection.name, schema: DiscoverSectionSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [DiscoverController],
  providers: [
    DiscoverService,
    DISCOVER_SECTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class DiscoverRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HERO_ID = new Types.ObjectId('6557d1000000000000000001');
const TRENDING_ID = new Types.ObjectId('6557d1000000000000000002');
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

const caller: Record<string, unknown> = { ...RECORDED_HQ_ADMIN };

type SaveCommand = {
  collection: string;
  filter: unknown;
  update: unknown;
  upsert: boolean;
  multi: boolean;
};

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON for a command value. Session fields are never copied in. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { toBSON?: unknown }).toBSON === 'function'
  ) {
    const unboxed = (value as { toBSON(): unknown }).toBSON();
    if (unboxed !== value) return plain(unboxed);
  }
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

/**
 * The `update` commands a reorder `save()` sends: filter, update, and the
 * write options. `lsid`, `txnNumber` and the database name stay out.
 */
function sectionSaves(connection: () => Connection) {
  const seen: SaveCommand[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      const collection = connection().model(DiscoverSection.name).collection
        .collectionName;
      listener = (event) => {
        if (event.commandName !== 'update') return;
        if (event.command.update !== collection) return;
        const updates = event.command.updates;
        if (!Array.isArray(updates)) return;
        for (const entry of updates) {
          if (!entry || typeof entry !== 'object') continue;
          const update = (entry as { u?: unknown }).u;
          if (!setsWholeItems(update)) continue;
          const row = entry as {
            q?: unknown;
            upsert?: unknown;
            multi?: unknown;
          };
          seen.push({
            collection,
            filter: plain(row.q),
            update: plain(update),
            upsert: row.upsert === true,
            multi: row.multi === true,
          });
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/**
 * After this request's `findOne` resolves, increment the stored `__v` directly
 * on the collection (leaving `updatedAt` unchanged) before `save()` builds its
 * filter. The document returned to the service is left as it was read.
 */
async function bumpVersionAfterRead(
  model: Model<DiscoverSection>,
  run: () => Promise<void>,
): Promise<void> {
  const original = model.findOne.bind(model);
  let armed = true;
  const spy = jest.spyOn(model, 'findOne').mockImplementation((...args) => {
    const query = original(...(args as Parameters<typeof original>));
    if (!armed) return query;
    const originalThen = query.then.bind(query);
    query.then = ((onFulfilled, onRejected) =>
      originalThen(async (doc) => {
        if (armed && doc?._id) {
          armed = false;
          await model.collection.updateOne(
            { _id: doc._id },
            { $inc: { __v: 1 } },
          );
        }
        return onFulfilled ? onFulfilled(doc) : doc;
      }, onRejected)) as typeof query.then;
    return query;
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
}

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (path: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path,
  body,
});
const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  body,
});
const del = (path: string): RecordedRequest => ({ method: 'DELETE', path });

describeLocalMongo(
  'admin discover routes and effects, recorded (#6557 Q1B-1)',
  () => {
    const connRef = (): Connection => connection();
    const { replay, connection, server } = useRecordedApp(
      'admin-discover',
      baseMongoUri!,
      {
        modules: [DiscoverRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          sections: changedRowsIn(connRef, 'discoversections'),
          activity: changedRowsIn(connRef, 'admin_activity_events', {
            omitInsertedId: true,
          }),
          saveCommands: sectionSaves(connRef),
        },
      },
    );

    const sectionModel = () => connection().model(DiscoverSection.name);
    let clockStep = 0;

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    });

    it('01-get-sections-empty', () =>
      replay('01-get-sections-empty', get('/admin/discover/sections')));

    it('seed hero first, then trending, each with two items', async () => {
      const collection = sectionModel().collection;
      const section = (
        id: Types.ObjectId,
        type: string,
        sortOrder: number,
        items: Array<{
          _id: string;
          offer_id: string;
          custom_title: string;
          sort_order: number;
        }>,
      ) => ({
        _id: id,
        type,
        title: type,
        sort_order: sortOrder,
        is_active: true,
        items,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
        __v: 0,
      });
      // Hero (sort_order 1) is inserted before trending (sort_order 0) so
      // GET sections pins ascending sort_order instead of insertion order.
      await collection.insertMany([
        section(HERO_ID, 'hero_banner', 1, [
          {
            _id: 'hero-1',
            offer_id: 'offer-hero-1',
            custom_title: 'Hero one',
            sort_order: 0,
          },
          {
            _id: 'hero-2',
            offer_id: 'offer-hero-2',
            custom_title: 'Hero two',
            sort_order: 1,
          },
        ]),
        section(TRENDING_ID, 'trending_offer', 0, [
          {
            _id: 'trend-1',
            offer_id: 'offer-trend-1',
            custom_title: 'Trend one',
            sort_order: 0,
          },
          {
            _id: 'trend-2',
            offer_id: 'offer-trend-2',
            custom_title: 'Trend two',
            sort_order: 1,
          },
        ]),
      ]);
    });

    it('02-get-sections', () =>
      replay('02-get-sections', get('/admin/discover/sections')));

    it('03-reorder-trending', () =>
      replay(
        '03-reorder-trending',
        put('/admin/discover/sections/trending_offer/reorder', {
          // A hydrated item has no _id (`_id: false`), so the reorder key is
          // the offer id. Hero was inserted first, so a read that drops the
          // type filter loads hero and this order no longer matches.
          order: ['offer-trend-2', 'offer-trend-1'],
        }),
      ));

    it('04-reorder-version-conflict', () =>
      // connection.model() is typed wider than Model<DiscoverSection>.
      bumpVersionAfterRead(sectionModel() as never, () =>
        replay(
          '04-reorder-version-conflict',
          put('/admin/discover/sections/trending_offer/reorder', {
            order: ['offer-trend-1', 'offer-trend-2'],
          }),
        ),
      ));

    it('05-add-item', () =>
      replay(
        '05-add-item',
        post('/admin/discover/sections/trending_offer/items', {
          offer_id: 'offer-trend-3',
          custom_title: 'Trend three',
        }),
      ));

    it('06-update-item', () =>
      replay(
        '06-update-item',
        put('/admin/discover/sections/hero_banner/items/hero-1', {
          custom_title: 'Hero one edited',
          sort_order: 4,
        }),
      ));

    it('07-delete-item', () =>
      replay(
        '07-delete-item',
        del('/admin/discover/sections/hero_banner/items/hero-2'),
      ));

    it('08-get-sections-after-edits', () =>
      replay('08-get-sections-after-edits', get('/admin/discover/sections')));

    it.each<[string, RecordedRequest]>([
      [
        '09-reorder-unknown-section',
        put('/admin/discover/sections/no-such-section/reorder', {
          order: ['trend-1'],
        }),
      ],
      [
        '10-reorder-order-empty',
        put('/admin/discover/sections/hero_banner/reorder', { order: [] }),
      ],
      [
        '11-reorder-order-not-strings',
        put('/admin/discover/sections/hero_banner/reorder', { order: [1] }),
      ],
      [
        '12-reorder-order-not-array',
        put('/admin/discover/sections/hero_banner/reorder', {
          order: 'hero-1',
        }),
      ],
      [
        '13-reorder-unknown-field',
        put('/admin/discover/sections/hero_banner/reorder', {
          order: ['hero-1', 'hero-2'],
          extra: true,
        }),
      ],
      [
        '14-reorder-same-order',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-2', 'offer-trend-1', 'offer-trend-3'],
        }),
      ],
      [
        '15-add-item-missing-offer',
        post('/admin/discover/sections/hero_banner/items', {
          custom_title: 'No offer',
        }),
      ],
      [
        '16-add-item-offer-not-string',
        post('/admin/discover/sections/hero_banner/items', { offer_id: 12 }),
      ],
      [
        '17-add-item-title-not-string',
        post('/admin/discover/sections/hero_banner/items', {
          offer_id: 'offer-hero-9',
          custom_title: 9,
        }),
      ],
      [
        '18-add-item-unknown-section',
        post('/admin/discover/sections/no-such-section/items', {
          offer_id: 'offer-x',
        }),
      ],
      [
        '19-update-unknown-item',
        put('/admin/discover/sections/hero_banner/items/missing-item', {
          custom_title: 'Nope',
        }),
      ],
      [
        '20-update-unknown-section',
        put('/admin/discover/sections/no-such-section/items/hero-1', {
          custom_title: 'Nope',
        }),
      ],
      [
        '21-update-sort-below-zero',
        put('/admin/discover/sections/hero_banner/items/hero-1', {
          sort_order: -1,
        }),
      ],
      [
        '22-update-sort-not-integer',
        put('/admin/discover/sections/hero_banner/items/hero-1', {
          sort_order: 1.5,
        }),
      ],
      [
        '23-update-title-not-string',
        put('/admin/discover/sections/hero_banner/items/hero-1', {
          custom_title: 9,
        }),
      ],
      [
        '24-delete-unknown-item',
        del('/admin/discover/sections/hero_banner/items/missing-item'),
      ],
      [
        '25-delete-unknown-section',
        del('/admin/discover/sections/no-such-section/items/hero-1'),
      ],
    ])('%s', (name, req) => replay(name, req));

    it('26-viewer-reorder-refused', async () => {
      caller.role = 'viewer';
      try {
        await replay(
          '26-viewer-reorder-refused',
          put('/admin/discover/sections/hero_banner/reorder', {
            order: ['hero-2', 'hero-1'],
          }),
        );
      } finally {
        caller.role = RECORDED_HQ_ADMIN.role;
      }
    });

    it('27-viewer-get-sections', async () => {
      caller.role = 'viewer';
      try {
        await replay('27-viewer-get-sections', get('/admin/discover/sections'));
      } finally {
        caller.role = RECORDED_HQ_ADMIN.role;
      }
    });

    it.each<[string, RecordedRequest]>([
      [
        '28-reorder-skips-items',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-2'],
        }),
      ],
      [
        '29-reorder-unknown-id',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-1', 'offer-trend-2', 'offer-x'],
        }),
      ],
      [
        '30-reorder-repeated-id',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-1', 'offer-trend-1', 'offer-trend-2'],
        }),
      ],
    ])('%s', (name, req) => replay(name, req));

    it.each<[string, RecordedRequest]>([
      [
        '31-country-reorder-refused',
        put('/admin/discover/sections/trending_offer/reorder', {
          order: ['offer-trend-2', 'offer-trend-1', 'offer-trend-3'],
        }),
      ],
      [
        '32-country-add-refused',
        post('/admin/discover/sections/trending_offer/items', {
          offer_id: 'offer-country-1',
          custom_title: 'Country item',
        }),
      ],
      [
        '33-country-update-refused',
        put('/admin/discover/sections/hero_banner/items/hero-1', {
          custom_title: 'Country edit',
        }),
      ],
      [
        '34-country-delete-refused',
        del('/admin/discover/sections/hero_banner/items/hero-1'),
      ],
    ])('%s', async (name, req) => {
      caller.scope = { kind: 'country', countryCodes: ['TH'] };
      try {
        await replay(name, req);
      } finally {
        caller.scope = RECORDED_HQ_ADMIN.scope;
      }
    });

    it('35-update-item-sort-only', async () => {
      // Mongoose strips `undefined` before the command is sent, so the
      // recording's row cannot see an update that also assigns the absent
      // title. The object passed to `findOneAndUpdate` can.
      const model = sectionModel();
      const updates: unknown[] = [];
      const original = model.findOneAndUpdate.bind(model);
      const spy = jest
        .spyOn(model, 'findOneAndUpdate')
        .mockImplementation((...args) => {
          updates.push(args[1]);
          return original(...args);
        });
      try {
        await replay(
          '35-update-item-sort-only',
          put('/admin/discover/sections/hero_banner/items/hero-1', {
            sort_order: 2,
          }),
        );
      } finally {
        spy.mockRestore();
      }
      expect(updates).toStrictEqual([{ $set: { 'items.$.sort_order': 2 } }]);
    });

    it('36-add-item-empty-offer', () =>
      replay(
        '36-add-item-empty-offer',
        post('/admin/discover/sections/hero_banner/items', {
          offer_id: '',
          custom_title: 'Blank offer',
        }),
      ));

    it('37-reorder-invalid-offer-fails', () =>
      replay(
        '37-reorder-invalid-offer-fails',
        put('/admin/discover/sections/hero_banner/reorder', {
          order: ['offer-hero-1', ''],
        }),
      ));

    it('creates a missing section on first add with no title', async () => {
      const now = new Date();
      const activityCollection = connection().collection(
        'admin_activity_events',
      );
      const beforeIds = new Set(
        (
          await activityCollection
            .find({}, { projection: { _id: 1 } })
            .toArray()
        ).map((row) => String(row._id)),
      );

      const res = await request(server())
        .post('/admin/discover/sections/featured_merchant/items')
        .send({ offer_id: 'offer-feat-1' });

      expect(res.status).toBe(201);
      expect(Types.ObjectId.isValid(String(res.body._id))).toBe(true);
      expect(res.body).toEqual({
        _id: expect.any(String),
        type: 'featured_merchant',
        title: 'featured_merchant',
        sort_order: 0,
        is_active: true,
        items: [
          {
            offer_id: 'offer-feat-1',
            sort_order: 999,
            custom_title: '',
          },
        ],
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        __v: 1,
      });

      const stored = await sectionModel().collection.findOne({
        type: 'featured_merchant',
      });
      expect(stored).not.toBeNull();
      const { _id: storedId, ...storedWithoutId } = stored!;
      expect(String(storedId)).toBe(res.body._id);
      expect(storedWithoutId).toEqual({
        type: 'featured_merchant',
        title: 'featured_merchant',
        sort_order: 0,
        is_active: true,
        items: [
          {
            offer_id: 'offer-feat-1',
            custom_title: '',
            sort_order: 999,
          },
        ],
        createdAt: now,
        updatedAt: now,
        __v: 1,
      });

      const addedActivity = (
        await activityCollection.find({}).toArray()
      ).filter((row) => !beforeIds.has(String(row._id)));
      expect(addedActivity).toHaveLength(1);
      const { _id: _actId, ...activityWithoutId } = addedActivity[0];
      expect(activityWithoutId).toEqual({
        occurred_at: now,
        actor_type: 'admin',
        actor_id: RECORDED_HQ_ADMIN.sub,
        actor_label: RECORDED_HQ_ADMIN.username,
        action: 'discover_item.added',
        entity_type: 'discover_item',
        entity_id: 'offer-feat-1',
        summary:
          'item (none) \u2192 {offer_id: offer-feat-1, custom_title: (none), sort_order: 999}',
        metadata: {
          section_type: 'featured_merchant',
          changes: [
            {
              field: 'item',
              from: null,
              to: {
                offer_id: 'offer-feat-1',
                custom_title: '',
                sort_order: 999,
              },
            },
          ],
        },
        __v: 0,
      });
    });

    it('stores an empty title when an add sends null', async () => {
      // Omitting the title is the same as `|| ''`: the item schema's default
      // stores ''. Only null gets past `@IsOptional()` and would be stored
      // as null without that defaulting expression.
      const res = await request(server())
        .post('/admin/discover/sections/trending_offer/items')
        .send({ offer_id: 'offer-trend-null', custom_title: null });

      expect(res.status).toBe(201);
      const bodyItem = (
        res.body.items as Array<{ offer_id?: string; custom_title?: unknown }>
      ).find((item) => item.offer_id === 'offer-trend-null');
      expect(bodyItem?.custom_title).toBe('');

      const stored = await sectionModel().collection.findOne({
        type: 'trending_offer',
      });
      expect(stored).not.toBeNull();
      const storedItem = (
        stored!.items as Array<{ offer_id?: string; custom_title?: unknown }>
      ).find((item) => item.offer_id === 'offer-trend-null');
      expect(storedItem).toBeDefined();
      expect(storedItem!.custom_title).toBe('');
    });
  },
);
