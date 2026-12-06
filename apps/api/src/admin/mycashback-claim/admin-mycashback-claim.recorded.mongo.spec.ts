import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { EmailService } from 'src/email/email.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { transactionCommandLog } from 'src/offer/testing/transaction-command-log';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { RECORDED_BOOT_HOOK_TIMEOUT_MS } from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from 'src/user/schemas/mycashback-claim-otp.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  RECORDING_ADMIN,
  pinObjectIds,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  atTheSeam,
  setStepClock,
  type Around,
} from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import {
  activityRows,
  storeFailures,
} from '../member-activity/testing/recorded-effects';
import { without } from '../search/testing/search-recording-kit';
import { AdminOfferRoutesRecordedModule } from '../testing/offer-routes-recording';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MongoAdminMyCashbackClaimAdapter } from './admin-mycashback-claim.mongo.adapter';
import { AdminMyCashbackClaimService } from './admin-mycashback-claim.service';

/**
 * #6405 Part Q1b, PR A: what the two MyCashback claim routes of the root admin
 * controller answer and write, recorded on today's code before Part Q1b moves
 * `AdminMyCashbackClaimService`'s data access behind a port:
 * `POST /admin/mycashback-claim/request` (`requestClaim`) and
 * `POST /admin/mycashback-claim/verify` (`verifyClaim`, the Part's one
 * transaction site). Nothing in this PR changes production code.
 *
 * THE APP. Part 36's `AdminOfferRoutesRecordedModule` (the real
 * `AdminController` and its scope, role and audit modules), imported into a
 * module that adds the claim code model, on `useAdminSlice`. Only the admin
 * guards are replaced, so the real `RolesGuard` runs and its refusals are
 * recorded. The module binds a stand-in for `AdminMyCashbackClaimService`
 * that refuses every call; this spec overrides it with the REAL service class,
 * built on the booted app's own models, connection, audit service and user
 * read adapter, so every read and write it sends is a real driver command.
 * Only its email goes to a stand-in, which logs each send and can fail it.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); `commands`, every driver command the app's client sent to the step's
 * database, in the order sent, whole and in its wire form, with whether it ran
 * in a transaction, and every commit and abort (`transactionCommandLog`); the
 * row changes in `mycashbackclaimotps`, `users` and `usermycashbacks`, read
 * through a second connection (an upserted code row is shown without the `_id`
 * the server minted); the audit rows the step added; the emails sent; the
 * calls to `bcrypt.hash`; every log line; and the store failures a step
 * injected.
 *
 * THE CODE. `randomInt` is pinned to 123456 and `bcrypt.hash` answers one
 * fixed hash of it (made with a fixed salt): the code row and the commands
 * would otherwise differ on every run. The hash is never written to a
 * recording: a value equal to it is recorded as the marker `<bcrypt of the
 * synthetic code 123456>`, and the marker is used only after `bcrypt.compare`
 * has accepted the code for it, so a recording still pins which code was
 * hashed. `codeHashes` records the code and the cost the service asked for.
 * Verification runs the real `bcrypt.compare`.
 *
 * THE INDEXES. Every index of every model is built before the first step but
 * one: MongoDB refuses `$ne` in a partial index (code 67), so the claim code
 * schema's `uniq_live_mycashback_claim_contact` exists on no server,
 * production included. The spec builds the others one at a time and asserts
 * that exactly that one is refused, so the steps run on the set production
 * has and the spec fails if the schema is ever fixed.
 *
 * STORE FAILURES. A refused write is a `collMod` validator on its collection,
 * set for the step only, so the server itself refuses the write (code 121)
 * whatever sends it, before or after the move. A failed read, and the one
 * refusal as a duplicate key (the race on the per-member code index, which a
 * test server cannot be made to raise on demand), are injected on the model
 * call (`storeFailures`), and the call is kept in `failures`.
 *
 * THE SEEDS are synthetic: ids that start `6405`, addresses on `.invalid`,
 * counted phone numbers (`08000002xx`), plainly fake Firebase uids and buyer
 * ids.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. A seeded code's expiry is set
 * from the step's own clock. Every step reseeds the three collections, pins the
 * id counter and sets its clock, so a step never starts from what an earlier
 * one left and a run narrowed to one step replays it. Steps are numbered 1xx
 * for `request` and 2xx for `verify`; two steps may not share a number.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// The service imports bcrypt through a wildcard, which keeps the functions it
// had at load time, so `hash` is replaced before anything imports it. It is a
// bare mock: `run` sets its answer (`mockResolvedValue(CODE_HASH)`) before every
// step, so it never calls the real `hash`.
jest.mock('bcrypt', () => {
  const real = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return { ...real, hash: jest.fn() };
});
const bcrypt = require('bcrypt') as typeof import('bcrypt') & {
  hash: jest.Mock;
};
const nodeCrypto = require('node:crypto') as {
  randomInt: (min: number, max: number) => number;
};

/** When a seeded row was stored: a fortnight before the recorded day. */
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60_000;

