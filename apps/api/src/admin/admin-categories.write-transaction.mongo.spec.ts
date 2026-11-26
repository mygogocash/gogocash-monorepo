import { Module } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Category } from 'src/offer/schemas/category.schema';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { PolicyCategorySource } from 'src/policy/schemas/policy-category-source.schema';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { PolicyMediaAssetRegistry } from 'src/policy/schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from 'src/policy/schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from 'src/policy/schemas/policy-media-write-command.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { AdminService } from './admin.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 28: the one transaction site of the admin category saves,
 * `updateCategoryWithIntegrity`'s durable media write
 * (`PolicyMediaWriteService.execute`, whose owner commit bridges the run's
 * session to a token with `mongoTokenFor`), on a REAL replica set
 * (`npm run test:mongo`; skipped without one). The commit's run reads the
 * active category, saves it by revision (the category write), then journals
 * the image it replaces (the cleanup journal), all through the token.
 *
 * ROLLBACK. The server itself refuses the cleanup journal: a `collMod`
 * validator that no row passes (code 121; fail points are refused on the
 * test replica set). The save rejects, and the category (name, images,
 * revision) and the journal are as they were: a category write made outside
 * the run (the token dropped) would have committed. A failure right after the
 * journal takes the journal row back too. The category write's sends are
 * fenced (lesson
 * `testing/2026-11-18-fence-the-write-sends-in-a-refused-write-rollback-test.md`):
 * a third send throws, and each test asserts one, so a mutant that swallows
 * the refusal fails at once instead of re-running the run for two minutes.
 *
 * DUPLICATE. A rename onto a legacy row's exact name meets the `name` index in
 * the save: the bridged token is spoiled (`duplicateIn`), the run ends after
 * one send, and the caller gets the store's own error, which the media
 * command keeps as its `last_error`, as before the move (#6668 L1: a bridged
 * caller lets `DuplicateKeyError` leave its callback, so the run does not
 * spin).
 *
 * The legacy world (no integrity marker) saves with no transaction: its
 * write carries no session.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const MEDIA = 'https://media.example.invalid';
const ADMIN = {
  id: 'synthetic-admin-28',
  label: 'synthetic-admin-28@example.invalid',
};
const categoryId = (n: number) =>
  new Types.ObjectId(`6428d1${n.toString(16).padStart(18, '0')}`);
const TARGET = categoryId(2);

const STATE_ROW: Row = {
  key: CATEGORY_INTEGRITY_STATE_KEY,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED,
  createdAt: SEEDED,
  updatedAt: SEEDED,
};

