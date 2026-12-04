import { createHash } from 'node:crypto';

import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { StuckReservationAdminController } from './stuck-reservation-admin.controller';
import { StuckReservationAdminService } from './stuck-reservation-admin.service';
import { STUCK_RESERVATIONS_PORT_PROVIDER } from './stuck-reservations.mongo.adapter';

/**
 * #6402 Part 29: what the two stuck-reservation routes answer, which rows the
 * clear changes and which driver commands both send, recorded on the code
 * BEFORE the folder moves behind the data-access layer (Part 32, a money PR
 * that Part 29's recordings must let replay unedited).
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `StuckReservationRecordedModule` wires what production
 * wires: the controller, the service, the activity service and the admin
 * scope. Only `AuthAdminGuard` is stubbed; the real `RolesGuard` runs.
 *
 * The reservations live in a raw collection (no model), seeded afresh before
 * every step with leases counted from that step's frozen clock, so the grace
 * boundary (15 minutes) is exact: one row at the cutoff, one a millisecond
 * inside it. The clear carries no write fence here: `currentWriteFence()` is
 * null outside the auto-clear cron's run, which is how an operator's clear
 * runs in production. Every link and hash is synthetic and every hash is
 * computed below, never typed.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
  ],
  controllers: [StuckReservationAdminController],
  providers: [
    StuckReservationAdminService,
    STUCK_RESERVATIONS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class StuckReservationRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const LIST = '/admin/affiliate/stuck-reservations';
const CLEAR = `${LIST}/clear`;
const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;
const ACTIVITY = 'admin_activity_events';
const DEEPLINKS = 'deeplinks';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const UNIQUE_IDENTITY = 'affiliate_destination_identity_unique_v1';

const sha256 = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');
/** The hash a reservation stores: the empty destination has its own sentinel. */
const destinationHash = (destination: string) =>
  sha256(destination || 'gogocash:affiliate:general-destination:v1');

const member = (n: number) =>
  new Types.ObjectId(`66a31000000000000000${String(n).padStart(4, '0')}`);
const dest = (n: number) => `https://example.invalid/deal-${n}`;
const trusted = (n: number) => `https://invol.co/synthetic-${n}`;
const reservationId = (n: number) =>
  `fake-reservation-${String(n).padStart(4, '0')}`;

type Reservation = Record<string, unknown>;

/**
 * One reservation, stuck by default (started, lease long gone). `n` fixes its
 * member, programme, merchant and destination; `over` changes what a case
 * needs.
 */
function reservation(
  n: number,
  now: number,
  over: Reservation = {},
): Reservation {
  const destination = (over.destination_url as string | undefined) ?? dest(n);
  return {
    _id: reservationId(n),
    source: 'involve',
    user_id: member(n),
    offer_id: 5000 + n,
    merchant_id: n,
    destination_url: destination,
    destination_hash: destinationHash(destination),
    status: 'provider_started',
    owner_token: `owner-${n}`,
    attempt_token: `attempt-${n}`,
    lease_expires_at: new Date(now - 3 * HOUR),
    provider_started_at: new Date(now - 4 * HOUR),
    created_at: new Date(now - 5 * HOUR),
    updated_at: new Date(now - 4 * HOUR),
    ...over,
  };
}

/**
 * Every case the two routes tell apart. Which row is which is in the step
 * names and the comments; each row has its own member, so the evidence read's
 * keys can be told apart one by one.
 */