const OTPS = 'mycashbackclaimotps';
const USERS = 'users';
const ACCOUNTS = 'usermycashbacks';
const AUDIT_ROWS = 'admin_activity_events';

/** The code every request mints, and two codes that are not it. */
const CODE = '123456';
const WRONG_CODE = '654321';
const NEWER_CODE = '222222';
// Fixed synthetic salts, so the hashes are the same on every run.
const CODE_HASH = bcrypt.hashSync(CODE, `$2b$04$${'.'.repeat(22)}`);
const NEWER_CODE_HASH = bcrypt.hashSync(NEWER_CODE, `$2b$04$${'/'.repeat(22)}`);
const HASH_MARKERS: Array<[string, string, string]> = [
  [CODE_HASH, CODE, `<bcrypt of the synthetic code ${CODE}>`],
  [NEWER_CODE_HASH, NEWER_CODE, `<bcrypt of the synthetic code ${NEWER_CODE}>`],
];

/**
 * A fixed, synthetic id: `6405` marks this ticket, then a group number and a
 * counter, so a recording names the same row on every run.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const accountId = (n: number) => fixedId(2, n);
const codeId = (n: number) => fixedId(3, n);
const hex = (id: Types.ObjectId) => id.toHexString();

/** The member every claim is for, and the one who holds accounts already. */
const MEMBER = 1;
const OTHER_MEMBER = 2;

const ADDRESS = 'claim-one@example.invalid';
const OTHER_ADDRESS = 'claim-two@example.invalid';
const NATIONAL_PHONE = '0800000201';
const E164_PHONE = '+66800000201';

/** One `users` row, as stored (raw, so no schema default fills a field). */
function memberRow(n: number, row: Row = {}): Row {
  return {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `member${n}@example.invalid`,
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One `usermycashbacks` row; the buyer id is unique per account. */
function accountRow(n: number, row: Row = {}): Row {
  return {
    _id: accountId(n),
    buyerId: `synthetic-buyer-${n}`,
    email: ADDRESS,
    phoneNumber: `0800000${(300 + n).toString()}`,
    firstName: 'Synthetic',
    lastName: `Buyer${n}`,
    banned: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * One stored claim code of the member for `ADDRESS` on the email channel,
 * alive for five more minutes of the step's clock, holding the hash of CODE.
 */
function codeRow(n: number, now: Date, row: Row = {}): Row {
  return {
    _id: codeId(n),
    userId: memberId(MEMBER),
    channel: 'email',
    target: ADDRESS,
    deliveryEmail: ADDRESS,
    otpHash: CODE_HASH,
    expiresAt: new Date(now.getTime() + 5 * MINUTE),
    attempts: 0,
    verified: false,
    linkedMyCashbackIds: [],
    conflictedMyCashbackIds: [],
    verifiedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

type ClaimWorld = { members?: Row[]; accounts?: Row[]; codes?: Row[] };

/** The world of most steps: the member, the holder, one account on ADDRESS. */
function baseWorld(): ClaimWorld {
  return {
    members: [memberRow(MEMBER), memberRow(OTHER_MEMBER)],
    accounts: [
      // A decoy stored first, one character off the address.
      accountRow(9, { email: 'claim-onf@example.invalid' }),
      accountRow(1),
    ],
    codes: [],
  };
}

/** How the email stand-in answers a send. */
type Send = 'sends' | 'not-delivered' | 'maybe-delivered' | 'render-fails';

type StepOptions = {
  world?: (now: Date) => ClaimWorld;
  as?: Row;
  send?: Send;
  /** Runs inside the step, once its world is seeded. */
  around?: (side: Connection, booted: Connection) => Around;
};

// ---------------------------------------------------------------- callers

const caller: Row = structuredClone(RECORDING_ADMIN);
const APPROVER = { role: 'approver' };
const SUPPORT = { role: 'support' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_SUBJECT = { sub: '', username: '' };

// -------------------------------------------------------------- requests

const requestCode = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/mycashback-claim/request',
  body,
});
const verifyCode = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: '/admin/mycashback-claim/verify',
  body,
});
const byEmail = (target = ADDRESS, member = MEMBER) => ({
  userId: hex(memberId(member)),
  channel: 'email',
  target,
});
const byPhone = (target = E164_PHONE, member = MEMBER) => ({
  userId: hex(memberId(member)),
  channel: 'phone',
  target,
});
const withCode = (body: Row, code = CODE) => ({ ...body, code });

/** Emails sent, one list per step. */
const emails = callLog();

/** Keeps the real image store from booting; no claim route reaches it. */
@Module({
  providers: [{ provide: StoredMediaService, useValue: {} }],
  exports: [StoredMediaService],
})
class MediaStandInModule {}

/** The recorded admin routes, plus the claim code model the service needs. */
@Module({
  imports: [
    AdminOfferRoutesRecordedModule,
    MongooseModule.forFeature([
      { name: MyCashbackClaimOtp.name, schema: MyCashbackClaimOtpSchema },
    ]),
  ],
})
class ClaimRoutesRecordedModule {}

/**
 * The cluster time a retried transaction's first command carries
 * (`readConcern.afterClusterTime`): the driver copies it from the server's last
 * reply, so it differs on every run. The field is kept, so a retry still shows.
 */
const CLUSTER_TIME =
  /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g;

/**
 * Writes each fixed hash as its marker, once compare accepts its code, and the
 * cluster time of a retried transaction as a marker.
 */
function markHashes(value: unknown): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const [hash, , marker] of HASH_MARKERS)
      text = text.split(hash).join(marker);
    return text.replace(
      CLUSTER_TIME,
      '"afterClusterTime":"<server cluster time>"',
    );
  }
  if (Array.isArray(value)) return value.map(markHashes);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [
        key,
        markHashes(inner),
      ]),
    );
  }
  return value;
}

