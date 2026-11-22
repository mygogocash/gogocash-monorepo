import { Module } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import path from 'node:path';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { InvolveQuotaAdminController } from 'src/admin/involve-quota/involve-quota-admin.controller';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { RejectionReasonsAdminController } from 'src/admin/rejection-reasons/rejection-reasons-admin.controller';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from 'src/admin/brand-grouping/testing/recorded-effects';
import {
  asCaller,
  setStepClock,
} from 'src/admin/brand-grouping/testing/recording-kit';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { MongoMintLedgerRetentionAdapter } from './mint-ledger-retention.mongo.adapter';
import { MintLedgerRetentionService } from './mint-ledger-retention.service';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import {
  RejectionNoteMapError,
  RejectionReasonService,
} from './rejection-reason.service';
import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from './schemas/affiliate-mint-reservation.schema';
import {
  Deeplink,
  DeeplinkSchema,
  XTRA_CLICK_SOURCE,
} from './schemas/deeplink.schema';
import {
  REJECTION_REASON_NOTE_MAP_COLLECTION,
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UNMAPPED_REJECTION_NOTE_COLLECTION,
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

/**
 * #6398 Part 3 PR A. Driver commands the small Involve services and their
 * admin routes send, recorded on today's code before they move behind the
 * data-access layer. 12:00 on 22 Nov 2026 in Bangkok is the frozen clock.
 * Commands drop `$db`, `lsid`, `txnNumber` and a generated insert `_id`. A
 * BSON regex is kept as `{ $regex, $options }` braces, not a string.
 */
const RECORDED_AT = new Date('2026-11-22T05:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(RECORDED_AT.getTime() + days * DAY);

const oid = (group: string, n: number) =>
  new Types.ObjectId(`6398${group}${String(n).padStart(18, '0')}`);

const MEMBER = oid('a1', 1);
const OTHER = oid('a1', 2);
const ERASED = oid('a1', 3);
const DELETING = oid('a1', 4);
const QUOTA_USER = oid('a1', 5);

const UNMAPPED_OPEN = oid('b2', 1);
const UNMAPPED_CLOSED = oid('b2', 2);

const RES_EXTEND = oid('c1', 1);
const RES_UNCHANGED = oid('c1', 2);
const RES_SKIP_ERASE = oid('c1', 3);
const RES_SKIP_DELETE = oid('c1', 4);
const RES_TRUNC_A = oid('c1', 5);
const RES_TRUNC_B = oid('c1', 6);
const RES_TRUNC_C = oid('c1', 7);
const RES_RELINK = oid('c1', 8);
const RES_OWN_PROVIDER = oid('c1', 9);

const ADMIN_ID = oid('d1', 1);
const TH_SCOPE = {
  role: 'viewer',
  scope: { kind: 'country', countryCodes: ['TH'] },
} as const;

const UNMAPPED = UNMAPPED_REJECTION_NOTE_COLLECTION;
const MAPS = REJECTION_REASON_NOTE_MAP_COLLECTION;
const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;
const USERS = 'users';
const OFFERS = 'offers';
const CONVERSIONS = 'conversions';
const DEEPLINKS = 'deeplinks';

const WATCHED = [
  UNMAPPED,
  MAPS,
  RESERVATIONS,
  USERS,
  OFFERS,
  CONVERSIONS,
  DEEPLINKS,
];

const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-small-p3',
);
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = plain(inner);
    return out;
  }
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp' || bson._bsontype === 'RegExp') {
      return { $regex: bson.pattern ?? '', $options: bson.options ?? '' };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function summarize(commandName: string, command: Record<string, unknown>) {
  const known = summarizeMongoCommand(commandName, command) as Row[];
  if (known.length > 0) {
    return known.map((row) => {
      if (row.op === 'find' && command.sort) {
        return {
          ...row,
          sort:
            command.sort instanceof Map
              ? [...command.sort.entries()]
              : Object.entries(command.sort as Row).map(([k, v]) => [k, v]),
        };
      }
      return row;
    });
  }
  if (commandName === 'distinct') {
    return [
      {
        op: 'distinct',
        collection: command.distinct,
        key: command.key,
        query: plain(command.query ?? null),
      },
    ];
  }
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((doc) => {
      const copy = { ...(doc as Row) };
      delete copy._id;
      return {
        op: 'insert',
        collection: command.insert,
        document: plain(copy),
      };
    });
  }
  const named =
    commandName === 'getMore' ? command.collection : command[commandName];
  return typeof named === 'string'
    ? [{ op: commandName, collection: named }]
    : [];
}

function isHarnessRowScan(row: Row): boolean {
  if (row.op !== 'find') return false;
  const filter = row.filter;
  const sort = row.sort;
  const emptyFilter =
    filter === undefined ||
    (typeof filter === 'object' &&
      filter !== null &&
      Object.keys(filter as object).length === 0);
  const idSort =
    Array.isArray(sort) &&
    sort.length === 1 &&
    sort[0][0] === '_id' &&
    sort[0][1] === 1;
  return emptyFilter && idSort;
}

function mongoCommandLog(conn: () => Connection): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(WATCHED);
  let listener:
    | ((e: { commandName: string; command: Record<string, unknown> }) => void)
    | undefined;
  const client = () => conn().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const wire = event.command;
        for (const row of summarize(event.commandName, wire)) {
          if (isHarnessRowScan(row as Row)) continue;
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
      return seen.splice(0);
    },
  };
}

