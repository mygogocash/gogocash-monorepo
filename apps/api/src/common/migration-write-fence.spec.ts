import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { type Connection } from 'mongoose';
import {
  DDL_COLLECTION_METHODS,
  FENCEABLE_COLLECTIONS,
  FENCED_COLLECTION_METHODS,
  INTERNAL_COLLECTION_METHODS,
  MigrationWriteFenceError,
  READ_COLLECTION_METHODS,
  WriteFenceDedupe,
  assertLegacyWriteFence,
  describeLegacyWriteFence,
  installLegacyWriteFence,
  legacyWriteFenceConnectionFactory,
  parseLegacyWriteFence,
  resolveWriteCallSite,
  uninstallLegacyWriteFences,
  type WriteFenceDriver,
  type WriteFenceSink,
} from './migration-write-fence';

const REPO_ROOT = resolve(__dirname, '../../../..');

interface CapturedLine {
  readonly level: string;
  readonly message: string;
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

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

interface FakeCall {
  readonly op: string;
  readonly self: unknown;
  readonly args: unknown[];
  readonly result: unknown;
}

/**
 * A driver module shaped like the real one (Collection, Db, MongoClient and
 * AggregationCursor classes). Each method records its call and returns the
 * value it recorded, so tests can check identity with `toBe`.
 */
function makeFakeDriver() {
  const calls: FakeCall[] = [];
  const note = <T>(
    op: string,
    self: unknown,
    args: unknown[],
    result: T,
  ): T => {
    calls.push({ op, self, args, result });
    return result;
  };

  class AggregationCursor {
    addStage(stage: unknown): this {
      return note('addStage', this, [stage], this);
    }

    out(collection: string): this {
      return this.addStage({ $out: collection });
    }

    match(filter: unknown): this {
      return this.addStage({ $match: filter });
    }
  }

  class Db {
    constructor(readonly databaseName: string) {}

    aggregate(...args: unknown[]): AggregationCursor {
      return note('db.aggregate', this, args, new AggregationCursor());
    }
  }

  class Collection {
    constructor(readonly collectionName: string) {}

    insertOne(...args: unknown[]): Promise<unknown> {
      return note(
        'insertOne',
        this,
        args,
        Promise.resolve({ op: 'insertOne' }),
      );
    }

    insertMany(...args: unknown[]): Promise<unknown> {
      const docs = args[0] as unknown[];
      const result = Promise.resolve({ op: 'insertMany' });
      // The driver's insertMany calls bulkWrite before its first await.
      this.bulkWrite(docs.map((document) => ({ insertOne: { document } })));
      return note('insertMany', this, args, result);
    }

    bulkWrite(...args: unknown[]): Promise<unknown> {
      return note(
        'bulkWrite',
        this,
        args,
        Promise.resolve({ op: 'bulkWrite' }),
      );
    }

    updateOne(...args: unknown[]): Promise<unknown> {
      return note(
        'updateOne',
        this,
        args,
        Promise.resolve({ op: 'updateOne' }),
      );
    }

    updateMany(...args: unknown[]): Promise<unknown> {
      return note(
        'updateMany',
        this,
        args,
        Promise.resolve({ op: 'updateMany' }),
      );
    }

    replaceOne(...args: unknown[]): Promise<unknown> {
      return note(
        'replaceOne',
        this,
        args,
        Promise.resolve({ op: 'replaceOne' }),
      );
    }

    deleteOne(...args: unknown[]): Promise<unknown> {
      return note(
        'deleteOne',
        this,
        args,
        Promise.resolve({ op: 'deleteOne' }),
      );
    }

    deleteMany(...args: unknown[]): Promise<unknown> {
      return note(
        'deleteMany',
        this,
        args,
        Promise.resolve({ op: 'deleteMany' }),
      );
    }

    findOneAndUpdate(...args: unknown[]): Promise<unknown> {
      return note(
        'findOneAndUpdate',
        this,
        args,
        Promise.resolve({ op: 'findOneAndUpdate' }),
      );
    }

    findOneAndReplace(...args: unknown[]): Promise<unknown> {
      return note(
        'findOneAndReplace',
        this,
        args,
        Promise.resolve({ op: 'findOneAndReplace' }),
      );
    }

    findOneAndDelete(...args: unknown[]): Promise<unknown> {
      return note(
        'findOneAndDelete',
        this,
        args,
        Promise.resolve({ op: 'findOneAndDelete' }),
      );
    }

    rename(...args: unknown[]): Promise<unknown> {
      return note('rename', this, args, Promise.resolve({ op: 'rename' }));
    }

    drop(...args: unknown[]): Promise<unknown> {
      return note('drop', this, args, Promise.resolve({ op: 'drop' }));
    }

    aggregate(...args: unknown[]): AggregationCursor {
      return note('aggregate', this, args, new AggregationCursor());
    }
  }

  class MongoClient {
    db(name: string): Db {
      return new Db(name);
    }

    bulkWrite(...args: unknown[]): Promise<unknown> {
      return note(
        'client.bulkWrite',
        this,
        args,
        Promise.resolve({ op: 'client.bulkWrite' }),
      );
    }
  }

  return {
    driver: { Collection, Db, MongoClient, AggregationCursor },
    calls,
  };
}

/** Every method the interceptor wraps, on the fake driver that defines it. */
function wrapPoints(driver: WriteFenceDriver): Array<{
  label: string;
  proto: Record<string, unknown>;
  name: string;
}> {
  const points: Array<{
    label: string;
    proto: Record<string, unknown>;
    name: string;
  }> = [];
  const collectionProto = driver.Collection.prototype as unknown as Record<
    string,
    unknown
  >;
  for (const name of FENCED_COLLECTION_METHODS) {
    if (typeof collectionProto[name] === 'function') {
      points.push({
        label: `Collection.${name}`,
        proto: collectionProto,
        name,
      });
    }
  }
  points.push({
    label: 'Db.aggregate',
    proto: driver.Db.prototype as unknown as Record<string, unknown>,
    name: 'aggregate',
  });
  points.push({
    label: 'AggregationCursor.addStage',
    proto: driver.AggregationCursor.prototype as unknown as Record<
      string,
      unknown
    >,
    name: 'addStage',
  });
  points.push({
    label: 'MongoClient.bulkWrite',
    proto: driver.MongoClient.prototype as unknown as Record<string, unknown>,
    name: 'bulkWrite',
  });
  return points;
}

/**
 * The call site a real Nest write reports: the class and method that made the
 * write. The fence file is excluded by path; this spec file is an app frame.
 *
 * The write is a bracket call on purpose. Under jest a dotted call names the
 * frame after the called method (FenceProbe.updateOne instead of
 * FenceProbe.write), while the bracket form keeps the probe's own name.
 * Plain node and production frames are native either way.
 */
class FenceProbe {
  constructor(private readonly driver: WriteFenceDriver) {}

