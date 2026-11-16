import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Schema, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { MongoMemberSignInAdapter } from './member-sign-in.mongo.adapter';
import { MemberSignInService } from './member-sign-in.service';
import {
  MemberSignInEvent,
  MemberSignInEventSchema,
} from './schemas/member-sign-in-event.schema';

/**
 * #6399 Part 1. `member-sign-in` has no route. This records what the service
 * and the index reporter return, warn, log and write on today's code: every
 * public duty, the success path and the failure path. The move behind the
 * port must leave the files under `recorded/member-sign-in/` unchanged.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock. Dates passed into the
 * service are absolute instants. Commands drop `$db`, `lsid` and `txnNumber`,
 * and a generated insert `_id`. Find and count run together, so each step's
 * commands are sorted by their text: the file does not depend on which one
 * the server starts first.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const COLLECTION = 'member_sign_in_events';
const NO_TTL = 'member_sign_in_events_no_ttl';
const MEMBER_ID = '665f0c0ffee0000000000001';
const OTHER_ID = '665f0c0ffee0000000000002';
const MEMBER = new Types.ObjectId(MEMBER_ID);
const AGENT = 'GoGoCashTest/1.0';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/**
 * The driver sends a sort as a Map. `Object.entries` on a Map is empty, so
 * the shared summary would record `{}` and a flipped sort would still match.
 * Turn Maps into plain objects before that summary. Find and count share a
 * step, so the recorded order follows the text.
 */
function mapsToObjects(value: unknown): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = mapsToObjects(inner);
    return out;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    typeof value !== 'object' ||
    value === null ||
    ArrayBuffer.isView(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(mapsToObjects);
  if ((value as { _bsontype?: string })._bsontype) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = mapsToObjects(inner);
  }
  return out;
}

function stableMongoCommands(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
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
      listener = (event) => {
        const command = mapsToObjects(event.command) as Record<string, unknown>;
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      const rows = seen.splice(0);
      rows.sort((a, b) => {
        const left = JSON.stringify(a);
        const right = JSON.stringify(b);
        if (left < right) return -1;
        if (left > right) return 1;
        return 0;
      });
      return rows;
    },
  };
}

function throughEdge(ip: string, headers: Record<string, string> = {}) {
  return {
    headers: {
      'x-edge-auth': 'edge-secret',
      'cf-connecting-ip': ip,
      'x-gogocash-client': 'ios/1.0.12',
      'user-agent': AGENT,
      ...headers,
    },
  };
}

function signedIn(extra: Record<string, unknown> = {}) {
  return {
    user: { _id: MEMBER },
    is_new_user: false,
    auth_flow: 'login',
    ...extra,
  };
}

function storedDoc(
  id: string,
  userId: string,
  at: string,
  ip: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: new Types.ObjectId(id),
    user_id: new Types.ObjectId(userId),
    at: new Date(at),
    action: 'sign_in',
    auth_method: 'line',
    ip,
    ip_trusted: true,
    platform: 'ios',
    app_version: '1.0.12',
    user_agent: AGENT,
    expires_at: new Date(Date.parse(at) + 90 * DAY_MS),
    ...extra,
  };
}

