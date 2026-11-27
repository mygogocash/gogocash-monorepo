import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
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
 * #6396. The two Offer reads still in `ProgrammeRulesService` (`report`'s
 * `find`, `loadOffer`'s `findById`). Main's route and service recordings
 * send both commands, and neither stores a decoy for a liveness predicate
 * or for the country clause. Each step here stands alone: the clock is set
 * before the seed, and every decoy is inserted before the row it guards.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['missing-region'] },
  countrySet: [],
};

const STEPS = [
  '01-report-keeps-missing-liveness-fields-and-drops-each-decoy',
  '02-report-country-scope-keeps-each-branch',
  '03-view-returns-the-target-not-the-earlier-decoy',
  '04-view-missing-id-with-a-decoy-stored-first',
  '05-view-invalid-id-sends-no-offer-read',
  '06-report-empty-assignment-sends-no-offer-read',
] as const;

type StepName = (typeof STEPS)[number];

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'programme rules offer reads, recorded before they move (#6396)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<unknown>;
    const replay = recordedServiceCalls(
      `${__dirname}/recorded/offer-reads`,
      {
        effects: {
          commands: watchedCommands(() => connection, new Set(['offers'])),
        },
      },
    );

    let service: ProgrammeRulesService;

    beforeAll(async () => {
      delete process.env.PROGRAMME_RULES_ALERT_ENABLED;
      jest.useFakeTimers({
        now: NOW,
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
      const database = `recorded_programme_offer_reads_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      const records = connection.model(
        ProgrammeRulesRecord.name,
        ProgrammeRulesRecordSchema,
      );
      offers = connection.model(Offer.name, OfferSchema);
      for (const ready of [records, offers]) {
        await ready.createCollection();
        await ready.createIndexes();
      }
      service = new ProgrammeRulesService(
        new MongoProgrammeRulesAdapter(records as never),
        offers as never,
        { dispatch: async () => ({ status: 'sent' }) } as never,
        { append: async () => undefined } as never,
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

    it.each(STEPS)('%s', async (step) => {
      await replay(
        step,
        { method: step },
        () => runStep(service, step),
        async () => {
          jest.setSystemTime(NOW);
          await offers.collection.deleteMany({});
          await connection.collection('programme_rules').deleteMany({});
          await seed(offers, step);
        },
      );
    });
  },
);

type Seed = {
  id: string;
  offerId: number;
  name: string;
  fields?: Record<string, unknown>;
  omit?: readonly string[];
};

function live(seed: Seed): Record<string, unknown> {
  const document: Record<string, unknown> = {
    _id: new Types.ObjectId(seed.id),
    offer_id: seed.offerId,
    merchant_id: 7,
    offer_name: seed.name,
    source: 'involve',
    countries_iso: ['TH'],
    cashback_allowed: true,
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    is_global: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...seed.fields,
  };
  for (const key of seed.omit ?? []) delete document[key];
  return document;
}

async function seed(offers: Model<unknown>, step: StepName): Promise<void> {
  const rows = seedsFor(step);
  if (rows.length === 0) return;
  await offers.collection.insertMany(rows);
}

function seedsFor(step: StepName): Record<string, unknown>[] {
  if (step === '01-report-keeps-missing-liveness-fields-and-drops-each-decoy') {
    return [
      live({
        id: 'b00000000000000000000001',
        offerId: 1,
        name: 'Z disabled',
        fields: { disabled: true },
      }),
      live({
        id: 'b00000000000000000000002',
        offerId: 2,
        name: 'Z pending review',
        fields: { status: 'pending_review' },
      }),
      live({
        id: 'b00000000000000000000003',
        offerId: 3,
        name: 'Z rejected',
        fields: { status: 'rejected' },
      }),
      live({
        id: 'b00000000000000000000004',
        offerId: 4,
        name: 'Z unavailable',
        fields: { partner_availability: 'unavailable' },
      }),
      live({
        id: 'b00000000000000000000005',
        offerId: 5,
        name: 'Z cashback refused',
        fields: { cashback_allowed: false },
      }),
      live({
        id: 'a00000000000000000000001',
        offerId: 11,
        name: 'A missing disabled',
        omit: ['disabled'],
      }),
      live({
        id: 'a00000000000000000000002',
        offerId: 12,
        name: 'A null disabled',
        fields: { disabled: null },
      }),
      live({
        id: 'a00000000000000000000003',
        offerId: 13,
        name: 'A missing status',
        omit: ['status'],
      }),
      live({
        id: 'a00000000000000000000004',
        offerId: 14,
        name: 'A null status',
        fields: { status: null },
      }),
      live({
        id: 'a00000000000000000000005',
        offerId: 15,
        name: 'A missing availability',
        omit: ['partner_availability'],
      }),
      live({
        id: 'a00000000000000000000006',
        offerId: 16,
        name: 'A null availability',
        fields: { partner_availability: null },
      }),
      live({
        id: 'a00000000000000000000007',
        offerId: 17,
        name: 'A missing cashback flag',
        omit: ['cashback_allowed'],
      }),
      live({
        id: 'a00000000000000000000008',
        offerId: 18,
        name: 'A null cashback flag',
        fields: { cashback_allowed: null },
      }),
      live({
        id: 'a00000000000000000000009',
        offerId: 19,
        name: 'A target live',
      }),
    ];
  }
  if (step === '02-report-country-scope-keeps-each-branch') {
    return [
      live({
        id: 'b00000000000000000000011',
        offerId: 21,
        name: 'Z japan only',
        fields: { countries_iso: ['JP'], is_global: false },
      }),
      live({
        id: 'b00000000000000000000012',
        offerId: 22,
        name: 'Z null global japan',
        fields: { countries_iso: ['JP'], is_global: null },
      }),
      live({
        id: 'b00000000000000000000013',
        offerId: 23,
        name: 'Z missing both scopes',
        omit: ['countries_iso', 'is_global'],
      }),
      live({
        id: 'b00000000000000000000014',
        offerId: 24,
        name: 'Z null countries',
        fields: { countries_iso: null, is_global: false },
      }),
      live({
        id: 'a00000000000000000000011',
        offerId: 31,
        name: 'A global japan',
        fields: { countries_iso: ['JP'], is_global: true },
      }),
      live({
        id: 'a00000000000000000000012',
        offerId: 32,
        name: 'A thailand',
        fields: { countries_iso: ['TH'], is_global: false },
      }),
      live({
        id: 'a00000000000000000000013',
        offerId: 33,
        name: 'A global token',
        fields: { countries_iso: ['GLOBAL'], is_global: false },
      }),
      live({
        id: 'a00000000000000000000014',
        offerId: 34,
        name: 'A international token',
        fields: { countries_iso: ['INTERNATIONAL'], is_global: false },
      }),
      live({
        id: 'a00000000000000000000015',
        offerId: 35,
        name: 'A missing countries global',
        fields: { is_global: true },
        omit: ['countries_iso'],
      }),
      live({
        id: 'a00000000000000000000016',
        offerId: 36,
        name: 'A missing global flag',
        fields: { countries_iso: ['TH'] },
        omit: ['is_global'],
      }),
    ];
  }
  if (
    step === '03-view-returns-the-target-not-the-earlier-decoy' ||
    step === '04-view-missing-id-with-a-decoy-stored-first' ||
    step === '05-view-invalid-id-sends-no-offer-read'
  ) {
    const rows = [
      live({
        id: 'b00000000000000000000021',
        offerId: 41,
        name: 'Decoy Shop',
      }),
    ];
    if (step === '03-view-returns-the-target-not-the-earlier-decoy') {
      rows.push(
        live({
          id: 'a00000000000000000000021',
          offerId: 42,
          name: 'Target Shop',
        }),
      );
    }
    return rows;
  }
  return [];
}

async function runStep(
  service: ProgrammeRulesService,
  step: StepName,
): Promise<unknown> {
  if (step === '01-report-keeps-missing-liveness-fields-and-drops-each-decoy') {
    return service.report(HQ_ACCESS, NOW);
  }
  if (step === '02-report-country-scope-keeps-each-branch') {
    return service.report(TH_ACCESS, NOW);
  }
  if (step === '03-view-returns-the-target-not-the-earlier-decoy') {
    return caught(() =>
      service.viewForOffer('a00000000000000000000021', HQ_ACCESS, NOW),
    );
  }
  if (step === '04-view-missing-id-with-a-decoy-stored-first') {
    return caught(() =>
      service.viewForOffer('000000000000000000000001', HQ_ACCESS, NOW),
    );
  }
  if (step === '05-view-invalid-id-sends-no-offer-read') {
    return caught(() => service.viewForOffer('not-an-id', HQ_ACCESS, NOW));
  }
  return service.report(EMPTY_ACCESS, NOW);
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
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
