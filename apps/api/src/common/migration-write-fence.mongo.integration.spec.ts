import { Logger } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import mongoose, {
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  AdminRegion,
  AdminRegionSchema,
} from '../admin/scope/admin-region.schema';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import {
  UserAdmin,
  UserAdminSchema,
} from '../admin/user-admin/schemas/user-admin.schema';
import { AppChromeService } from '../app-chrome/app-chrome.service';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
} from '../app-chrome/schemas/app-chrome.schema';
import { CountriesService } from '../countries/countries.service';
import {
  CountryEntry,
  CountryEntrySchema,
} from '../countries/schemas/country.schema';
import { LandingRailMarketIndexReporter } from '../offer/landing-rail-market-index.reporter';
import {
  LandingRailConfig,
  LandingRailConfigSchema,
} from '../offer/schemas/landing-rail-config.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import {
  installLegacyWriteFence,
  legacyWriteFenceConnectionFactory,
  MigrationWriteFenceError,
  uninstallLegacyWriteFences,
  type WriteFenceLevel,
  type WriteFenceSink,
} from './migration-write-fence';

/**
 * Opt-in proof on a real replica set. CI has no Mongo,
 * so this suite is SKIPPED unless MONGO_TEST_URI is a loopback mongodb:// URI
 * (optionalLocalMongoUri). Every run writes only to its own e2e_* database,
 * which afterAll drops.
 */
const mongoTestUri = optionalLocalMongoUri(process.env.MONGO_TEST_URI);
const describeWithReplSet = mongoTestUri ? describe : describe.skip;
const SUITE_TIMEOUT_MS = 60_000;
const SITE_PREFIX =
  'common/migration-write-fence.mongo.integration.spec.ts#FenceProbe.';
const BOOT_COLLECTIONS = [
  'admin_regions',
  'countries',
  'landingrailconfigs',
  'market_app_chrome',
];
const BOOT_WRITER_COLLECTIONS: ReadonlyArray<readonly [string, string]> = [
  [
    'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit',
    'admin_regions',
  ],
  [
    'app-chrome/app-chrome.service.ts#AppChromeService.onApplicationBootstrap',
    'market_app_chrome',
  ],
  [
    'countries/countries.service.ts#CountriesService.onApplicationBootstrap',
    'countries',
  ],
  [
    'offer/landing-rail-market-index.reporter.ts#LandingRailMarketIndexReporter.onApplicationBootstrap',
    'landingrailconfigs',
  ],
];

interface CapturedLine {
  level: WriteFenceLevel;
  message: string;
}

interface ProbeCountry {
  iso2: string;
  name?: string;
}

const ENFORCED_WRITES = [
  'updateOneExec',
  'updateOneAwait',
  'create',
  'saveNew',
  'saveModified',
  'insertMany',
  'bulkWrite',
  'findOneAndUpdate',
  'aggregateMerge',
  'aggregateOutOption',
  'collectionUpdateMany',
  'connectionBulkWrite',
  'connectionAggregate',
  'connectionDbInsertOne',
  'transactionCreate',
] as const;

type ProbeWrite = (typeof ENFORCED_WRITES)[number];

const REPORTED_WRITES: ReadonlyArray<readonly [ProbeWrite, string, number]> = [
  ['create', 'insertOne', 1],
  ['insertMany', 'insertMany', 1],
  ['updateOneAwait', 'updateOne', 0],
  ['bulkWrite', 'bulkWrite', 1],
  ['connectionDbInsertOne', 'insertOne', 1],
  ['findOneAndUpdate', 'findOneAndUpdate', 0],
];

function perRunUri(label: string): { uri: string; database: string } {
  const database = `e2e_${label}_${process.pid}_${Date.now().toString(36)}`;
  return {
    uri: localMongoDatabaseUri(mongoTestUri as string, database),
    database,
  };
}

function captureSink(): { lines: CapturedLine[]; sink: WriteFenceSink } {
  const lines: CapturedLine[] = [];
  return {
    lines,
    sink: (level, message) => {
      lines.push({ level, message });
    },
  };
}

