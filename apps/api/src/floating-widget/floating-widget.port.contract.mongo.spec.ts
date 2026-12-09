import { SEEDED_COUNTRY_CODES } from '@gogocash/contracts';
import mongoose, { type Connection, type Model } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import type { CountriesService } from 'src/countries/countries.service';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import type { StoredMediaService } from 'src/media/stored-media.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import type { ReplaceFloatingWidgetSetDto } from './dto/floating-widget.dto';
import { MongoFloatingWidgetAdapter } from './floating-widget.mongo.adapter';
import { describeFloatingWidgetPortContract } from './floating-widget.port.contract';
import { FloatingWidgetService } from './floating-widget.service';
import {
  FloatingWidgetSet,
  FloatingWidgetSetSchema,
} from './schemas/floating-widget-set.schema';

/**
 * #6395 Part 4: the floating widget's port on a REAL MongoDB replica set,
 * and the service's replace on its ports there. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoFloatingWidgetAdapter on a real MongoDB (#6395)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_floating_widget_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sets: Model<FloatingWidgetSet>;
    let broken: Model<FloatingWidgetSet>;
    let activityModel: Model<AdminActivityEvent>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      sets = connection.model(
        FloatingWidgetSet.name,
        FloatingWidgetSetSchema,
      ) as never;
      activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as never;
      // A transaction cannot create a collection on every server version: both
      // exist before the first replace.
      await sets.createCollection();
      await activityModel.createCollection();
      await sets.createIndexes();
      await createFailingView(
        connection,
        sets.collection.name,
        'floating_widget_sets_failing',
      );
      broken = connection.model(
        `${FloatingWidgetSet.name}Failing`,
        FloatingWidgetSetSchema,
        'floating_widget_sets_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const storedSets = () =>
      connection
        .collection(sets.collection.name)
        .find(
          {},
          { projection: { _id: 0, __v: 0, createdAt: 0, updatedAt: 0 } },
        )
        .toArray();
    const auditRows = () =>
      connection
        .collection(activityModel.collection.name)
        .find({})
        .sort({ _id: 1 })
        .toArray();

    describeFloatingWidgetPortContract('MongoDB', () => ({
      port: () => new MongoFloatingWidgetAdapter(sets),
      transactions: () => new MongoTransactionAdapter(connection),
      reset: async () => {
        await sets.deleteMany({});
        await activityModel.deleteMany({});
      },
      // The schema's timestamps are the store's own: no reader uses them.
      stored: storedSets,
      appendAudit: (tx, market) =>
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel),
        ).appendRequired(
          {
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'ops@gogocash.co',
            action: 'floating_widget.replaced',
            entity_type: 'floating_widget_set',
            entity_id: market,
            summary: `Replaced the ${market} floating widget set.`,
          },
          mongoSessionOf(tx),
        ),
      auditedMarkets: async () =>
        (await auditRows()).map((row) => String(row.entity_id)),
      brokenPort: () => new MongoFloatingWidgetAdapter(broken),
    }));

    it('keeps the set collection, its unique key and its unique sparse market', async () => {
      expect(sets.collection.name).toBe('floating_widget_sets');
      const indexes = await sets.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { key: 1 }, unique: true }),
          expect.objectContaining({
            name: 'uniq_floating_widget_set_market',
            key: { market: 1 },
            unique: true,
            sparse: true,
          }),
        ]),
      );
    });

    // The Part 2 contract item, through the service itself
    // (`FloatingWidgetService.replaceSet`): the set write and its admin
    // activity row commit in one transaction on the ports.
    describe('FloatingWidgetService.replaceSet on its ports', () => {
      const MEDIA = 'https://media.gogocash.co';
      const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
      const previousMediaBase = process.env.R2_PUBLIC_BASE_URL;
      const previousPrefix = process.env.GCS_MEDIA_PREFIX_FLOATING_WIDGET;
      let activity: AdminActivityService;
      let service: FloatingWidgetService;

      const input = (widgetId: string) =>
        ({
          widgetId,
          enabled: true,
          priority: 10,
          label: 'Daily quest',
          imageStaticUrl: `${MEDIA}/floating-widget/${widgetId}.webp`,
          imageAnimatedUrl: null,
          motion: 'bob',
          link: { kind: 'app', destination: 'quest' },
          startsAt: '2026-11-15T00:00:00+07:00',
          endsAt: '2026-11-16T00:00:00+07:00',
        }) as unknown as ReplaceFloatingWidgetSetDto['widgets'][number];

      const replaceTh = (widgetId: string) =>
        service.replaceSet(
          'TH',
          { widgets: [input(widgetId)] },
          ACTOR,
          HQ_ACCESS,
        );

      const storedThIds = async () =>
        (
          ((await storedSets()).find((set) => set.key === 'TH')?.widgets ??
            []) as Array<{ widget_id: string }>
        ).map((row) => row.widget_id);

      beforeAll(() => {
        delete process.env.R2_PUBLIC_BASE_URL;
        delete process.env.GCS_MEDIA_PREFIX_FLOATING_WIDGET;
      });
      afterAll(() => {
        if (previousMediaBase === undefined)
          delete process.env.R2_PUBLIC_BASE_URL;
        else process.env.R2_PUBLIC_BASE_URL = previousMediaBase;
        if (previousPrefix === undefined) {
          delete process.env.GCS_MEDIA_PREFIX_FLOATING_WIDGET;
        } else {
          process.env.GCS_MEDIA_PREFIX_FLOATING_WIDGET = previousPrefix;
        }
      });

      beforeEach(async () => {
        jest.restoreAllMocks();
        await sets.deleteMany({});
        await activityModel.deleteMany({});
        activity = new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel),
        );
        service = new FloatingWidgetService(
          new MongoFloatingWidgetAdapter(sets),
          {} as StoredMediaService,
          {} as R2ObjectStorageService,
          {
            listIso2Codes: async () => [...SEEDED_COUNTRY_CODES],
          } as unknown as CountriesService,
          activity,
          new MongoTransactionAdapter(connection),
        );
      });
      afterEach(() => {
        jest.restoreAllMocks();
      });

      it('commits the set and its one audit row together, the row naming the set it replaced', async () => {
        await replaceTh('fw-old');
        await replaceTh('fw-new');
        expect(await storedThIds()).toEqual(['fw-new']);
        const rows = await auditRows();
        expect(rows.map((row) => row.metadata)).toEqual([
          expect.objectContaining({
            widget_ids: ['fw-old'],
            previous_widget_ids: [],
          }),
          expect.objectContaining({
            widget_ids: ['fw-new'],
            previous_widget_ids: ['fw-old'],
          }),
        ]);
      });

      it('floating-widget audit row: an error thrown after appendRequiredInTx leaves neither the set change nor the audit row', async () => {
        await replaceTh('fw-old');
        const real = activity.appendRequiredInTx.bind(activity);
        jest
          .spyOn(activity, 'appendRequiredInTx')
          .mockImplementation(async (row, tx) => {
            await real(row, tx);
            throw new Error('planned failure after the audit row');
          });

        await expect(replaceTh('fw-new')).rejects.toThrow(
          'planned failure after the audit row',
        );
        expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
        expect(await storedThIds()).toEqual(['fw-old']);
        expect((await auditRows()).map((row) => row.metadata)).toEqual([
          expect.objectContaining({ widget_ids: ['fw-old'] }),
        ]);
      });
    });
  },
);
