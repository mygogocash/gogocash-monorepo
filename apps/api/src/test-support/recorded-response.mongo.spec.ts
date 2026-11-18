import { Module } from '@nestjs/common';
import { MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { MongoClient } from 'mongodb';
import type { ConnectOptions, Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from './local-mongo-uri';
import {
  RECORDED_BOOT_BUDGET_MS,
  bootProgress,
  settledWithin,
  tearDownRecordedApp,
  withBootBudget,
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

/**
 * Handles that count the connection attempts of a boot. Nest makes one attempt
 * after another, and the harness keeps each new connection in
 * `handles.connection`: counting those assignments counts the attempts.
 * `madeFirstAttempt` settles when the first one exists: a barrier, so that
 * nothing here guesses how long a boot takes to start.
 */
function countingHandles() {
  const attempts: Connection[] = [];
  let firstAttempt: () => void = () => undefined;
  const madeFirstAttempt = new Promise<void>((resolve) => {
    firstAttempt = resolve;
  });
  const handles: BootHandles = new Proxy({} as BootHandles, {
    set: (target, key, value) => {
      if (key === 'connection') {
        attempts.push(value as Connection);
        firstAttempt();
      }
      return Reflect.set(target, key, value);
    },
  });
  return { attempts, handles, madeFirstAttempt };
}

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

  it('starts no connection attempt after the teardown of a boot that ran out of time while connecting, with the harness default retry (#6785 review, L1)', async () => {
    const unreachable = new URL(baseMongoUri!);
    unreachable.port = '1';
    unreachable.search = '';
    const { progress } = recordingProgress();
    const { attempts, handles, madeFirstAttempt } = countingHandles();

    const booting = startRecordedApp(
      localMongoDatabaseUri(unreachable.toString(), uniqueDatabase('retry')),
      {
        modules: [ThingModule],
        guards: [],
        user: {},
        // No `retryAttempts`: what is tested is the harness's own default.
        // `retryDelay` only shortens the three seconds Nest waits between two
        // attempts, so that an attempt which should not happen shows up within
        // the test.
        mongo: {
          serverSelectionTimeoutMS: 300,
          retryDelay: 50,
        } as ConnectOptions,
      },
      handles,
      progress,
    );
    // The budget runs out by hand, so that it cannot race the first attempt,
    // while that attempt is still waiting for a server.
    let runOut: () => void = () => undefined;
    const budget = withBootBudget(booting, RECORDED_BOOT_BUDGET_MS, progress, {
      setTimeout: (callback) => {
        runOut = callback;
        return 0;
      },
      clearTimeout: () => undefined,
    });
    await madeFirstAttempt;
    runOut();
    await expect(budget).rejects.toThrow('in phase "connect"');

    // The real teardown waits ten seconds for a boot that is still running.
    // This one waits 50 ms: a retry loop that outlasts the wait is what used
    // to be left behind.
    const quick = {
      setTimeout: (callback: () => void) => setTimeout(callback, 50),
      clearTimeout: (timer: unknown) => clearTimeout(timer as NodeJS.Timeout),
    };
    await tearDownRecordedApp(
      {
        booting,
        handles,
        booted: false,
        restore: noRestore,
        unreplayed: () => ['never-replayed.json'],
        dir: '/rec/none',
      },
      () => undefined,
      quick,
    );
    const attemptsAtTeardown = attempts.length;
    expect(handles.connection!.readyState).toBe(0);

    // The boot ends by itself, and no attempt started after the teardown.
    await expect(settledWithin(booting, 10_000)).resolves.toBe(true);
    expect(attempts).toHaveLength(attemptsAtTeardown);
    expect(attempts).toHaveLength(1);
  }, 30_000);

  it('keeps a retryAttempts the spec passes, over the harness default of one attempt', async () => {
    const unreachable = new URL(baseMongoUri!);
    unreachable.port = '1';
    unreachable.search = '';
    const { attempts, handles } = countingHandles();

    await expect(
      startRecordedApp(
        localMongoDatabaseUri(
          unreachable.toString(),
          uniqueDatabase('own-retry'),
        ),
        {
          modules: [ThingModule],
          guards: [],
          user: {},
          // Nest stops at the second failed attempt when it is told two.
          mongo: {
            serverSelectionTimeoutMS: 200,
            retryAttempts: 2,
            retryDelay: 20,
          } as ConnectOptions,
        },
        handles,
        bootProgress(),
      ),
    ).rejects.toThrow();

    expect(attempts).toHaveLength(2);
  }, 30_000);
});
