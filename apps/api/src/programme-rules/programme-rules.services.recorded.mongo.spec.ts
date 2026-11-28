import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { ProgrammeRulesService } from './programme-rules.service';
import {
  ProgrammeRulesRecord,
  ProgrammeRulesRecordSchema,
} from './schemas/programme-rules-record.schema';

/**
 * #6396 Part 3. Service calls the routes do not cover: the go-live gates,
 * the partner-terms sync, a duplicate-key clash, and a store failure.
 * Recorded on today's constructor (the port over the records model). Clock is 12:00
 * on 15 Nov 2026 in Bangkok. Command arrays are sorted because the operator
 * and partner reads run together. The rows snapshot runs after the command
 * listener is removed, so it is not part of the command log.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const OFFER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const MISSING_ID = '000000000000000000000001';
const ACTOR = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
  role: 'superadmin',
};
const RULES = {
  allowed_methods: ['content_sites'] as const,
  prohibited_methods: ['email'] as const,
  cashback: 'allowed' as const,
  source_url: 'https://partner.example/terms',
  checked_on: '2026-11-15',
  note: 'Account manager confirmed cashback in writing.',
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = new Set(['programme_rules', 'offers']);

describeLocalMongo(
  'programme rules service calls, recorded before the port (#6396 Part 3)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let records: Model<unknown>;
    const appended: unknown[] = [];
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/programme-rules-services`,
      {
        effects: {
          logs: loggerLines(),
          activity: {
            begin() {
              appended.length = 0;
            },
            end() {
              return appended.splice(0);
            },
          },
          commands: watchedCommands(() => connection, WATCHED),
          rows: {
            async begin() {
              return undefined;
            },
            async end() {
              return records
                .find()
                .select('-_id')
                .sort({ kind: 1, sequence: 1, programme_id: 1 })
                .lean()
                .exec();
            },
          },
        },
      },
    );

    let service: ProgrammeRulesService;
    let clash: ProgrammeRulesService;
    let storeDown: ProgrammeRulesService;

    beforeAll(async () => {
      delete process.env.PROGRAMME_RULES_ALERT_ENABLED;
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
      const database = `recorded_programme_services_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      records = model(
        connection,
        ProgrammeRulesRecord.name,
        ProgrammeRulesRecordSchema,
      );
      const offers = model(connection, Offer.name, OfferSchema);
      for (const ready of [records, offers]) {
        await ready.createCollection();
        await ready.createIndexes();
      }
      const names = [records, offers]
        .map((ready) => `${ready.modelName}:${ready.collection.name}`)
        .sort();
      for (const required of [
        'Offer:offers',
        'ProgrammeRulesRecord:programme_rules',
      ]) {
        if (!names.includes(required)) {
          throw new Error(`Expected ${required}. Models: ${names.join(', ')}`);
        }
      }
      await offers.collection.insertOne({
        _id: new Types.ObjectId(OFFER_ID),
        offer_id: 4242,
        merchant_id: 7,
        offer_name: 'Recorded Shop',
        source: 'involve',
        countries_iso: ['TH'],
        cashback_allowed: true,
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        createdAt: RECORDED_NOW,
        updatedAt: RECORDED_NOW,
      });
      const activity = {
        append: async (row: unknown) => {
          appended.push(row);
        },
      };
      const alerts = { dispatch: async () => ({ status: 'sent' }) };
      service = new ProgrammeRulesService(
        new MongoProgrammeRulesAdapter(records as never, offers as never),
        alerts as never,
        activity as never,
      );
      clash = new ProgrammeRulesService(
        new MongoProgrammeRulesAdapter(
          clashRecords() as never,
          offers as never,
        ),
        alerts as never,
        activity as never,
      );
      storeDown = new ProgrammeRulesService(
        new MongoProgrammeRulesAdapter(
          storeDownRecords() as never,
          offers as never,
        ),
        alerts as never,
        activity as never,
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

    it('records the gates, the sync, the write, and the failures', async () => {
      await replay('01-go-live-missing-rules', 'assertGoLiveAllowed', () =>
        caught(() => service.assertGoLiveAllowed(OFFER_ID)),
      );
      await replay(
        '02-auto-live-missing-offer',
        { method: 'assertAutoLiveAllowed', offerId: MISSING_ID },
        () => caught(() => service.assertAutoLiveAllowed(MISSING_ID)),
      );
      await replay(
        '03-auto-return-missing-offer',
        {
          method: 'assertAutoReturnGoLiveAllowed',
          offerId: MISSING_ID,
          wasLive: true,
        },
        () =>
          caught(() => service.assertAutoReturnGoLiveAllowed(MISSING_ID, true)),
      );
      await replay(
        '04-go-live-invalid-id',
        { method: 'assertGoLiveAllowed', offerId: 'not-an-id' },
        () => caught(() => service.assertGoLiveAllowed('not-an-id')),
      );
      await replay(
        '05-partner-terms-blank-id',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: ' ',
        },
        () =>
          caught(() =>
            service.recordPartnerTerms('involve', [
              { programme_id: ' ', text: 'Cashback is allowed.' },
            ]),
          ),
      );
      await replay(
        '06-partner-terms-baseline',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Cashback is allowed.',
        },
        () =>
          caught(() =>
            service.recordPartnerTerms('involve', [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Cashback is allowed.',
              },
            ]),
          ),
      );
      await replay(
        '07-auto-live-via-partner-terms',
        { method: 'assertAutoLiveAllowed', offerId: OFFER_ID },
        () => caught(() => service.assertAutoLiveAllowed(OFFER_ID)),
      );
      await replay(
        '08-partner-terms-unchanged',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Cashback is allowed.',
        },
        () =>
          caught(() =>
            service.recordPartnerTerms('involve', [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Cashback is allowed.',
              },
            ]),
          ),
      );
      await replay(
        '09-record-operator-rules',
        { method: 'recordOperatorRules', offerId: OFFER_ID, ...RULES },
        () =>
          caught(() =>
            service.recordOperatorRules(
              OFFER_ID,
              {
                ...RULES,
                allowed_methods: [...RULES.allowed_methods],
                prohibited_methods: [...RULES.prohibited_methods],
              },
              HQ_ACCESS,
              ACTOR,
            ),
          ),
      );
      await replay('10-go-live-allowed', 'assertGoLiveAllowed', () =>
        caught(() => service.assertGoLiveAllowed(OFFER_ID)),
      );
      await replay(
        '11-partner-terms-changed',
        {
          method: 'recordPartnerTerms',
          source: 'involve',
          programme_id: '4242',
          text: 'Prohibited: cashback',
        },
        () =>
          caught(() =>
            service.recordPartnerTerms('involve', [
              {
                programme_id: '4242',
                programme_name: 'Recorded Shop',
                text: 'Prohibited: cashback',
              },
            ]),
          ),
      );
      await replay('12-go-live-terms-changed', 'assertGoLiveAllowed', () =>
        caught(() => service.assertGoLiveAllowed(OFFER_ID)),
      );
      await replay(
        '13-operator-rules-clash',
        { method: 'recordOperatorRules', offerId: OFFER_ID, clash: true },
        () =>
          caught(() =>
            clash.recordOperatorRules(
              OFFER_ID,
              {
                ...RULES,
                allowed_methods: [...RULES.allowed_methods],
                prohibited_methods: [...RULES.prohibited_methods],
              },
              HQ_ACCESS,
              ACTOR,
            ),
          ),
      );
      await replay(
        '14-partner-terms-store-down',
        { method: 'recordPartnerTerms', source: 'involve', failed: true },
        () =>
          caught(() =>
            storeDown.recordPartnerTerms('involve', [
              {
                programme_id: '4242',
                text: 'Cashback is allowed.',
              },
            ]),
          ),
      );
    });
  },
);

function clashRecords() {
  return {
    findOne: () => ({
      sort: () => ({
        lean: () => ({
          exec: async () => null,
        }),
      }),
    }),
    create: async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    },
  };
}

function storeDownRecords() {
  return {
    find: () => ({
      sort: () => ({
        lean: () => ({
          exec: async () => {
            throw new Error('mongo down');
          },
        }),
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
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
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

type LoggerMethod = (message: unknown, ...rest: unknown[]) => void;

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const proto = Logger.prototype as unknown as {
    log: LoggerMethod;
    warn: LoggerMethod;
    error: LoggerMethod;
  };
  const original = {
    log: proto.log,
    warn: proto.warn,
    error: proto.error,
  };
  let installed = false;
  const wrap = (level: 'log' | 'warn' | 'error'): LoggerMethod =>
    function (this: unknown, message, ...rest) {
      lines.push({
        level,
        message: typeof message === 'string' ? message : String(message),
      });
      return original[level].call(this, message, ...rest);
    };
  return {
    begin() {
      lines.length = 0;
      if (installed) return;
      proto.log = wrap('log');
      proto.warn = wrap('warn');
      proto.error = wrap('error');
      installed = true;
    },
    end() {
      proto.log = original.log;
      proto.warn = original.warn;
      proto.error = original.error;
      installed = false;
      return lines.splice(0);
    },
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
