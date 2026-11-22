import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from './recorded-service-call';

// The raw findAndModify command's own `new` field, as the server receives it.
// It is not the deprecated Mongoose `new` option that
// common/mongoose-return-document.sweep.spec.ts refuses in option objects.
const WIRE_NEW = true;

describe('recordedServiceCalls (#6396)', () => {
  let dir: string;
  let value: unknown;
  const file = () => path.join(dir, 'load.json');
  const replayer = (record = false) => recordedServiceCalls(dir, { record });

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'recorded-service-'));
    value = {
      rates: { USD: 0.25 },
      fetchedAt: new Date('2026-11-15T05:00:00.000Z'),
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails on a missing recording, naming the file and how to make it', async () => {
    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow(`No recording at ${file()}`);
  });

  it('records a missing file in record mode, and keeps undefined distinct from null', async () => {
    await replayer(true)('load', { method: 'loadLastGood' }, async () => value);
    await replayer(true)(
      'empty',
      { method: 'saveLastGood' },
      async () => undefined,
    );

    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({
      call: { method: 'loadLastGood' },
      output: { rates: { USD: 0.25 }, fetchedAt: '2026-11-15T05:00:00.000Z' },
      effects: {},
    });
    expect(
      JSON.parse(readFileSync(path.join(dir, 'empty.json'), 'utf8')).output,
    ).toEqual({
      $undefined: true,
    });
    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).resolves.toBeUndefined();
  });

  it('fails on a changed output, in record mode too', async () => {
    const replay = replayer(true);
    await replay('load', { method: 'loadLastGood' }, async () => value);
    const before = readFileSync(file(), 'utf8');
    value = { rates: { USD: 0.5 } };

    await expect(
      replayer()('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow();
    await expect(
      replay('load', { method: 'loadLastGood' }, async () => value),
    ).rejects.toThrow();
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });

  it('stores what each effect source saw during the step', async () => {
    const seen: string[] = [];
    const replay = recordedServiceCalls(dir, {
      record: true,
      effects: {
        rows: {
          begin: () => {
            seen.length = 0;
          },
          end: () => seen.splice(0),
        },
      },
    });
    await replay('load', { method: 'loadLastGood' }, async () => {
      seen.push('usd');
      return null;
    });

    expect(JSON.parse(readFileSync(file(), 'utf8')).effects).toEqual({
      rows: ['usd'],
    });
    await expect(
      recordedServiceCalls(dir, {
        effects: {
          rows: {
            begin: () => {
              seen.length = 0;
            },
            end: () => seen.splice(0),
          },
        },
      })('load', { method: 'loadLastGood' }, async () => {
        seen.push('usd');
        return null;
      }),
    ).resolves.toBeUndefined();
  });

  it('names a recording that no step replayed', async () => {
    await replayer(true)('load', { method: 'loadLastGood' }, async () => null);
    await replayer(true)(
      'save',
      { method: 'saveLastGood' },
      async () => undefined,
    );

    const replay = replayer();
    await replay('load', { method: 'loadLastGood' }, async () => null);
    expect(replay.unreplayed()).toEqual(['save.json']);
  });
});