  write(collection: string): { result: unknown; target: unknown } {
    const Collection = this.driver.Collection as unknown as new (
      name: string,
    ) => { updateOne(...args: unknown[]): unknown };
    const target = new Collection(collection);
    const result = target['updateOne']({ _id: 1 }, { $set: { a: 1 } });
    return { result, target };
  }
}

describe('migration-write-fence: the fenceable list', () => {
  it('given the draft app_config DDL > then FENCEABLE_COLLECTIONS equals its CREATE TABLE names, each with a matching contract', () => {
    const ddl = readFileSync(
      resolve(REPO_ROOT, 'packages/db/ddl/draft/app_config.sql'),
      'utf8',
    );
    const tables = [...ddl.matchAll(/CREATE TABLE "app_config"\."([a-z_]+)"/g)]
      .map((match) => match[1])
      .sort();
    expect(tables).toHaveLength(15);
    expect([...FENCEABLE_COLLECTIONS].sort()).toEqual(tables);
    for (const name of tables) {
      const contract = JSON.parse(
        readFileSync(
          resolve(REPO_ROOT, 'packages/db/contracts/code', `${name}.json`),
          'utf8',
        ),
      ) as { namespace?: { collection?: string } };
      expect(contract.namespace?.collection).toBe(name);
    }
  });
});

describe('migration-write-fence: interceptor on a fake driver', () => {
  afterEach(() => {
    uninstallLegacyWriteFences();
  });

  it('given MODE=off with admin_regions listed > then the factory returns the same connection, every wrapped method stays its saved original (===), and no installed line is logged', () => {
    const savedList = process.env.LEGACY_WRITE_FENCE;
    const savedMode = process.env.LEGACY_WRITE_FENCE_MODE;
    process.env.LEGACY_WRITE_FENCE = 'admin_regions';
    process.env.LEGACY_WRITE_FENCE_MODE = 'off';
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const { driver } = makeFakeDriver();
      const points = wrapPoints(driver);
      const originals = points.map((point) => point.proto[point.name]);
      const connection = { base: { mongo: driver } } as unknown as Connection;
      expect(legacyWriteFenceConnectionFactory(connection)).toBe(connection);
      points.forEach((point, index) => {
        expect(point.proto[point.name]).toBe(originals[index]);
      });
      expect(
        logSpy.mock.calls.some(([message]) =>
          String(message).startsWith('write-fence installed'),
        ),
      ).toBe(false);
    } finally {
      if (savedList === undefined) delete process.env.LEGACY_WRITE_FENCE;
      else process.env.LEGACY_WRITE_FENCE = savedList;
      if (savedMode === undefined) delete process.env.LEGACY_WRITE_FENCE_MODE;
      else process.env.LEGACY_WRITE_FENCE_MODE = savedMode;
      logSpy.mockRestore();
    }
  });

  it('given report on countries > then countries.updateOne returns the original promise (===), calls it once with the same this and args, and logs one line naming the call site', () => {
    const { driver, calls } = makeFakeDriver();
    const { lines, sink } = captureSink();
    const handle = installLegacyWriteFence(
      driver,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const { result, target } = new FenceProbe(driver).write('countries');
    const updates = calls.filter((call) => call.op === 'updateOne');
    expect(updates).toHaveLength(1);
    expect(result).toBe(updates[0].result);
    expect(updates[0].self).toBe(target);
    expect(updates[0].args).toEqual([{ _id: 1 }, { $set: { a: 1 } }]);
    const hits = hitLines(lines);
    expect(hits).toHaveLength(1);
    expect(hits[0].level).toBe('warn');
    expect(hits[0].message).toContain(
      'collection=countries op=updateOne site=common/migration-write-fence.spec.ts#FenceProbe.write',
    );
    handle.uninstall();
  });

  it('given report on countries > then an admin_regions write logs nothing and returns the original promise', () => {
    const { driver, calls } = makeFakeDriver();
    const { lines, sink } = captureSink();
    const handle = installLegacyWriteFence(
      driver,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const returned = new driver.Collection('admin_regions').updateOne(
      { slug: 'sea' },
      {},
    );
    expect(calls[calls.length - 1].result).toBe(returned);
    expect(hitLines(lines)).toHaveLength(0);
    handle.uninstall();
  });

  const ENFORCE_TABLE: Array<[string, unknown[]]> = [
    ['insertOne', [{}]],
    ['insertMany', [[{}]]],
    ['bulkWrite', [[{}]]],
    ['updateOne', [{}, {}]],
    ['updateMany', [{}, {}]],
    ['replaceOne', [{}, {}]],
    ['deleteOne', [{}]],
    ['deleteMany', [{}]],
    ['findOneAndUpdate', [{}, {}]],
    ['findOneAndReplace', [{}, {}]],
    ['findOneAndDelete', [{}]],
    ['rename', ['x']],
    ['drop', []],
  ];

  it.each(ENFORCE_TABLE)(
    'given enforce on countries > then %s rejects with MigrationWriteFenceError and the original is never called',
    async (op, args) => {
      const { driver, calls } = makeFakeDriver();
      const { sink } = captureSink();
      const handle = installLegacyWriteFence(
        driver,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      const target = new driver.Collection('countries') as unknown as Record<
        string,
        (...callArgs: unknown[]) => Promise<unknown>
      >;
      const pending = target[op](...args);
      await expect(pending).rejects.toBeInstanceOf(MigrationWriteFenceError);
      await expect(pending).rejects.toMatchObject({
        code: 'LEGACY_WRITE_FENCE',
        collection: 'countries',
        operation: op,
      });
      expect(calls.some((call) => call.op === op)).toBe(false);
      handle.uninstall();
    },
  );

  it('given enforce > then insertMany logs exactly one refusal (op=insertMany) and never reaches bulkWrite; given report > then insertMany logs one line, not two', async () => {
    const enforced = makeFakeDriver();
    const enforcedLog = captureSink();
    const enforceHandle = installLegacyWriteFence(
      enforced.driver,
      { mode: 'enforce', collections: ['countries'] },
      { sink: enforcedLog.sink, now: () => 0 },
    );
    const refusal = new enforced.driver.Collection('countries').insertMany([
      {},
      {},
    ]);
    await expect(refusal).rejects.toBeInstanceOf(MigrationWriteFenceError);
    const enforcedHits = hitLines(enforcedLog.lines);
    expect(enforcedHits).toHaveLength(1);
    expect(enforcedHits[0].message).toContain('op=insertMany');
    expect(enforced.calls.some((call) => call.op === 'bulkWrite')).toBe(false);
    enforceHandle.uninstall();

    const reported = makeFakeDriver();
    const reportedLog = captureSink();
    const reportHandle = installLegacyWriteFence(
      reported.driver,
      { mode: 'report', collections: ['countries'] },
      { sink: reportedLog.sink, now: () => 0 },
    );
    await new reported.driver.Collection('countries').insertMany([{}, {}]);
    expect(hitLines(reportedLog.lines)).toHaveLength(1);
    expect(
      reported.calls.filter((call) => call.op === 'insertMany'),
    ).toHaveLength(1);
    expect(
      reported.calls.filter((call) => call.op === 'bulkWrite'),
    ).toHaveLength(1);
    reportHandle.uninstall();
  });

  interface AggregateCase {
    readonly label: string;
    readonly source: string;
    readonly pipeline: unknown[];
    readonly options?: Record<string, unknown>;
    readonly op?: string;
  }

  const AGGREGATE_CASES: readonly AggregateCase[] = [
    {
      label: '[$match] on countries calls through',
      source: 'countries',
      pipeline: [{ $match: {} }],
    },
    {
      label: '{$out: offers_copy} calls through',
      source: 'countries',
      pipeline: [{ $out: 'offers_copy' }],
    },
    {
      label: '[$match, {$out: countries}] throws aggregate.out',
      source: 'offers',
      pipeline: [{ $match: {} }, { $out: 'countries' }],
      op: 'aggregate.out',
    },
    {
      label: '{$out: {db, coll: countries}} throws aggregate.out',
      source: 'offers',
      pipeline: [{ $out: { db: 'x', coll: 'countries' } }],
      op: 'aggregate.out',
    },
    {
      label: '{$merge: countries} throws aggregate.merge',
      source: 'offers',
      pipeline: [{ $merge: 'countries' }],
      op: 'aggregate.merge',
    },
    {
      label: '{$merge: {into: countries}} throws aggregate.merge',
      source: 'offers',
      pipeline: [{ $merge: { into: 'countries' } }],
      op: 'aggregate.merge',
    },
    {
      label: '{$merge: {into: {db, coll: countries}}} throws aggregate.merge',
      source: 'offers',
      pipeline: [{ $merge: { into: { db: 'x', coll: 'countries' } } }],
      op: 'aggregate.merge',
    },
    {
      label: 'options {out: offers_copy} on countries calls through',
      source: 'countries',
      pipeline: [{ $match: {} }],
      options: { out: 'offers_copy' },
    },
    {
      label:
        '[$match] from offers with options {out: countries} throws aggregate.out',
      source: 'offers',
      pipeline: [{ $match: {} }],
      options: { out: 'countries' },
      op: 'aggregate.out',
    },
  ];

  it.each(AGGREGATE_CASES)(
    'given enforce on countries > then Collection.aggregate: $label',
    (testCase) => {
      const { driver } = makeFakeDriver();
      const { sink } = captureSink();
      const handle = installLegacyWriteFence(
        driver,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      );
      const collection = new driver.Collection(testCase.source);
      const error = thrownBy(() =>
        collection.aggregate(testCase.pipeline, testCase.options),
      );
      if (testCase.op === undefined) {
        expect(error).toBeUndefined();
      } else {
        expect(error).toMatchObject({
          code: 'LEGACY_WRITE_FENCE',
          collection: 'countries',
          operation: testCase.op,
        });
      }
      handle.uninstall();
    },
  );

  it('given an unknown $merge shape > then enforce refuses it as collection=? and report logs collection=? and calls through', () => {
    const pipeline = [{ $merge: { into: 42 } }];
    const enforced = makeFakeDriver();
    const enforcedLog = captureSink();
    const enforceHandle = installLegacyWriteFence(
      enforced.driver,
      { mode: 'enforce', collections: ['countries'] },
      { sink: enforcedLog.sink, now: () => 0 },
    );
    expect(
      thrownBy(() =>
        new enforced.driver.Collection('offers').aggregate(pipeline),
      ),
    ).toMatchObject({ collection: '?', operation: 'aggregate.merge' });
    enforceHandle.uninstall();

    const reported = makeFakeDriver();
    const reportedLog = captureSink();
    const reportHandle = installLegacyWriteFence(
      reported.driver,
      { mode: 'report', collections: ['countries'] },
      { sink: reportedLog.sink, now: () => 0 },
    );
    expect(
      thrownBy(() =>
        new reported.driver.Collection('offers').aggregate(pipeline),
      ),
    ).toBeUndefined();
    expect(hitLines(reportedLog.lines)[0]?.message).toContain(
      'collection=? op=aggregate.merge',
    );
    reportHandle.uninstall();
  });

  it('given report on countries > then an aggregate whose options name countries as the out target logs one aggregate.out line and calls the original once', () => {
    const { driver, calls } = makeFakeDriver();
    const { lines, sink } = captureSink();
    const handle = installLegacyWriteFence(
      driver,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const cursor = new driver.Collection('offers').aggregate([{ $match: {} }], {
      out: 'countries',
    });
    const aggregates = calls.filter((call) => call.op === 'aggregate');
    expect(aggregates).toHaveLength(1);
    expect(cursor).toBe(aggregates[0].result);
    const hits = hitLines(lines);
    expect(hits).toHaveLength(1);
    expect(hits[0].level).toBe('warn');
    expect(hits[0].message).toContain(
      'collection=countries op=aggregate.out site=',
    );
    handle.uninstall();
  });

  it('given enforce on countries > then the other prototypes follow the same rules: Db.aggregate, cursor.addStage and out, and client.bulkWrite', async () => {
    const { driver, calls } = makeFakeDriver();
    const { sink } = captureSink();
    const handle = installLegacyWriteFence(
      driver,
      { mode: 'enforce', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const client = new driver.MongoClient();
    const db = client.db('t');
    expect(
      thrownBy(() =>
        db.aggregate([{ $documents: [] }, { $merge: { into: 'countries' } }]),
      ),
    ).toMatchObject({
      collection: 'countries',
      operation: 'db.aggregate.merge',
    });
    expect(
      thrownBy(() =>
        db.aggregate([{ $documents: [] }, { $out: 'offers_copy' }]),
      ),
    ).toBeUndefined();
    expect(
      thrownBy(() => db.aggregate([{ $documents: [] }], { out: 'countries' })),
    ).toMatchObject({
      collection: 'countries',
      operation: 'db.aggregate.out',
    });
    expect(
      thrownBy(() =>
        db.aggregate([{ $documents: [] }], { out: 'offers_copy' }),
      ),
    ).toBeUndefined();

    const cursor = new driver.AggregationCursor();
    expect(cursor.addStage({ $match: {} })).toBe(cursor);
    expect(cursor.out('offers_copy')).toBe(cursor);
    expect(thrownBy(() => cursor.out('countries'))).toMatchObject({
      collection: 'countries',
      operation: 'cursor.out',
    });
    expect(
      thrownBy(() => cursor.addStage({ $merge: { into: 'countries' } })),
    ).toMatchObject({ collection: 'countries', operation: 'cursor.merge' });

    await expect(
      client.bulkWrite([{ namespace: 't.offers' }]),
    ).resolves.toBeDefined();
    expect(calls.filter((call) => call.op === 'client.bulkWrite')).toHaveLength(
      1,
    );
    await expect(
      client.bulkWrite([
        { namespace: 't.offers' },
        { namespace: 't.countries' },
      ]),
    ).rejects.toMatchObject({
      collection: 'countries',
      operation: 'client.bulkWrite',
    });
    await expect(
      client.bulkWrite([{ name: 'insertOne' }]),
    ).rejects.toMatchObject({ collection: '?', operation: 'client.bulkWrite' });
    handle.uninstall();
  });

  it('given enforce on admin_regions and countries > then admin_regions.rename(countries) and countries.rename(x) are both refused', async () => {
    const { driver } = makeFakeDriver();
    const { sink } = captureSink();
    const handle = installLegacyWriteFence(
      driver,
      { mode: 'enforce', collections: ['admin_regions', 'countries'] },
      { sink, now: () => 0 },
    );
    await expect(
      new driver.Collection('admin_regions').rename('countries'),
    ).rejects.toMatchObject({ code: 'LEGACY_WRITE_FENCE' });
    await expect(
      new driver.Collection('countries').rename('x'),
    ).rejects.toMatchObject({ collection: 'countries', operation: 'rename' });
    handle.uninstall();
  });

  it('given repeated identical hits > then the dedupe logs the first hit, counts repeats for 60 s, and logs again with repeats=<count> at 60 s', () => {
    const dedupe = new WriteFenceDedupe();
    const t0 = 1_000_000;
    expect(dedupe.observe('k1', t0)).toEqual({ log: true, repeats: 0 });
    expect(dedupe.observe('k1', t0 + 59_000)).toEqual({
      log: false,
      repeats: 0,
    });
    expect(dedupe.observe('k1', t0 + 60_000)).toEqual({
      log: true,
      repeats: 1,
    });
    expect(dedupe.observe('k2', t0 + 60_000)).toEqual({
      log: true,
      repeats: 0,
    });
  });

  it('given 1,001 distinct keys > then the oldest key is evicted and its next hit logs again', () => {
    const dedupe = new WriteFenceDedupe();
    const t0 = 5_000;
    for (let index = 0; index < 1_000; index += 1) {
      dedupe.observe(`k${index}`, t0);
    }
    expect(dedupe.observe('k1000', t0).log).toBe(true);
    expect(dedupe.observe('k1', t0).log).toBe(false);
    expect(dedupe.observe('k0', t0).log).toBe(true);
  });

  it('given values in every field > then no logged line and no error text contains them', async () => {
    const SECRET = 'SENTINEL-7f3a';
    const EMAIL = 'ops@example.com';
    const OBJECT_ID = '65f0c0ffee0000000000abcd';
    const { driver } = makeFakeDriver();
    const { lines, sink } = captureSink();
    const texts: string[] = [];
    const remember = (error: unknown): void => {
      texts.push(String(error));
      if (error instanceof Error) texts.push(error.message);
    };
    for (const mode of ['report', 'enforce'] as const) {
      const handle = installLegacyWriteFence(
        driver,
        { mode, collections: ['countries'] },
        { sink, now: () => 0 },
      );
      const countries = new driver.Collection('countries');
      const pending = [
        countries.updateOne(
          { email: EMAIL, _id: OBJECT_ID },
          { $set: { note: SECRET } },
        ),
        countries.insertOne({ note: SECRET, email: EMAIL }),
        new driver.MongoClient().bulkWrite([
          { namespace: `${SECRET}.countries`, document: { email: EMAIL } },
        ]),
      ];
      for (const write of pending) {
        await write.catch(remember);
      }
      const syncError = thrownBy(() =>
        new driver.Collection('offers').aggregate([
          { $match: { note: SECRET } },
          { $merge: { into: 'countries', on: EMAIL } },
        ]),
      );
      if (syncError !== undefined) remember(syncError);
      handle.uninstall();
    }
    const everything = [...lines.map((line) => line.message), ...texts].join(
      '\n',
    );
    expect(hitLines(lines).length).toBeGreaterThan(0);
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(EMAIL);
    expect(everything).not.toContain(OBJECT_ID);
  });

  it('given install twice with the same config > then wrapped once; given a different config > then it throws; given uninstall > then every original is restored (===)', () => {
    const { driver } = makeFakeDriver();
    const points = wrapPoints(driver);
    const originals = points.map((point) => point.proto[point.name]);
    const { sink } = captureSink();
    const first = installLegacyWriteFence(
      driver,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const wrappedOnce = points.map((point) => point.proto[point.name]);
    expect(wrappedOnce.some((fn, index) => fn !== originals[index])).toBe(true);
    const second = installLegacyWriteFence(
      driver,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    points.forEach((point, index) => {
      expect(point.proto[point.name]).toBe(wrappedOnce[index]);
    });
    expect(() =>
      installLegacyWriteFence(
        driver,
        { mode: 'enforce', collections: ['countries'] },
        { sink, now: () => 0 },
      ),
    ).toThrow(
      'write-fence is already installed with a different configuration',
    );
    first.uninstall();
    second.uninstall();
    points.forEach((point, index) => {
      expect(point.proto[point.name]).toBe(originals[index]);
    });
  });
});

describe('migration-write-fence: write call sites', () => {
  const ROOT = '/app/apps/api/dist';
  const SELF = '/app/apps/api/dist/common/migration-write-fence.js';

  it('given a dist stack with the fence frame, Nest and mongoose frames > then site is the innermost app frame and entry the outermost non-entry app frame', () => {
    const stack = [
      'Error',
      `    at recordHit (${SELF}:60:11)`,
      `    at Object.updateOne (${SELF}:90:5)`,
      '    at NativeCollection.<computed> [as updateOne] (/app/apps/api/node_modules/mongoose/lib/drivers/node-mongodb-native/collection.js:195:33)',
      '    at Model.updateOne (/app/apps/api/node_modules/mongoose/lib/model.js:10:1)',
      '    at async AdminScopeService.seedDefaultRegion (/app/apps/api/dist/admin/scope/admin-scope.service.js:67:9)',
      '    at async AdminScopeService.onModuleInit (/app/apps/api/dist/admin/scope/admin-scope.service.js:30:9)',
      '    at async Promise.all (index 3)',
      '    at async NestFactoryStatic.init (/app/apps/api/node_modules/@nestjs/core/nest-factory.js:1:1)',
      '    at async bootstrap (/app/apps/api/dist/main.js:40:15)',
    ].join('\n');
    const expected = {
      site: 'admin/scope/admin-scope.service.ts#AdminScopeService.seedDefaultRegion',
      entry:
        'admin/scope/admin-scope.service.ts#AdminScopeService.onModuleInit',
    };
    expect(resolveWriteCallSite(stack, ROOT, SELF)).toEqual(expected);
    const workerStack = stack.replace(
      'dist/main.js:40:15',
      'dist/worker.js:35:9',
    );
    expect(resolveWriteCallSite(workerStack, ROOT, SELF)).toEqual(expected);
  });

  it('given only node_modules and node: frames, or a path outside root > then site is unknown with no entry', () => {
    const stack = [
      'Error',
      '    at fn (/app/apps/api/node_modules/a/index.js:1:1)',
      '    at node:internal/process/task_queues:95:5',
      '    at run (/app/apps/api/dist2/x.js:1:2)',
    ].join('\n');
    const result = resolveWriteCallSite(stack, ROOT, SELF);
    expect(result.site).toBe('unknown');
    expect(result.entry).toBeUndefined();
  });

  it('given nameless frames and bracketed method names > then they format as x.ts#<anonymous> and drop the [as ...] suffix', () => {
    const nameless = [
      'Error',
      '    at /app/apps/api/dist/x.js:1:2',
      '    at async /app/apps/api/dist/x.js:1:2',
    ].join('\n');
    expect(resolveWriteCallSite(nameless, ROOT, SELF).site).toBe(
      'x.ts#<anonymous>',
    );
    const bracketed = [
      'Error',
      '    at NativeCollection.<computed> [as updateOne] (/app/apps/api/dist/a/b.js:1:2)',
    ].join('\n');
    expect(resolveWriteCallSite(bracketed, ROOT, SELF).site).toBe(
      'a/b.ts#NativeCollection.<computed>',
    );
  });

  it('given only an async Promise.all index frame > then it is skipped and the site is unknown', () => {
    const stack = ['Error', '    at async Promise.all (index 0)'].join('\n');
    expect(resolveWriteCallSite(stack, ROOT, SELF).site).toBe('unknown');
  });
});

describe('migration-write-fence: the driver that Mongoose uses', () => {
  it('given the driver prototypes > then every own Collection function is classified exactly once as fenced, read, DDL or internal', () => {
    const proto = mongoose.mongo.Collection.prototype as unknown as object;
    const functionNames = Object.getOwnPropertyNames(proto)
      .filter((name) => name !== 'constructor')
      .filter((name) => {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        return typeof descriptor?.value === 'function';
      })
      .sort();
    const classified = [
      ...FENCED_COLLECTION_METHODS,
      ...READ_COLLECTION_METHODS,
      ...DDL_COLLECTION_METHODS,
      ...INTERNAL_COLLECTION_METHODS,
    ];
    expect(FENCED_COLLECTION_METHODS).toHaveLength(14);
    expect(READ_COLLECTION_METHODS).toHaveLength(14);
    expect(DDL_COLLECTION_METHODS).toHaveLength(8);
    expect(INTERNAL_COLLECTION_METHODS).toHaveLength(2);
    expect(new Set(classified).size).toBe(classified.length);
    expect([...classified].sort()).toEqual(functionNames);
    const owners: Array<[object, string]> = [
      [mongoose.mongo.Db.prototype, 'aggregate'],
      [mongoose.mongo.MongoClient.prototype, 'bulkWrite'],
      [mongoose.mongo.AggregationCursor.prototype, 'addStage'],
    ];
    for (const [owner, name] of owners) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name);
      expect(typeof descriptor?.value).toBe('function');
    }
  });

  it('given Mongoose native driver > then the mongodb module it resolves is mongoose.mongo', () => {
    const collectionFile =
      require.resolve('mongoose/lib/drivers/node-mongodb-native/collection.js');
    const resolved: unknown = require(
      require.resolve('mongodb', { paths: [dirname(collectionFile)] }),
    );
    expect(resolved).toBe(mongoose.mongo);
  });
});

describe('migration-write-fence: real driver and Mongoose, with no server', () => {
  const client = new mongoose.mongo.MongoClient('mongodb://127.0.0.1:9', {
    serverSelectionTimeoutMS: 100,
  });

  afterEach(() => {
    uninstallLegacyWriteFences();
  });

  afterAll(async () => {
    await client.close();
  });

  it('given enforce on countries > then every driver path refuses before anything is sent', async () => {
    const { sink } = captureSink();
    const handle = installLegacyWriteFence(
      mongoose.mongo,
      { mode: 'enforce', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const countries = client.db('t').collection('countries');
    await expect(countries.insertOne({})).rejects.toBeInstanceOf(
      MigrationWriteFenceError,
    );
    expect(() =>
      client
        .db('t')
        .collection('offers')
        .aggregate([{ $out: 'countries' }]),
    ).toThrow(MigrationWriteFenceError);
    expect(() =>
      client
        .db('t')
        .aggregate([{ $documents: [] }, { $merge: { into: 'countries' } }]),
    ).toThrow(MigrationWriteFenceError);
    expect(() =>
      client
        .db('t')
        .collection('offers')
        .aggregate([{ $match: {} }], { out: 'countries' }),
    ).toThrow(MigrationWriteFenceError);
    expect(() =>
      client.db('t').aggregate([{ $documents: [] }], { out: 'countries' }),
    ).toThrow(MigrationWriteFenceError);
    const cursor = client
      .db('t')
      .collection('offers')
      .aggregate([{ $match: {} }]);
    expect(() => cursor.out('countries')).toThrow(MigrationWriteFenceError);
    expect(() => cursor.addStage({ $merge: { into: 'countries' } })).toThrow(
      MigrationWriteFenceError,
    );
    expect(cursor.match({})).toBe(cursor);
    await expect(
      client.bulkWrite([
        { namespace: 't.countries', name: 'insertOne', document: {} },
      ]),
    ).rejects.toMatchObject({ operation: 'client.bulkWrite' });
    expect(
      (client as unknown as { topology?: unknown }).topology,
    ).toBeUndefined();
    handle.uninstall();
  });

  it('given enforce on countries > then Mongoose write paths refuse, and each refusal names its probe method except aggregate', async () => {
    interface CountryDoc {
      iso2: string;
      name?: string;
    }
    const conn = mongoose.createConnection();
    const CountryEntry = conn.model<CountryDoc>(
      'FenceCountryEntry',
      new mongoose.Schema<CountryDoc>(
        { iso2: String, name: String },
        { collection: 'countries' },
      ),
    );
    const nativeCollection = CountryEntry.collection as unknown as {
      collection: unknown;
      buffer: boolean;
    };
    nativeCollection.collection = client.db('t').collection('countries');
    nativeCollection.buffer = false;

    class FenceProbe {
      constructor(private readonly Model: mongoose.Model<CountryDoc>) {}

      async updateOneExec(): Promise<void> {
        await this.Model.updateOne(
          { iso2: 'TH' },
          { $set: { name: 'x' } },
        ).exec();
      }

      async updateOneAwait(): Promise<void> {
        await this.Model.updateOne({ iso2: 'TH' }, { $set: { name: 'x' } });
      }

      async create(): Promise<void> {
        await this.Model.create({ iso2: 'TH' });
      }

      async saveNew(): Promise<void> {
        await new this.Model({ iso2: 'TH' }).save();
      }

      async saveModified(): Promise<void> {
        const doc = this.Model.hydrate({
          _id: new mongoose.Types.ObjectId(),
          iso2: 'TH',
          name: 'a',
        });
        doc.name = 'b';
        await doc.save();
      }

      async insertMany(): Promise<void> {
        await this.Model.insertMany([{ iso2: 'TH' }]);
      }

      async bulkWrite(): Promise<void> {
        await this.Model.bulkWrite([
          { insertOne: { document: { iso2: 'TH' } } },
        ]);
      }

      async findOneAndUpdate(): Promise<void> {
        await this.Model.findOneAndUpdate(
          { iso2: 'TH' },
          { $set: { name: 'x' } },
          { returnDocument: 'after' },
        );
      }

      async aggregateMerge(): Promise<void> {
        await this.Model.aggregate([
          { $match: {} },
          { $merge: { into: 'countries' } },
        ]);
      }

      async aggregateOutOption(): Promise<void> {
        await this.Model.aggregate([{ $match: {} }]).option({
          out: 'countries',
        });
      }

      async collectionUpdateMany(): Promise<void> {
        const raw = this.Model.collection as unknown as {
          updateMany(...args: unknown[]): Promise<unknown>;
        };
        // Bracket call, as in FenceProbe.write: keeps this probe's own frame name.
        await raw['updateMany']({}, { $set: { name: 'x' } });
      }
    }

    const { lines, sink } = captureSink();
    const handle = installLegacyWriteFence(
      mongoose.mongo,
      { mode: 'enforce', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const probe = new FenceProbe(CountryEntry);
    const methods = [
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
    ] as const;
    for (const method of methods) {
      const before = hitLines(lines).length;
      await expect(probe[method]()).rejects.toBeInstanceOf(
        MigrationWriteFenceError,
      );
      const added = hitLines(lines).slice(before);
      expect(added.length).toBeGreaterThanOrEqual(1);
      const last = added[added.length - 1];
      expect(last.level).toBe('error');
      if (method === 'aggregateMerge') {
        expect(last.message).toContain(
          'collection=countries op=aggregate.merge site=unknown',
        );
      } else if (method === 'aggregateOutOption') {
        expect(last.message).toContain(
          'collection=countries op=aggregate.out site=unknown',
        );
      } else {
        expect(last.message).toContain(
          `site=common/migration-write-fence.spec.ts#FenceProbe.${method}`,
        );
      }
    }
    expect(
      (client as unknown as { topology?: unknown }).topology,
    ).toBeUndefined();
    handle.uninstall();
    await conn.close();
  });

  it('given report on countries with a fresh client > then insertMany logs exactly one op=insertMany line before the call returns', async () => {
    const fresh = new mongoose.mongo.MongoClient('mongodb://127.0.0.1:9', {
      serverSelectionTimeoutMS: 100,
    });
    const { lines, sink } = captureSink();
    const handle = installLegacyWriteFence(
      mongoose.mongo,
      { mode: 'report', collections: ['countries'] },
      { sink, now: () => 0 },
    );
    const pending = fresh.db('t').collection('countries').insertMany([{}, {}]);
    const insertLines = hitLines(lines).filter((line) =>
      line.message.includes('op=insertMany'),
    );
    expect(insertLines).toHaveLength(1);
    expect(insertLines[0].level).toBe('warn');
    await expect(pending).rejects.toThrow();
    await expect(pending).rejects.not.toBeInstanceOf(MigrationWriteFenceError);
    handle.uninstall();
    await fresh.close();
  });
});

describe('migration-write-fence: environment contract', () => {
  it('given both variables unset > then off, not configured, no problems', () => {
    expect(parseLegacyWriteFence({})).toEqual({
      configured: false,
      mode: 'off',
      collections: [],
      problems: [],
    });
  });

  it.each([
    [
      'blank values',
      { LEGACY_WRITE_FENCE: '  ', LEGACY_WRITE_FENCE_MODE: ' ' },
    ],
    ['commas only', { LEGACY_WRITE_FENCE: ',,' }],
  ])('given %s > then the same as unset', (_label, env) => {
    expect(parseLegacyWriteFence(env)).toEqual({
      configured: false,
      mode: 'off',
      collections: [],
      problems: [],
    });
    expect(describeLegacyWriteFence(env)).toBeUndefined();
  });

  it('given a list and no mode > then refuses, so a misspelt mode variable fails closed', () => {
    const env = { LEGACY_WRITE_FENCE: 'market_home_layout' };
    expect(parseLegacyWriteFence(env).problems).toEqual([
      'LEGACY_WRITE_FENCE is set, so LEGACY_WRITE_FENCE_MODE must be set to report, enforce or off',
    ]);
    expect(() => assertLegacyWriteFence(env)).toThrow(
      'LEGACY_WRITE_FENCE_MODE must be set',
    );
  });

  it('given a padded, repeated list and a padded mode > then enforce on the sorted distinct collections', () => {
    expect(
      parseLegacyWriteFence({
        LEGACY_WRITE_FENCE: ' countries , countries,admin_regions,',
        LEGACY_WRITE_FENCE_MODE: ' enforce ',
      }),
    ).toEqual({
      configured: true,
      mode: 'enforce',
      collections: ['admin_regions', 'countries'],
      problems: [],
    });
  });

  it('given MODE=off with a list > then off, configured, with that list; given MODE=off alone > then off, configured, no collections', () => {
    expect(
      parseLegacyWriteFence({
        LEGACY_WRITE_FENCE: 'countries',
        LEGACY_WRITE_FENCE_MODE: 'off',
      }),
    ).toEqual({
      configured: true,
      mode: 'off',
      collections: ['countries'],
      problems: [],
    });
    expect(parseLegacyWriteFence({ LEGACY_WRITE_FENCE_MODE: 'off' })).toEqual({
      configured: true,
      mode: 'off',
      collections: [],
      problems: [],
    });
  });

  it.each(['ENFORCE', 'Report', 'true', '1', 'on', 'reports'])(
    'given MODE=%s > then refuses the value as not a literal, and the message never echoes it',
    (value) => {
      const env = {
        LEGACY_WRITE_FENCE: 'countries',
        LEGACY_WRITE_FENCE_MODE: value,
      };
      let message = '';
      try {
        assertLegacyWriteFence(env);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain('must be the literal report, enforce or off');
      expect(message).not.toContain(value);
      expect(describeLegacyWriteFence(env)).not.toContain(`mode=${value}`);
    },
  );

  it.each(['report', 'enforce'])(
    'given MODE=%s with no list > then refuses, because a mode needs at least one collection',
    (mode) => {
      expect(
        parseLegacyWriteFence({ LEGACY_WRITE_FENCE_MODE: mode }).problems,
      ).toEqual([
        `LEGACY_WRITE_FENCE_MODE=${mode} requires LEGACY_WRITE_FENCE to name at least one collection`,
      ]);
    },
  );

  it('given MODE=report and LEGACY_WRITE_FENCE=users > then refuses, naming users', () => {
    expect(() =>
      assertLegacyWriteFence({
        LEGACY_WRITE_FENCE: 'users',
        LEGACY_WRITE_FENCE_MODE: 'report',
      }),
    ).toThrow('unknown collection(s) users');
  });

  it('given MODE=report and a URI plus a 64-character hex token > then refuses with 2 entries that are not collection names, and echoes neither', () => {
    const uri = 'mongodb://u:p@h/db';
    const token = '0123456789abcdef'.repeat(4);
    const { problems } = parseLegacyWriteFence({
      LEGACY_WRITE_FENCE: `${uri},${token}`,
      LEGACY_WRITE_FENCE_MODE: 'report',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('2 entries that are not collection names');
    expect(problems[0]).not.toContain('mongodb');
    expect(problems[0]).not.toContain(token);
  });

  it('given a capitalised name > then it is counted, never echoed', () => {
    const { problems } = parseLegacyWriteFence({
      LEGACY_WRITE_FENCE: 'Countries',
      LEGACY_WRITE_FENCE_MODE: 'report',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('1 entry that is not a collection name');
    expect(problems[0]).not.toContain('Countries');
  });

  it('describes the boot line: nothing when unset, the mode and sorted collections when set, never the raw mode', () => {
    expect(describeLegacyWriteFence({})).toBeUndefined();
    expect(
      describeLegacyWriteFence({
        LEGACY_WRITE_FENCE: 'market_home_layout,countries',
        LEGACY_WRITE_FENCE_MODE: 'report',
      }),
    ).toBe('write-fence mode=report collections=countries,market_home_layout');
    expect(describeLegacyWriteFence({ LEGACY_WRITE_FENCE_MODE: 'off' })).toBe(
      'write-fence mode=off collections=none',
    );
    const invalid = describeLegacyWriteFence({
      LEGACY_WRITE_FENCE: 'countries',
      LEGACY_WRITE_FENCE_MODE: 'ENFORCE',
    });
    expect(invalid).toBe(
      'write-fence mode=invalid collections=countries (invalid)',
    );
    expect(invalid).not.toContain('ENFORCE');
  });
});

describe('migration-write-fence: the connection factory', () => {
  const ENV_KEYS = ['LEGACY_WRITE_FENCE', 'LEGACY_WRITE_FENCE_MODE'] as const;
  let savedEnv: Array<[string, string | undefined]> = [];

  beforeEach(() => {
    savedEnv = ENV_KEYS.map((key) => [key, process.env[key]]);
    for (const key of ENV_KEYS) delete process.env[key];
  });

  afterEach(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    uninstallLegacyWriteFences();
    jest.restoreAllMocks();
  });

  function connectionOn(driver: WriteFenceDriver): Connection {
    return { base: { mongo: driver } } as unknown as Connection;
  }

  it('given both unset > then returns the same connection and patches no prototype', () => {
    const { driver } = makeFakeDriver();
    const before = wrapPoints(driver).map((point) => point.proto[point.name]);
    const connection = connectionOn(driver);
    expect(legacyWriteFenceConnectionFactory(connection)).toBe(connection);
    wrapPoints(driver).forEach((point, index) => {
      expect(point.proto[point.name]).toBe(before[index]);
    });
  });

  it('given enforce on countries > then installs on the connection driver and logs the installed line', () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    process.env.LEGACY_WRITE_FENCE_MODE = 'enforce';
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const { driver } = makeFakeDriver();
    const before = driver.Collection.prototype.insertOne;
    const connection = connectionOn(driver);
    expect(legacyWriteFenceConnectionFactory(connection)).toBe(connection);
    expect(driver.Collection.prototype.insertOne).not.toBe(before);
    expect(logSpy.mock.calls.map(([message]) => String(message))).toContain(
      'write-fence installed mode=enforce collections=countries',
    );
  });

  it('given MODE=report on countries > then installs report mode: the installed line reads mode=report, and a write on countries calls the original once, returns its promise, and is never refused', async () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    process.env.LEGACY_WRITE_FENCE_MODE = 'report';
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { driver, calls } = makeFakeDriver();
    const connection = connectionOn(driver);
    expect(legacyWriteFenceConnectionFactory(connection)).toBe(connection);
    expect(logSpy.mock.calls.map(([message]) => String(message))).toContain(
      'write-fence installed mode=report collections=countries',
    );
    const returned = new driver.Collection('countries').updateOne(
      { _id: 1 },
      { $set: { a: 1 } },
    );
    const updates = calls.filter((call) => call.op === 'updateOne');
    expect(updates).toHaveLength(1);
    expect(returned).toBe(updates[0].result);
    await expect(returned).resolves.toEqual({ op: 'updateOne' });
    expect(
      warnSpy.mock.calls.some(([message]) =>
        String(message).startsWith(
          'write-fence report collection=countries op=updateOne site=',
        ),
      ),
    ).toBe(true);
  });

  it('given an invalid mode > then throws the refusal and installs nothing', () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    process.env.LEGACY_WRITE_FENCE_MODE = 'ENFORCE';
    const { driver } = makeFakeDriver();
    const before = driver.Collection.prototype.insertOne;
    expect(() =>
      legacyWriteFenceConnectionFactory(connectionOn(driver)),
    ).toThrow('Refusing to start:');
    expect(driver.Collection.prototype.insertOne).toBe(before);
  });
});

describe('migration-write-fence: MongooseModule.forRoot under lazyConnection', () => {
  afterEach(() => {
    uninstallLegacyWriteFences();
    jest.restoreAllMocks();
    delete process.env.LEGACY_WRITE_FENCE;
    delete process.env.LEGACY_WRITE_FENCE_MODE;
  });

  it('given countries enforced > then the factory runs under lazyConnection and installs the fence before the module is ready', async () => {
    process.env.LEGACY_WRITE_FENCE = 'countries';
    process.env.LEGACY_WRITE_FENCE_MODE = 'enforce';
    const logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    const before = mongoose.mongo.Collection.prototype.insertOne;
    const moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot('mongodb://127.0.0.1:9/t', {
          lazyConnection: true,
          serverSelectionTimeoutMS: 100,
          connectionFactory: (connection: Connection) => {
            // A background connect failure stays handled, as in a real boot.
            void connection.asPromise().catch(() => undefined);
            return legacyWriteFenceConnectionFactory(connection);
          },
        }),
      ],
    }).compile();
    try {
      expect(mongoose.mongo.Collection.prototype.insertOne).not.toBe(before);
      expect(logSpy.mock.calls.map(([message]) => String(message))).toContain(
        'write-fence installed mode=enforce collections=countries',
      );
    } finally {
      await moduleRef.close();
    }
  });
});
