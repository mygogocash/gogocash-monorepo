import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

import { HttpException, Module } from '@nestjs/common';
import mongoose, { Types, type ClientSession, type Schema } from 'mongoose';

import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MediaModule } from 'src/media/media.module';
import {
  StoredMediaService,
  type CommandOwnedStoredMediaAsset,
  type PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type EffectSource,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { CategoryIntegrityService } from './category-integrity.service';
import type { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import { PolicyAggregateService } from './policy-aggregate.service';
import { CATEGORY_INTEGRITY_MIGRATION_VERSION } from './policy-integrity-fence.service';
import { policyMediaUrlHash } from './policy-media-asset-registry.service';
import { PolicyModule } from './policy.module';
import { PolicyCategorySourceSchema } from './schemas/policy-category-source.schema';
import { PolicyMediaAssetRegistrySchema } from './schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanupSchema } from './schemas/policy-media-cleanup.schema';
import { PolicySchema } from './schemas/policy.schema';

// MongoDB keeps a stored row's fields in the order the write built them, and
// that order differs between runs. Sort the fields of each recorded row so
// regenerating a recording gives the same bytes. The command timeline and the
// answers keep their order: it is part of what these cases pin.
function sortedFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedFields);
  if (value === null || typeof value !== 'object') return value;
  // Only plain objects are rows. A BSON value (Decimal128, Binary) keeps its
  // own toJSON, as recorded-rows.ts passes it through.
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, inner]) => [key, sortedFields(inner)]),
  );
}

function withSortedRowFields(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => sortedFields(await source.end()),
  };
}

jest.mock('node:crypto', () => ({
  ...jest.requireActual<typeof import('node:crypto')>('node:crypto'),
  randomUUID: jest.fn(),
}));

// Use the same deterministic upsert ids as policy.recorded.mongo.spec.ts.
for (const [name, schema] of [
  ['Policy', PolicySchema],
  ['PolicyCategorySource', PolicyCategorySourceSchema],
  ['PolicyMediaAssetRegistry', PolicyMediaAssetRegistrySchema],
  ['PolicyMediaCleanup', PolicyMediaCleanupSchema],
] as const satisfies ReadonlyArray<readonly [string, Schema]>) {
  (schema as Schema).pre('findOneAndUpdate', function () {
    if (!this.getOptions().upsert) return;
    const update = this.getUpdate();
    if (!update || Array.isArray(update)) return;
    const id = createHash('sha256')
      .update(`${name}:${JSON.stringify(this.getFilter())}`)
      .digest('hex')
      .slice(0, 24);
    update.$setOnInsert = {
      _id: new Types.ObjectId(id),
      ...update.$setOnInsert,
    };
  });
}

const CATEGORY = 'categories';
const POLICY = 'policies';
const SOURCE = 'policy_category_sources';
const COMMAND = 'policy_lifecycle_commands';
const STATE = 'policy_integrity_states';
const REGISTRY = 'policy_media_asset_registry';
const CLEANUP = 'policy_media_cleanup';
const WATCHED = [CATEGORY, POLICY, SOURCE, COMMAND, STATE, REGISTRY, CLEANUP];
const REQUEST_KEY = 'recorded-category-upload';
const NOW = new Date('2026-11-15T05:00:00.000Z');

const media = {
  prepareCommandOwned: jest.fn(),
  putCommandOwned: jest.fn(),
  deleteCommandOwnedStrict: jest.fn(),
};

@Module({
  providers: [{ provide: StoredMediaService, useValue: media }],
  exports: [StoredMediaService],
})
class RecordedMediaModule {}

function banner(name = 'default.png'): Express.Multer.File {
  const buffer = Buffer.from(name);
  return {
    fieldname: 'default_banner',
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: buffer.length,
    buffer,
  } as Express.Multer.File;
}

function request(
  requestKey = REQUEST_KEY,
  categoryId?: string,
): AggregatePolicyCommandDto {
  return {
    request_key: requestKey,
    category_id: categoryId,
    category_name: 'Recorded Travel',
    icon_key: 'travel',
    policy: JSON.stringify({
      category_id: categoryId ?? '__new__',
      terms: { primary_locale: 'en', translations: { en: 'Recorded terms' } },
      banner: { primary_locale: 'en', translations: { en: 'Recorded banner' } },
    }),
  };
}

async function refusal(run: Promise<unknown>, status: number) {
  try {
    await run;
    throw new Error('The aggregate unexpectedly succeeded');
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    expect(error.getStatus()).toBe(status);
    return { status, body: error.getResponse() };
  }
}