function reservationsAt(now: number): Reservation[] {
  const cutoff = now - STUCK_RESERVATION_GRACE_MS;
  const alerted = { ops_alerted_at: new Date(now - HOUR) };
  return [
    // 1: stuck 2 h 5 min, alerted, no cached link (five near-misses exist).
    reservation(1, now, {
      lease_expires_at: new Date(now - 2 * HOUR - 5 * 60_000),
      ...alerted,
    }),
    // 2: the lease ends exactly at the cutoff: stuck.
    reservation(2, now, { lease_expires_at: new Date(cutoff), ...alerted }),
    // 3: the lease ends a millisecond inside the grace: not stuck yet.
    reservation(3, now, { lease_expires_at: new Date(cutoff + 1) }),
    // 4: a long expired lease, but the provider answered.
    reservation(4, now, { status: 'provider_succeeded' }),
    // 5: the provider's answer code is on the row.
    reservation(5, now, { provider_status_code: 503 }),
    // 6: the tracked link is already on the reservation.
    reservation(6, now, { tracked_deeplink: trusted(6) }),
    // 7: one exact cached link from a trusted host.
    reservation(7, now),
    // 8: one exact cached link from a host that is not trusted.
    reservation(8, now),
    // 9: a destination that is not in its canonical form (no trailing slash).
    reservation(9, now, { destination_url: 'https://example.invalid' }),
    // 10: a second clearable row, for a batch.
    reservation(10, now, { ...alerted }),
    // 11: the general destination (none), with its own hash.
    reservation(11, now, { destination_url: '', ...alerted }),
    // 12: a stored hash that is not the hash of its destination.
    reservation(12, now, { destination_hash: sha256('synthetic-other-12') }),
    // 13: a destination the link guard refuses (a loopback address).
    reservation(13, now, { destination_url: 'https://127.0.0.1/deal-13' }),
    // 14: the answer code is stored, as null: present, but not a number.
    reservation(14, now, { provider_status_code: null }),
  ];
}

/**
 * The cached links. Rows 7, 8 and 12 each have one; row 1 has five that miss
 * it by one key of the five the read matches on (source, member, programme,
 * merchant, destination hash), so dropping any key finds a stranger's link.
 */
function deeplinksAt(): Reservation[] {
  const link = (
    n: number,
    deeplink: string,
    over: Reservation = {},
  ): Reservation => ({
    _id: new Types.ObjectId(
      `66a32000000000000000${String(n).padStart(4, '0')}`,
    ),
    source: 'involve',
    user_id: member(n),
    offer_id: 5000 + n,
    merchant_id: n,
    destination_url: dest(n),
    destination_hash: destinationHash(dest(n)),
    deeplink,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...over,
  });
  const nearMiss = (serial: number, over: Reservation) =>
    link(1, trusted(100 + serial), { _id: undefined, ...over });
  const withId = (serial: number, row: Reservation): Reservation => ({
    ...row,
    _id: new Types.ObjectId(
      `66a33000000000000000${String(serial).padStart(4, '0')}`,
    ),
  });
  return [
    link(7, trusted(7)),
    link(8, 'https://untrusted.example.invalid/synthetic-8'),
    // Row 12's stored (wrong) hash, so only the recomputed hash refuses it.
    link(12, trusted(12), { destination_hash: sha256('synthetic-other-12') }),
    withId(1, nearMiss(1, { source: 'optimise' })),
    withId(2, nearMiss(2, { user_id: member(21) })),
    withId(3, nearMiss(3, { offer_id: 5999 })),
    withId(4, nearMiss(4, { merchant_id: 99 })),
    withId(
      5,
      nearMiss(5, { destination_hash: destinationHash('synthetic-other-1') }),
    ),
  ];
}

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const clear = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: CLEAR,
  body,
});
const clearIds = (...ns: number[]) =>
  clear({ reservation_ids: ns.map(reservationId) });

/** The command as the driver puts it on the wire (BSON round trip). */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Each command on `collections` with its session, plus every commit or abort. */
function commandLog(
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
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const entry of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const collection = (entry as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              ...(entry as Record<string, unknown>),
              session: sessionOf(event.command),
            });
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

/**
 * Waits a moment, with a real timer, before the effects after it are read: a
 * read that a failed `Promise.all` left in flight still reaches the driver,
 * and the step's commands must hold it whichever way the race went. It
 * records nothing (an effect that answers `undefined` is left out of the file).
 */
function settled(ms = 60): EffectSource {
  return {
    begin: () => undefined,
    end: () =>
      new Promise<undefined>((resolve) => {
        setTimeout(() => resolve(undefined), ms);
      }),
  };
}