function settled(
  run: () => Promise<unknown>,
  project: (value: unknown) => unknown = (v) => v,
): Promise<unknown> {
  return run()
    .then((result) => ({ result: project(result) }))
    .catch((error) => {
      const thrown = error as { name?: string; message?: string };
      return {
        threw: thrown.name ?? 'unknown',
        message: thrown.message ?? String(error),
      };
    });
}

function failingMapFind(model: Model<unknown>) {
  return jest.spyOn(model, 'find').mockReturnValue({
    lean: () => ({
      exec: () => Promise.reject(new Error('mongo down')),
    }),
  } as never);
}

const opsAlertCalls: unknown[] = [];
const opsAlertStub = {
  dispatch: jest.fn(async (...args: unknown[]) => {
    opsAlertCalls.push(args);
    return { status: 'sent' };
  }),
};

@Module({
  imports: [
    AdminScopeModule,
    AdminRoleModule,
    AdminActivityModule,
    MongooseModule.forFeature([
      { name: UnmappedRejectionNote.name, schema: UnmappedRejectionNoteSchema },
      {
        name: RejectionReasonNoteMap.name,
        schema: RejectionReasonNoteMapSchema,
      },
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: Deeplink.name, schema: DeeplinkSchema },
    ]),
  ],
  controllers: [RejectionReasonsAdminController, InvolveQuotaAdminController],
  providers: [
    {
      provide: RejectionReasonService,
      useFactory: (
        unmapped: Model<UnmappedRejectionNote>,
        maps: Model<RejectionReasonNoteMap>,
      ) =>
        new RejectionReasonService(
          new MongoRejectionReasonAdapter(unmapped as never, maps as never),
        ),
      inject: [
        getModelToken(UnmappedRejectionNote.name),
        getModelToken(RejectionReasonNoteMap.name),
      ],
    },
    {
      provide: InvolveMintQuotaService,
      useFactory: (deeplink: Model<Deeplink>) =>
        new InvolveMintQuotaService(
          new MongoInvolveMintQuotaAdapter(deeplink),
          opsAlertStub as never,
        ),
      inject: [getModelToken(Deeplink.name)],
    },
    { provide: OpsAlertService, useValue: opsAlertStub },
    RolesGuard,
  ],
})
class InvolveSmallP3AdminRecordedModule {}

