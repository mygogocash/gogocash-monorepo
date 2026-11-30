import mongoose, { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminNotificationModule } from './admin-notification.module';
import { AdminNotificationRead } from './schemas/admin-notification-read.schema';
import { commandLog, loggedLines } from './testing/recorded-commands';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';

/**
 * #6402 Part 5: what clients see from the four admin notification routes,
 * recorded on the code BEFORE `notifications/` moves behind the data-access
 * layer (Part 9). The real module on a real MongoDB (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock, a
 * stubbed `AuthAdminGuard` and the real `RolesGuard`.
 *
 * Every step records the answer, the rows it changed in
 * `admin_notification_reads` (read through a second connection that does not
 * monitor commands), the index names that collection ends with, the new rows
 * in `admin_activity_events` (none: these routes write no audit row), the
 * `Logger` error and warn lines, and every command sent to the nine
 * collections the module reads or writes (whole texts, sorted: see
 * `testing/recorded-commands.ts`).
 *
 * Each step starts from a state it names: the caller is head office unless
 * the step changes it, `admin_notification_reads` is emptied then given the
 * rows the step lists, and the data seeds are never changed by a step (a
 * step that needs more rows adds them and takes them away again). So a step
 * runs alone as well as in the whole file. The clock moves one minute per
 * step, so `read_at` differs between steps. All rows are synthetic.
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok: the harness clock before a step moves it. */
const NOW = Date.parse('2026-11-15T05:00:00.000Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000);

/** A 24-hex id: a collection's own prefix, then the row number. */
const hexId = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const withdrawId = (n: number) => new Types.ObjectId(hexId('6402a1', n));
const offerId = (n: number) => new Types.ObjectId(hexId('6402b2', n));
const conversionId = (n: number) => new Types.ObjectId(hexId('6402c3', n));
const claimId = (n: number) => new Types.ObjectId(hexId('6402d4', n));
const userId = (n: number) => new Types.ObjectId(hexId('6402e5', n));
/** A stuck reservation's id is a 64-hex digest. These are plainly fake. */
const reservationId = (n: number) =>
  `${'0'.repeat(61)}${String(n).padStart(3, '0')}`;

const key = (prefix: 'w' | 'o' | 's' | 'c' | 'm', id: unknown) =>
  `${prefix}:${String(id)}`;

const READ_ROWS_COLLECTION = 'admin_notification_reads';
const LEGACY_INDEX = 'uniq_admin_notification_read_item';
const COMPOUND_INDEX = 'uniq_admin_notification_read_item_admin';
const ME = 'recorder-admin';
const OTHER = 'other-admin';

type Row = Record<string, unknown>;

/** Pending withdrawals the admin sees; the paid and rejected rows are decoys. */
const WITHDRAWALS: Row[] = [
  {
    _id: withdrawId(1),
    user_id: userId(1),
    status: 'pending',
    amount_net: 1234.5678,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(1),
    updatedAt: ago(1),
  },
  {
    _id: withdrawId(2),
    user_id: userId(2),
    status: 'pending',
    amount_net: 99.999,
    currency: 'THB',
    method: 'bank',
    market: 'VN',
    createdAt: ago(48),
    updatedAt: ago(48),
  },
  {
    // The member's row is missing and no amount was stored. No market: a
    // legacy row, read as the home market.
    _id: withdrawId(3),
    user_id: userId(3),
    status: 'pending',
    currency: 'THB',
    method: 'bank',
    createdAt: ago(30),
    updatedAt: ago(30),
  },
  {
    // No member at all, no currency code, a small amount.
    _id: withdrawId(4),
    status: 'pending',
    amount_net: 0.5,
    currency: '',
    method: 'bank',
    market: 'TH',
    createdAt: ago(10),
    updatedAt: ago(10),
  },
  {
    // The member's name is blank text.
    _id: withdrawId(5),
    user_id: userId(4),
    status: 'pending',
    amount_net: 250,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(5),
    updatedAt: ago(5),
  },
  {
    // The member's row has no name at all, and the withdrawal no currency.
    _id: withdrawId(6),
    user_id: userId(5),
    status: 'pending',
    amount_net: 40.4,
    method: 'bank',
    market: 'TH',
    createdAt: ago(7),
    updatedAt: ago(7),
  },
  // Decoys: each differs from a wanted row in its status alone.
  {
    _id: withdrawId(11),
    user_id: userId(1),
    status: 'paid',
    amount_net: 700,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(0.5),
    updatedAt: ago(0.5),
  },
  {
    _id: withdrawId(12),
    user_id: userId(1),
    status: 'rejected',
    amount_net: 800,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(0.6),
    updatedAt: ago(0.6),
  },
  {
    _id: withdrawId(13),
    user_id: userId(2),
    status: 'awaiting_payout_details',
    amount_net: 900,
    currency: 'THB',
    method: 'bank',
    market: 'VN',
    createdAt: ago(0.7),
    updatedAt: ago(0.7),
  },
];

const OFFERS: Row[] = [
  {
    _id: offerId(1),
    offer_id: 8001,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: 'Synthetic Shop 1',
    offer_name: 'Stored name 1',
    countries_iso: ['TH'],
    createdAt: ago(8),
    updatedAt: ago(8),
  },
  {
    // A blank display name falls back to the stored name; no source.
    _id: offerId(2),
    offer_id: 8002,
    status: 'pending_review',
    offer_name_display: '   ',
    offer_name: 'Synthetic Shop 2',
    countries_iso: ['VN'],
    createdAt: ago(72),
    updatedAt: ago(72),
  },
  {
    // Only the partner's name; a worldwide offer; padded source text.
    _id: offerId(3),
    offer_id: 8003,
    source: '  accesstrade  ',
    status: 'pending_review',
    partner_display_name: 'Synthetic Partner 3',
    is_global: true,
    createdAt: ago(20),
    updatedAt: ago(20),
  },
  {
    // No name at all; the GLOBAL token reaches every scoped admin.
    _id: offerId(4),
    offer_id: 8004,
    source: 'involve',
    status: 'pending_review',
    countries_iso: ['GLOBAL'],
    createdAt: ago(15),
    updatedAt: ago(15),
  },
  {
    // Another market: out of Thailand's and Vietnam's reach.
    _id: offerId(5),
    offer_id: 8005,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: 'Synthetic Shop 5',
    countries_iso: ['SG'],
    createdAt: ago(90),
    updatedAt: ago(90),
  },
  {
    // Decoys: a live offer in the same market and a rejected one.
    _id: offerId(11),
    offer_id: 8011,
    source: 'involve',
    status: 'live',
    offer_name_display: 'Synthetic Live Shop',
    countries_iso: ['TH'],
    createdAt: ago(0.2),
    updatedAt: ago(0.2),
  },
  {
    _id: offerId(12),
    offer_id: 8012,
    source: 'involve',
    status: 'rejected',
    offer_name_display: 'Synthetic Rejected Shop',
    countries_iso: ['TH'],
    createdAt: ago(0.3),
    updatedAt: ago(0.3),
  },
];

/** The raw reservation collection: `_id` is a digest string. */
const RESERVATIONS: Row[] = [
  {
    _id: reservationId(1),
    status: 'provider_started',
    offer_id: 5001,
    lease_expires_at: ago(3),
  },
  {
    // No brand number.
    _id: reservationId(2),
    status: 'provider_started',
    lease_expires_at: ago(120),
  },
  {
    // Decoy: the provider answered, so it is not stuck.
    _id: reservationId(3),
    status: 'provider_succeeded',
    offer_id: 5003,
    lease_expires_at: ago(0.1),
  },
];

const CONVERSIONS: Row[] = [
  {
    _id: conversionId(1),
    conversion_id: 700001,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: 'Synthetic Merchant 1',
    datetime_conversion: ago(6),
  },
  {
    // No conversion number, no merchant name.
    _id: conversionId(2),
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    datetime_conversion: ago(36),
  },
  {
    // No conversion time: it sorts last, at the epoch.
    _id: conversionId(6),
    conversion_id: '700006',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: ' Synthetic Merchant 6 ',
  },
  // Decoys: another reason; the right reason with another status.
  {
    _id: conversionId(11),
    conversion_id: 700011,
    conversion_status: 'quarantined',
    flag_reason: 'duplicate_order',
    offer_name: 'Synthetic Merchant 11',
    datetime_conversion: ago(0.3),
  },
  {
    _id: conversionId(12),
    conversion_id: 700012,
    conversion_status: 'approved',
    flag_reason: 'unmatched_attribution',
    offer_name: 'Synthetic Merchant 12',
    datetime_conversion: ago(0.4),
  },
  {
    _id: conversionId(13),
    conversion_id: 700013,
    conversion_status: 'pending',
    offer_name: 'Synthetic Merchant 13',
    datetime_conversion: ago(0.5),
  },
];

const CLAIMS: Row[] = [
  {
    _id: claimId(1),
    status: 'pending',
    offer_name: 'Synthetic Claim Shop 1',
    createdAt: ago(12),
    updatedAt: ago(12),
  },
  {
    _id: claimId(2),
    status: 'under_review',
    offer_name: 'Synthetic Claim Shop 2',
    createdAt: ago(18),
    updatedAt: ago(18),
  },
  {
    // A pending claim with no shop name.
    _id: claimId(3),
    status: 'pending',
    createdAt: ago(60),
    updatedAt: ago(60),
  },
  // Decoys: finished work.
  {
    _id: claimId(11),
    status: 'approved',
    offer_name: 'Synthetic Claim Shop 11',
    createdAt: ago(0.7),
    updatedAt: ago(0.7),
  },
  {
    _id: claimId(12),
    status: 'rejected',
    offer_name: 'Synthetic Claim Shop 12',
    createdAt: ago(0.8),
    updatedAt: ago(0.8),
  },
];

const USERS: Row[] = [
  {
    _id: userId(1),
    id_firebase: 'synthetic-firebase-1',
    username: 'synthetic-member-1',
    email: 'synthetic-1@example.invalid',
    createdAt: ago(500),
    updatedAt: ago(500),
  },
  {
    // Padded text: the name is trimmed.
    _id: userId(2),
    id_firebase: 'synthetic-firebase-2',
    username: '  Synthetic Member 2  ',
    email: 'synthetic-2@example.invalid',
    createdAt: ago(500),
    updatedAt: ago(500),
  },
  {
    _id: userId(4),
    id_firebase: 'synthetic-firebase-4',
    username: '   ',
    email: 'synthetic-4@example.invalid',
    createdAt: ago(500),
    updatedAt: ago(500),
  },
  {
    // No name field at all.
    _id: userId(5),
    id_firebase: 'synthetic-firebase-5',
    email: 'synthetic-5@example.invalid',
    createdAt: ago(500),
    updatedAt: ago(500),
  },
  {
    // Decoy: nobody's withdrawal names this member.
    _id: userId(9),
    id_firebase: 'synthetic-firebase-9',
    username: 'synthetic-member-9',
    email: 'synthetic-9@example.invalid',
    createdAt: ago(500),
    updatedAt: ago(500),
  },
];

/** Read rows a step may start with: this admin's, and another admin's. */
const readRow = (admin: string, itemKey: string, hoursAgo: number): Row => ({
  // A fixed id: a step that updates this row records it, so a random one
  // would differ on every run. One per admin, kind and id tail.
  _id: new Types.ObjectId(
    `6402f${admin === ME ? 1 : 2}${'woscm'.indexOf(itemKey[0])}${itemKey.slice(-17)}`,
  ),
  item_key: itemKey,
  read_by_admin_id: admin,
  read_at: ago(hoursAgo),
  createdAt: ago(hoursAgo),
  updatedAt: ago(hoursAgo),
});
const BASE_READS: Row[] = [
  // This admin read the newest withdrawal.
  readRow(ME, key('w', withdrawId(1)), 0.9),
  // Another admin read an offer this admin has not read.
  readRow(OTHER, key('o', offerId(1)), 0.8),
  // This admin read a withdrawal that is no longer pending (not in the list).
  readRow(ME, key('w', withdrawId(11)), 0.7),
];

const BULK = 50;
const extraWithdrawals = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: withdrawId(100 + i),
    status: 'pending',
    amount_net: 10 + i,
    currency: 'THB',
    method: 'bank',
    market: 'TH',
    createdAt: ago(200 + i),
    updatedAt: ago(200 + i),
  }));