function latch() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The upload paths missing from the original JSON-only policy recording. */
describeLocalMongo('policy aggregate uploads before the Part 13 move', () => {
  jest.setTimeout(60_000);
  const { connection, nestApp } = useRecordedApp(
    'policy-aggregate-upload-app',
    baseMongoUri!,
    {
      modules: [AdminGuardAccountsModule, PolicyModule],
      guards: [],
      user: {},
      standIns: [[MediaModule, RecordedMediaModule]],
      mongo: { monitorCommands: true, autoIndex: false },
    },
  );
  const service = () => nestApp().get(PolicyAggregateService);
  let observer: mongoose.Connection;
  const sessions: ClientSession[] = [];
  const timeline: unknown[] = [];
  let recording = false;

  function onCommand(event: {
    commandName: string;
    command: Record<string, unknown>;
  }) {
    const { commandName, command } = event;
    if (
      commandName === 'commitTransaction' ||
      commandName === 'abortTransaction'
    ) {
      timeline.push({ op: commandName });
      return;
    }
    // Match the BSON sent by the driver, including how it serializes undefined.
    const { BSON } = mongoose.mongo;
    const onWire = BSON.deserialize(
      BSON.serialize(command, { ignoreUndefined: false }),
    );
    for (const entry of summarizeMongoCommand(commandName, onWire)) {
      const row = entry as Record<string, unknown>;
      if (!WATCHED.includes(String(row.collection))) continue;
      timeline.push({
        ...row,
        transaction:
          command.autocommit !== false
            ? 'outside'
            : command.startTransaction === true
              ? 'start'
              : 'inside',
      });
    }
  }

  function mediaEvent(operation: string, details: Record<string, unknown>) {
    const open = sessions.filter((session) => session.inTransaction()).length;
    expect(open).toBe(0);
    if (recording)
      timeline.push({ op: operation, openTransactions: open, ...details });
  }

  const record = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/policy-aggregate-upload'),
    {
      effects: {
        ...Object.fromEntries(
          WATCHED.map((collection) => [
            collection,
            withSortedRowFields(changedRowsIn(() => observer, collection)),
          ]),
        ),
        timeline: {
          begin() {
            timeline.length = 0;
            recording = true;
            connection().getClient().on('commandStarted', onCommand);
          },
          end() {
            recording = false;
            connection().getClient().off('commandStarted', onCommand);
            return timeline.slice();
          },
        },
      },
    },
  );

  beforeAll(async () => {
    const conn = connection();
    const database = conn.db!.databaseName;
    observer = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    for (const model of Object.values(conn.models)) {
      await model.createIndexes();
    }
  });

  beforeEach(async () => {
    let issued = 0;
    jest
      .mocked(randomUUID)
      .mockImplementation(
        () => `00000000-0000-4000-8000-${String(++issued).padStart(12, '0')}`,
      );
    const ids = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    ids.PROCESS_UNIQUE = new Uint8Array([6, 4, 6, 2, 13]);
    ids.index = 0;
    for (const collection of WATCHED) {
      await observer.collection(collection).deleteMany({});
    }
    await observer.collection(STATE).insertOne({
      _id: new Types.ObjectId('646213000000000000000001'),
      key: 'category-integrity',
      status: 'ready',
      migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
      write_epoch: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });

    // A focused replay starts with the same readiness caches as a suite run.
    await nestApp().get(CategoryIntegrityService).assertReady(true);
    await service().getTransactionCapability(true);

    const conn = connection();
    const startSession = conn.startSession.bind(conn);
    jest.spyOn(conn, 'startSession').mockImplementation(async (...args) => {
      const session = await startSession(...args);
      sessions.push(session);
      return session;
    });
    media.prepareCommandOwned.mockImplementation(
      async (
        file: Express.Multer.File,
        folder: string,
        ownerKey: string,
        attempt: string,
      ): Promise<PreparedCommandOwnedUpload> => {
        mediaEvent('prepare', {
          folder,
          ownerKey,
          attempt,
          name: file.originalname,
        });
        const objectKey = `categories/${ownerKey}/${attempt}/${file.originalname}`;
        return {
          file,
          access: 'public',
          asset: {
            provider: 'r2',
            ownership: 'command-owned',
            owner_key: ownerKey,
            owner_attempt_token: attempt,
            bucket: 'recorded-media',
            object_key: objectKey,
            url: `https://media.example/${objectKey}`,
            sha256: createHash('sha256').update(file.buffer).digest('hex'),
            original_name: file.originalname,
            content_type: file.mimetype,
            uploaded_at: NOW,
          },
        };
      },
    );
    media.putCommandOwned.mockImplementation(
      async (prepared: PreparedCommandOwnedUpload, timeout: number) => {
        mediaEvent('put', { objectKey: prepared.asset.object_key, timeout });
        return prepared.asset;
      },
    );
    media.deleteCommandOwnedStrict.mockImplementation(
      async (asset: CommandOwnedStoredMediaAsset) => {
        mediaEvent('delete-media', { objectKey: asset.object_key });
      },
    );
  });

  afterEach(() => {
    if (recording) connection().getClient().off('commandStarted', onCommand);
    recording = false;
    sessions.length = 0;
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await observer?.close();
    expect(record.unreplayed()).toEqual([]);
  });

  it('create-upload-concurrent-refusal-and-replay', async () => {
    const dto = request();
    const file = banner();
    const reachedPut = latch();
    const releasePut = latch();
    const put = media.putCommandOwned.getMockImplementation()!;
    media.putCommandOwned.mockImplementationOnce(async (...args: unknown[]) => {
      const result: unknown = await put(...args);
      reachedPut.release();
      await releasePut.ready;
      return result;
    });

    await record(
      'create-upload-concurrent-refusal-and-replay',
      { dto, banner: file.originalname },
      async () => {
        const first = service().execute(dto, file);
        let rival: Awaited<ReturnType<typeof refusal>>;
        try {
          await Promise.race([
            reachedPut.ready,
            first.then(() => {
              throw new Error('The aggregate finished before Put');
            }),
          ]);
          rival = await refusal(service().execute(dto, file), 409);
        } finally {
          releasePut.release();
          await first;
        }
        const committed = await first;
        const replay = await service().execute(dto, file);
        expect(replay).toEqual(committed);
        expect(media.prepareCommandOwned).toHaveBeenCalledTimes(1);
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
        expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
        return { committed, rival, replay };
      },
    );
  });

  it('replace-upload-and-delete-the-previous-object', async () => {
    const created = await service().execute(request(), banner());
    const categoryId = String(created.category._id);
    const dto = request('recorded-category-replacement', categoryId);
    const file = banner('replacement.png');

    await record(
      'replace-upload-and-delete-the-previous-object',
      { dto, banner: file.originalname },
      async () => {
        const replaced = await service().execute(dto, file);
        expect(replaced.category._id).toBe(categoryId);
        expect(replaced.category.revision).toBe(2);
        expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(1);
        return replaced;
      },
    );
  });

  it('lost-attempt-before-journal-refuses-without-put', async () => {
    const dto = request();
    const file = banner();
    const prepare = media.prepareCommandOwned.getMockImplementation()!;
    media.prepareCommandOwned.mockImplementationOnce(
      async (...args: unknown[]) => {
        const prepared: unknown = await prepare(...args);
        await observer
          .collection(COMMAND)
          .updateOne(
            { request_key: dto.request_key },
            { $set: { attempt_token: 'rival-attempt' } },
          );
        return prepared;
      },
    );
    await record(
      'lost-attempt-before-journal-refuses-without-put',
      { dto, banner: file.originalname },
      async () => {
        const result = await refusal(service().execute(dto, file), 409);
        expect(media.putCommandOwned).not.toHaveBeenCalled();
        expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
        return result;
      },
    );
  });

  it('lost-attempt-during-put-refuses-without-commit', async () => {
    const dto = request();
    const file = banner();
    const put = media.putCommandOwned.getMockImplementation()!;
    media.putCommandOwned.mockImplementationOnce(async (...args: unknown[]) => {
      const result: unknown = await put(...args);
      await observer
        .collection(COMMAND)
        .updateOne(
          { request_key: dto.request_key },
          { $set: { attempt_token: 'rival-attempt' } },
        );
      return result;
    });
    await record(
      'lost-attempt-during-put-refuses-without-commit',
      { dto, banner: file.originalname },
      async () => {
        const result = await refusal(service().execute(dto, file), 409);
        expect(await observer.collection(CATEGORY).countDocuments()).toBe(0);
        expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
        return result;
      },
    );
  });

  it('duplicate-registry-url-refuses-and-rolls-back-the-journal', async () => {
    const dto = request();
    const file = banner();
    const prepare = media.prepareCommandOwned.getMockImplementation()!;
    media.prepareCommandOwned.mockImplementationOnce(
      async (...args: unknown[]) => {
        const prepared = (await prepare(...args)) as PreparedCommandOwnedUpload;
        await observer.collection(REGISTRY).insertOne({
          _id: new Types.ObjectId('646213000000000000000002'),
          url: prepared.asset.url,
          url_hash: policyMediaUrlHash(prepared.asset.url),
          owner_key: 'another-command',
          state: 'active',
          revision: 1,
        });
        return prepared;
      },
    );
    await record(
      'duplicate-registry-url-refuses-and-rolls-back-the-journal',
      { dto, banner: file.originalname },
      async () => {
        const result = await refusal(service().execute(dto, file), 409);
        expect(result.body).toMatchObject({
          code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
        });
        expect(media.putCommandOwned).not.toHaveBeenCalled();
        const command = await observer
          .collection(COMMAND)
          .findOne({ request_key: REQUEST_KEY });
        expect(command?.status).toBe('failed');
        expect(command).not.toHaveProperty('upload_state');
        expect(command).not.toHaveProperty('planned_asset');
        return result;
      },
    );
  });

  it.each([
    {
      name: 'abort-after-journal-and-registry-write',
      collection: REGISTRY,
      field: null,
      value: null,
      epoch: 1,
      upload: undefined,
      registered: 0,
      puts: 0,
    },
    {
      name: 'abort-after-confirm-write',
      collection: COMMAND,
      field: 'upload_state',
      value: 'confirmed',
      epoch: 2,
      upload: 'planned',
      registered: 1,
      puts: 1,
    },
    {
      name: 'abort-after-aggregate-commit-write',
      collection: COMMAND,
      field: 'status',
      value: 'committed',
      epoch: 3,
      upload: 'confirmed',
      registered: 1,
      puts: 1,
    },
  ])(
    '$name',
    async ({
      name,
      collection,
      field,
      value,
      epoch,
      upload,
      registered,
      puts,
    }) => {
      const fault = new Error(name);
      let injected = false;
      function failInsideTransaction(
        result: unknown,
        session: ClientSession | undefined,
      ) {
        expect(result).not.toBeNull();
        expect(session?.inTransaction()).toBe(true);
        injected = true;
        throw fault;
      }
      if (collection === REGISTRY) {
        const registry = connection().collection(REGISTRY);
        const write = registry.findOneAndUpdate.bind(registry);
        jest
          .spyOn(registry, 'findOneAndUpdate')
          .mockImplementation(
            async (
              filter,
              update,
              options?: mongoose.mongo.FindOneAndUpdateOptions,
            ) => {
              const result = await write(filter, update, options);
              if (!injected) failInsideTransaction(result, options?.session);
              return result;
            },
          );
      }

      // Inspect the committed rows before compensation can make its own writes.
      // The fence write of the compensation run itself is still uncommitted.
      const commands = connection().collection(COMMAND);
      const writeCommand = commands.findOneAndUpdate.bind(commands);
      const checkCompensation = async () => {
        const command = await observer
          .collection(COMMAND)
          .findOne({ request_key: REQUEST_KEY });
        const state = await observer
          .collection(STATE)
          .findOne({ key: 'category-integrity' });
        expect(command?.status).toBe('processing');
        expect(command?.upload_state).toBe(upload);
        expect(state?.write_epoch).toBe(epoch);
        expect(await observer.collection(REGISTRY).countDocuments()).toBe(
          registered,
        );
        for (const name of [CATEGORY, POLICY, SOURCE]) {
          expect(await observer.collection(name).countDocuments()).toBe(0);
        }
      };
      let inspected = false;
      jest
        .spyOn(commands, 'findOneAndUpdate')
        .mockImplementation(
          async (
            filter,
            update,
            options?: mongoose.mongo.FindOneAndUpdateOptions,
          ) => {
            const set = Array.isArray(update) ? undefined : update.$set;
            if (set?.status === 'compensating') {
              await checkCompensation();
              inspected = true;
            }
            const result = await writeCommand(filter, update, options);
            if (!injected && field !== null && set?.[field] === value) {
              failInsideTransaction(result, options?.session);
            }
            return result;
          },
        );

      const dto = request();
      const file = banner();
      await record(
        name,
        { dto, banner: file.originalname, failureAfterWrite: name },
        async () => {
          await expect(service().execute(dto, file)).rejects.toBe(fault);
          expect(injected).toBe(true);
          expect(inspected).toBe(true);
          expect(media.putCommandOwned).toHaveBeenCalledTimes(puts);
          return { error: fault.message };
        },
      );
    },
  );
});