function hitLines(lines: readonly CapturedLine[]): CapturedLine[] {
  return lines.filter((line) =>
    /^write-fence (report|refused) /.test(line.message),
  );
}

/** Nest Logger output as plain strings; the spies are restored in afterEach. */
function captureNestLines(): string[] {
  const messages: string[] = [];
  const record = (message: unknown): void => {
    messages.push(String(message));
  };
  jest.spyOn(Logger.prototype, 'log').mockImplementation(record);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(record);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(record);
  return messages;
}

/**
 * Boots the four W1 boot writers and their five schemas on `uri`, as AppModule
 * does. The seeds start with `void` in onApplicationBootstrap, so the spied
 * promises are returned for the test to await.
 */
async function bootWriters(uri: string): Promise<{
  moduleRef: TestingModule;
  settleSeeds: () => Promise<void>;
}> {
  const launch = jest.spyOn(AppChromeService.prototype, 'seedLaunchFavorites');
  const countries = jest.spyOn(
    CountriesService.prototype,
    'seedCompiledCountries',
  );
  const rail = jest.spyOn(
    LandingRailMarketIndexReporter.prototype,
    'ensureMarketUniqueIndex',
  );
  const moduleRef = await Test.createTestingModule({
    imports: [
      MongooseModule.forRoot(uri, {
        lazyConnection: true,
        serverSelectionTimeoutMS: 5000,
        connectionFactory: legacyWriteFenceConnectionFactory,
      }),
      MongooseModule.forFeature([
        { name: AdminRegion.name, schema: AdminRegionSchema },
        { name: UserAdmin.name, schema: UserAdminSchema },
        { name: AppChromeEntry.name, schema: AppChromeEntrySchema },
        { name: CountryEntry.name, schema: CountryEntrySchema },
        { name: LandingRailConfig.name, schema: LandingRailConfigSchema },
      ]),
    ],
    providers: [
      AdminScopeService,
      CountriesService,
      AppChromeService,
      LandingRailMarketIndexReporter,
      { provide: AdminActivityService, useValue: { append: jest.fn() } },
    ],
  }).compile();
  await moduleRef.init();
  return {
    moduleRef,
    settleSeeds: async () => {
      await Promise.allSettled(
        [
          ...launch.mock.results,
          ...countries.mock.results,
          ...rail.mock.results,
        ].map((result) => result.value),
      );
    },
  };
}

/**
 * Each method is one write path. A probe method is the innermost application
 * frame that the fence reports as the call site.
 */
class FenceProbe {
  constructor(
    private readonly country: Model<ProbeCountry>,
    private readonly conn: Connection,
  ) {}

  async updateOneExec(): Promise<void> {
    await this.country
      .updateOne({ iso2: 'TH' }, { $set: { name: 'x' } })
      .exec();
  }

  async updateOneAwait(): Promise<void> {
    await this.country.updateOne({ iso2: 'TH' }, { $set: { name: 'x' } });
  }

  async create(): Promise<void> {
    await this.country.create({ iso2: 'TH' });
  }

  async saveNew(): Promise<void> {
    await new this.country({ iso2: 'TH' }).save();
  }

  async saveModified(): Promise<void> {
    const doc = this.country.hydrate({
      _id: new mongoose.Types.ObjectId(),
      iso2: 'TH',
      name: 'a',
    });
    doc.name = 'b';
    await doc.save();
  }

  async insertMany(): Promise<void> {
    await this.country.insertMany([{ iso2: 'TH' }]);
  }

  async bulkWrite(): Promise<void> {
    await this.country.bulkWrite([{ insertOne: { document: { iso2: 'TH' } } }]);
  }

  async findOneAndUpdate(): Promise<void> {
    await this.country.findOneAndUpdate(
      { iso2: 'TH' },
      { $set: { name: 'x' } },
      { returnDocument: 'after' },
    );
  }

  async aggregateMerge(): Promise<void> {
    await this.country.aggregate([
      { $match: {} },
      { $merge: { into: 'countries' } },
    ]);
  }