describeLocalMongo(
  'admin stuck reservations, recorded responses (#6402 Part 29)',
  () => {
    jest.setTimeout(120_000);
    const connRef = (): Connection => connection();
    let side: Connection;
    const sideRef = (): Connection => side;
    const { replay, connection } = useRecordedApp(
      'admin-stuck-reservations',
      baseMongoUri!,
      {
        modules: [StuckReservationRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        mongo: { monitorCommands: true, maxPoolSize: 1 },
        newRowsIn: [],
        effects: {
          settle: settled(),
          reservations: changedRowsIn(sideRef, RESERVATIONS),
          activity: changedRowsIn(sideRef, ACTIVITY, { omitInsertedId: true }),
          commands: commandLog(connRef, [RESERVATIONS, DEEPLINKS, ACTIVITY]),
        },
      },
    );

    let clockStep = 0;
    /** The raw collections the service reads, as the service reaches them. */
    const reservationsOf = () => connection().collection(RESERVATIONS);
    const deeplinksOf = () => connection().collection(DEEPLINKS);

    /** The whole reservation collection for one step, from its frozen clock. */
    const seed = async (rows: Reservation[] = reservationsAt(Date.now())) => {
      await side.collection(RESERVATIONS).deleteMany({});
      if (rows.length > 0) {
        await side.collection(RESERVATIONS).insertMany(rows);
      }
    };

    /** The first `nth` call of `target[method]` is answered by `answer`. */
    const answering = async (
      target: object,
      method: string,
      answer: () => unknown,
      run: () => Promise<void>,
      nth = 1,
    ) => {
      const holder = target as Record<string, (...args: unknown[]) => unknown>;
      const original = holder[method].bind(target);
      let calls = 0;
      const spy = jest.spyOn(holder, method).mockImplementation((...args) => {
        calls += 1;
        return calls === nth ? answer() : original(...args);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
    };

    /** Runs `run` while `collection` refuses the writes the validator names. */
    const refusing = async (
      collection: string,
      validator: Record<string, unknown>,
      run: () => Promise<void>,
    ) => {
      await side.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await run();
      } finally {
        await side.db!.command({
          collMod: collection,
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      await connection().model(Deeplink.name).createIndexes();
      await side.collection(DEEPLINKS).insertMany(deeplinksAt());
      await side.createCollection(RESERVATIONS);
    });

    afterAll(async () => {
      await side?.close();
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
    });

    afterEach(() => {
      resetCaller();
    });

    /** One request against the standard reservations, as `as` calls it. */
    const step = (
      name: string,
      req: RecordedRequest,
      as: Record<string, unknown> = {},
    ) =>
      it(name, async () => {
        await seed();
        Object.assign(caller, as);
        await replay(name, req);
      });

    it('01-list-with-no-reservations', async () => {
      await seed([]);
      await replay('01-list-with-no-reservations', get(LIST));
    });
    step('02-list-every-kind-of-row', get(LIST));

    it('03-list-two-cached-links-for-one-row', async () => {
      await seed();
      // The unique index would refuse the second link; with it gone the read
      // must still decline to choose one.
      await side.collection(DEEPLINKS).dropIndex(UNIQUE_IDENTITY);
      const second = {
        ...deeplinksAt()[0],
        _id: new Types.ObjectId(member(7)),
      };
      await side.collection(DEEPLINKS).insertOne(second);
      try {
        await replay('03-list-two-cached-links-for-one-row', get(LIST));
      } finally {
        await side.collection(DEEPLINKS).deleteOne({ _id: second._id });
        await connection().model(Deeplink.name).createIndexes();
      }
    });

    step('04-list-viewer-refused', get(LIST), { role: 'viewer' });

    it('05-list-reservation-read-fails', async () => {
      await seed();
      await answering(
        reservationsOf(),
        'find',
        () => ({ toArray: () => Promise.reject(new Error('mongo down')) }),
        () => replay('05-list-reservation-read-fails', get(LIST)),
      );
    });

    it('06-list-link-read-fails', async () => {
      await seed();
      await answering(
        deeplinksOf(),
        'find',
        () => ({
          limit: () => ({
            toArray: () => Promise.reject(new Error('mongo down')),
          }),
        }),
        () => replay('06-list-link-read-fails', get(LIST)),
      );
    });

    step('07-clear-without-ids', clear({}));
    step('08-clear-empty-ids', clear({ reservation_ids: [] }));
    step(
      '09-clear-201-ids-refused',
      clear({
        reservation_ids: Array.from({ length: 201 }, (_, i) => `fake-${i}`),
      }),
    );
    step(
      '10-clear-id-as-operator-refused',
      clear({ reservation_ids: [{ $gt: '' }] }),
    );
    step(
      '11-clear-unknown-id',
      clear({ reservation_ids: ['fake-reservation-9999'] }),
    );
    step('12-clear-not-stuck-by-status', clearIds(4));
    step('13-clear-not-stuck-by-lease', clearIds(3));
    step('14-clear-answer-code-on-row', clearIds(5));
    step('15-clear-tracked-link-on-row', clearIds(6));
    step('16-clear-trusted-link-exists', clearIds(7));
    step('17-clear-untrusted-link-exists', clearIds(8));
    step('18-clear-unreadable-destination', clearIds(9));
    step('19-clear-one-stuck-row', clearIds(1));
    step('20-clear-general-destination', clearIds(11));
    step('21-clear-lease-at-cutoff', clearIds(2));
    step(
      '22-clear-mixed-batch',
      clear({
        reservation_ids: [
          reservationId(10),
          'fake-reservation-9999',
          reservationId(4),
          reservationId(1),
          reservationId(7),
        ],
      }),
    );
    step('23-clear-hash-of-another-url', clearIds(12));
    step('24-clear-same-id-twice', clearIds(1, 1));

    it('25-clear-row-changed-before-the-write', async () => {
      await seed();
      const target = reservationsOf();
      const original = target.findOne.bind(target);
      let calls = 0;
      const spy = jest
        .spyOn(target, 'findOne')
        .mockImplementation(async (...args: unknown[]) => {
          calls += 1;
          const found = await (
            original as (...a: unknown[]) => Promise<unknown>
          )(...args);
          if (calls === 1) {
            await side
              .collection(RESERVATIONS)
              .updateOne(
                { _id: reservationId(1) as never },
                { $set: { status: 'provider_succeeded' } },
              );
          }
          return found as never;
        });
      try {
        await replay('25-clear-row-changed-before-the-write', clearIds(1));
      } finally {
        spy.mockRestore();
      }
    });

    // The write's answer comes from a stub on the raw collection's
    // `updateOne`. A real rival cannot produce it: inside the transaction its
    // write raises a write conflict, it never makes this update match nothing.
    // So the stubbed call never reaches the driver, and this recording has no
    // `update` command: only the two reads of the reservation, the cached-link
    // read and the abort. Part 32 moves the clear and MUST keep
    // `collection.updateOne` as the seam this stub stands on, or this step
    // proves nothing.
    it('26-clear-write-matches-nothing', async () => {
      await seed();
      await answering(
        reservationsOf(),
        'updateOne',
        () =>
          Promise.resolve({
            acknowledged: true,
            matchedCount: 0,
            modifiedCount: 0,
            upsertedCount: 0,
            upsertedId: null,
          }),
        () => replay('26-clear-write-matches-nothing', clearIds(1)),
      );
    });

    it('27-clear-audit-refused-rolls-back', async () => {
      await seed();
      await refusing(
        ACTIVITY,
        { action: { $ne: 'affiliate.stuck_reservation.cleared' } },
        () => replay('27-clear-audit-refused-rolls-back', clearIds(1)),
      );
    });

    it('28-clear-reservation-write-refused', async () => {
      await seed();
      await refusing(
        RESERVATIONS,
        { status: { $ne: 'provider_rejected' } },
        () => replay('28-clear-reservation-write-refused', clearIds(1)),
      );
    });

    step('29-clear-without-identity', clearIds(1), {
      sub: undefined,
      username: undefined,
    });
    step('30-clear-viewer-refused', clearIds(1), { role: 'viewer' });

    it('31-clear-first-read-fails', async () => {
      await seed();
      await answering(
        reservationsOf(),
        'findOne',
        () => Promise.reject(new Error('mongo down')),
        () => replay('31-clear-first-read-fails', clearIds(1)),
      );
    });

    it('32-clear-read-in-transaction-fails', async () => {
      await seed();
      await answering(
        reservationsOf(),
        'findOne',
        () => Promise.reject(new Error('mongo down')),
        () => replay('32-clear-read-in-transaction-fails', clearIds(1)),
        2,
      );
    });

    it('33-clear-link-read-fails', async () => {
      await seed();
      await answering(
        deeplinksOf(),
        'find',
        () => ({
          limit: () => ({
            toArray: () => Promise.reject(new Error('mongo down')),
          }),
        }),
        () => replay('33-clear-link-read-fails', clearIds(1)),
      );
    });

    step('34-clear-answer-code-stored-as-null', clearIds(14));
    step('35-clear-admin-with-only-an-id', clearIds(10), {
      username: undefined,
    });
    step('36-clear-admin-with-a-blank-name', clearIds(10), {
      username: '   ',
    });
  },
);