/** An active category with a legacy image the save replaces (one cleanup row). */
function category(n: number, overrides: Row = {}): Row {
  return {
    _id: categoryId(n),
    name: `Synthetic Rollback ${n}`,
    name_normalized: `synthetic rollback ${n}`,
    lifecycle_status: 'active',
    revision: 1,
    image: `${MEDIA}/categories/old-${n}.png`,
    banner: `${MEDIA}/categories/old-${n}-wide.png`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** A legacy row: no normalized name, so only the `name` index knows it. */
const LEGACY_ROW: Row = (() => {
  const row = category(3, { name: 'Synthetic Legacy' });
  delete row.name_normalized;
  return row;
})();

const IMAGE = {
  fieldname: 'image',
  originalname: 'fresh.png',
  mimetype: 'image/png',
  buffer: Buffer.from('synthetic image bytes'),
  size: 21,
} as Express.Multer.File;

/** The image store, as the recordings stand it in: it plans and records, and stores nothing. */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        replace: async () => `${MEDIA}/categories/replaced.png`,
        prepareCommandOwned: async (
          file: Express.Multer.File,
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
        ) => {
          const objectKey = `${folder}/${ownerKey.replace(/:/g, '/')}/${ownerAttemptToken}/${file.originalname}`;
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `${MEDIA}/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              sha256: '28'.repeat(32),
              original_name: file.originalname,
              content_type: file.mimetype,
              uploaded_at: SEEDED,
              size_bytes: file.size,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: { asset: unknown }) => prepared.asset,
        deleteCommandOwnedStrict: async () => undefined,
        deleteStored: async () => undefined,
      },
    },
  ],
  exports: [StoredMediaService],
})
class MediaStandInModule {}

describeLocalMongo(
  'the admin category media save in its transaction, on a real replica set (#6402 Part 28)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_category_tx_${process.pid}_${Date.now()}`;
    let moduleRef: TestingModule;
    let connection: Connection;
    let service: AdminService;
    let categories: Model<Category>;
    const savedEnv = new Map<string, string | undefined>();
    const ENV: Record<string, string | undefined> = {
      JWT_ADMIN_SECRET: 'synthetic-secret',
      R2_PUBLIC_BASE_URL: MEDIA,
    };

    const collection = (name: string) => connection.collection(name);
    const collectionOf = (model: string) =>
      connection.model(model).collection.collectionName;
    const cleanupCollection = () => collectionOf(PolicyMediaCleanup.name);

    beforeAll(async () => {
      for (const [key, value] of Object.entries(ENV)) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const seeding = jest.spyOn(
        CountriesService.prototype,
        'seedCompiledCountries',
      );
      const allow = { canActivate: () => true };
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(
            localMongoDatabaseUri(baseMongoUri!, database),
            { retryAttempts: 0 },
          ),
          AdminOfferRoutesRecordedModule,
        ],
      })
        .overrideModule(MediaModule)
        .useModule(MediaStandInModule)
        .overrideGuard(AuthAdminGuard)
        .useValue(allow)
        .overrideGuard(AdminForwarderGuard)
        .useValue(allow)
        .overrideGuard(RateLimitGuard)
        .useValue(allow)
        .overrideGuard(WebMcpBudgetGuard)
        .useValue(allow)
        .compile();
      await moduleRef.init();
      await Promise.all(seeding.mock.results.map((result) => result.value));
      seeding.mockRestore();
      connection = moduleRef.get<Connection>(getConnectionToken());
      // The integrity schemas ship with `autoIndex: false`: without their
      // indexes an enforced write answers 503.
      await Promise.all(
        Object.values(connection.models).map((model) => model.createIndexes()),
      );
      service = moduleRef.get(AdminService);
      categories = connection.model<Category>(Category.name);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await moduleRef?.close();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    /** Lets every write into `name` again (no validator). */
    async function acceptWritesTo(name: string): Promise<void> {
      await connection.db!.command({
        collMod: name,
        validator: {},
        validationLevel: 'off',
      });
    }

    /** Makes the server refuse every write into `name` (code 121); reads still answer. */
    async function refuseWritesTo(name: string): Promise<void> {
      await connection.db!.command({
        collMod: name,
        validator: { $expr: { $eq: [1, 0] } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    async function reset(name: string, rows: Row[] = []): Promise<void> {
      await collection(name).deleteMany({});
      if (rows.length > 0) {
        await collection(name).insertMany(rows.map((row) => ({ ...row })));
      }
    }

    /** The enforced world: the ready marker, the target, a twin first and a legacy row; the rest empty. */
    async function world(enforced = true): Promise<void> {
      await acceptWritesTo(cleanupCollection());
      await reset(
        collectionOf(PolicyIntegrityState.name),
        enforced ? [STATE_ROW] : [],
      );
      await reset(collectionOf(Category.name), [
        category(1),
        category(2),
        LEGACY_ROW,
      ]);
      for (const model of [
        PolicyCategorySource.name,
        PolicyMediaWriteCommand.name,
        PolicyMediaCleanup.name,
        PolicyMediaAssetRegistry.name,
      ]) {
        await reset(collectionOf(model));
      }
      await reset(collectionOf('AdminActivityEvent'));
    }

    /**
     * Counts the sends of the category write and throws on the third, so a
     * swallowed refusal that re-runs the run fails at once with the count.
     */
    function fenceSends(method: 'findOneAndUpdate' | 'findByIdAndUpdate') {
      const record = categories as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = record[method];
      let sends = 0;
      const options: unknown[] = [];
      const spy = jest.spyOn(record, method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        sends += 1;
        options.push(args[2]);
        if (sends >= 3) {
          throw new Error(`the category write was sent ${sends} times`);
        }
        return original.apply(this, args);
      });
      return { spy, sends: () => sends, options };
    }

    const stored = async (name: string) =>
      collection(name).find({}).sort({ _id: 1 }).toArray();
    const target = async () =>
      (await stored(collectionOf(Category.name))).find((row) =>
        (row._id as Types.ObjectId).equals(TARGET),
      );

    const save = (data: Record<string, unknown> = { image: IMAGE }) =>
      service.updateCategory(
        TARGET.toHexString(),
        data as never,
        HQ_ACCESS,
        ADMIN,
      );

    beforeEach(() => world());

    it('writes the category and its cleanup journal row together (the control)', async () => {
      const fence = fenceSends('findOneAndUpdate');
      try {
        await save();
      } finally {
        fence.spy.mockRestore();
      }
      expect(fence.sends()).toBe(1);
      const row = await target();
      expect(row?.revision).toBe(2);
      expect(String(row?.image)).toMatch(/fresh\.png$/);
      const journal = await stored(cleanupCollection());
      expect(journal).toHaveLength(1);
      expect(journal[0]).toMatchObject({
        owner_type: 'category',
        reason: 'legacy-category-replaced',
        asset: expect.objectContaining({
          url: `${MEDIA}/categories/old-2.png`,
        }),
      });
    });

    it('rolls the category back when the server refuses the cleanup journal', async () => {
      const categoriesBefore = await stored(collectionOf(Category.name));
      await refuseWritesTo(cleanupCollection());
      const fence = fenceSends('findOneAndUpdate');
      let failure: unknown;
      try {
        await save();
      } catch (error) {
        failure = error;
      } finally {
        fence.spy.mockRestore();
        await acceptWritesTo(cleanupCollection());
      }
      expect(failure).toBeDefined();
      expect(fence.sends()).toBe(1);
      expect(await stored(collectionOf(Category.name))).toStrictEqual(
        categoriesBefore,
      );
      const row = await target();
      expect(row).toMatchObject({
        name: 'Synthetic Rollback 2',
        image: `${MEDIA}/categories/old-2.png`,
        banner: `${MEDIA}/categories/old-2-wide.png`,
        revision: 1,
      });
      expect(await stored(cleanupCollection())).toStrictEqual([]);
    });

    it('takes the journal row back with the category when the run fails right after it', async () => {
      const categoriesBefore = await stored(collectionOf(Category.name));
      const cleanup = moduleRef.get(PolicyMediaCleanupService);
      const original = cleanup.journalLegacyReplacements.bind(cleanup);
      let journaled = 0;
      const spy = jest
        .spyOn(cleanup, 'journalLegacyReplacements')
        .mockImplementation(async (...args: unknown[]) => {
          await (original as (...a: unknown[]) => Promise<unknown>)(...args);
          journaled += 1;
          throw new Error('the run fails after its cleanup journal');
        });
      const fence = fenceSends('findOneAndUpdate');
      let failure: unknown;
      try {
        await save();
      } catch (error) {
        failure = error;
      } finally {
        spy.mockRestore();
        fence.spy.mockRestore();
      }
      expect(failure).toBeDefined();
      expect(journaled).toBe(1);
      expect(fence.sends()).toBe(1);
      expect(await stored(collectionOf(Category.name))).toStrictEqual(
        categoriesBefore,
      );
      // The commit's journal row is gone with its run; what the cleanup
      // collection holds is the failure's own compensation of the upload
      // (`precommit-failure`), written after the run.
      const cleanups = await stored(cleanupCollection());
      expect(
        cleanups.filter((row) => row.reason === 'legacy-category-replaced'),
      ).toStrictEqual([]);
      expect(cleanups.map((row) => row.reason)).toEqual(['precommit-failure']);
    });

    it("ends the run after one send on a duplicate the save meets, with the store's own error, kept as the command's last_error; nothing commits", async () => {
      const categoriesBefore = await stored(collectionOf(Category.name));
      const fence = fenceSends('findOneAndUpdate');
      let failure: unknown;
      try {
        await save({ name: 'Synthetic Legacy', image: IMAGE });
      } catch (error) {
        failure = error;
      } finally {
        fence.spy.mockRestore();
      }
      expect(fence.sends()).toBe(1);
      expect(failure).not.toBeInstanceOf(DuplicateKeyError);
      expect((failure as { code?: unknown }).code).toBe(11000);
      expect(await stored(collectionOf(Category.name))).toStrictEqual(
        categoriesBefore,
      );
      expect(
        await stored(collectionOf(PolicyCategorySource.name)),
      ).toStrictEqual([]);
      const commands = await stored(collectionOf(PolicyMediaWriteCommand.name));
      expect(commands).toHaveLength(1);
      expect(String(commands[0].last_error)).toContain(
        'E11000 duplicate key error',
      );
      expect(String(commands[0].last_error)).toContain('index: name_1');
    });

    it('saves in the legacy world with no transaction: the write carries no session', async () => {
      await world(false);
      const fence = fenceSends('findByIdAndUpdate');
      try {
        await save();
      } finally {
        fence.spy.mockRestore();
      }
      expect(fence.sends()).toBe(1);
      expect(fence.options).toEqual([{ returnDocument: 'after' }]);
      expect((await target())?.image).toBe(`${MEDIA}/categories/replaced.png`);
    });
  },
);