  async aggregateOutOption(): Promise<void> {
    await this.country.aggregate([{ $match: {} }]).option({ out: 'countries' });
  }

  async collectionUpdateMany(): Promise<void> {
    const raw = this.country.collection as unknown as {
      updateMany(...args: unknown[]): Promise<unknown>;
    };
    // Bracket call, as in the no-server spec: keeps this probe's own frame name.
    await raw['updateMany']({}, { $set: { name: 'x' } });
  }

  async connectionBulkWrite(): Promise<void> {
    // Connection.bulkWrite takes the model name, which the connection resolves.
    await this.conn.bulkWrite<Record<string, ProbeCountry>>([
      {
        model: this.country.modelName,
        name: 'insertOne',
        document: { iso2: 'TH' },
      },
    ]);
  }

  async connectionAggregate(): Promise<void> {
    await this.conn
      .aggregate([{ $documents: [{}] }, { $merge: { into: 'countries' } }])
      .exec();
  }

  async connectionDbInsertOne(): Promise<void> {
    // Bracket call, as in collectionUpdateMany: a dotted call that runs before
    // any await would name the frame after insertOne instead of this probe.
    await this.conn.db.collection('countries')['insertOne']({ iso2: 'TH' });
  }

  async transactionCreate(): Promise<void> {
    const session = await this.conn.startSession();
    try {
      await session.withTransaction(() => this.createInTransaction(session));
    } finally {
      await session.endSession();
    }
  }

  private async createInTransaction(session: ClientSession): Promise<void> {
    await this.country.create([{ iso2: 'TH' }], { session });
  }
}