describe('summarizeMongoCommand (#6396)', () => {
  it('keeps the filter, the update and the upsert flag, and drops the session', () => {
    const at = new Date('2026-11-15T05:00:00.000Z');
    const rows = summarizeMongoCommand('update', {
      update: 'fx_rate_snapshots',
      updates: [
        {
          q: { _id: 'USD', fetched_at: { $lt: at } },
          u: { $set: { fetched_at: at, rates: { USD: 0.25 } } },
          upsert: true,
          multi: false,
        },
      ],
      lsid: { id: 'session' },
      txnNumber: 7,
      $db: 'recorded_fx_123',
    });

    expect(rows).toEqual([
      {
        op: 'update',
        collection: 'fx_rate_snapshots',
        filter: {
          _id: 'USD',
          fetched_at: { $lt: { $date: '2026-11-15T05:00:00.000Z' } },
        },
        update: {
          $set: {
            fetched_at: { $date: '2026-11-15T05:00:00.000Z' },
            rates: { USD: 0.25 },
          },
        },
        upsert: true,
        multi: false,
      },
    ]);
  });

  it('summarizes a find, a find-and-modify and a delete', () => {
    expect(
      summarizeMongoCommand('find', {
        find: 'fx_rate_snapshots',
        filter: { _id: 'USD' },
        limit: 1,
      }),
    ).toEqual([
      {
        op: 'find',
        collection: 'fx_rate_snapshots',
        filter: { _id: 'USD' },
        limit: 1,
        sort: null,
        projection: null,
      },
    ]);
    expect(
      summarizeMongoCommand('findAndModify', {
        findAndModify: 'fx_source_health',
        query: { _id: 'bot' },
        update: [{ $set: { failing_since: new Date(0) } }],
        upsert: true,
        new: WIRE_NEW,
      }),
    ).toEqual([
      {
        op: 'findAndModify',
        collection: 'fx_source_health',
        filter: { _id: 'bot' },
        update: [
          { $set: { failing_since: { $date: '1970-01-01T00:00:00.000Z' } } },
        ],
        upsert: true,
        new: WIRE_NEW,
      },
    ]);
    expect(
      summarizeMongoCommand('delete', {
        delete: 'fx_source_health',
        deletes: [{ q: { _id: 'bot' }, limit: 1 }],
      }),
    ).toEqual([
      {
        op: 'delete',
        collection: 'fx_source_health',
        filter: { _id: 'bot' },
        limit: 1,
      },
    ]);
  });

  it('keeps a non-zero skip and leaves a zero skip off the find', () => {
    const base = {
      find: 'member_sign_in_events',
      filter: { ip: /^10\.1/i },
      limit: 20,
    };
    expect(summarizeMongoCommand('find', base)).toEqual([
      {
        op: 'find',
        collection: 'member_sign_in_events',
        filter: { ip: { $regex: '^10\\.1', $options: 'i' } },
        limit: 20,
        sort: null,
        projection: null,
      },
    ]);
    expect(summarizeMongoCommand('find', { ...base, skip: 0 })).toEqual(
      summarizeMongoCommand('find', base),
    );
    expect(summarizeMongoCommand('find', { ...base, skip: 40 })[0]).toEqual(
      expect.objectContaining({ skip: 40 }),
    );
  });

  it('summarizes an insert without its generated id, and a count, an aggregate, and the index commands', () => {
    const id = {
      _bsontype: 'ObjectId',
      toHexString: () => '665f0c0ffee0000000000001',
    };
    expect(
      summarizeMongoCommand('insert', {
        insert: 'member_sign_in_events',
        documents: [
          {
            _id: id,
            user_id: id,
            at: new Date('2026-11-15T05:00:00.000Z'),
          },
        ],
        lsid: { id: 'session' },
        $db: 'recorded_sign_in',
      }),
    ).toEqual([
      {
        op: 'insert',
        collection: 'member_sign_in_events',
        document: {
          user_id: { $oid: '665f0c0ffee0000000000001' },
          at: { $date: '2026-11-15T05:00:00.000Z' },
        },
      },
    ]);
    expect(
      summarizeMongoCommand('aggregate', {
        aggregate: 'member_sign_in_events',
        pipeline: [{ $match: { user_id: id } }, { $count: 'n' }],
      }),
    ).toEqual([
      {
        op: 'aggregate',
        collection: 'member_sign_in_events',
        pipeline: [
          { $match: { user_id: { $oid: '665f0c0ffee0000000000001' } } },
          { $count: 'n' },
        ],
      },
    ]);
    expect(
      summarizeMongoCommand('count', {
        count: 'member_sign_in_events',
        query: { user_id: id },
      }),
    ).toEqual([
      {
        op: 'count',
        collection: 'member_sign_in_events',
        query: { user_id: { $oid: '665f0c0ffee0000000000001' } },
      },
    ]);
    expect(
      summarizeMongoCommand('listIndexes', {
        listIndexes: 'member_sign_in_events',
        cursor: {},
      }),
    ).toEqual([{ op: 'listIndexes', collection: 'member_sign_in_events' }]);
    expect(
      summarizeMongoCommand('createIndexes', {
        createIndexes: 'member_sign_in_events',
        indexes: [{ name: 'ttl_member_sign_in_event', expireAfterSeconds: 0 }],
      }),
    ).toEqual([
      {
        op: 'createIndexes',
        collection: 'member_sign_in_events',
        indexes: [{ name: 'ttl_member_sign_in_event', expireAfterSeconds: 0 }],
      },
    ]);
  });

  it('reads a cast sub-document through toObject and does not call a mongoose array map', () => {
    const sub = {
      $__: { activePaths: { paths: { step: 'modify' } } },
      _doc: { step: 'phone_verified' },
      toObject() {
        return { step: 'phone_verified' };
      },
    };
    const list = Object.assign([sub], {
      map() {
        throw new Error('mongoose array map');
      },
    });
    const cycle: Record<string, unknown> = { step: 'phone_verified' };
    cycle.self = cycle;

    expect(
      summarizeMongoCommand('update', {
        update: 'referralvisits',
        updates: [
          {
            q: { _id: '1' },
            u: { $push: { trail: { $each: list } } },
            multi: true,
          },
        ],
      }),
    ).toEqual([
      {
        op: 'update',
        collection: 'referralvisits',
        filter: { _id: '1' },
        update: { $push: { trail: { $each: [{ step: 'phone_verified' }] } } },
        upsert: false,
        multi: true,
      },
    ]);
    expect(
      summarizeMongoCommand('update', {
        update: 'referralvisits',
        updates: [{ q: { _id: '1' }, u: { $set: cycle }, multi: false }],
      }),
    ).toEqual([
      {
        op: 'update',
        collection: 'referralvisits',
        filter: { _id: '1' },
        update: { $set: { step: 'phone_verified' } },
        upsert: false,
        multi: false,
      },
    ]);
  });

  it('keeps a repeated instance that is not an ancestor', () => {
    const oid = {
      _bsontype: 'ObjectId',
      toHexString: () => '65b004000000000000000001',
    };
    const shared = { step: 'phone_verified' };
    expect(
      summarizeMongoCommand('find', {
        find: 'users',
        filter: { user_id: { $in: [oid, oid] } },
      }),
    ).toEqual([
      {
        op: 'find',
        collection: 'users',
        filter: {
          user_id: {
            $in: [
              { $oid: '65b004000000000000000001' },
              { $oid: '65b004000000000000000001' },
            ],
          },
        },
        limit: null,
        sort: null,
        projection: null,
      },
    ]);
    expect(
      summarizeMongoCommand('update', {
        update: 'users',
        updates: [
          {
            q: { _id: '1' },
            u: { $set: { first: oid, second: oid } },
            multi: false,
          },
        ],
      }),
    ).toEqual([
      {
        op: 'update',
        collection: 'users',
        filter: { _id: '1' },
        update: {
          $set: {
            first: { $oid: '65b004000000000000000001' },
            second: { $oid: '65b004000000000000000001' },
          },
        },
        upsert: false,
        multi: false,
      },
    ]);
    expect(
      summarizeMongoCommand('aggregate', {
        aggregate: 'users',
        pipeline: [{ $match: { user_id: oid } }, { $match: { user_id: oid } }],
      }),
    ).toEqual([
      {
        op: 'aggregate',
        collection: 'users',
        pipeline: [
          { $match: { user_id: { $oid: '65b004000000000000000001' } } },
          { $match: { user_id: { $oid: '65b004000000000000000001' } } },
        ],
      },
    ]);
    expect(
      summarizeMongoCommand('update', {
        update: 'referralvisits',
        updates: [
          {
            q: { _id: '1' },
            u: { $push: { trail: { $each: [shared, shared] } } },
            multi: true,
          },
        ],
      }),
    ).toEqual([
      {
        op: 'update',
        collection: 'referralvisits',
        filter: { _id: '1' },
        update: {
          $push: {
            trail: {
              $each: [{ step: 'phone_verified' }, { step: 'phone_verified' }],
            },
          },
        },
        upsert: false,
        multi: true,
      },
    ]);
  });
});