describeLocalMongo(
  'member sign-in services, recorded output and row effects (#6399)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let events: Model<MemberSignInEvent>;
    let noTtl: { createCollection(): Promise<unknown> };
    let service: MemberSignInService;
    let indexReporter: MemberSignInIndexReporter;
    let missingReporter: MemberSignInIndexReporter;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/member-sign-in'),
      {
        effects: {
          warnings: loggerWarningLog(),
          errors: loggerErrorLog(),
          rows: changedRowsIn(conn, COLLECTION, { omitInsertedId: true }),
          commands: stableMongoCommands(conn, [COLLECTION, NO_TTL]),
        },
      },
    );

    const signIns = (model: unknown) =>
      new MemberSignInService(new MongoMemberSignInAdapter(model as never));
    const reporterFor = (model: unknown) =>
      new MemberSignInIndexReporter(
        new MongoMemberSignInAdapter(model as never),
      );

    beforeAll(async () => {
      process.env.MEMBER_SIGN_IN_LOG_ENABLED = '1';
      process.env.CF_EDGE_SECRET = 'edge-secret';
      delete process.env.CF_EDGE_HEADER;
      const database = `recorded_member_sign_in_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      events = connection.model(
        MemberSignInEvent.name,
        MemberSignInEventSchema,
      );
      const noTtlSchema = new Schema(
        {
          user_id: { type: Schema.Types.ObjectId, required: true },
          at: Date,
        },
        { versionKey: false },
      );
      noTtlSchema.index({ at: -1 }, { name: 'no_ttl_at' });
      noTtl = connection.model('MemberSignInEventNoTtl', noTtlSchema, NO_TTL);
      await events.createCollection();
      await events.createIndexes();
      await noTtl.createCollection();
      if (events.collection.name !== COLLECTION) {
        throw new Error(`sign-in collection is ${events.collection.name}`);
      }
      service = signIns(events);
      indexReporter = reporterFor(events);
      missingReporter = reporterFor(noTtl);
    });

    afterAll(async () => {
      delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
      delete process.env.CF_EDGE_SECRET;
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    const call = (method: string, input: Record<string, unknown> = {}) => ({
      service: 'MemberSignInService',
      method,
      ...input,
    });

    const clear = async () => {
      await events.collection.deleteMany({});
    };

    const seed = async (...docs: Record<string, unknown>[]) => {
      await clear();
      if (docs.length > 0) await events.collection.insertMany(docs);
    };

    it('01 a trusted sign-in writes one row', () =>
      replay(
        '01-record-sign-in',
        call('record', {
          action: 'sign_in',
          authMethod: 'line',
          ip: '203.0.113.24',
          trusted: true,
        }),
        () =>
          service.record(
            throughEdge('203.0.113.24'),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('02 a registration writes action register', () =>
      replay(
        '02-record-register',
        call('record', {
          action: 'register',
          authMethod: 'firebase',
          ip: '203.0.113.24',
        }),
        () =>
          service.record(
            throughEdge('203.0.113.24'),
            signedIn({ is_new_user: true, auth_flow: 'register' }),
            'firebase',
            RECORDED_AT,
          ),
        clear,
      ));

    it('03 an untrusted IP is stored unverified', () =>
      replay(
        '03-record-untrusted-ip',
        call('record', {
          action: 'sign_in',
          authMethod: 'telegram',
          ip: '198.51.100.7',
          trusted: false,
        }),
        () =>
          service.record(
            { headers: { 'cf-connecting-ip': '198.51.100.7' } },
            signedIn(),
            'telegram',
            RECORDED_AT,
          ),
        clear,
      ));

    it('04 an IPv4-mapped IPv6 address is stored as plain IPv4', () =>
      replay(
        '04-record-ipv4-mapped',
        call('record', {
          action: 'sign_in',
          authMethod: 'line',
          ip: '::FFFF:203.0.113.5',
        }),
        () =>
          service.record(
            throughEdge('::FFFF:203.0.113.5'),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('05 a user agent over the maximum is cut to 256 characters', () =>
      replay(
        '05-record-user-agent-max',
        call('record', { action: 'sign_in', userAgentLength: 300 }),
        () =>
          service.record(
            throughEdge('203.0.113.24', {
              'user-agent': ` ${'a'.repeat(300)} `,
            }),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('06 the switch off writes nothing', () =>
      replay(
        '06-record-switch-off',
        call('record', { enabled: false }),
        async () => {
          const previous = process.env.MEMBER_SIGN_IN_LOG_ENABLED;
          delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
          try {
            await service.record(
              throughEdge('203.0.113.24'),
              signedIn(),
              'line',
              RECORDED_AT,
            );
          } finally {
            if (previous === undefined) {
              delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
            } else {
              process.env.MEMBER_SIGN_IN_LOG_ENABLED = previous;
            }
          }
        },
        clear,
      ));

    it('07 an invalid member writes nothing', () =>
      replay(
        '07-record-invalid-member',
        call('record', { member: 'invalid' }),
        async () => {
          for (const outcome of [
            undefined,
            {},
            { user: null },
            { user: { _id: 'user-1' } },
          ]) {
            await service.record(
              throughEdge('203.0.113.24'),
              outcome,
              'line',
              RECORDED_AT,
            );
          }
        },
        clear,
      ));

    it('08 a store failure does not throw and warns with the error name only', () =>
      replay(
        '08-record-store-failure',
        call('record', { store: 'down' }),
        () => {
          const failure = Object.assign(
            new Error(`E11000 ${MEMBER_ID} 203.0.113.24 ${AGENT}`),
            { name: 'MongoServerError' },
          );
          return signIns({
            create: async () => {
              throw failure;
            },
          }).record(
            throughEdge('203.0.113.24'),
            signedIn(),
            'line',
            RECORDED_AT,
          );
        },
        clear,
      ));

    it('09 a null member returns an empty page and sends no query', () =>
      replay(
        '09-page-null-member',
        call('pageForMember', { userId: null, page: 2, limit: 10 }),
        () => service.pageForMember(null, { page: 2, limit: 10 }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000a1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
          ),
      ));

    it('10 a missing page and limit fall back to page 1 of 20', () =>
      replay(
        '10-page-default-clamp',
        call('pageForMember', { userId: MEMBER_ID }),
        () => service.pageForMember(MEMBER, {}),
        clear,
      ));

    it('11 a page and limit past the bounds clamp to page 1000 of 100', () =>
      replay(
        '11-page-high-clamp',
        call('pageForMember', { userId: MEMBER_ID, page: 5000, limit: 500 }),
        () => service.pageForMember(MEMBER, { page: 5000, limit: 500 }),
        clear,
      ));

    it('12 a date range is inclusive at the start and exclusive at the end', () =>
      replay(
        '12-page-date-range',
        call('pageForMember', {
          userId: MEMBER_ID,
          start: '2026-10-27T17:00:00.000Z',
          endExclusive: '2026-10-28T17:00:00.000Z',
        }),
        () =>
          service.pageForMember(MEMBER, {
            start: new Date('2026-10-27T17:00:00.000Z'),
            endExclusive: new Date('2026-10-28T17:00:00.000Z'),
          }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000b1',
              MEMBER_ID,
              '2026-10-27T16:59:59.999Z',
              '192.0.2.1',
            ),
            storedDoc(
              '665f0c0ffee00000000000b2',
              MEMBER_ID,
              '2026-10-27T17:00:00.000Z',
              '192.0.2.2',
            ),
            storedDoc(
              '665f0c0ffee00000000000b3',
              MEMBER_ID,
              '2026-10-28T16:59:59.999Z',
              '192.0.2.3',
            ),
            storedDoc(
              '665f0c0ffee00000000000b4',
              MEMBER_ID,
              '2026-10-28T17:00:00.000Z',
              '192.0.2.4',
            ),
          ),
      ));

    it('13 an IP prefix matches the stored start of the address', () =>
      replay(
        '13-page-ip-prefix',
        call('pageForMember', { userId: MEMBER_ID, ip: '203.0.113.' }),
        () => service.pageForMember(MEMBER, { ip: '203.0.113.' }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000c1',
              MEMBER_ID,
              '2026-10-28T05:00:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000c2',
              MEMBER_ID,
              '2026-10-28T04:00:00.000Z',
              '203.0.113.99',
            ),
            storedDoc(
              '665f0c0ffee00000000000c3',
              MEMBER_ID,
              '2026-10-28T03:00:00.000Z',
              '198.51.100.1',
            ),
          ),
      ));

    it('14 gather returns the member rows oldest first, with the user agent', () =>
      replay(
        '14-gather',
        call('gatherForUser', { userId: MEMBER_ID }),
        () => service.gatherForUser(MEMBER_ID),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000d1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000d2',
              MEMBER_ID,
              '2026-09-02T04:30:00.000Z',
              '203.0.113.24',
              {
                action: 'register',
              },
            ),
            storedDoc(
              '665f0c0ffee00000000000d3',
              OTHER_ID,
              '2026-10-30T00:00:00.000Z',
              '192.0.2.1',
            ),
          ),
      ));

    it("15 purge deletes that member's rows and returns the count", () =>
      replay(
        '15-purge',
        call('purgeForUser', { userId: MEMBER_ID }),
        () => service.purgeForUser(MEMBER),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000e1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000e2',
              MEMBER_ID,
              '2026-09-02T04:30:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000e3',
              OTHER_ID,
              '2026-10-30T00:00:00.000Z',
              '192.0.2.1',
            ),
          ),
      ));

    it('16 a purge store failure propagates', () =>
      replay(
        '16-purge-store-failure',
        call('purgeForUser', { userId: MEMBER_ID, store: 'down' }),
        async () => {
          try {
            await signIns({
              deleteMany: async () => {
                throw Object.assign(new Error('mongo down'), {
                  name: 'MongoServerError',
                });
              },
            }).purgeForUser(MEMBER);
            return { threw: false };
          } catch (error) {
            return {
              threw: true,
              name: error instanceof Error ? error.name : 'unknown',
              message: error instanceof Error ? error.message : '',
            };
          }
        },
        clear,
      ));

    it('17 the retention index is present', () =>
      replay(
        '17-reporter-index-present',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'present',
        },
        () => indexReporter.checkTtlIndex(),
        clear,
      ));

    it('18 the retention index is missing', () =>
      replay(
        '18-reporter-index-missing',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'missing',
        },
        () => missingReporter.checkTtlIndex(),
        clear,
      ));

    it('19 the retention index cannot be read', () =>
      replay(
        '19-reporter-index-unreadable',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'unreadable',
        },
        () => {
          const failure = Object.assign(new Error('Index build failed'), {
            name: 'MongoServerError',
          });
          return reporterFor({
            init: async () => {
              throw failure;
            },
            listIndexes: async () => {
              throw new Error('listIndexes should not run');
            },
          }).checkTtlIndex();
        },
        clear,
      ));
  },
);