/** An effect source whose answer is JSON-plain and has the hashes marked. */
function marked(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      return markHashes(JSON.parse(JSON.stringify(await source.end())));
    },
  };
}

/** A row's keys sorted: an upserted row's field order is the server's. */
function sortedKeys(row: Row): Row {
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}

/** The row changes of the three claim collections, read through `side`. */
function claimRows(side: () => Connection): EffectSource {
  const sources: Array<[string, EffectSource]> = [
    [OTPS, changedRowsIn(side, OTPS, { omitInsertedId: true })],
    [USERS, changedRowsIn(side, USERS)],
    [ACCOUNTS, changedRowsIn(side, ACCOUNTS)],
  ];
  return {
    async begin() {
      for (const [, source] of sources) await source.begin();
    },
    async end() {
      const out: Row = {};
      for (const [name, source] of sources) {
        const changes = (await source.end()) as Array<{ op: string; row: Row }>;
        if (changes.length > 0) {
          out[name] = changes.map((change) => ({
            op: change.op,
            row: sortedKeys(change.row),
          }));
        }
      }
      return out;
    },
  };
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

/** The server refuses every write to `collection` that `validator` rejects. */
const refuseWrites =
  (collection: string, validator: Row) =>
  (side: Connection): Around =>
  async (go) => {
    await side.db!.command({
      collMod: collection,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    try {
      await go();
    } finally {
      await side.db!.command({
        collMod: collection,
        validator: {},
        validationLevel: 'off',
      });
    }
  };

describeLocalMongo(
  'admin MyCashback claim routes, recorded on real MongoDB',
  () => {
    let side: Connection;
    let booted: () => Connection = () => {
      throw new Error('The recorded app has not booted yet.');
    };
    let app: () => { get: (token: unknown, options?: unknown) => unknown };
    const failures = storeFailures(() => booted());

    /** What the email stand-in does with the next send. */
    let send: Send = 'sends';
    const emailService = {
      sendMyCashbackLinkOtp: async (input: unknown) => {
        emails.record('sendMyCashbackLinkOtp', input);
        if (send === 'not-delivered') throw new EmailDeliveryError('rejected');
        if (send === 'maybe-delivered') throw new EmailDeliveryError('network');
        if (send === 'render-fails') {
          throw new Error('synthetic template render failure');
        }
      },
    };

    /**
     * The REAL service, built once on the booted app's own models, connection,
     * audit service and user read adapter. The recorded module binds a stand-in
     * that refuses every call; this object takes its place and hands each call
     * to the real one.
     */
    let real: AdminMyCashbackClaimService | undefined;
    const service = () => {
      if (!real) {
        const connection = booted();
        const users = connection.model<User>(User.name);
        real = new AdminMyCashbackClaimService(
          new MongoAdminMyCashbackClaimAdapter(
            connection.model(MyCashbackClaimOtp.name) as never,
            users,
            connection.model<UserMyCashback>(UserMyCashback.name),
          ),
          emailService as unknown as EmailService,
          app().get(AdminActivityService, {
            strict: false,
          }) as AdminActivityService,
          new MongoTransactionAdapter(connection),
          new MongoUserReadAdapter(users as never),
        );
      }
      return real;
    };
    const claimService = {
      requestClaim: (
        ...args: Parameters<AdminMyCashbackClaimService['requestClaim']>
      ) => service().requestClaim(...args),
      verifyClaim: (
        ...args: Parameters<AdminMyCashbackClaimService['verifyClaim']>
      ) => service().verifyClaim(...args),
    };

    const { replay, connection, nestApp } = useAdminSlice(
      'admin-mycashback-claim',
      baseMongoUri!,
      {
        module: ClaimRoutesRecordedModule,
        guards: [
          AuthAdminGuard,
          AdminForwarderGuard,
          RateLimitGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        standIns: [[MediaModule, MediaStandInModule]],
        providers: [[AdminMyCashbackClaimService, claimService]],
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          RAILWAY_ENVIRONMENT_NAME: undefined,
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
        },
        // The indexes are built below, one schema index at a time.
        mongo: { monitorCommands: true, autoIndex: false },
        // The audit rows are read by `activityRows`, through `side`.
        newRowsIn: [],
        effects: {
          commands: marked(transactionCommandLog(() => connection())),
          rows: marked(claimRows(() => side)),
          activity: activityRows(() => side),
          emails: emails.source,
          codeHashes: {
            begin: () => bcrypt.hash.mockClear(),
            end: () => bcrypt.hash.mock.calls.map((call) => call.slice()),
          },
          logs: everyLogEffect(),
          failures: marked(failures.source),
        },
      },
    );
    booted = connection;
    app = nestApp as never;

    beforeAll(async () => {
      for (const [hash, code] of HASH_MARKERS) {
        if (!(await bcrypt.compare(code, hash))) {
          throw new Error(`The fixed hash is not a hash of ${code}.`);
        }
      }
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db!.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // Every index the server accepts exists before the first step: the
      // link index on members, the buyer id, the per-member code index.
      const refused: string[] = [];
      for (const model of Object.values(connection().models)) {
        if (model.modelName !== MyCashbackClaimOtp.name) {
          await (model as Model<unknown>).createIndexes();
          continue;
        }
        for (const [key, options] of model.schema.indexes()) {
          try {
            await model.collection.createIndex(
              key as Record<string, 1>,
              options as Record<string, unknown>,
            );
          } catch (error) {
            if ((error as { code?: number }).code !== 67) throw error;
            refused.push(String(options.name));
          }
        }
      }
      expect(refused).toEqual(['uniq_live_mycashback_claim_contact']);
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    afterAll(async () => {
      await side?.close();
    });

    async function run(
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ): Promise<void> {
      setStepClock(stepName, STEP_BASE);
      const world = (opts.world ?? baseWorld)(new Date());
      await replaceRows(side, USERS, world.members ?? []);
      await replaceRows(side, ACCOUNTS, world.accounts ?? []);
      await replaceRows(side, OTPS, world.codes ?? []);
      send = opts.send ?? 'sends';
      jest.spyOn(nodeCrypto, 'randomInt').mockReturnValue(Number(CODE));
      bcrypt.hash.mockResolvedValue(CODE_HASH);
      pinObjectIds();
      try {
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () => replay(stepName, req);
          await (opts.around ? opts.around(side, booted())(go) : go());
        });
      } finally {
        jest.mocked(nodeCrypto.randomInt).mockRestore();
      }
    }

    const numbers = new Set<number>();
    const step = (
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ) => {
      const number = Number.parseInt(stepName, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(
          `Step "${stepName}" needs a number of its own: the number is its clock.`,
        );
      }
      numbers.add(number);
      it(stepName, () => run(stepName, req, opts));
    };

    /** The nth call of `model[method]` fails when it runs. */
    const failOn =
      (model: { name: string }, method: string, nth = 1, reason?: unknown) =>
      (): Around =>
      async (go) => {
        const restore = failures.failOn(model, method, nth, { reason });
        try {
          await go();
        } finally {
          restore();
        }
      };

    /** `change` is made through `side` right before the first `method` call. */
    const atSeam =
      (
        target: (booted: Connection) => object,
        method: string,
        change: (side: Connection) => Promise<unknown>,
      ) =>
      (sideConnection: Connection, app: Connection): Around =>
      (go) =>
        atTheSeam(target(app), method, () => change(sideConnection), go);

    /**
     * `change` is made through `side` right before the first `model[method]`
     * query is sent. The query is built as usual and only its `exec` waits for
     * the change, so a call the code chains (`.exec()`) still gets its query.
     */
    const beforeSent =
      (
        model: string,
        method: string,
        change: (side: Connection) => Promise<unknown>,
      ) =>
      (sideConnection: Connection, app: Connection): Around =>
      async (go) => {
        const target = app.model(model) as unknown as Record<
          string,
          (...args: unknown[]) => { exec: () => Promise<unknown> }
        >;
        const original = target[method].bind(target);
        let fired = false;
        const spy = jest
          .spyOn(target, method)
          .mockImplementation((...args: unknown[]) => {
            const query = original(...args);
            if (fired) return query;
            fired = true;
            const exec = query.exec.bind(query);
            query.exec = async () => {
              await change(sideConnection);
              return exec();
            };
            return query;
          });
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    /** The world with the member's own fields changed. */
    const memberIs =
      (fields: Row, drop: string[] = []) =>
      (): ClaimWorld => ({
        ...baseWorld(),
        members: [
          without(memberRow(MEMBER, fields), ...drop),
          memberRow(OTHER_MEMBER),
        ],
      });

    /** The world with these accounts in place of the base ones. */
    const accounts =
      (...rows: Row[]) =>
      (): ClaimWorld => ({ ...baseWorld(), accounts: rows });

    /** The world with these codes stored (each built on the step's clock). */
    const codes =
      (...rows: Array<(now: Date) => Row>) =>
      (now: Date): ClaimWorld => ({
        ...baseWorld(),
        codes: rows.map((row) => row(now)),
      });
    const code =
      (n: number, row: Row = {}) =>
      (now: Date) =>
        codeRow(n, now, row);
    const at = (now: Date, minutes: number, ms = 0) =>
      new Date(now.getTime() + minutes * MINUTE + ms);

    const duplicateKey = () =>
      Object.assign(new Error('E11000 duplicate key error (synthetic)'), {
        code: 11000,
      });

    // ============================================================ request

    step(
      '100-email-request-sends-a-code-to-the-one-account',
      requestCode(byEmail()),
    );
    step(
      '101-padded-address-in-capitals-finds-an-account-stored-in-capitals',
      requestCode(byEmail('  Claim-One@Example.INVALID ')),
      {
        world: accounts(accountRow(1, { email: 'CLAIM-ONE@example.invalid' })),
      },
    );
    step(
      '102-two-accounts-on-the-address-get-one-code',
      requestCode(byEmail()),
      { world: accounts(accountRow(1), accountRow(2)) },
    );
    step(
      '103-banned-account-is-left-out-and-the-other-is-sent',
      requestCode(byEmail()),
      { world: accounts(accountRow(2, { banned: true }), accountRow(1)) },
    );
    step(
      '104-only-a-banned-account-is-accepted-and-sends-nothing',
      requestCode(byEmail()),
      { world: accounts(accountRow(2, { banned: true })) },
    );
    step(
      '105-no-account-is-accepted-and-sends-nothing',
      requestCode(byEmail(OTHER_ADDRESS)),
    );
    step(
      '106-twenty-one-accounts-on-the-address-are-refused',
      requestCode(byEmail()),
      {
        world: accounts(
          ...Array.from({ length: 21 }, (_, i) => accountRow(i + 1)),
        ),
      },
    );
    step(
      '107-twenty-accounts-on-the-address-get-a-code',
      requestCode(byEmail()),
      {
        world: accounts(
          ...Array.from({ length: 20 }, (_, i) => accountRow(i + 1)),
        ),
      },
    );
    step(
      '108-phone-request-finds-the-national-form-and-mails-its-address',
      requestCode(byPhone()),
      { world: accounts(accountRow(1, { phoneNumber: NATIONAL_PHONE })) },
    );
    step(
      '109-phone-request-finds-both-stored-forms',
      requestCode(byPhone(NATIONAL_PHONE)),
      {
        world: accounts(
          accountRow(1, { phoneNumber: NATIONAL_PHONE }),
          accountRow(2, { phoneNumber: E164_PHONE }),
          accountRow(3, { phoneNumber: '0800000202' }),
        ),
      },
    );
    step(
      '110-phone-accounts-with-two-addresses-are-refused',
      requestCode(byPhone()),
      {
        world: accounts(
          accountRow(1, { phoneNumber: NATIONAL_PHONE }),
          accountRow(2, { phoneNumber: E164_PHONE, email: OTHER_ADDRESS }),
        ),
      },
    );
    step(
      '111-phone-account-with-no-address-is-refused',
      requestCode(byPhone()),
      {
        world: accounts(
          without(accountRow(1, { phoneNumber: NATIONAL_PHONE }), 'email'),
        ),
      },
    );
    step(
      '112-phone-target-that-is-no-number-is-refused',
      requestCode(byPhone('0800-ABC')),
    );
    step(
      '113-email-target-that-is-no-address-is-refused',
      requestCode(byEmail('claim-one-at-example')),
    );
    step('114-members-own-live-code-is-replaced', requestCode(byEmail()), {
      world: codes(
        code(1, {
          otpHash: NEWER_CODE_HASH,
          attempts: 3,
          deliveryEmail: OTHER_ADDRESS,
        }),
      ),
    });
    step(
      '115-another-members-live-code-for-the-contact-is-refused',
      requestCode(byEmail()),
      { world: codes(code(2, { userId: memberId(OTHER_MEMBER) })) },
    );
    step(
      '116-another-members-expired-code-is-deleted-and-a-code-is-sent',
      requestCode(byEmail()),
      {
        world: codes((now) =>
          codeRow(2, now, {
            userId: memberId(OTHER_MEMBER),
            expiresAt: at(now, -1),
          }),
        ),
      },
    );
    step(
      '117-another-members-code-that-expires-now-is-deleted',
      requestCode(byEmail()),
      {
        world: codes((now) =>
          codeRow(2, now, {
            userId: memberId(OTHER_MEMBER),
            expiresAt: at(now, 0),
          }),
        ),
      },
    );
    step(
      '118-another-members-code-a-millisecond-from-expiry-is-refused',
      requestCode(byEmail()),
      {
        world: codes((now) =>
          codeRow(2, now, {
            userId: memberId(OTHER_MEMBER),
            expiresAt: at(now, 0, 1),
          }),
        ),
      },
    );
    step(
      '119-another-members-verified-code-does-not-block',
      requestCode(byEmail()),
      {
        world: codes(
          code(2, { userId: memberId(OTHER_MEMBER), verified: true }),
        ),
      },
    );
    step(
      '120-another-members-consumed-code-does-not-block',
      requestCode(byEmail()),
      {
        world: codes(
          code(2, { userId: memberId(OTHER_MEMBER), otpHash: 'consumed' }),
        ),
      },
    );
    step(
      '121-expired-verified-code-is-kept-and-codes-of-other-contacts-are-left',
      requestCode(byEmail()),
      {
        world: codes(
          (now) =>
            codeRow(2, now, {
              userId: memberId(OTHER_MEMBER),
              verified: true,
              expiresAt: at(now, -60),
            }),
          (now) =>
            codeRow(3, now, {
              userId: memberId(OTHER_MEMBER),
              target: OTHER_ADDRESS,
              deliveryEmail: OTHER_ADDRESS,
              expiresAt: at(now, -1),
            }),
          (now) =>
            codeRow(4, now, {
              userId: memberId(OTHER_MEMBER),
              channel: 'phone',
              expiresAt: at(now, -1),
            }),
        ),
      },
    );
    step(
      '122-send-certainly-not-delivered-gives-the-code-up',
      requestCode(byEmail()),
      { send: 'not-delivered' },
    );
    step(
      '123-send-failing-before-the-provider-gives-the-code-up',
      requestCode(byEmail()),
      { send: 'render-fails' },
    );
    step(
      '124-send-that-may-have-arrived-keeps-the-code-and-logs-it',
      requestCode(byEmail()),
      { send: 'maybe-delivered' },
    );
    step(
      '125-give-up-deletes-only-the-code-this-request-wrote',
      requestCode(byEmail()),
      {
        send: 'not-delivered',
        // A double submit's newer code lands between the write and the send.
        around: atSeam(
          () => emailService,
          'sendMyCashbackLinkOtp',
          (s) =>
            s
              .collection(OTPS)
              .updateOne(
                { userId: memberId(MEMBER) },
                { $set: { otpHash: NEWER_CODE_HASH } },
              ),
        ),
      },
    );
    step(
      '126-code-write-refused-as-a-duplicate-answers-the-live-code-conflict',
      requestCode(byEmail()),
      {
        around: failOn(
          { name: MyCashbackClaimOtp.name },
          'findOneAndUpdate',
          1,
          duplicateKey(),
        ),
      },
    );
    step(
      '127-code-write-refused-by-the-store-answers-500-and-sends-nothing',
      requestCode(byEmail()),
      { around: refuseWrites(OTPS, { deliveryEmail: { $exists: false } }) },
    );
    step('128-failed-account-read-answers-500', requestCode(byEmail()), {
      around: failOn({ name: UserMyCashback.name }, 'find'),
    });
    step(
      '129-failed-audit-write-after-the-send-answers-500-and-keeps-the-code',
      requestCode(byEmail()),
      {
        around: refuseWrites(AUDIT_ROWS, {
          action: { $ne: 'admin_user.mycashback_claim_requested' },
        }),
      },
    );
    step('130-unknown-member-is-not-found', requestCode(byEmail(ADDRESS, 7)));
    step('131-disabled-member-is-refused', requestCode(byEmail()), {
      world: memberIs({ disabled: true }),
    });
    step('132-erased-member-is-refused', requestCode(byEmail()), {
      world: memberIs({ anonymized_at: SEEDED_AT }),
    });
    step(
      '133-member-who-asked-for-deletion-is-refused',
      requestCode(byEmail()),
      { world: memberIs({ deletion_requested_at: SEEDED_AT }) },
    );
    step(
      '134-member-of-another-market-is-sent-for-head-office',
      requestCode(byEmail()),
      { world: memberIs({ market: 'VN' }) },
    );
    step(
      '135-member-with-no-market-is-sent-for-head-office',
      requestCode(byEmail()),
      { world: memberIs({}, ['market']) },
    );
    step(
      '136-country-team-is-refused-before-any-read',
      requestCode(byEmail()),
      { as: THAILAND },
    );
    step('137-region-team-is-refused-before-any-read', requestCode(byEmail()), {
      as: REGION,
    });
    step('138-approver-sends-a-code', requestCode(byEmail()), { as: APPROVER });
    step('139-support-is-refused-by-role', requestCode(byEmail()), {
      as: SUPPORT,
    });
    step(
      '140-custom-role-holding-withdraw-approve-sends-a-code',
      requestCode(byEmail()),
      { as: CUSTOM(['withdraw:approve']) },
    );
    step(
      '141-custom-role-without-withdraw-approve-is-refused',
      requestCode(byEmail()),
      { as: CUSTOM(['users:read']) },
    );
    step('142-missing-subject-is-refused', requestCode(byEmail()), {
      as: NO_SUBJECT,
    });
    step(
      '143-member-id-that-is-not-an-id-is-refused',
      requestCode({ ...byEmail(), userId: 'not-an-object-id' }),
    );
    step(
      '144-unknown-channel-is-refused',
      requestCode({ ...byEmail(), channel: 'sms' }),
    );
    step('145-empty-target-is-refused', requestCode(byEmail('')));
    step(
      '146-target-of-321-characters-is-refused',
      requestCode(byEmail(`${'a'.repeat(309)}@example.inv`)),
    );
    step(
      '147-unknown-field-is-refused',
      requestCode({ ...byEmail(), market: 'TH' }),
    );

    // ============================================================= verify

    const liveCode = codes(code(1));
    step(
      '200-email-verify-links-the-account',
      verifyCode(withCode(byEmail())),
      { world: liveCode },
    );
    step(
      '201-links-new-keeps-own-and-refuses-taken-accounts',
      verifyCode(withCode(byEmail())),
      {
        world: (now) => ({
          members: [
            memberRow(MEMBER, { mycashback_linked_ids: [accountId(2)] }),
            memberRow(OTHER_MEMBER, { mycashback_linked_ids: [accountId(3)] }),
          ],
          accounts: [accountRow(1), accountRow(2), accountRow(3)],
          codes: [codeRow(1, now)],
        }),
      },
    );
    step(
      '202-members-other-links-are-kept-and-the-release-stamp-cleared',
      verifyCode(withCode(byEmail())),
      {
        world: (now) => ({
          ...baseWorld(),
          members: [
            memberRow(MEMBER, {
              mycashback_linked_ids: [accountId(8)],
              mycashback_link_released_at: SEEDED_AT,
              mycashback_linked_by: 'member',
            }),
            memberRow(OTHER_MEMBER),
          ],
          codes: [codeRow(1, now)],
        }),
      },
    );
    step(
      '203-phone-verify-links-both-stored-forms',
      verifyCode(withCode(byPhone())),
      {
        world: (now) => ({
          ...baseWorld(),
          accounts: [
            accountRow(1, { phoneNumber: NATIONAL_PHONE }),
            accountRow(2, { phoneNumber: E164_PHONE }),
          ],
          codes: [codeRow(1, now, { channel: 'phone', target: E164_PHONE })],
        }),
      },
    );
    step(
      '204-phone-account-whose-address-changed-is-no-active-code',
      verifyCode(withCode(byPhone())),
      {
        world: (now) => ({
          ...baseWorld(),
          accounts: [
            accountRow(1, {
              phoneNumber: NATIONAL_PHONE,
              email: OTHER_ADDRESS,
            }),
          ],
          codes: [codeRow(1, now, { channel: 'phone', target: E164_PHONE })],
        }),
      },
    );
    step(
      '205-email-code-mailed-to-another-address-is-no-active-code',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { deliveryEmail: OTHER_ADDRESS })) },
    );
    step('206-no-code-is-no-active-code', verifyCode(withCode(byEmail())));
    step(
      '207-another-members-code-is-not-the-members',
      verifyCode(withCode(byEmail())),
      { world: codes(code(2, { userId: memberId(OTHER_MEMBER) })) },
    );
    step(
      '208-code-for-another-address-is-not-this-addresses',
      verifyCode(withCode(byEmail())),
      {
        world: codes(
          code(1, { target: OTHER_ADDRESS, deliveryEmail: OTHER_ADDRESS }),
        ),
      },
    );
    step(
      '209-code-stored-under-the-phone-channel-is-not-the-emails',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { channel: 'phone' })) },
    );
    step(
      '210-expired-code-is-no-active-code',
      verifyCode(withCode(byEmail())),
      { world: codes((now) => codeRow(1, now, { expiresAt: at(now, 0, -1) })) },
    );
    step(
      '211-code-that-expires-at-this-very-moment-still-links',
      verifyCode(withCode(byEmail())),
      { world: codes((now) => codeRow(1, now, { expiresAt: at(now, 0) })) },
    );
    step(
      '212-verified-code-is-no-active-code',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { verified: true })) },
    );
    step(
      '213-consumed-code-is-no-active-code',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { otpHash: 'consumed' })) },
    );
    step(
      '214-code-at-the-attempt-limit-is-refused-and-not-counted',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { attempts: 5 })) },
    );
    step(
      '215-wrong-code-counts-an-attempt',
      verifyCode(withCode(byEmail(), WRONG_CODE)),
      { world: liveCode },
    );
    step(
      '216-wrong-code-at-four-attempts-counts-the-fifth',
      verifyCode(withCode(byEmail(), WRONG_CODE)),
      { world: codes(code(1, { attempts: 4 })) },
    );
    step(
      '217-right-code-at-four-attempts-links',
      verifyCode(withCode(byEmail())),
      { world: codes(code(1, { attempts: 4 })) },
    );
    step(
      '218-no-account-left-to-link-spends-the-code',
      verifyCode(withCode(byEmail())),
      {
        world: (now) => ({
          ...baseWorld(),
          accounts: [accountRow(1, { banned: true })],
          codes: [codeRow(1, now)],
        }),
      },
    );
    step(
      '219-twenty-one-accounts-on-the-address-are-refused',
      verifyCode(withCode(byEmail())),
      {
        world: (now) => ({
          ...baseWorld(),
          accounts: Array.from({ length: 21 }, (_, i) => accountRow(i + 1)),
          codes: [codeRow(1, now)],
        }),
      },
    );
    step(
      '220-padded-address-in-capitals-links-the-account',
      verifyCode(withCode(byEmail(' CLAIM-ONE@example.invalid  '))),
      { world: liveCode },
    );
    step(
      '221-member-disabled-before-the-transaction-is-refused-and-the-code-kept',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: atSeam(
          (c) => c,
          'startSession',
          (s) =>
            s
              .collection(USERS)
              .updateOne(
                { _id: memberId(MEMBER) },
                { $set: { disabled: true } },
              ),
        ),
      },
    );
    step(
      '222-member-erased-before-the-transaction-is-refused-and-the-code-kept',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: atSeam(
          (c) => c,
          'startSession',
          (s) =>
            s
              .collection(USERS)
              .updateOne(
                { _id: memberId(MEMBER) },
                { $set: { anonymized_at: SEEDED_AT } },
              ),
        ),
      },
    );
    step(
      '223-member-asking-for-deletion-before-the-transaction-is-refused',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: atSeam(
          (c) => c,
          'startSession',
          (s) =>
            s
              .collection(USERS)
              .updateOne(
                { _id: memberId(MEMBER) },
                { $set: { deletion_requested_at: SEEDED_AT } },
              ),
        ),
      },
    );
    step(
      '224-rival-taking-the-account-at-the-link-write',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: beforeSent(User.name, 'updateOne', (s) =>
          s
            .collection(USERS)
            .insertOne(memberRow(3, { mycashback_linked_ids: [accountId(1)] })),
        ),
      },
    );
    step(
      '225-audit-write-refused-rolls-the-link-and-the-code-back',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: refuseWrites(AUDIT_ROWS, {
          action: { $ne: 'admin_user.mycashback_linked' },
        }),
      },
    );
    step(
      '226-link-write-refused-answers-500-and-keeps-the-code',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: refuseWrites(USERS, {
          mycashback_linked_by: { $exists: false },
        }),
      },
    );
    step(
      '227-code-spend-refused-rolls-the-link-back',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: refuseWrites(OTPS, { verified: { $ne: true } }),
      },
    );
    step(
      '228-attempt-count-refused-answers-500',
      verifyCode(withCode(byEmail(), WRONG_CODE)),
      {
        world: liveCode,
        around: refuseWrites(OTPS, { attempts: { $lt: 1 } }),
      },
    );
    step(
      '229-failed-account-read-answers-500-and-keeps-the-code',
      verifyCode(withCode(byEmail())),
      {
        world: liveCode,
        around: failOn({ name: UserMyCashback.name }, 'find'),
      },
    );
    step(
      '230-unknown-member-is-not-found-before-the-code-is-read',
      verifyCode(withCode(byEmail(ADDRESS, 7))),
      { world: liveCode },
    );
    step(
      '231-disabled-member-is-refused-before-the-code-is-read',
      verifyCode(withCode(byEmail())),
      {
        world: (now) => ({
          ...memberIs({ disabled: true })(),
          codes: [codeRow(1, now)],
        }),
      },
    );
    step(
      '232-country-team-is-refused-before-any-read',
      verifyCode(withCode(byEmail())),
      { world: liveCode, as: THAILAND },
    );
    step('233-support-is-refused-by-role', verifyCode(withCode(byEmail())), {
      world: liveCode,
      as: SUPPORT,
    });
    step('234-approver-links-the-account', verifyCode(withCode(byEmail())), {
      world: liveCode,
      as: APPROVER,
    });
    step(
      '235-code-of-five-digits-is-refused',
      verifyCode(withCode(byEmail(), '12345')),
      { world: liveCode },
    );
    step(
      '236-code-with-a-letter-is-refused',
      verifyCode(withCode(byEmail(), '12345a')),
      { world: liveCode },
    );
    step('237-no-code-field-is-refused', verifyCode(byEmail()), {
      world: liveCode,
    });
    step(
      '238-email-target-that-is-no-address-is-refused-before-the-code-is-read',
      verifyCode(withCode(byEmail('claim-one-at-example'))),
      { world: liveCode },
    );
    step('239-missing-subject-is-refused', verifyCode(withCode(byEmail())), {
      world: liveCode,
      as: NO_SUBJECT,
    });
  },
);