describeWithReplSet('migration-write-fence: real replica set (opt-in)', () => {
  // Built in beforeAll, never at collection time: a skipped suite has no URI.
  let driverRun: { uri: string; database: string };
  let client: mongoose.mongo.MongoClient;
  let conn: Connection;
  let country: Model<ProbeCountry>;
  let probe: FenceProbe;

  beforeAll(async () => {
    driverRun = perRunUri('wf_driver');
    client = new mongoose.mongo.MongoClient(driverRun.uri, {
      serverSelectionTimeoutMS: 5000,
    });
    await client.connect();
    conn = mongoose.createConnection(driverRun.uri, {
      serverSelectionTimeoutMS: 5000,
    });
    await conn.asPromise();
    country = conn.model<ProbeCountry>(
      'FenceProbeCountry',
      new mongoose.Schema<ProbeCountry>(
        { iso2: String, name: String },
        { collection: 'countries' },
      ),
    );
    await country.init();
    probe = new FenceProbe(country, conn);
  }, SUITE_TIMEOUT_MS);

  beforeEach(async () => {
    // No fence is installed between tests, so this delete is never refused.
    await client.db(driverRun.database).collection('countries').deleteMany({});
  });

  afterEach(() => {
    uninstallLegacyWriteFences();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await conn.close();
    await client.db(driverRun.database).dropDatabase();
    await client.close();
  }, SUITE_TIMEOUT_MS);

  it(
    'given enforce on countries > then every driver write path refuses and nothing is written',
    async () => {
      const { sink } = captureSink();
      const handle = installLegacyWriteFence(
        mongoose.mongo,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      const db = client.db(driverRun.database);
      await expect(
        db.collection('countries').insertOne({}),
      ).rejects.toBeInstanceOf(MigrationWriteFenceError);
      expect(() =>
        db.collection('offers').aggregate([{ $out: 'countries' }]),
      ).toThrow(MigrationWriteFenceError);
      expect(() =>
        db.aggregate([{ $documents: [] }, { $merge: { into: 'countries' } }]),
      ).toThrow(MigrationWriteFenceError);
      expect(() =>
        db
          .collection('offers')
          .aggregate([{ $match: {} }], { out: 'countries' }),
      ).toThrow(MigrationWriteFenceError);
      expect(() =>
        db.aggregate([{ $documents: [] }], { out: 'countries' }),
      ).toThrow(MigrationWriteFenceError);
      const cursor = db.collection('offers').aggregate([{ $match: {} }]);
      expect(() => cursor.out('countries')).toThrow(MigrationWriteFenceError);
      expect(() => cursor.addStage({ $merge: { into: 'countries' } })).toThrow(
        MigrationWriteFenceError,
      );
      expect(cursor.match({})).toBe(cursor);
      await expect(
        client.bulkWrite([
          {
            namespace: `${driverRun.database}.countries`,
            name: 'insertOne',
            document: {},
          },
        ]),
      ).rejects.toMatchObject({ operation: 'client.bulkWrite' });
      await expect(db.collection('countries').countDocuments({})).resolves.toBe(
        0,
      );
      handle.uninstall();
    },
    SUITE_TIMEOUT_MS,
  );

  it(
    'given enforce on countries > then every Mongoose write path refuses, names its probe method, and writes nothing',
    async () => {
      const { lines, sink } = captureSink();
      const handle = installLegacyWriteFence(
        mongoose.mongo,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      for (const method of ENFORCED_WRITES) {
        const before = hitLines(lines).length;
        await expect(probe[method]()).rejects.toBeInstanceOf(
          MigrationWriteFenceError,
        );
        const added = hitLines(lines).slice(before);
        expect(added).toHaveLength(1);
        expect(added[0].level).toBe('error');
        if (method === 'aggregateMerge') {
          expect(added[0].message).toContain(
            'collection=countries op=aggregate.merge site=unknown',
          );
        } else if (method === 'aggregateOutOption') {
          expect(added[0].message).toContain(
            'collection=countries op=aggregate.out site=unknown',
          );
        } else if (method === 'connectionAggregate') {
          expect(added[0].message).toContain(
            'collection=countries op=db.aggregate.merge',
          );
        } else {
          const site =
            method === 'transactionCreate' ? 'createInTransaction' : method;
          expect(added[0].message).toContain(`collection=countries`);
          expect(added[0].message).toContain(`site=${SITE_PREFIX}${site}`);
        }
      }
      handle.uninstall();
      await expect(country.countDocuments({}).exec()).resolves.toBe(0);
    },
    SUITE_TIMEOUT_MS,
  );

  it(
    'given enforce on countries with one existing document > then reads still return it',
    async () => {
      await country.create({ iso2: 'SG' });
      const { sink } = captureSink();
      const handle = installLegacyWriteFence(
        mongoose.mongo,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      await expect(country.countDocuments({}).exec()).resolves.toBe(1);
      await expect(country.find({}).exec()).resolves.toMatchObject([
        { iso2: 'SG' },
      ]);
      await expect(
        country.findOne({ iso2: 'SG' }).exec(),
      ).resolves.toMatchObject({ iso2: 'SG' });
      handle.uninstall();
    },
    SUITE_TIMEOUT_MS,
  );

  it(
    'given report on countries > then each write lands and logs exactly one report line for its probe method',
    async () => {
      const { lines, sink } = captureSink();
      const handle = installLegacyWriteFence(
        mongoose.mongo,
        { mode: 'report', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      let expected = 0;
      for (const [method, op, delta] of REPORTED_WRITES) {
        const before = hitLines(lines).length;
        await probe[method]();
        expected += delta;
        const added = hitLines(lines).slice(before);
        expect(added).toHaveLength(1);
        expect(added[0].level).toBe('warn');
        // The line may end with an entry= frame (the outermost app frame) that
        // the harness adds; the collection, op and site must match exactly.
        const head = `write-fence report collection=countries op=${op} site=${SITE_PREFIX}${method}`;
        expect(added[0].message.startsWith(head)).toBe(true);
        expect(added[0].message.slice(head.length)).toMatch(/^( entry=\S+)?$/);
        await expect(country.countDocuments({}).exec()).resolves.toBe(expected);
      }
      handle.uninstall();
    },
    SUITE_TIMEOUT_MS,
  );

  describe('boot writers on the fenced collections', () => {
    afterEach(() => {
      delete process.env.LEGACY_WRITE_FENCE;
      delete process.env.LEGACY_WRITE_FENCE_MODE;
    });

    it(
      'given enforce on the four boot-writer collections > then init resolves, the four collections stay empty, four skipped lines appear and no refusal is logged',
      async () => {
        const boot = perRunUri('wf_boot_enforce');
        process.env.LEGACY_WRITE_FENCE = BOOT_COLLECTIONS.join(',');
        process.env.LEGACY_WRITE_FENCE_MODE = 'enforce';
        const nestLines = captureNestLines();
        const booted = await bootWriters(boot.uri);
        try {
          await booted.settleSeeds();
          const connection =
            booted.moduleRef.get<Connection>(getConnectionToken());
          await connection.asPromise();
          for (const name of BOOT_COLLECTIONS) {
            await expect(
              connection.db.collection(name).countDocuments({}),
            ).resolves.toBe(0);
          }
          const fenceLines = nestLines.filter((line) =>
            line.startsWith('write-fence '),
          );
          expect(
            fenceLines.filter((line) =>
              line.startsWith(
                'write-fence installed mode=enforce collections=',
              ),
            ),
          ).toHaveLength(1);
          const skipped = fenceLines.filter((line) =>
            line.startsWith('write-fence boot-writer skipped '),
          );
          expect(skipped).toHaveLength(BOOT_WRITER_COLLECTIONS.length);
          for (const [writer, collection] of BOOT_WRITER_COLLECTIONS) {
            expect(skipped).toContain(
              `write-fence boot-writer skipped writer=${writer} collection=${collection} reason=enforce`,
            );
          }
          expect(
            fenceLines.filter((line) =>
              line.startsWith('write-fence refused '),
            ),
          ).toHaveLength(0);
          await connection.db.dropDatabase();
        } finally {
          await booted.moduleRef.close();
        }
      },
      SUITE_TIMEOUT_MS,
    );

    it(
      'given report on the four boot-writer collections > then the seeds are written, each writer logs one allowed line, and report lines name each writer',
      async () => {
        const boot = perRunUri('wf_boot_report');
        process.env.LEGACY_WRITE_FENCE = BOOT_COLLECTIONS.join(',');
        process.env.LEGACY_WRITE_FENCE_MODE = 'report';
        const nestLines = captureNestLines();
        const booted = await bootWriters(boot.uri);
        try {
          await booted.settleSeeds();
          const connection =
            booted.moduleRef.get<Connection>(getConnectionToken());
          await connection.asPromise();
          const fenceLines = nestLines.filter((line) =>
            line.startsWith('write-fence '),
          );
          for (const [writer, collection] of BOOT_WRITER_COLLECTIONS) {
            expect(fenceLines).toContain(
              `write-fence boot-writer allowed writer=${writer} collection=${collection} mode=report`,
            );
          }
          const reportLines = fenceLines.filter((line) =>
            line.startsWith('write-fence report '),
          );
          for (const className of [
            'AdminScopeService',
            'AppChromeService',
            'CountriesService',
            'LandingRailMarketIndexReporter',
          ]) {
            expect(
              reportLines.some((line) => line.includes(`${className}.`)),
            ).toBe(true);
          }
          expect(
            fenceLines.filter((line) =>
              line.startsWith('write-fence refused '),
            ),
          ).toHaveLength(0);
          expect(
            fenceLines.filter((line) =>
              line.startsWith('write-fence boot-writer skipped '),
            ),
          ).toHaveLength(0);
          await expect(
            connection.db.collection('countries').countDocuments({}),
          ).resolves.toBeGreaterThan(0);
          await expect(
            connection.db.collection('market_app_chrome').countDocuments({}),
          ).resolves.toBeGreaterThan(0);
          await expect(
            connection.db.collection('admin_regions').countDocuments({}),
          ).resolves.toBeGreaterThan(0);
          await connection.db.dropDatabase();
        } finally {
          await booted.moduleRef.close();
        }
      },
      SUITE_TIMEOUT_MS,
    );
  });
});