describeLocalMongo(
  'involve small services, recorded before the layer (#6398 Part 3 PR A)',
  () => {
    jest.setTimeout(180_000);
    let connection: Connection;
    let unmapped: Model<UnmappedRejectionNote>;
    let maps: Model<RejectionReasonNoteMap>;
    let reservations: Model<AffiliateMintReservation>;
    let users: Model<User>;
    let offers: Model<Offer>;
    let conversions: Model<Conversion>;
    let deeplinks: Model<Deeplink>;

    let rejection: RejectionReasonService;
    let retention: MintLedgerRetentionService;
    let quota: InvolveMintQuotaService;

    const conn = () => connection;
    const serviceReplay = recordedServiceCalls(RECORDINGS, {
      effects: {
        commands: mongoCommandLog(conn),
        warnings: loggerWarningLog(),
        [UNMAPPED]: changedRowsIn(conn, UNMAPPED, { omitInsertedId: true }),
        [MAPS]: changedRowsIn(conn, MAPS, { omitInsertedId: true }),
        [RESERVATIONS]: changedRowsIn(conn, RESERVATIONS),
        [USERS]: changedRowsIn(conn, USERS),
        [OFFERS]: changedRowsIn(conn, OFFERS),
        [CONVERSIONS]: changedRowsIn(conn, CONVERSIONS),
        [DEEPLINKS]: changedRowsIn(conn, DEEPLINKS, { omitInsertedId: true }),
        opsAlertCalls: {
          begin() {
            opsAlertCalls.length = 0;
          },
          end() {
            return opsAlertCalls.splice(0);
          },
        },
      },
    });

    const call = (service: string, method: string, input: Row) => ({
      service,
      method,
      ...input,
    });

    async function wipe() {
      await Promise.all([
        unmapped.deleteMany({}),
        maps.deleteMany({}),
        reservations.deleteMany({}),
        users.deleteMany({}),
        offers.deleteMany({}),
        conversions.deleteMany({}),
        deeplinks.deleteMany({}),
      ]);
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const database = `recorded_involve_small_p3_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();

      unmapped = connection.model(
        UnmappedRejectionNote.name,
        UnmappedRejectionNoteSchema,
      );
      maps = connection.model(
        RejectionReasonNoteMap.name,
        RejectionReasonNoteMapSchema,
      );
      reservations = connection.model(
        AffiliateMintReservation.name,
        AffiliateMintReservationSchema,
      );
      users = connection.model(User.name, UserSchema);
      offers = connection.model(Offer.name, OfferSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema);

      await Promise.all(
        [
          unmapped,
          maps,
          reservations,
          users,
          offers,
          conversions,
          deeplinks,
        ].map((m) => m.createCollection()),
      );
      await Promise.all([unmapped.createIndexes(), maps.createIndexes()]);

      rejection = new RejectionReasonService(
        new MongoRejectionReasonAdapter(unmapped as never, maps as never),
      );
      retention = new MintLedgerRetentionService(
        new MongoMintLedgerRetentionAdapter(
          reservations as never,
          conversions as never,
          users as never,
          offers as never,
        ),
      );
      quota = new InvolveMintQuotaService(
        new MongoInvolveMintQuotaAdapter(deeplinks as never),
        opsAlertStub as never,
      );
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      checkEveryStepReplayed(
        serviceReplay.unreplayed(),
        RECORDINGS,
        jestRunFilter(),
      );
    });

    beforeEach(async () => {
      jest.setSystemTime(RECORDED_AT);
      pinObjectIds();
      await wipe();
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
      opsAlertStub.dispatch.mockClear();
      rejection = new RejectionReasonService(
        new MongoRejectionReasonAdapter(unmapped as never, maps as never),
      );
    });

    afterEach(() => {
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
    });

    const step = async (
      name: string,
      callShape: Row,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) => {
      pinObjectIds();
      setStepClock(name.replace(/^[^\d]*/, ''), RECORDED_AT);
      return serviceReplay(name, callShape, () => settled(run), prepare);
    };

    it('01-load-overrides-empty', () =>
      step(
        '01-load-overrides-empty',
        call('RejectionReasonService', 'loadOverrides', {}),
        () => rejection.loadOverrides(),
      ));

    it('02-load-overrides-with-maps', () =>
      step(
        '02-load-overrides-with-maps',
        call('RejectionReasonService', 'loadOverrides', {}),
        () => rejection.loadOverrides(),
        async () => {
          await maps.collection.insertMany([
            {
              note_key: 'weird partner wording',
              type: 'item_no_earn',
              mapped_by: 'admin-1',
              mapped_at: at(-10),
            },
            {
              note_key: 'invalid stored type',
              type: 'not_a_real_type',
              mapped_by: 'admin-1',
              mapped_at: at(-11),
            },
          ]);
        },
      ));

    it('03-load-overrides-cached', () =>
      step(
        '03-load-overrides-cached',
        call('RejectionReasonService', 'loadOverrides', {}),
        async () => {
          await rejection.loadOverrides();
          return rejection.loadOverrides();
        },
        async () => {
          await maps.collection.insertOne({
            note_key: 'cached note',
            type: 'other',
            mapped_by: 'admin-1',
            mapped_at: at(-1),
          });
        },
      ));

    it('04-stamp-known-note', () =>
      step(
        '04-stamp-known-note',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Not match with advertiser report',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7001,
            conversion_status: 'rejected',
            affiliate_remarks: 'Not match with advertiser report',
          };
          await rejection.stampAndQueue(conversion);
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('05-stamp-unmapped-queues', () =>
      step(
        '05-stamp-unmapped-queues',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Brand-new partner wording',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7002,
            conversion_status: 'rejected',
            affiliate_remarks: '  Brand-new partner wording  ',
          };
          await rejection.stampAndQueue(conversion, 'involve');
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('06-stamp-skips-open-order', () =>
      step(
        '06-stamp-skips-open-order',
        call('RejectionReasonService', 'stampAndQueue', { status: 'pending' }),
        async () => {
          const conversion: Row = {
            conversion_status: 'pending',
            affiliate_remarks: 'Not match with advertiser report',
          };
          await rejection.stampAndQueue(conversion);
          return { keys: Object.keys(conversion).sort() };
        },
      ));

    it('07-stamp-override-load-fails', () =>
      step(
        '07-stamp-override-load-fails',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'cancelled',
        }),
        async () => {
          const spy = failingMapFind(maps as never);
          const svc = new RejectionReasonService(
            new MongoRejectionReasonAdapter(unmapped as never, maps as never),
          );
          const conversion: Row = {
            conversion_status: 'cancelled',
            affiliate_remarks: '',
          };
          await svc.stampAndQueue(conversion);
          spy.mockRestore();
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('08-stamp-queue-fails', () =>
      step(
        '08-stamp-queue-fails',
        call('RejectionReasonService', 'stampAndQueue', { status: 'rejected' }),
        async () => {
          const fail = jest
            .spyOn(unmapped, 'updateOne')
            .mockRejectedValue(new Error('write conflict'));
          const conversion: Row = {
            conversion_status: 'rejected',
            affiliate_remarks: 'Queue write refused',
          };
          await rejection.stampAndQueue(conversion);
          fail.mockRestore();
          return { rejection_reason_type: conversion.rejection_reason_type };
        },
      ));

    it('09-queue-closed-row-stays-closed', () =>
      step(
        '09-queue-closed-row-stays-closed',
        call('RejectionReasonService', 'queueUnmapped', {
          noteKey: 'closed note',
        }),
        async () => {
          await unmapped.collection.insertOne({
            _id: UNMAPPED_CLOSED,
            note_key: 'closed note',
            sample_note: 'Closed note',
            source: 'involve',
            sightings: 2,
            first_seen_at: at(-30),
            last_seen_at: at(-5),
            open: false,
            example_conversion_ids: [99],
          });
          await rejection.queueUnmapped({
            noteKey: 'closed note',
            sampleNote: 'Closed note again',
            source: 'involve',
            conversionId: 100,
          });
          const row = await unmapped
            .findOne({ note_key: 'closed note' })
            .lean();
          return { open: row?.open, sightings: row?.sightings };
        },
      ));

    it('10-queue-duplicate-sighting', () =>
      step(
        '10-queue-duplicate-sighting',
        call('RejectionReasonService', 'queueUnmapped', { conversionId: 55 }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'repeat note',
            sampleNote: 'Repeat note',
            source: 'involve',
            conversionId: 55,
          });
          await rejection.queueUnmapped({
            noteKey: 'repeat note',
            sampleNote: 'Repeat note',
            source: 'involve',
            conversionId: 55,
          });
          const row = await unmapped
            .findOne({ note_key: 'repeat note' })
            .lean();
          return {
            sightings: row?.sightings,
            example_conversion_ids: row?.example_conversion_ids,
          };
        },
      ));

    it('11-list-open', () =>
      step(
        '11-list-open',
        call('RejectionReasonService', 'listOpen', { limit: 10 }),
        () => rejection.listOpen(10),
        async () => {
          const openRows = Array.from({ length: 11 }, (_, i) => {
            const n = i + 1;
            const last = at(-n);
            const first = at(-(n + 10));
            return {
              _id: n === 1 ? UNMAPPED_OPEN : oid('b2', n),
              note_key: `open note ${n}`,
              sample_note: `Open note ${n}`,
              source: 'involve',
              sightings: n,
              first_seen_at: n === 2 ? at(-1) : first,
              last_seen_at: last,
              open: true,
              example_conversion_ids: [n],
            };
          });
          await unmapped.collection.insertMany(openRows);
          await unmapped.collection.insertOne({
            _id: oid('b2', 20),
            note_key: 'closed decoy',
            sample_note: 'Closed decoy',
            source: 'involve',
            sightings: 1,
            first_seen_at: at(-1),
            last_seen_at: at(0),
            open: false,
            example_conversion_ids: [],
          });
        },
      ));

    it('12-list-mapped', () =>
      step(
        '12-list-mapped',
        call('RejectionReasonService', 'listMapped', { limit: 50 }),
        () => rejection.listMapped(50),
        async () => {
          const mappedRows = Array.from({ length: 51 }, (_, i) => ({
            note_key: `mapped note ${i + 1}`,
            type: i % 2 === 0 ? 'item_no_earn' : 'other',
            mapped_by: `admin-${i}`,
            mapped_at: at(-(i + 1)),
          }));
          await maps.collection.insertMany(mappedRows);
          await maps.collection.insertOne({
            note_key: 'invalid type decoy',
            type: 'not_a_real_type',
            mapped_by: 'admin-bad',
            mapped_at: at(-60),
          });
        },
      ));

    it('13-map-note-upsert', () =>
      step(
        '13-map-note-upsert',
        call('RejectionReasonService', 'mapNote', {
          note: '  Weird partner wording ',
          type: 'item_no_earn',
          actorId: ADMIN_ID.toHexString(),
        }),
        () =>
          rejection.mapNote({
            note: '  Weird partner wording ',
            type: 'item_no_earn',
            actorId: ADMIN_ID.toHexString(),
          }),
        async () => {
          await maps.collection.insertOne({
            note_key: 'weird partner wording',
            type: 'other',
            mapped_by: 'admin-0',
            mapped_at: at(-50),
          });
          await unmapped.collection.insertOne({
            note_key: 'weird partner wording',
            sample_note: 'Weird partner wording',
            source: 'involve',
            open: true,
            sightings: 1,
            first_seen_at: at(-1),
            last_seen_at: at(-1),
            example_conversion_ids: [],
          });
        },
      ));

    it('14-map-note-invalid', () =>
      step(
        '14-map-note-invalid',
        call('RejectionReasonService', 'mapNote', {
          note: '   ',
          type: 'other',
        }),
        () =>
          rejection
            .mapNote({ note: '   ', type: 'other', actorId: 'admin' })
            .then(() => ({ ok: true }))
            .catch((error) => ({
              error: error instanceof RejectionNoteMapError ? error.code : null,
            })),
      ));

    async function seedLiveUsers() {
      await users.collection.insertMany([
        {
          _id: MEMBER,
          anonymized_at: null,
          deletion_requested_at: null,
        },
        {
          _id: OTHER,
          anonymized_at: null,
          deletion_requested_at: null,
        },
        {
          _id: ERASED,
          anonymized_at: at(-2),
          deletion_requested_at: null,
        },
        {
          _id: DELETING,
          anonymized_at: null,
          deletion_requested_at: at(-1),
        },
      ]);
    }

    const RES_DEST = 'https://recorded.example.test/involve-small-p3';

    function reservation(
      id: Types.ObjectId,
      userId: Types.ObjectId,
      over: Row = {},
    ): Row {
      return {
        _id: id.toHexString(),
        source: 'involve',
        status: 'committed',
        user_id: userId,
        offer_id: 5116,
        merchant_id: 77,
        destination_url: RES_DEST,
        destination_hash: id.toHexString(),
        owner_token: 'recorded-owner',
        attempt_token: 'recorded-attempt',
        lease_expires_at: at(2),
        created_at: at(-88),
        updated_at: at(-88),
        expires_at: at(1),
        ...over,
      };
    }

    async function seedSweepFilterDecoys() {
      await reservations.collection.insertMany([
        reservation(oid('c1', 90), MEMBER, { status: 'reserved' }),
        reservation(oid('c1', 91), MEMBER, { status: 'pre_mint_failed' }),
        reservation(oid('c1', 92), MEMBER, {
          status: 'committed',
          expires_at: at(-1),
        }),
        reservation(oid('c1', 93), MEMBER, {
          status: 'committed',
          expires_at: at(10),
        }),
        reservation(oid('c1', 94), OTHER, {
          offer_id: 5116,
          merchant_id: 77,
        }),
      ] as never);
      await offers.collection.insertMany([
        {
          offer_id: 5116,
          merchant_id: 77,
          source: 'involve',
          provider_offer_id: 5116,
          provider_merchant_id: 77,
        },
        {
          offer_id: 8001,
          merchant_id: 1,
          source: 'optimise',
          provider_offer_id: 1,
          provider_merchant_id: 1,
        },
        {
          offer_id: 8002,
          merchant_id: 1,
          source: 'accesstrade',
          provider_offer_id: 2,
          provider_merchant_id: 2,
        },
        {
          offer_id: 8003,
          merchant_id: 1,
          source: null,
          provider_offer_id: 3,
          provider_merchant_id: 3,
        },
      ] as never);
      await conversions.collection.insertMany([
        {
          user_id: MEMBER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'impact',
          conversion_status: 'pending',
          datetime_conversion: at(-80),
        },
        {
          user_id: MEMBER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'accesstrade',
          conversion_status: 'pending',
          datetime_conversion: at(-79),
        },
        {
          user_id: OTHER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'involve',
          conversion_status: 'pending',
          datetime_conversion: at(-78),
        },
        {
          user_id: MEMBER,
          offer_id: 5116,
          merchant_id: 77,
          source: 'involve',
          conversion_status: 'pending',
          datetime_conversion: at(-200),
        },
        {
          user_id: MEMBER,
          offer_id: 8001,
          source: 'optimise',
          conversion_status: 'pending',
          datetime_conversion: at(-77),
        },
      ] as never);
    }

    it('15-sweep-apply-extends', () =>
      step(
        '15-sweep-apply-extends',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await seedSweepFilterDecoys();
          await reservations.collection.insertOne(
            reservation(RES_EXTEND, MEMBER) as never,
          );
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 5116,
            merchant_id: 77,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));

    it('16-sweep-dry-run', () =>
      step(
        '16-sweep-dry-run',
        call('MintLedgerRetentionService', 'sweep', { apply: false }),
        () => retention.sweep({ apply: false, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_EXTEND, MEMBER) as never,
          );
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 5116,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));

    it('17-sweep-unchanged', () =>
      step(
        '17-sweep-unchanged',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_UNCHANGED, MEMBER) as never,
          );
        },
      ));

    it('18-sweep-skipped-erased-member', () =>
      step(
        '18-sweep-skipped-erased-member',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_SKIP_ERASE, ERASED) as never,
          );
          await conversions.collection.insertOne({
            user_id: ERASED,
            offer_id: 5116,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));

    it('19-sweep-skipped-deletion-member', () =>
      step(
        '19-sweep-skipped-deletion-member',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_SKIP_DELETE, DELETING) as never,
          );
        },
      ));

    it('20-sweep-truncated-max-rows', () =>
      step(
        '20-sweep-truncated-max-rows',
        call('MintLedgerRetentionService', 'sweep', {
          apply: true,
          maxRows: 2,
        }),
        () =>
          retention.sweep({
            apply: true,
            now: RECORDED_AT,
            maxRows: 2,
          }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertMany([
            reservation(RES_TRUNC_A, MEMBER, { expires_at: at(3) }),
            reservation(RES_TRUNC_B, MEMBER, { expires_at: at(2) }),
            reservation(RES_TRUNC_C, MEMBER, { expires_at: at(1) }),
          ] as never);
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 5116,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));

    it('21-sweep-optimise-network-excluded', () =>
      step(
        '21-sweep-optimise-network-excluded',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_UNCHANGED, MEMBER) as never,
          );
          await conversions.collection.insertMany([
            {
              user_id: MEMBER,
              offer_id: 5116,
              source: 'optimise',
              conversion_status: 'pending',
              datetime_conversion: at(-80),
            },
          ]);
        },
      ));

    it('22-sweep-relinked-offer', () =>
      step(
        '22-sweep-relinked-offer',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await offers.collection.insertOne({
            offer_id: 9001,
            merchant_id: 1001,
            source: 'involve',
            provider_offer_id: 501,
            provider_merchant_id: 777,
          });
          await reservations.collection.insertOne(
            reservation(RES_RELINK, MEMBER, { offer_id: 9001 }) as never,
          );
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 501,
            merchant_id: 777,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));

    it('23-quota-snapshot-empty', () =>
      step(
        '23-quota-snapshot-empty',
        call('InvolveMintQuotaService', 'snapshot', {}),
        () => quota.snapshot(),
        async () => {
          await deeplinks.collection.insertMany([
            {
              user_id: QUOTA_USER,
              merchant_id: 1,
              source: XTRA_CLICK_SOURCE,
              createdAt: at(-2),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 2,
              source: 'involve',
              createdAt: at(-40),
            },
          ]);
        },
      ));

    it('24-quota-assert-allows', () =>
      step(
        '24-quota-assert-allows',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 42,
        }),
        async () => {
          await quota.assertAllows(QUOTA_USER.toHexString(), 42);
          return { ok: true };
        },
        async () => {
          await deeplinks.collection.insertMany([
            {
              user_id: QUOTA_USER,
              merchant_id: 1,
              source: 'involve',
              createdAt: at(-5),
            },
            {
              user_id: OTHER,
              merchant_id: 90,
              source: 'involve',
              createdAt: at(-5),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 99,
              source: XTRA_CLICK_SOURCE,
              createdAt: at(-5),
            },
          ]);
        },
      ));

    it('25-quota-assert-rationed', () =>
      step(
        '25-quota-assert-rationed',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 99,
        }),
        async () => {
          const prevCap = process.env.INVOLVE_MINT_QUOTA_CAP;
          const prevHigh = process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 99);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return { code: response?.code ?? null };
          } finally {
            if (prevCap === undefined)
              delete process.env.INVOLVE_MINT_QUOTA_CAP;
            else process.env.INVOLVE_MINT_QUOTA_CAP = prevCap;
            if (prevHigh === undefined) {
              delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
            } else process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = prevHigh;
          }
        },
        async () => {
          const rows = Array.from({ length: 9 }, (_, i) => ({
            user_id: QUOTA_USER,
            merchant_id: i + 1,
            source: 'involve',
            createdAt: at(-2),
          }));
          await deeplinks.collection.insertMany(rows);
          await deeplinks.collection.insertOne({
            user_id: OTHER,
            merchant_id: 50,
            source: 'involve',
            createdAt: at(-2),
          });
          await deeplinks.collection.insertOne({
            user_id: QUOTA_USER,
            merchant_id: 77,
            source: XTRA_CLICK_SOURCE,
            createdAt: at(-2),
          });
        },
      ));

    it('26-map-note-first-insert', () =>
      step(
        '26-map-note-first-insert',
        call('RejectionReasonService', 'mapNote', {
          note: 'First mapping ever',
          type: 'other',
        }),
        () =>
          rejection.mapNote({
            note: 'First mapping ever',
            type: 'other',
            actorId: ADMIN_ID.toHexString(),
          }),
        async () => {
          await unmapped.collection.insertOne({
            note_key: 'first mapping ever',
            sample_note: 'First mapping ever',
            source: 'involve',
            open: true,
            sightings: 1,
            first_seen_at: at(-1),
            last_seen_at: at(-1),
            example_conversion_ids: [77],
          });
        },
      ));

    it('27-queue-unmapped-no-conversion-id', () =>
      step(
        '27-queue-unmapped-no-conversion-id',
        call('RejectionReasonService', 'queueUnmapped', { conversionId: null }),
        async () => {
          await rejection.queueUnmapped({
            noteKey: 'no id note',
            sampleNote: 'No conversion id',
            source: 'involve',
            conversionId: undefined,
          });
          const row = await unmapped.findOne({ note_key: 'no id note' }).lean();
          return {
            sightings: row?.sightings,
            example_conversion_ids: row?.example_conversion_ids,
          };
        },
      ));

    it('28-list-open-limit-zero', () =>
      step(
        '28-list-open-limit-zero',
        call('RejectionReasonService', 'listOpen', { limit: 0 }),
        () => rejection.listOpen(0),
        async () => {
          await unmapped.collection.insertMany([
            {
              note_key: 'only open',
              sample_note: 'Only open',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-2),
              last_seen_at: at(-1),
              open: true,
              example_conversion_ids: [1],
            },
            {
              note_key: 'closed only',
              sample_note: 'Closed only',
              source: 'involve',
              sightings: 1,
              first_seen_at: at(-2),
              last_seen_at: at(-1),
              open: false,
              example_conversion_ids: [],
            },
          ]);
        },
      ));

    it('29-list-open-limit-above-max', () =>
      step(
        '29-list-open-limit-above-max',
        call('RejectionReasonService', 'listOpen', { limit: 501 }),
        async () => {
          const rows = Array.from({ length: 501 }, (_, i) => ({
            note_key: `max open ${i}`,
            sample_note: `Max open ${i}`,
            source: 'involve',
            sightings: 1,
            first_seen_at: at(-(501 - i)),
            last_seen_at: at(-(500 - i)),
            open: true,
            example_conversion_ids: [i],
          }));
          await unmapped.collection.insertMany(rows);
          const listed = await rejection.listOpen(501);
          return { count: listed.length, first: listed[0]?.note_key };
        },
      ));

    it('30-list-mapped-limit-above-max', () =>
      step(
        '30-list-mapped-limit-above-max',
        call('RejectionReasonService', 'listMapped', { limit: 501 }),
        async () => {
          const rows = Array.from({ length: 501 }, (_, i) => ({
            note_key: `max mapped ${i}`,
            type: 'other',
            mapped_by: 'admin',
            mapped_at: at(-(501 - i)),
          }));
          await maps.collection.insertMany(rows);
          const listed = await rejection.listMapped(501);
          return { count: listed.length, first: listed[0]?.note_key };
        },
      ));

    it('31-quota-assert-held-brand', () =>
      step(
        '31-quota-assert-held-brand',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 42,
        }),
        async () => {
          await quota.assertAllows(QUOTA_USER.toHexString(), 42);
          return { ok: true };
        },
        async () => {
          await deeplinks.collection.insertMany([
            {
              user_id: QUOTA_USER,
              merchant_id: 40,
              source: 'involve',
              createdAt: at(-2),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 41,
              source: 'involve',
              createdAt: at(-2),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 42,
              source: 'involve',
              createdAt: at(-2),
            },
            {
              user_id: QUOTA_USER,
              merchant_id: 43,
              source: 'involve',
              createdAt: at(-2),
            },
            {
              user_id: OTHER,
              merchant_id: 99,
              source: 'involve',
              createdAt: at(-2),
            },
          ]);
        },
      ));

    it('32-sweep-confirmed-unchanged', () =>
      step(
        '32-sweep-confirmed-unchanged',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await reservations.collection.insertOne(
            reservation(RES_UNCHANGED, MEMBER, { expires_at: at(60) }) as never,
          );
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 5116,
            merchant_id: 77,
            source: 'involve',
            conversion_status: 'confirmed',
            datetime_conversion: at(-5),
          });
        },
      ));

    it('33-load-overrides-cache-expires', () =>
      step(
        '33-load-overrides-cache-expires',
        call('RejectionReasonService', 'loadOverrides', {}),
        async () => {
          await maps.collection.insertOne({
            note_key: 'before ttl',
            type: 'other',
            mapped_by: 'admin-1',
            mapped_at: at(-2),
          });
          await rejection.loadOverrides();
          jest.advanceTimersByTime(61_000);
          await maps.collection.insertOne({
            note_key: 'after ttl',
            type: 'cancel',
            mapped_by: 'admin-2',
            mapped_at: at(-1),
          });
          return rejection.loadOverrides();
        },
      ));

    it('34-stamp-default-source-involve', () =>
      step(
        '34-stamp-default-source-involve',
        call('RejectionReasonService', 'stampAndQueue', {
          status: 'rejected',
          note: 'Default source path',
        }),
        async () => {
          const conversion: Row = {
            conversion_id: 7010,
            conversion_status: 'rejected',
            affiliate_remarks: 'Default source path',
          };
          await rejection.stampAndQueue(conversion);
          const row = await unmapped
            .findOne({ note_key: 'Default source path' })
            .lean();
          return { source: row?.source ?? null };
        },
      ));

    it('35-quota-assert-cap-zero', () =>
      step(
        '35-quota-assert-cap-zero',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 501,
        }),
        async () => {
          const prevCap = process.env.INVOLVE_MINT_QUOTA_CAP;
          process.env.INVOLVE_MINT_QUOTA_CAP = '0';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 501);
            return { ok: true };
          } finally {
            if (prevCap === undefined)
              delete process.env.INVOLVE_MINT_QUOTA_CAP;
            else process.env.INVOLVE_MINT_QUOTA_CAP = prevCap;
          }
        },
        async () => {
          await deeplinks.collection.insertOne({
            user_id: QUOTA_USER,
            merchant_id: 1,
            source: 'involve',
            createdAt: at(-1),
          });
        },
      ));

    it('36-quota-snapshot-rationing', () =>
      step(
        '36-quota-snapshot-rationing',
        call('InvolveMintQuotaService', 'snapshot', {}),
        async () => {
          const prevCap = process.env.INVOLVE_MINT_QUOTA_CAP;
          const prevHigh = process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
          process.env.INVOLVE_MINT_QUOTA_CAP = '100';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '85';
          try {
            const snap = await quota.snapshot();
            return {
              rationing: snap.rationing,
              used: snap.used,
              cap: snap.cap,
            };
          } finally {
            if (prevCap === undefined)
              delete process.env.INVOLVE_MINT_QUOTA_CAP;
            else process.env.INVOLVE_MINT_QUOTA_CAP = prevCap;
            if (prevHigh === undefined) {
              delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
            } else process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = prevHigh;
          }
        },
        async () => {
          const rows = Array.from({ length: 85 }, (_, i) => ({
            user_id: i % 2 === 0 ? QUOTA_USER : OTHER,
            merchant_id: 1000 + i,
            source: 'involve' as const,
            createdAt: at(-2),
          }));
          await deeplinks.collection.insertMany(rows);
        },
      ));

    it('37-quota-assert-rationed-message', () =>
      step(
        '37-quota-assert-rationed-message',
        call('InvolveMintQuotaService', 'assertAllows', {
          userId: QUOTA_USER.toHexString(),
          merchantId: 88,
        }),
        async () => {
          const prevCap = process.env.INVOLVE_MINT_QUOTA_CAP;
          const prevHigh = process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
          process.env.INVOLVE_MINT_QUOTA_CAP = '10';
          process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
          try {
            await quota.assertAllows(QUOTA_USER.toHexString(), 88);
            return { ok: true };
          } catch (error) {
            const response = (error as { response?: Row }).response;
            return {
              code: response?.code ?? null,
              message: response?.message ?? null,
            };
          } finally {
            if (prevCap === undefined)
              delete process.env.INVOLVE_MINT_QUOTA_CAP;
            else process.env.INVOLVE_MINT_QUOTA_CAP = prevCap;
            if (prevHigh === undefined) {
              delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
            } else process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = prevHigh;
          }
        },
        async () => {
          const rows = Array.from({ length: 9 }, (_, i) => ({
            user_id: QUOTA_USER,
            merchant_id: i + 1,
            source: 'involve',
            createdAt: at(-2),
          }));
          await deeplinks.collection.insertMany(rows);
        },
      ));

    it('38-sweep-direct-first-own-mint', () =>
      step(
        '38-sweep-direct-first-own-mint',
        call('MintLedgerRetentionService', 'sweep', { apply: true }),
        () => retention.sweep({ apply: true, now: RECORDED_AT }),
        async () => {
          await seedLiveUsers();
          await offers.collection.insertOne({
            offer_id: 9001,
            merchant_id: 1001,
            source: 'involve',
            provider_offer_id: 501,
            provider_merchant_id: 777,
          });
          await reservations.collection.insertMany([
            reservation(RES_RELINK, MEMBER, { offer_id: 9001 }) as never,
            reservation(RES_OWN_PROVIDER, MEMBER, {
              offer_id: 501,
              merchant_id: 777,
              created_at: at(-95),
              expires_at: at(40),
            }) as never,
          ]);
          await conversions.collection.insertOne({
            user_id: MEMBER,
            offer_id: 501,
            merchant_id: 777,
            source: 'involve',
            conversion_status: 'pending',
            datetime_conversion: at(-80),
          });
        },
      ));
  },
);

describeLocalMongo(
  'involve small services admin routes, recorded (#6398 Part 3 PR A)',
  () => {
    jest.setTimeout(180_000);
    const caller: Row = structuredClone(RECORDED_HQ_ADMIN);
    const VIEWER = { role: 'viewer' };
    const APPROVER = { role: 'approver' };

    const watched = () => WATCHED;
    const { replay, connection } = useAdminSlice(
      'involve-small-p3/http',
      baseMongoUri!,
      {
        module: InvolveSmallP3AdminRecordedModule,
        guards: [AuthAdminGuard, RolesGuard],
        user: caller,
        env: { JWT_ADMIN_SECRET: 'recorded-secret' },
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), watched),
          rows: rowChanges(() => connection(), watched),
        },
      },
    );

    const unmappedList: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/unmapped',
    };
    const mappedList: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/mapped',
    };
    const mapValid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: 'Admin mapped note', type: 'item_no_earn' },
    };
    const mapInvalid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: '   ', type: 'other' },
    };
    const quotaGet: RecordedRequest = {
      method: 'GET',
      path: '/admin/affiliate/involve-quota',
    };
    const unmappedLimit: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/unmapped?limit=3',
    };
    const mappedLimit: RecordedRequest = {
      method: 'GET',
      path: '/admin/rejection-reasons/mapped?limit=2',
    };
    const mapDtoInvalid: RecordedRequest = {
      method: 'POST',
      path: '/admin/rejection-reasons/map',
      body: { note: 'Dto invalid type', type: 'bogus_type' },
    };

    async function seedAdminData() {
      const unmapped = connection().model(
        UnmappedRejectionNote.name,
        UnmappedRejectionNoteSchema,
      );
      const maps = connection().model(
        RejectionReasonNoteMap.name,
        RejectionReasonNoteMapSchema,
      );
      const deeplinks = connection().model(Deeplink.name, DeeplinkSchema);
      const admins = connection().model(UserAdmin.name, UserAdminSchema);
      await Promise.all([
        unmapped.deleteMany({}),
        maps.deleteMany({}),
        deeplinks.deleteMany({}),
        admins.deleteMany({}),
      ]);
      await unmapped.collection.insertOne({
        note_key: 'admin open note',
        sample_note: 'Admin open note',
        source: 'involve',
        sightings: 2,
        first_seen_at: at(-10),
        last_seen_at: at(-1),
        open: true,
        example_conversion_ids: [42],
      });
      await maps.collection.insertOne({
        note_key: 'admin mapped note',
        type: 'shop_cant_find',
        mapped_by: ADMIN_ID.toHexString(),
        mapped_at: at(-2),
      });
      await admins.collection.insertOne({
        _id: ADMIN_ID,
        email: 'recorder@gogocash.co',
        username: 'recorder',
      });
      await deeplinks.collection.insertOne({
        user_id: QUOTA_USER,
        merchant_id: 7,
        source: 'involve',
        createdAt: at(-3),
      });
    }

    async function seedAdminListRows() {
      const unmapped = connection().model(
        UnmappedRejectionNote.name,
        UnmappedRejectionNoteSchema,
      );
      const maps = connection().model(
        RejectionReasonNoteMap.name,
        RejectionReasonNoteMapSchema,
      );
      const admins = connection().model(UserAdmin.name, UserAdminSchema);
      await Promise.all([
        unmapped.deleteMany({}),
        maps.deleteMany({}),
        admins.deleteMany({}),
      ]);
      await unmapped.collection.insertMany(
        Array.from({ length: 5 }, (_, i) => ({
          note_key: `list open ${i + 1}`,
          sample_note: `List open ${i + 1}`,
          source: 'involve',
          sightings: i + 1,
          first_seen_at: at(-(i + 5)),
          last_seen_at: at(-i),
          open: true,
          example_conversion_ids: [i + 1],
        })),
      );
      await maps.collection.insertMany(
        Array.from({ length: 4 }, (_, i) => ({
          note_key: `list mapped ${i + 1}`,
          type: 'other',
          mapped_by:
            i === 0 ? ADMIN_ID.toHexString() : '6398d10000000000000000ff',
          mapped_at: at(-(i + 1)),
        })),
      );
      await admins.collection.insertOne({
        _id: ADMIN_ID,
        email: 'recorder@gogocash.co',
        username: 'recorder',
      });
    }

    beforeEach(() => {
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
    });

    afterEach(() => {
      delete process.env.INVOLVE_MINT_QUOTA_CAP;
      delete process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT;
    });

    const httpStep = async (name: string, req: RecordedRequest) => {
      pinObjectIds();
      setStepClock(name, RECORDED_AT);
      await seedAdminData();
      return replay(name, req);
    };

    const httpListStep = async (name: string, req: RecordedRequest) => {
      pinObjectIds();
      setStepClock(name, RECORDED_AT);
      await seedAdminListRows();
      return replay(name, req);
    };

    it('26-admin-unmapped', () =>
      asCaller(caller, VIEWER, () =>
        httpStep('26-admin-unmapped', unmappedList),
      ));

    it('27-admin-mapped', () =>
      asCaller(caller, VIEWER, () => httpStep('27-admin-mapped', mappedList)));

    it('28-admin-map-valid', () =>
      asCaller(caller, APPROVER, () =>
        httpStep('28-admin-map-valid', mapValid),
      ));

    it('29-admin-map-invalid', () =>
      asCaller(caller, APPROVER, () =>
        httpStep('29-admin-map-invalid', mapInvalid),
      ));

    it('30-admin-involve-quota', () =>
      asCaller(caller, VIEWER, () =>
        httpStep('30-admin-involve-quota', quotaGet),
      ));

    it('31-admin-unmapped-limit', () =>
      asCaller(caller, VIEWER, () =>
        httpListStep('31-admin-unmapped-limit', unmappedLimit),
      ));

    it('32-admin-mapped-limit', () =>
      asCaller(caller, VIEWER, () =>
        httpListStep('32-admin-mapped-limit', mappedLimit),
      ));

    it('33-admin-map-dto-invalid', () =>
      asCaller(caller, APPROVER, () =>
        httpStep('33-admin-map-dto-invalid', mapDtoInvalid),
      ));

    it('34-admin-rejection-non-hq', () =>
      asCaller(caller, TH_SCOPE, () =>
        httpStep('34-admin-rejection-non-hq', unmappedList),
      ));

    it('35-admin-mapped-admin-labels', () =>
      asCaller(caller, VIEWER, () =>
        httpListStep('35-admin-mapped-admin-labels', mappedLimit),
      ));
  },
);
