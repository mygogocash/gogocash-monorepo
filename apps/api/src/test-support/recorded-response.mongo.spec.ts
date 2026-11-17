import { Module } from '@nestjs/common';
import { MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { MongoClient } from 'mongodb';
import type { ConnectOptions } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from './local-mongo-uri';
import {
  bootProgress,
  tearDownRecordedApp,
  type BootProgress,
  type RecordedTeardown,
} from './recorded-boot';
import { startRecordedApp, type BootHandles } from './recorded-response';

/*
 * #6769 item 8: the boot of the recorded app on a real MongoDB. The unit spec
 * (`recorded-boot.spec.ts`) proves the budget, the phase names and the
 * teardown with stand-ins; this one proves they are wired to the real boot:
 * the phases are entered in order, what the boot made is kept for the
 * teardown, the unique index exists before the first request, and the
 * teardown drops the database and closes the app. `npm run test:mongo`.
 */
@Schema({ collection: 'recorded_boot_things' })
class Thing {
  @Prop({ required: true, unique: true })
  key!: string;
}
const ThingSchema = SchemaFactory.createForClass(Thing);

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Thing.name, schema: ThingSchema }]),
  ],
})
class ThingModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** A progress that also lists the phases it was told about, in order. */
function recordingProgress() {
  const phases: string[] = [];
  const inner = bootProgress();
  const progress: BootProgress = {
    enter: (phase, detail) => {
      phases.push(phase);
      inner.enter(phase, detail);
    },
    where: inner.where,
  };
  return { phases, progress };
}

const noRestore: RecordedTeardown['restore'] = () => undefined;

describeLocalMongo('the recorded app boot on MongoDB (#6769)', () => {
  const databases: string[] = [];
  const uniqueDatabase = (label: string) => {
    const name = `recorded_boot_${label}_${process.pid}_${databases.length}`;
    databases.push(name);
    return name;
  };
  /** A second client, so that what the harness reports is checked from outside. */
  let outside: MongoClient;

  beforeAll(async () => {
    outside = new MongoClient(baseMongoUri!);
    await outside.connect();
  });

  afterAll(async () => {
    for (const name of databases) {
      await outside.db(name).dropDatabase();
    }
    await outside.close();
  });

  const databaseNames = async () =>
    (await outside.db().admin().listDatabases()).databases.map(
      (database) => database.name,
    );

  it('enters the phases in order, keeps what it made, and has the unique index before the first request', async () => {
    const name = uniqueDatabase('ok');
    const { phases, progress } = recordingProgress();
    const handles: BootHandles = {};

    const started = await startRecordedApp(
      localMongoDatabaseUri(baseMongoUri!, name),
      { modules: [ThingModule], guards: [], user: {} },
      handles,
      progress,
    );
    try {
      expect(phases).toEqual([
        'connect',
        'module',
        'init',
        'bootstrap',
        'indexes',
      ]);
      expect(progress.where()).toEqual({
        phase: 'indexes',
        detail: '1 of 1 models built',
      });
      expect(handles.app).toBe(started.app);
      expect(handles.connection).toBe(started.connection);
      const indexes = await started.connection
        .collection('recorded_boot_things')
        .indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'key_1', unique: true }),
        ]),
      );
    } finally {
      await started.app.close();
    }
  });

  it('drops the database and closes the app at the end', async () => {
    const name = uniqueDatabase('teardown');
    const handles: BootHandles = {};
    const started = await startRecordedApp(
      localMongoDatabaseUri(baseMongoUri!, name),
      { modules: [ThingModule], guards: [], user: {} },
      handles,
      bootProgress(),
    );
    expect(await databaseNames()).toContain(name);
    const restore = jest.fn();

    await tearDownRecordedApp({
      handles,
      booted: true,
      restore,
      unreplayed: () => [],
      dir: '/rec/none',
    });

    expect(await databaseNames()).not.toContain(name);
    expect(started.connection.readyState).toBe(0);
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('names the connect phase when the boot cannot reach MongoDB, and the teardown closes the connection it had made', async () => {
    const unreachable = new URL(baseMongoUri!);
    unreachable.port = '1';
    unreachable.search = '';
    const { phases, progress } = recordingProgress();
    const handles: BootHandles = {};

    const booting = startRecordedApp(
      localMongoDatabaseUri(unreachable.toString(), uniqueDatabase('down')),
      {
        modules: [ThingModule],
        guards: [],
        user: {},
        // Nest's own retry (nine tries, three seconds apart) is for a server
        // that is starting; here it would only wait.
        mongo: {
          serverSelectionTimeoutMS: 300,
          retryAttempts: 0,
        } as ConnectOptions,
      },
      handles,
      progress,
    );
    await expect(booting).rejects.toThrow();

    expect(phases).toEqual(['connect']);
    expect(progress.where().phase).toBe('connect');
    expect(handles.connection).toBeDefined();
    expect(handles.app).toBeUndefined();

    await expect(
      tearDownRecordedApp({
        booting,
        handles,
        booted: false,
        restore: noRestore,
        unreplayed: () => ['never-replayed.json'],
        dir: '/rec/none',
      }),
    ).resolves.toBeUndefined();
    expect(handles.connection!.readyState).toBe(0);
  });
});
