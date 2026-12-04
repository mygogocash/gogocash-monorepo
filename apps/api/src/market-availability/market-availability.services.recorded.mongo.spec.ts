import { BadRequestException, HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import {
  LegalDocument,
  LegalDocumentSchema,
} from 'src/legal-documents/schemas/legal-document.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';

import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { MarketAvailabilityService } from './market-availability.service';
import {
  MarketAvailabilityEntry,
  MarketAvailabilityEntrySchema,
} from './schemas/market-availability.schema';

/**
 * #6396 Part 3. Service calls that the routes do not cover on their own:
 * getAvailability, a store failure, and a write whose updateOne fails.
 * Recorded on today's constructor (the port over the entry model). The
 * countries collaborator is a two-country stub so the file stays small; the HTTP
 * recording pins the full registry. Clock is 12:00 on 15 Nov 2026 in Bangkok.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const ACTOR = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
  role: 'superadmin',
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = new Set(['market_availability', 'feerates', 'legal_documents']);

describeLocalMongo(
  'market availability service calls, recorded before the port (#6396 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    const appended: unknown[] = [];
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/market-availability-services`,
      {
        effects: {
          activity: {
            begin() {
              appended.length = 0;
            },
            end() {
              return appended.splice(0);
            },
          },
          commands: watchedCommands(() => connection, WATCHED),
        },
      },
    );

    let service: MarketAvailabilityService;
    let entryDown: MarketAvailabilityService;
    let writeDown: MarketAvailabilityService;
    let feeDown: MarketAvailabilityService;

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const database = `recorded_market_services_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const entries = model(
        connection,
        MarketAvailabilityEntry.name,
        MarketAvailabilityEntrySchema,
      );
      const fees = model(connection, FeeRate.name, FeeRateSchema);
      const legal = model(connection, LegalDocument.name, LegalDocumentSchema);
      for (const ready of [entries, fees, legal]) {
        await ready.createCollection();
        await ready.createIndexes();
      }
      const activity = {
        append: async (row: unknown) => {
          appended.push(row);
        },
      };
      const countries = stubCountries();
      // #6396 Part 9: the fee and legal models are the adapter's now. The
      // same models, so the same commands.
      service = new MarketAvailabilityService(
        new MongoMarketAvailabilityAdapter(
          entries as never,
          fees as never,
          legal as never,
        ),
        activity as never,
        countries as never,
      );
      entryDown = new MarketAvailabilityService(
        new MongoMarketAvailabilityAdapter(
          failingFind() as never,
          fees as never,
          legal as never,
        ),
        activity as never,
        countries as never,
      );
      writeDown = new MarketAvailabilityService(
        new MongoMarketAvailabilityAdapter(
          failingWrite() as never,
          fees as never,
          legal as never,
        ),
        activity as never,
        countries as never,
      );
      feeDown = new MarketAvailabilityService(
        new MongoMarketAvailabilityAdapter(
          entries as never,
          failingFee() as never,
          legal as never,
        ),
        activity as never,
        countries as never,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records availability, the write, and the failures', async () => {
      await replay('01-availability-empty', 'getAvailability', () =>
        caught(() => service.getAvailability()),
      );
      await replay('02-view-empty', 'getView', () =>
        caught(() => service.getView()),
      );
      await replay(
        '03-patch-hold-reason',
        { method: 'applyPatch', market: 'TH', holdReason: 'Recorded hold' },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'TH', holdReason: 'Recorded hold' },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay('04-availability-after-write', 'getAvailability', () =>
        caught(() => service.getAvailability()),
      );
      await replay('05-availability-store-down', 'getAvailability', () =>
        caught(() => entryDown.getAvailability()),
      );
      await replay(
        '06-patch-store-down',
        { method: 'applyPatch', market: 'TH', holdReason: 'nope' },
        () =>
          caught(() =>
            writeDown.applyPatch(
              { market: 'TH', holdReason: 'nope' },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay('07-view-fee-down', 'getView', () =>
        caught(() => feeDown.getView()),
      );
      await replay(
        '08-patch-unknown-country',
        { method: 'applyPatch', market: 'ZZ', launched: true },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'ZZ', launched: true },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay(
        '09-patch-home-closed',
        { method: 'applyPatch', market: 'TH', launched: false },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'TH', launched: false },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
    });
  },
);

function stubCountries() {
  return {
    list: async () => ({
      countries: [
        {
          iso2: 'TH',
          name: 'Thailand',
          timezone: 'Asia/Bangkok',
          locale_ids: [],
          payout_rails: [],
          fee_lane: 'THB',
        },
        {
          iso2: 'VN',
          name: 'Vietnam',
          timezone: 'Asia/Ho_Chi_Minh',
          locale_ids: [],
          payout_rails: [],
          fee_lane: 'USD',
        },
      ],
    }),
    assertRegistered: async (iso2: string) => {
      const code = iso2.trim().toUpperCase();
      if (code !== 'TH' && code !== 'VN') {
        throw new BadRequestException(
          `Unknown country ${code}. Create it in Markets first.`,
        );
      }
      return code;
    },
  };
}

function failingFind() {
  return {
    find: () => ({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    }),
    updateOne: async () => {
      throw new Error('mongo down');
    },
  };
}

function failingWrite() {
  return {
    find: () => ({
      lean: () => ({
        exec: async () => [],
      }),
    }),
    updateOne: async () => {
      throw new Error('mongo down');
    },
  };
}

function failingFee() {
  return {
    findOne: () => ({
      lean: () => ({
        exec: async () => {
          throw new Error('mongo down');
        },
      }),
    }),
  };
}

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  // connection.model() is typed wider than Model<unknown>.
  return connection.model(name, schema) as never;
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return thrown(error);
  }
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

const DROPPED = new Set([
  '$clusterTime',
  '$db',
  '$readPreference',
  'lsid',
  'txnNumber',
]);

function watchedCommands(
  connection: () => Connection,
  collections: ReadonlySet<string>,
): EffectSource {
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  return {
    begin() {
      seen.length = 0;
      const client = connection().getClient();
      if (listener) client.off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const named = event.command[event.commandName];
        const collection = typeof named === 'string' ? named : '';
        if (!collections.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        if (event.commandName === 'insert' && Array.isArray(kept.documents)) {
          kept.documents = (kept.documents as unknown[]).map((document) => {
            if (!document || typeof document !== 'object') return document;
            const copy = { ...(document as Record<string, unknown>) };
            delete copy._id;
            return copy;
          });
        }
        seen.push(kept);
      };
      client.on('commandStarted', listener);
    },
    end() {
      const client = connection().getClient();
      if (listener) client.off('commandStarted', listener);
      listener = undefined;
      const out = seen.splice(0);
      out.sort((left, right) => {
        const a = JSON.stringify(left);
        const b = JSON.stringify(right);
        if (a < b) return -1;
        if (a > b) return 1;
        return 0;
      });
      return out;
    },
  };
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function isObjectId(value: unknown): value is { toHexString: () => string } {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as { _bsontype?: string })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}