const extraOffers = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: offerId(100 + i),
    offer_id: 9000 + i,
    source: 'involve',
    status: 'pending_review',
    offer_name_display: `Synthetic Bulk Shop ${i}`,
    countries_iso: ['TH'],
    createdAt: ago(200 + i),
    updatedAt: ago(200 + i),
  }));
const extraReservations = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: reservationId(100 + i),
    status: 'provider_started',
    offer_id: 7000 + i,
    lease_expires_at: ago(200 + i),
  }));
const extraConversions = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: conversionId(100 + i),
    conversion_id: 710000 + i,
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    offer_name: `Synthetic Bulk Merchant ${i}`,
    datetime_conversion: ago(200 + i),
  }));
const extraClaims = (): Row[] =>
  Array.from({ length: BULK }, (_, i) => ({
    _id: claimId(100 + i),
    status: 'pending',
    offer_name: `Synthetic Bulk Claim ${i}`,
    createdAt: ago(200 + i),
    updatedAt: ago(200 + i),
  }));

const ROUTE = '/admin/notifications';
const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const postRead = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/read`,
  body,
});
const POST_READ_ALL: RecordedRequest = {
  method: 'POST',
  path: `${ROUTE}/read-all`,
};

const TH_SCOPE = { kind: 'country', countryCodes: ['TH'] };
const VN_SCOPE = { kind: 'country', countryCodes: ['VN'] };
const NO_COUNTRY_SCOPE = { kind: 'country', countryCodes: [] };
const UNKNOWN_REGION_SCOPE = { kind: 'region', regionIds: ['no-such-region'] };

/** What undoes a step's set-up. */
type Undo = () => Promise<void> | void;
type Setup = () => Promise<Undo | void> | Undo | void;
type Step = { slug: string; request: RecordedRequest; setup?: Setup };

/** Runs set-ups in order and undoes them in reverse, even when one throws. */
const together =
  (...setups: Setup[]): Setup =>
  async () => {
    const undos: Undo[] = [];
    const undoAll = async () => {
      for (const undo of undos.reverse()) await undo();
    };
    try {
      for (const setup of setups) {
        const undo = await setup();
        if (undo) undos.push(undo);
      }
    } catch (error) {
      await undoAll();
      throw error;
    }
    return undoAll;
  };

const failure = () => new Error('mongo down');

/** Makes one query fail when it runs, as a store that is down does. */
function failWhenRun<T extends object>(
  query: T,
  reason: unknown = failure(),
): T {
  (query as unknown as { exec: () => Promise<never> }).exec = () =>
    Promise.reject(reason);
  return query;
}

describeLocalMongo(
  'admin notification routes, recorded responses (#6402 Part 5)',
  () => {
    const connRef = (): Connection => connection();
    const secondRef = (): Connection => second;
    let second: Connection;
    const caller: Record<string, unknown> = {};

    const { replay, connection } = useAdminSlice(
      'admin-notifications',
      baseMongoUri!,
      {
        module: withAdminGuardAccounts(AdminNotificationModule),
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true },
        effects: {
          reads: changedRowsIn(secondRef, READ_ROWS_COLLECTION, {
            omitInsertedId: true,
          }),
          indexes: {
            begin: () => undefined,
            end: async () =>
              (await secondRef().collection(READ_ROWS_COLLECTION).indexes())
                .map((index) => index.name)
                .sort(),
          } satisfies EffectSource,
          logs: loggedLines(['error', 'warn']),
          commands: commandLog(connRef, () => collections()),
        },
      },
    );

    const collectionOf = (model: { name: string }) =>
      connection().model(model.name).collection.collectionName;
    const collections = () => [
      collectionOf(Withdraw),
      collectionOf(Offer),
      AFFILIATE_MINT_RESERVATION_COLLECTION,
      collectionOf(Conversion),
      collectionOf(MissionOrder),
      collectionOf(User),
      collectionOf(AdminNotificationRead),
    ];
    const rowsOf = (name: string) => connection().collection(name);

    const resetCaller = () => {
      for (const field of Object.keys(caller)) delete caller[field];
      Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
    };

    beforeAll(async () => {
      second = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      // Every collection and unique index exists before a seed is written.
      for (const model of [
        Withdraw,
        Offer,
        User,
        Conversion,
        MissionOrder,
        Deeplink,
        AdminNotificationRead,
      ]) {
        await connection().model(model.name).createIndexes();
      }
      const insert = (name: string, rows: Row[]) =>
        rowsOf(name).insertMany(rows.map((row) => ({ ...row })));
      await insert(collectionOf(Withdraw), WITHDRAWALS);
      await insert(collectionOf(Offer), OFFERS);
      await insert(AFFILIATE_MINT_RESERVATION_COLLECTION, RESERVATIONS);
      await insert(collectionOf(Conversion), CONVERSIONS);
      await insert(collectionOf(MissionOrder), CLAIMS);
      await insert(collectionOf(User), USERS);
    });

    afterAll(async () => {
      await second?.close();
    });

    // ---- caller ---------------------------------------------------------
    const asRole =
      (role: string): Setup =>
      () => {
        caller.role = role;
      };
    const withNoRole: Setup = () => {
      delete caller.role;
    };
    const withNoSubject: Setup = () => {
      delete caller.sub;
    };
    const asScope =
      (scope: Record<string, unknown>): Setup =>
      () => {
        caller.scope = scope;
      };
    const asAdmin =
      (sub: string): Setup =>
      () => {
        caller.sub = sub;
      };

    // ---- read state ------------------------------------------------------
    const withReads =
      (rows: Row[]): Setup =>
      async () => {
        await secondRef()
          .collection(READ_ROWS_COLLECTION)
          .insertMany(rows.map((row) => ({ ...row })));
      };

    // ---- extra rows and rows taken away ---------------------------------
    const withExtra =
      (name: () => string, rows: () => Row[]): Setup =>
      async () => {
        const added = rows();
        await rowsOf(name()).insertMany(added.map((row) => ({ ...row })));
        return async () => {
          await rowsOf(name()).deleteMany({
            _id: { $in: added.map((row) => row._id) },
          } as never);
        };
      };
    const extraIn = {
      withdrawals: withExtra(() => collectionOf(Withdraw), extraWithdrawals),
      offers: withExtra(() => collectionOf(Offer), extraOffers),
      reservations: withExtra(
        () => AFFILIATE_MINT_RESERVATION_COLLECTION,
        extraReservations,
      ),
      conversions: withExtra(() => collectionOf(Conversion), extraConversions),
      claims: withExtra(() => collectionOf(MissionOrder), extraClaims),
    };
    /** Takes every row out of the buckets but `keep`, and puts them back. */
    const onlyBucket =
      (keep: keyof typeof extraIn | null): Setup =>
      async () => {
        const buckets: Record<keyof typeof extraIn, string> = {
          withdrawals: collectionOf(Withdraw),
          offers: collectionOf(Offer),
          reservations: AFFILIATE_MINT_RESERVATION_COLLECTION,
          conversions: collectionOf(Conversion),
          claims: collectionOf(MissionOrder),
        };
        const taken: Array<[string, Row[]]> = [];
        for (const [bucket, name] of Object.entries(buckets)) {
          if (bucket === keep) continue;
          const rows = (await rowsOf(name).find({}).toArray()) as Row[];
          await rowsOf(name).deleteMany({});
          taken.push([name, rows]);
        }
        return async () => {
          for (const [name, rows] of taken) {
            if (rows.length > 0) await rowsOf(name).insertMany(rows);
          }
        };
      };

    // ---- store failures ---------------------------------------------------
    /** The next `method` on a model's query fails when it runs. */
    const failNext =
      (
        model: { name: string },
        method: 'find',
        reason: unknown = failure(),
      ): Setup =>
      () => {
        const target = connection().model(model.name);
        const original = target[method].bind(target);
        const spy = jest
          .spyOn(target, method)
          .mockImplementationOnce(((...args: Parameters<typeof original>) =>
            failWhenRun(original(...args), reason)) as never);
        return () => spy.mockRestore();
      };
    /** The raw reservation read fails when its cursor is read. */
    const failReservationRead: Setup = () => {
      const collection = connection().collection(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      const original = collection.find.bind(collection);
      const spy = jest.spyOn(collection, 'find').mockImplementationOnce(((
        ...args: Parameters<typeof original>
      ) => {
        const cursor = original(...args);
        cursor.toArray = () => Promise.reject(failure());
        return cursor;
      }) as never);
      return () => spy.mockRestore();
    };

    // ---- the legacy item-only unique index --------------------------------
    const readsCollection = () =>
      connection().model(AdminNotificationRead.name).collection;
    const dropLegacyIndex = () =>
      secondRef()
        .collection(READ_ROWS_COLLECTION)
        .dropIndex(LEGACY_INDEX)
        .catch(() => undefined);
    /** Built AFTER boot, so the boot-time ensure has already run. */
    const withLegacyIndex: Setup = async () => {
      await secondRef()
        .collection(READ_ROWS_COLLECTION)
        .createIndex({ item_key: 1 }, { name: LEGACY_INDEX, unique: true });
      return async () => {
        await dropLegacyIndex();
      };
    };
    /** After the ensure drops the legacy index, the retry meets it again. */
    const legacyIndexComesBack: Setup = () => {
      const collection = readsCollection();
      const original = collection.dropIndex.bind(collection);
      const spy = jest.spyOn(
        collection,
        'dropIndex',
      ) as unknown as jest.SpyInstance<Promise<unknown>, [string]>;
      spy.mockImplementation(async (name) => {
        const dropped = await original(name);
        await collection.createIndex(
          { item_key: 1 },
          { name: LEGACY_INDEX, unique: true },
        );
        return dropped;
      });
      return () => spy.mockRestore();
    };
    /** Refuses a row for `admin` at the store, with a validator (code 121). */
    const refuseRowsFor = async (admin: string) => {
      await connection().db!.command({
        collMod: READ_ROWS_COLLECTION,
        validator: { read_by_admin_id: { $ne: admin } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
    };
    const allowRows = async () => {
      await connection().db!.command({
        collMod: READ_ROWS_COLLECTION,
        validator: {},
        validationLevel: 'off',
      });
    };
    const writesRefusedFor =
      (admin: string): Setup =>
      async () => {
        await refuseRowsFor(admin);
        return allowRows;
      };
    /** After the ensure drops the legacy index, the retry's write is refused. */
    const retryWriteRefusedFor =
      (admin: string): Setup =>
      () => {
        const collection = readsCollection();
        const original = collection.dropIndex.bind(collection);
        const spy = jest.spyOn(
          collection,
          'dropIndex',
        ) as unknown as jest.SpyInstance<Promise<unknown>, [string]>;
        spy.mockImplementation(async (name) => {
          const dropped = await original(name);
          await refuseRowsFor(admin);
          return dropped;
        });
        return async () => {
          spy.mockRestore();
          await allowRows();
        };
      };
    /** The ensure itself fails, on its first read of the indexes. */
    const indexListFails =
      (reason: unknown = new Error('index list down')): Setup =>
      () => {
        const collection = readsCollection();
        const spy = jest
          .spyOn(collection, 'indexes')
          .mockRejectedValueOnce(reason);
        return () => spy.mockRestore();
      };
    /** Only the legacy index exists: the compound one is gone. */
    const onlyTheLegacyIndex: Setup = async () => {
      await secondRef()
        .collection(READ_ROWS_COLLECTION)
        .dropIndex(COMPOUND_INDEX);
      await secondRef()
        .collection(READ_ROWS_COLLECTION)
        .createIndex({ item_key: 1 }, { name: LEGACY_INDEX, unique: true });
      return async () => {
        await dropLegacyIndex();
        await secondRef()
          .collection(READ_ROWS_COLLECTION)
          .createIndex(
            { item_key: 1, read_by_admin_id: 1 },
            { name: COMPOUND_INDEX, unique: true },
          );
      };
    };
    /** A unique index on the item alone that the ensure does not know by name. */
    const withUnrelatedUniqueIndex: Setup = async () => {
      await secondRef()
        .collection(READ_ROWS_COLLECTION)
        .createIndex(
          { item_key: 1 },
          { name: 'uniq_unrelated_item_key', unique: true },
        );
      return async () => {
        await secondRef()
          .collection(READ_ROWS_COLLECTION)
          .dropIndex('uniq_unrelated_item_key')
          .catch(() => undefined);
      };
    };
    /** The write fails the next time, with a reason that is not a bulk error. */
    const writeRejects =
      (reason: unknown): Setup =>
      () => {
        const spy = jest
          .spyOn(connection().model(AdminNotificationRead.name), 'bulkWrite')
          .mockRejectedValueOnce(reason);
        return () => spy.mockRestore();
      };

    // ---- the steps ---------------------------------------------------------
    const idOf = (n: number) => key('w', withdrawId(n));
    const KEY_W1 = idOf(1);
    const KEY_W2 = idOf(2);
    const KEY_O1 = key('o', offerId(1));
    const KEY_C1 = key('c', conversionId(1));
    const KEY_S1 = key('s', reservationId(1));
    const KEY_M1 = key('m', claimId(1));
    const MANY_KEYS = (count: number) =>
      Array.from({ length: count }, (_, i) => key('w', withdrawId(1000 + i)));

    const STEPS: Step[] = [
      // -- the list, as head office: five kinds, newest first
      {
        slug: 'list-default-shows-all-five-kinds-newest-first',
        request: get(ROUTE),
      },
      {
        slug: 'list-filter-unread-written-out-matches-the-default',
        request: get(`${ROUTE}?filter=unread`),
      },
      {
        slug: 'list-filter-all-keeps-read-items-and-flags-them',
        request: get(`${ROUTE}?filter=all`),
        setup: withReads(BASE_READS),
      },
      {
        slug: 'list-default-hides-the-callers-read-item-and-counts-the-rest',
        request: get(ROUTE),
        setup: withReads(BASE_READS),
      },
      {
        slug: 'list-filter-unknown-value-refused',
        request: get(`${ROUTE}?filter=none`),
      },
      // -- limits
      {
        slug: 'list-limit-1-keeps-the-newest-and-says-there-is-more',
        request: get(`${ROUTE}?limit=1`),
      },
      {
        slug: 'list-limit-100-shows-every-item',
        request: get(`${ROUTE}?limit=100`),
      },
      { slug: 'list-limit-0-refused', request: get(`${ROUTE}?limit=0`) },
      { slug: 'list-limit-101-refused', request: get(`${ROUTE}?limit=101`) },
      { slug: 'list-limit-text-refused', request: get(`${ROUTE}?limit=abc`) },
      {
        slug: 'list-limit-fraction-refused',
        request: get(`${ROUTE}?limit=1.5`),
      },
      { slug: 'list-limit-empty-refused', request: get(`${ROUTE}?limit=`) },
      {
        slug: 'list-unknown-query-key-refused',
        request: get(`${ROUTE}?offset=1`),
      },
      // -- one bucket at a time: the other four are empty
      {
        slug: 'list-shows-only-pending-withdrawals-when-no-other-bucket-has-rows',
        request: get(ROUTE),
        setup: onlyBucket('withdrawals'),
      },
      {
        slug: 'list-shows-only-pending-review-offers-when-no-other-bucket-has-rows',
        request: get(ROUTE),
        setup: onlyBucket('offers'),
      },
      {
        slug: 'list-shows-only-stuck-reservations-when-no-other-bucket-has-rows',
        request: get(ROUTE),
        setup: onlyBucket('reservations'),
      },
      {
        slug: 'list-shows-only-conversions-on-hold-when-no-other-bucket-has-rows',
        request: get(ROUTE),
        setup: onlyBucket('conversions'),
      },
      {
        slug: 'list-shows-only-open-claims-when-no-other-bucket-has-rows',
        request: get(ROUTE),
        setup: onlyBucket('claims'),
      },
      {
        slug: 'list-with-no-pending-work-answers-empty-and-reads-no-read-state',
        request: get(ROUTE),
        setup: onlyBucket(null),
      },
      // -- a bucket at its cap of 50 says there is more, whatever the limit
      {
        slug: 'list-with-withdrawals-at-the-cap-keeps-the-newest-50-and-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: extraIn.withdrawals,
      },
      {
        slug: 'list-with-offers-at-the-cap-keeps-the-newest-50-and-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: extraIn.offers,
      },
      {
        slug: 'list-with-stuck-reservations-at-the-cap-keeps-the-oldest-50-and-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: extraIn.reservations,
      },
      {
        slug: 'list-with-conversions-on-hold-at-the-cap-keeps-the-newest-50-and-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: extraIn.conversions,
      },
      {
        slug: 'list-with-claims-at-the-cap-keeps-the-newest-50-and-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: extraIn.claims,
      },
      {
        slug: 'list-default-limit-cuts-a-longer-merge-to-50',
        request: get(ROUTE),
        setup: extraIn.offers,
      },
      {
        slug: 'list-with-withdrawals-at-the-cap-for-a-viewer-hides-them-but-says-more',
        request: get(`${ROUTE}?limit=100`),
        setup: together(asRole('viewer'), extraIn.withdrawals),
      },
      // -- who sees the withdrawal queue
      {
        slug: 'list-for-a-viewer-hides-withdrawals',
        request: get(ROUTE),
        setup: asRole('viewer'),
      },
      {
        slug: 'list-for-support-hides-withdrawals',
        request: get(ROUTE),
        setup: asRole('support'),
      },
      {
        slug: 'list-for-an-unknown-role-is-refused-by-the-role-guard',
        request: get(ROUTE),
        setup: asRole('intern'),
      },
      {
        slug: 'list-for-a-caller-with-no-role-hides-withdrawals',
        request: get(ROUTE),
        setup: withNoRole,
      },
      {
        slug: 'list-for-an-accountant-shows-withdrawals',
        request: get(ROUTE),
        setup: asRole('accountant'),
      },
      {
        slug: 'unread-count-for-a-superadmin-counts-withdrawals',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('superadmin'),
      },
      {
        slug: 'unread-count-for-a-super-admin-counts-withdrawals',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('super_admin'),
      },
      {
        slug: 'unread-count-for-an-approver-counts-withdrawals',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('approver'),
      },
      {
        slug: 'unread-count-for-an-admin-counts-withdrawals',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('admin'),
      },
      {
        slug: 'unread-count-for-an-accountant-counts-withdrawals',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('accountant'),
      },
      {
        slug: 'unread-count-for-a-viewer-leaves-withdrawals-out',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('viewer'),
      },
      {
        slug: 'unread-count-for-support-leaves-withdrawals-out',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('support'),
      },
      {
        slug: 'unread-count-for-an-editor-leaves-withdrawals-out',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('editor'),
      },
      {
        slug: 'unread-count-for-an-unknown-role-is-refused-by-the-role-guard',
        request: get(`${ROUTE}/unread-count`),
        setup: asRole('intern'),
      },
      {
        slug: 'unread-count-for-a-caller-with-no-role-leaves-withdrawals-out',
        request: get(`${ROUTE}/unread-count`),
        setup: withNoRole,
      },
      // -- market scope
      {
        slug: 'list-for-a-thailand-admin-narrows-withdrawals-and-offers',
        request: get(ROUTE),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'list-for-a-vietnam-admin-narrows-withdrawals-and-offers',
        request: get(ROUTE),
        setup: asScope(VN_SCOPE),
      },
      {
        slug: 'list-for-an-admin-with-no-countries-answers-empty-and-reads-nothing',
        request: get(ROUTE),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'list-for-an-admin-whose-region-has-no-countries-answers-empty-and-reads-nothing',
        request: get(ROUTE),
        setup: asScope(UNKNOWN_REGION_SCOPE),
      },
      {
        slug: 'unread-count-for-head-office',
        request: get(`${ROUTE}/unread-count`),
      },
      {
        slug: 'unread-count-for-a-thailand-admin',
        request: get(`${ROUTE}/unread-count`),
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'unread-count-for-an-admin-with-no-countries',
        request: get(`${ROUTE}/unread-count`),
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'unread-count-after-one-item-is-read',
        request: get(`${ROUTE}/unread-count`),
        setup: withReads(BASE_READS),
      },
      {
        slug: 'unread-count-with-a-bucket-at-the-cap-says-there-is-more',
        request: get(`${ROUTE}/unread-count`),
        setup: extraIn.offers,
      },
      // -- read state is per admin
      {
        slug: 'list-for-another-admin-shows-the-first-admins-read-item-unread',
        request: get(ROUTE),
        setup: together(asAdmin(OTHER), withReads(BASE_READS)),
      },
      {
        slug: 'unread-count-for-another-admin-ignores-the-first-admins-read',
        request: get(`${ROUTE}/unread-count`),
        setup: together(asAdmin(OTHER), withReads(BASE_READS)),
      },
      // -- a bucket that fails does not take the others down
      {
        slug: 'list-keeps-four-buckets-when-the-withdrawal-read-fails',
        request: get(ROUTE),
        setup: failNext(Withdraw, 'find'),
      },
      {
        slug: 'list-keeps-four-buckets-when-the-offer-read-fails',
        request: get(ROUTE),
        setup: failNext(Offer, 'find'),
      },
      {
        slug: 'list-keeps-four-buckets-when-the-reservation-read-fails',
        request: get(ROUTE),
        setup: failReservationRead,
      },
      {
        slug: 'list-keeps-four-buckets-when-the-conversion-read-fails',
        request: get(ROUTE),
        setup: failNext(Conversion, 'find'),
      },
      {
        slug: 'list-keeps-four-buckets-when-the-claim-read-fails',
        request: get(ROUTE),
        setup: failNext(MissionOrder, 'find'),
      },
      {
        slug: 'list-keeps-four-buckets-when-a-read-fails-with-text-not-an-error',
        request: get(ROUTE),
        setup: failNext(MissionOrder, 'find', 'mongo down as text'),
      },
      {
        slug: 'list-answers-500-when-the-member-name-read-fails',
        request: get(ROUTE),
        setup: failNext(User, 'find'),
      },
      {
        slug: 'list-answers-500-when-the-read-state-read-fails',
        request: get(ROUTE),
        setup: failNext(AdminNotificationRead, 'find'),
      },
      // -- mark read
      {
        slug: 'read-two-new-keys-marks-two',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
      },
      {
        slug: 'read-the-same-keys-again-marks-none-and-keeps-read-at',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: withReads([readRow(ME, KEY_W1, 5), readRow(ME, KEY_O1, 4)]),
      },
      {
        slug: 'read-a-repeated-key-in-one-body-counts-it-once',
        request: postRead({ keys: [KEY_W1, KEY_W1, KEY_W1] }),
      },
      {
        slug: 'read-a-key-another-admin-already-read-marks-it-for-this-admin',
        request: postRead({ keys: [KEY_O1] }),
        setup: withReads([readRow(OTHER, KEY_O1, 4)]),
      },
      {
        slug: 'read-a-stuck-reservation-key-with-a-64-hex-id',
        request: postRead({ keys: [KEY_S1] }),
      },
      {
        slug: 'read-a-withdrawal-prefix-with-a-64-hex-id-is-accepted',
        request: postRead({ keys: [`w:${reservationId(7)}`] }),
      },
      {
        slug: 'read-one-key-of-each-kind-marks-five',
        request: postRead({ keys: [KEY_W1, KEY_O1, KEY_S1, KEY_C1, KEY_M1] }),
      },
      {
        slug: 'read-200-keys-marks-200',
        request: postRead({ keys: MANY_KEYS(200) }),
      },
      {
        slug: 'read-201-keys-refused',
        request: postRead({ keys: MANY_KEYS(201) }),
      },
      { slug: 'read-empty-keys-refused', request: postRead({ keys: [] }) },
      {
        slug: 'read-keys-that-are-not-an-array-refused',
        request: postRead({ keys: KEY_W1 }),
      },
      { slug: 'read-with-no-keys-refused', request: postRead({}) },
      {
        slug: 'read-an-unknown-prefix-refused',
        request: postRead({ keys: [`z:${withdrawId(1)}`] }),
      },
      {
        slug: 'read-upper-case-hex-refused',
        request: postRead({
          keys: [`w:${String(withdrawId(1)).toUpperCase()}`],
        }),
      },
      {
        slug: 'read-a-23-hex-id-refused',
        request: postRead({ keys: [`w:${String(withdrawId(1)).slice(1)}`] }),
      },
      {
        slug: 'read-one-bad-key-among-good-ones-refuses-the-body',
        request: postRead({ keys: [KEY_W1, 'not-a-key'] }),
      },
      {
        slug: 'read-with-an-extra-body-property-refused',
        request: postRead({ keys: [KEY_W1], note: 'x' }),
      },
      // -- the legacy item-only unique index
      {
        slug: 'read-by-a-second-admin-drops-the-legacy-index-and-marks-the-key',
        request: postRead({ keys: [KEY_W1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
        ),
      },
      {
        slug: 'read-by-a-second-admin-counts-the-key-written-before-the-duplicate-and-the-retry',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
        ),
      },
      {
        slug: 'read-by-a-second-admin-when-the-retry-meets-the-legacy-index-again-counts-the-first-write-only',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
          legacyIndexComesBack,
        ),
      },
      {
        slug: 'read-by-a-second-admin-when-the-index-ensure-fails-counts-the-first-write-only',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
          indexListFails(),
        ),
      },
      {
        slug: 'read-by-a-second-admin-when-the-index-ensure-throws-text-counts-the-first-write-only',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
          indexListFails('index list down as text'),
        ),
      },
      {
        slug: 'read-by-a-second-admin-builds-the-compound-index-when-only-the-legacy-one-exists',
        request: postRead({ keys: [KEY_W1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          onlyTheLegacyIndex,
        ),
      },
      {
        slug: 'read-by-a-second-admin-with-an-unknown-unique-index-retries-once-and-counts-the-first-write-only',
        request: postRead({ keys: [KEY_W1, KEY_O1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withUnrelatedUniqueIndex,
        ),
      },
      {
        slug: 'read-when-the-first-write-fails-with-a-duplicate-code-and-no-result-retries-and-counts-the-retry',
        request: postRead({ keys: [KEY_W1] }),
        setup: writeRejects(
          Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
        ),
      },
      {
        slug: 'read-when-the-write-fails-with-a-plain-error-answers-500',
        request: postRead({ keys: [KEY_W1] }),
        setup: writeRejects(failure()),
      },
      {
        slug: 'read-when-the-write-throws-text-answers-500',
        request: postRead({ keys: [KEY_W1] }),
        setup: writeRejects('mongo down as text'),
      },
      {
        slug: 'read-by-a-second-admin-when-the-retry-is-refused-by-the-store-answers-500',
        request: postRead({ keys: [KEY_W1] }),
        setup: together(
          asAdmin(OTHER),
          withReads([readRow(ME, KEY_W1, 4)]),
          withLegacyIndex,
          retryWriteRefusedFor(OTHER),
        ),
      },
      {
        slug: 'read-when-the-store-refuses-the-write-answers-500',
        request: postRead({ keys: [KEY_W1] }),
        setup: writesRefusedFor(ME),
      },
      // -- mark all read
      {
        slug: 'read-all-marks-every-unread-item-for-head-office',
        request: POST_READ_ALL,
      },
      {
        slug: 'read-all-for-a-viewer-leaves-withdrawals-unmarked',
        request: POST_READ_ALL,
        setup: asRole('viewer'),
      },
      {
        slug: 'read-all-skips-what-this-admin-already-read',
        request: POST_READ_ALL,
        setup: withReads(BASE_READS),
      },
      {
        slug: 'read-all-by-another-admin-marks-items-the-first-admin-read',
        request: POST_READ_ALL,
        setup: together(asAdmin(OTHER), withReads(BASE_READS)),
      },
      {
        slug: 'read-all-with-nothing-unread-marks-none-and-writes-nothing',
        request: POST_READ_ALL,
        setup: async () => {
          // Every item the head-office admin can see, read by this admin.
          const ids = [
            ...WITHDRAWALS.filter((row) => row.status === 'pending').map(
              (row) => key('w', row._id),
            ),
            ...OFFERS.filter((row) => row.status === 'pending_review').map(
              (row) => key('o', row._id),
            ),
            ...RESERVATIONS.filter(
              (row) => row.status === 'provider_started',
            ).map((row) => key('s', row._id)),
            ...CONVERSIONS.filter(
              (row) =>
                row.conversion_status === 'quarantined' &&
                row.flag_reason === 'unmatched_attribution',
            ).map((row) => key('c', row._id)),
            ...CLAIMS.filter((row) =>
              ['pending', 'under_review'].includes(String(row.status)),
            ).map((row) => key('m', row._id)),
          ];
          await withReads(ids.map((id) => readRow(ME, id, 2)))();
        },
      },
      {
        slug: 'read-all-for-an-admin-with-no-countries-marks-none-and-reads-nothing',
        request: POST_READ_ALL,
        setup: asScope(NO_COUNTRY_SCOPE),
      },
      {
        slug: 'read-all-for-a-thailand-admin-marks-only-their-items',
        request: POST_READ_ALL,
        setup: asScope(TH_SCOPE),
      },
      {
        slug: 'read-all-marks-at-most-200-of-250-unread-items',
        request: POST_READ_ALL,
        setup: together(
          extraIn.withdrawals,
          extraIn.offers,
          extraIn.reservations,
          extraIn.conversions,
          extraIn.claims,
        ),
      },
      // -- no subject on the token
      {
        slug: 'list-without-a-subject-refused',
        request: get(ROUTE),
        setup: withNoSubject,
      },
      {
        slug: 'unread-count-without-a-subject-refused',
        request: get(`${ROUTE}/unread-count`),
        setup: withNoSubject,
      },
      {
        slug: 'read-without-a-subject-refused',
        request: postRead({ keys: [KEY_W1] }),
        setup: withNoSubject,
      },
      {
        slug: 'read-all-without-a-subject-refused',
        request: POST_READ_ALL,
        setup: withNoSubject,
      },
      // -- the read route checks no scope: a key outside the caller's market
      {
        slug: 'read-a-key-for-another-market-withdrawal-still-marks-it',
        request: postRead({ keys: [KEY_W2] }),
        setup: asScope(TH_SCOPE),
      },
    ];

    async function runStep(index: number, name: string, step: Step) {
      jest.setSystemTime(new Date(NOW + (index + 1) * 60_000));
      resetCaller();
      await secondRef().collection(READ_ROWS_COLLECTION).deleteMany({});
      const undo = await step.setup?.();
      try {
        await replay(name, step.request);
      } finally {
        if (typeof undo === 'function') await undo();
      }
    }

    STEPS.forEach((step, index) => {
      const name = `${String(index + 1).padStart(3, '0')}-${step.slug}`;
      it(name, () => runStep(index, name, step));
    });
  },
);
