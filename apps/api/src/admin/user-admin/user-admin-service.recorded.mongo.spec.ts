import { createHmac } from 'node:crypto';

import { HttpException, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { Document, Types } from 'mongoose';

import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';

import type { AdminActor } from '../activity/admin-activity.actor';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { AdminRoleService } from '../roles/admin-role.service';
import { permissionsForAdminRole } from '../roles/built-in-admin-roles';
import {
  HQ_ACCESS,
  resolveAccessFromUser,
  type AdminGeoAccess,
  type AdminRegionRecord,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  SEEDED_AT,
  stepClock,
  useIdentityApp,
  withInstalled,
  type Install,
} from '../testing/admin-identity-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from './admin-accounts.mongo.adapter';
import { AdminLoginLockout } from './admin-login-lockout';
import { UserAdmin, UserAdminSchema } from './schemas/user-admin.schema';
import { UserAdminService } from './user-admin-service';

/**
 * #6402 Part 14, PR A (the Plan's Part 13b): what `UserAdminService`
 * answers and writes, recorded on today's code before Part 14 moves its 14
 * `UserAdmin` calls and the `changeOwnPassword` transaction behind the admin
 * accounts port. Each step records one service call (`recordedServiceCalls`
 * through the identity kit): the call, what it answered or threw, and the
 * effects (the commands in order with their transaction, every command as
 * its whole wire text, the row changes of the admin and audit collections,
 * every log line, the stand-ins' calls and the failures and rival writes a
 * step injected).
 *
 * WHAT IS ALREADY PINNED ELSEWHERE. The 15th call of the Part, the admin
 * label read of `GET /admin/rejection-reasons/mapped`, and the route of
 * `findByEmail` (`POST /admin/session/mcp/exchange`) are recorded by #6874
 * (`rejection-reasons-admin.recorded.mongo.spec.ts` steps 200 to 209,
 * `admin-session.recorded.mongo.spec.ts` steps 407 to 411). The sign-in
 * route's lockout is `admin-login-lockout.recorded.mongo.spec.ts`. Here
 * `findByEmail` is recorded once more as a service call, for its answer.
 * The five methods no route calls (`create`, `findAll`, `findOne`, `update`
 * and `remove`) are recorded as service calls too: their calls move as well.
 *
 * THE APP. `AdminAccountsRecordedModule` holds the real service, the real
 * audit service and the real JWT service on the real models. The sign-in
 * lockout, the scope service and the role service are stand-ins: their
 * calls are recorded with what the service passed (the admin row the scope
 * read receives, as given), and they answer with the real rules
 * (`resolveAccessFromUser` over fixed regions, `permissionsForAdminRole`).
 *
 * THE ANSWERS KEEP THEIR TYPES. An answer is written with every ObjectId as
 * `{ "$oid": ... }` and every Date as `{ "$date": ... }`, so an id or a date
 * that comes back as text fails the replay; a Mongoose document is written as
 * its `toObject()`.
 *
 * THE SECRETS. No password, password hash or signed token is written to a
 * recording. A call is recorded with labels (`<password A>`), never with the
 * synthetic values it passes. Every other such value is written as a marker,
 * and only after this file checked it:
 * - a bcrypt hash is written `<bcrypt, cost NN, of password X>` only when
 *   `bcrypt.compareSync` accepts that synthetic password for it;
 * - a signed token is written as its header and claims only when its HS256
 *   signature is the recorded secret's (the identity kit pins the secret).
 * A value of either shape that is not marked fails the step before anything
 * is written.
 *
 * THE CLOCK. Every step sets its clock (12:00 on 15 Nov 2099 in Bangkok plus
 * its number in minutes) before it stores its rows.
 *
 * THE DECOYS. Every read and write a step reaches has a row that differs in
 * one predicate alone, stored BEFORE the row the call should find, so a call
 * that lost that predicate meets the decoy first (natural order) and an
 * answer or a row changes. Admin 1 is the twin of admin 2 (the target): the
 * same name, role, generation and scope, another id and email, and a hash of
 * another password (C), so a read that lost its `_id` or `email` clause
 * answers the twin, whose password the presented one does not match. A
 * write that lost its `_id` clause changes the twin. Where a read feeds the
 * caller only a field the twin shares, the twin there holds another value
 * (another name in 401, another role in 1001), so that read losing its `_id`
 * clause changes the audit row.
 *
 * THE ADMIN WITHOUT AN EMAIL. The two email reads (sign-in and the MCP
 * lookup) also meet admin 6: an admin stored without an email, with its own
 * id and the target's name, role, generation and scope, first both in stored
 * order and in the email index (a missing email sorts before any text). On
 * the test server a read whose email clause also matched a missing email
 * (`$exists: false`, or `$in` with null) reached admin 6 first: in 116 and
 * 206 the email is the target's and admin 6 holds a hash of password C, so
 * such a sign-in is refused and such a lookup answers admin 6. A store that
 * read such a filter's clauses one at a time, the target's first, would pass
 * over admin 6 there, so in 117 and 207 the email matches no admin and admin
 * 6 is the only row such a read finds, in any order: such a lookup answers
 * it, and in 117 admin 6 holds a hash of the password given, so such a
 * sign-in succeeds as admin 6.
 *
 * GUARDS AND ORDER. Admin 3 stored between a read that found nothing and the
 * write after it (414, 1011) shows the read's own refusal, which the write's
 * `!updated` check would otherwise hide. Where two refusals hold at once, the
 * first one answers: the same over-long password twice is refused as the
 * same password (528), the lockout refuses before any read (111), and a name
 * of the wrong length before the profile read (402, 405).
 *
 * THE MISSING FIELDS. A hydrated read gives a row the schema's defaults
 * (`role` viewer, `session_version` 0) and casts: steps store admins without
 * `role`, `session_version`, `scope`, `email`, `username` or `password`, or
 * with them null or of another type, and record what each call answers and
 * writes. The generation's compare-and-set has two filter shapes, and each
 * has its own missing-field rows. The zero shape (the read found 0 or no
 * valid generation) matches `session_version: 0` or a missing field: step
 * 503 matches through the missing field alone (and the `$inc` creates it),
 * 502 through the stored 0 alone, and 507 stores null, which neither branch
 * matches. The exact shape (the read found N of 1 or more) matches
 * `session_version: N` alone, so the row can lack the field only if a rival
 * takes it away between the read and the write: the read finds 3, then a
 * rival removes the target's generation (529) or sets it to null (530), and
 * the write matches neither row.
 *
 * THE TRANSACTION. `changeOwnPassword` writes the password and the
 * generation, then the audit row, in one transaction. Steps 504 to 509, 512,
 * 529 and 530 refuse at the account write and nothing commits; 522 and 523
 * fail the audit write after the account write, and the password and
 * generation stay as they were; 524 kills the session after the audit write,
 * so the commit fails once and the whole change runs again and commits once.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The synthetic passwords; a recording names only the label. */
const PASSWORDS = {
  A: 'Synthetic-Pass-14-A',
  B: 'Synthetic-Pass-14-B',
  C: 'Synthetic-Pass-14-C',
  /** Exactly 72 UTF-8 bytes, bcrypt's limit. */
  D72: `Synthetic-Pass-14-D-${'d'.repeat(52)}`,
} as const;

/** 73 UTF-8 bytes: one over bcrypt's limit. */
const OVER_LIMIT = `${PASSWORDS.D72}e`;

/** The seeded hashes (cost 4, a fresh salt per run; written as markers). */
const HASH = {
  A: bcrypt.hashSync(PASSWORDS.A, 4),
  C: bcrypt.hashSync(PASSWORDS.C, 4),
  D72: bcrypt.hashSync(PASSWORDS.D72, 4),
};

/** What a call's arguments are written as, in place of each secret. */
const LABELS = new Map<string, string>([
  [PASSWORDS.A, '<password A>'],
  [PASSWORDS.B, '<password B>'],
  [PASSWORDS.C, '<password C>'],
  [PASSWORDS.D72, '<password D72, 72 bytes>'],
  [OVER_LIMIT, '<password D72 and one more byte, 73 bytes>'],
]);
const label = (password: string) => LABELS.get(password) ?? password;

/** A fixed, synthetic id: `14a` marks Part 14, then a group and a counter. */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `14a${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();
/** An id below every stored one: a read that widened by `_id` would find a row. */
const UNKNOWN_ID = '000000000000000000000e14';

// --- markers ---

const BCRYPT_HASH = /\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g;
const bcryptMarkers = new Map<string, string>();

/** A bcrypt hash as its marker, when one synthetic password matches it. */
function bcryptMarker(hash: string): string {
  const known = bcryptMarkers.get(hash);
  if (known) return known;
  for (const [name, password] of Object.entries(PASSWORDS)) {
    if (bcrypt.compareSync(password, hash)) {
      const marker = `<bcrypt, cost ${hash.slice(4, 6)}, of password ${name}>`;
      bcryptMarkers.set(hash, marker);
      return marker;
    }
  }
  return hash;
}

/** The secret the identity kit pins `JWT_ADMIN_SECRET` to for every step. */
const RECORDED_SECRET = 'recorded-secret';

/** Three base64url parts, the first two starting with `{"`: a compact token. */
const TOKEN = /eyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+/g;

/** A signed token as its header and claims, when the recorded secret signed it. */
function tokenMarker(token: string): string {
  const [head, body, signature] = token.split('.');
  const headText = Buffer.from(head, 'base64url').toString('utf8');
  const bodyText = Buffer.from(body, 'base64url').toString('utf8');
  const canonical = (text: string, part: string) =>
    Buffer.from(text, 'utf8').toString('base64url') === part;
  if (!canonical(headText, head) || !canonical(bodyText, body)) return token;
  const expected = createHmac('sha256', RECORDED_SECRET)
    .update(`${head}.${body}`)
    .digest('base64url');
  return signature === expected
    ? `<token signed with the recorded secret ${headText}.${bodyText}>`
    : token;
}

/**
 * A transaction the driver runs again starts with the server's last cluster
 * time (`readConcern.afterClusterTime`), which differs on every run: the
 * field stays and its value is a marker (lesson 2026-11-21, #6866).
 */
const CLUSTER_TIME =
  /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g;

/** What may not reach a recording unmarked: a long hex run, a bcrypt prefix, a token. */
const UNMARKED = /[0-9a-f]{32,}|\$2[aby]\$|eyJ[A-Za-z0-9_-]*\.eyJ/;

function markText(text: string): string {
  const out = text
    .replace(CLUSTER_TIME, '"afterClusterTime":"<server cluster time>"')
    .replace(BCRYPT_HASH, bcryptMarker)
    .replace(TOKEN, tokenMarker);
  if (UNMARKED.test(out)) {
    throw new Error(
      'A secret-shaped value this file did not verify would reach the recording.',
    );
  }
  return out;
}

/** Every string inside `value` (keys included) with its secrets marked. */
function marked(value: unknown): unknown {
  if (typeof value === 'string') return markText(value);
  if (Array.isArray(value)) return value.map(marked);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[markText(key)] = marked(inner);
    }
    return out;
  }
  return value;
}

/**
 * `value` as a recording keeps an answer: every ObjectId as `{ $oid }`, every
 * Date as `{ $date }`, a Mongoose document as its `toObject()`, the rest as
 * it is. An id or a date that comes back as text then reads differently.
 */
function typed(value: unknown): unknown {
  if (isSession(value)) return '<the transaction session>';
  if (value instanceof Document) return typed(value.toObject());
  if (value instanceof Date) return { $date: value.toISOString() };
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return { $oid: (value as Types.ObjectId).toHexString() };
  }
  if (Array.isArray(value)) return value.map(typed);
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = typed(inner);
    }
    return out;
  }
  return value;
}

// --- stand-ins ---

const REGIONS: AdminRegionRecord[] = [
  { slug: 'north', label: 'North (synthetic)', countryCodes: ['VN'] },
  {
    slug: 'sea',
    label: 'Southeast Asia (synthetic)',
    countryCodes: ['TH', 'VN', 'PH'],
  },
];

const standInCalls: Row[] = [];
let reserveFailure: unknown = undefined;

const lockoutStandIn = {
  async reserveAttempt(email: unknown, clientKey: unknown): Promise<void> {
    standInCalls.push({
      standIn: 'AdminLoginLockout.reserveAttempt',
      email: typed(email),
      clientKey,
    });
    if (reserveFailure !== undefined) throw reserveFailure;
  },
  async recordSuccess(email: unknown, clientKey: unknown): Promise<void> {
    standInCalls.push({
      standIn: 'AdminLoginLockout.recordSuccess',
      email: typed(email),
      clientKey,
    });
  },
};

const scopeStandIn = {
  async resolveFromUser(
    user: { scope?: unknown } | null | undefined,
  ): Promise<AdminGeoAccess> {
    standInCalls.push({
      standIn: 'AdminScopeService.resolveFromUser',
      user: typed(user),
    });
    return resolveAccessFromUser(user, REGIONS);
  },
  async listRegions(): Promise<AdminRegionRecord[]> {
    standInCalls.push({ standIn: 'AdminScopeService.listRegions' });
    return REGIONS.map((region) => ({
      ...region,
      countryCodes: [...region.countryCodes],
    }));
  },
};

const rolesStandIn = {
  async permissionsForRole(role: string | null | undefined): Promise<string[]> {
    standInCalls.push({ standIn: 'AdminRoleService.permissionsForRole', role });
    return permissionsForAdminRole(role);
  },
};

@Module({
  imports: [
    JwtModule.register({}),
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  providers: [
    UserAdminService,
    // #6402 Part 14 PR B: the service's admin accounts port and transaction port.
    ADMIN_ACCOUNTS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    { provide: AdminLoginLockout, useValue: lockoutStandIn },
    { provide: AdminScopeService, useValue: scopeStandIn },
    { provide: AdminRoleService, useValue: rolesStandIn },
  ],
})
class AdminAccountsRecordedModule {}

// --- rows ---

/** A stored row with `keys` left out (a legacy row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * Admin `n`: a superadmin at head office, generation 3, with a hash of
 * password C unless `row` says otherwise.
 */
function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: HASH.C,
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

/**
 * The twin (admin 1, stored before the target) and the target (admin 2, with
 * a hash of password A): the same name, role, generation and scope. `twin`
 * and `target` change either for one step; a key set to undefined is left
 * out.
 */
function pair(target: Row = {}, twin: Row = {}): Row[] {
  const strip = (row: Row) =>
    without(
      row,
      ...Object.entries(row)
        .filter(([, value]) => value === undefined)
        .map(([key]) => key),
    );
  return [
    strip(
      adminRow(1, {
        username: 'Synthetic Admin 2',
        email: 'admin-2-twin@example.invalid',
        ...twin,
      }),
    ),
    strip(adminRow(2, { password: HASH.A, ...target })),
  ];
}

/**
 * Admin 6, a legacy admin stored without an email: its own id, the bcrypt
 * `hash` as its password, and the target's name, role, generation and scope.
 * The key is left out, not set to undefined (the driver stores an undefined
 * key as null: lesson 2026-11-21, #6404). The kit stores a step's rows with
 * the driver's own insert, so no Mongoose default or required-field check
 * touches it; the email index is unique and not sparse, so one such row fits.
 */
function emaillessAdmin(hash: string): Row {
  return without(
    adminRow(6, { username: 'Synthetic Admin 2', password: hash }),
    'email',
  );
}

// --- what a call answered ---

const scrub = (text: string) =>
  text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');

/** What a call answered, or the error it threw, as a recording keeps it. */
async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const answer = await run();
    return marked(
      JSON.parse(JSON.stringify({ answered: typed(answer) ?? null })),
    );
  } catch (error) {
    if (error instanceof HttpException) {
      return marked({
        threw: error.name,
        status: error.getStatus(),
        response: error.getResponse(),
      });
    }
    const failure = error as Error & { code?: unknown };
    return marked({
      threw: failure?.name ?? typeof error,
      message: scrub(String(failure?.message ?? error)),
      ...(failure?.code === undefined ? {} : { code: failure.code }),
    });
  }
}

/** A session in a recorded call's arguments, which JSON cannot hold. */
function isSession(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { constructor?: { name?: string } }).constructor?.name ===
      'ClientSession'
  );
}

const safeArgs = (args: unknown[]): unknown =>
  JSON.parse(
    JSON.stringify(typed(args), (_key, value: unknown) =>
      isSession(value) ? '<the transaction session>' : value,
    ),
  );

// --- the spec ---

/** Admin 2 acting on their own account (the profile and password routes). */
const SELF: AdminActor = { id: hex(2), label: 'admin-2@example.invalid' };
/** A head-office superadmin managing other accounts. */
const MANAGER: AdminActor = {
  id: 'synthetic-manager-14',
  label: 'manager@example.invalid',
  role: 'superadmin',
};
const COUNTRY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const REGION_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'PH'],
};
const CLIENT = '203.0.113.14';

describeLocalMongo(
  'admin accounts: sign-in, profile, own password and the roster calls, recorded on real MongoDB (#6402 Part 14)',
  () => {
    let service: UserAdminService;
    const injected: Row[] = [];

    /** The stand-ins' calls in the order made. */
    const standIns: EffectSource = {
      begin: () => {
        standInCalls.length = 0;
      },
      end: () => standInCalls.splice(0),
    };

    /** The failures and hooks a step installed, in the order they fired. */
    const injections: EffectSource = {
      begin: () => {
        injected.length = 0;
      },
      end: () => injected.splice(0),
    };

    const app = useIdentityApp('admin-accounts', baseMongoUri!, {
      module: AdminAccountsRecordedModule,
      guards: [],
      caller: {},
      recorded: (collectionOf) =>
        [UserAdmin, AdminActivityEvent].map((model) =>
          collectionOf(model.name),
        ),
      seeds: () => ({}),
      effects: { standIns, injected: injections },
      transform: marked,
    });

    beforeAll(() => {
      service = app.app().get(UserAdminService);
    });

    const model = (name: string) =>
      app.connection().model(name) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;

    /** The nth call of `name.method` (a query) fails when it runs; nothing is sent. */
    const failQuery =
      (name: string, method: string, nth = 1): Install =>
      () => {
        const target = model(name);
        const original = target[method].bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, method).mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = original(...args) as { exec: () => Promise<unknown> };
          seen += 1;
          if (seen === nth) {
            injected.push({
              failed: `${name}.${method}`,
              nth,
              call: safeArgs(args),
            });
            query.exec = () => Promise.reject(new Error('mongo down'));
          }
          return query;
        }) as never);
        return () => spy.mockRestore();
      };

    /**
     * Once the nth call of `name.method` (a query) has answered, `rival`
     * writes through the second connection before the code reads the answer.
     */
    const afterQuery =
      (
        name: string,
        method: string,
        nth: number,
        rivalLabel: string,
        rival: () => Promise<unknown>,
      ): Install =>
      () => {
        const target = model(name);
        const original = target[method].bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, method).mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = original(...args) as { exec: () => Promise<unknown> };
          seen += 1;
          if (seen === nth) {
            const exec = query.exec.bind(query);
            query.exec = async () => {
              const answer = await exec();
              injected.push({
                rival: rivalLabel,
                after: `${name}.${method}`,
                nth,
              });
              await rival();
              return answer;
            };
          }
          return query;
        }) as never);
        return () => spy.mockRestore();
      };

    /** The nth `create` of `name` rejects as a store that is down; nothing is sent. */
    const failCreate =
      (name: string, nth = 1): Install =>
      () => {
        const target = model(name);
        const original = target.create.bind(target);
        let seen = 0;
        const spy = jest.spyOn(target, 'create').mockImplementation(((
          ...args: unknown[]
        ) => {
          seen += 1;
          if (seen !== nth) return original(...args);
          injected.push({
            failed: `${name}.create`,
            nth,
            call: safeArgs(args),
          });
          return Promise.reject(new Error('mongo down'));
        }) as never);
        return () => spy.mockRestore();
      };

    /**
     * The first `create` of `name` runs and writes, then throws: the row was
     * really written with the call's session before the failure.
     */
    const writeThenThrow =
      (name: string): Install =>
      () => {
        const target = model(name);
        const original = target.create.bind(target);
        let thrown = false;
        const spy = jest.spyOn(target, 'create').mockImplementation((async (
          ...args: unknown[]
        ) => {
          const written = await original(...args);
          if (thrown) return written;
          thrown = true;
          injected.push({ threwAfterWrite: `${name}.create` });
          throw new Error('mongo down after the write');
        }) as never);
        return () => spy.mockRestore();
      };

    /**
     * After the first `create` of `name` has written in a transaction, the
     * server kills that session, so the commit fails once (the server aborted
     * the transaction) and the driver runs the transaction again.
     */
    const killSessionAfterCreate =
      (name: string): Install =>
      () => {
        const target = model(name);
        const original = target.create.bind(target);
        let killed = false;
        const spy = jest.spyOn(target, 'create').mockImplementation((async (
          ...args: unknown[]
        ) => {
          const written = await original(...args);
          const session = (args[1] as { session?: { id?: unknown } })?.session;
          if (!killed && session?.id) {
            killed = true;
            injected.push({ killedSessionAfter: `${name}.create` });
            await app
              .side()
              .db!.admin()
              .command({ killSessions: [session.id] });
          }
          return written;
        }) as never);
        return () => spy.mockRestore();
      };

    /** A write to the admin rows through the second connection, as a rival's. */
    const rivalAdminWrite =
      (n: number, update: Row) => async (): Promise<unknown> =>
        app
          .side()
          .collection(app.collectionOf(UserAdmin.name))
          .updateOne({ _id: adminId(n) }, update);

    type StepPlan = {
      /** The admin rows, stored in this order. */
      admins?: (at: Date) => Row[];
      installs?: Install[];
      /** The lockout's reservation rejects with this. */
      reserveFails?: unknown;
    };

    /**
     * One recorded call. The clock is set before the rows are stored; the
     * stand-ins are planned for this step only.
     */
    const step = (
      name: string,
      call: Row,
      run: () => Promise<unknown>,
      plan: StepPlan = {},
    ) => {
      app.callStep(name, call, () => outcome(run), {
        world: (collectionOf) => {
          const at = stepClock(name);
          jest.setSystemTime(at);
          return {
            [collectionOf(UserAdmin.name)]: plan.admins?.(at) ?? [],
            [collectionOf(AdminActivityEvent.name)]: [],
          };
        },
        around: async (go) => {
          reserveFailure = plan.reserveFails;
          try {
            await withInstalled(...(plan.installs ?? []))(go);
          } finally {
            reserveFailure = undefined;
          }
        },
      });
    };

    const pairWorld =
      (target: Row = {}, twin: Row = {}) =>
      (): Row[] =>
        pair(target, twin);

    /** Admin 6, without an email, stored before the twin and the target. */
    const emaillessFirstWorld = (hash: string) => (): Row[] => [
      emaillessAdmin(hash),
      ...pair(),
    ];

    // --- sign-in ---

    const login = (
      name: string,
      args: {
        email?: unknown;
        password?: string;
        rememberMe?: boolean;
        clientKey?: string | null;
      },
      plan: StepPlan = {},
    ) => {
      const email = args.email ?? 'admin-2@example.invalid';
      const password = args.password ?? PASSWORDS.A;
      const clientKey = args.clientKey === undefined ? CLIENT : args.clientKey;
      const dto = {
        email: email as string,
        password,
        ...(args.rememberMe === undefined
          ? {}
          : { rememberMe: args.rememberMe }),
      };
      step(
        name,
        {
          service: 'UserAdminService',
          method: 'login',
          email: typed(email),
          password: label(password),
          rememberMe: args.rememberMe ?? '<absent>',
          clientKey: clientKey ?? '<absent: the default>',
        },
        () =>
          clientKey === null
            ? service.login(dto)
            : service.login(dto, clientKey),
        { admins: pairWorld(), ...plan },
      );
    };

    describe('login', () => {
      // The twin is stored first with a hash of password C: a read that lost
      // its `email` clause answers the twin, and password A fails on it.
      login(
        '101-the-right-password-signs-in-and-answers-the-admin-without-its-hash',
        {},
      );

      login('102-remember-me-signs-a-thirty-day-token', { rememberMe: true });

      login('103-remember-me-false-signs-a-seven-day-token', {
        rememberMe: false,
      });

      login('104-a-wrong-password-is-refused-with-the-generic-answer', {
        password: PASSWORDS.C,
      });

      login('105-an-unknown-email-is-refused-with-the-same-answer', {
        email: 'nobody@example.invalid',
      });

      // Stored in lower case; the read matches the email exactly.
      login('106-an-email-in-another-case-is-not-matched', {
        email: 'Admin-2@Example.Invalid',
      });

      // Mongoose fills the schema defaults on a hydrated read: the token and
      // the answer carry `role` viewer and generation 0.
      login(
        '107-an-admin-stored-without-a-role-a-generation-or-a-scope-signs-in-at-the-defaults',
        {},
        {
          admins: pairWorld({
            role: undefined,
            session_version: undefined,
            scope: undefined,
          }),
        },
      );

      // A generation stored as text is cast to a number on the read.
      login(
        '108-a-generation-stored-as-text-signs-in-as-a-number',
        {},
        { admins: pairWorld({ session_version: '4' }) },
      );

      // A null role is kept (no default) and ranks as a viewer.
      login(
        '109-a-null-role-and-a-null-generation-are-kept-and-the-token-says-zero',
        {},
        { admins: pairWorld({ role: null, session_version: null }) },
      );

      login(
        '110-a-region-admin-answers-its-region-and-countries',
        {},
        {
          admins: pairWorld({
            role: 'admin',
            scope: { kind: 'region', regionIds: ['sea'] },
          }),
        },
      );

      login(
        '111-the-lockout-refuses-before-any-read',
        {},
        {
          reserveFails: new HttpException(
            { statusCode: 429, message: 'Too many attempts' },
            429,
          ),
        },
      );

      login(
        '112-the-admin-read-fails-and-no-success-is-recorded',
        {},
        { installs: [failQuery(UserAdmin.name, 'findOne', 1)] },
      );

      // `String()` turns a one-element list into its text, so it matches.
      login('113-an-email-given-as-a-one-element-list-is-read-as-its-text', {
        email: ['admin-2@example.invalid'],
      });

      login(
        '114-an-admin-stored-without-a-password-fails-the-compare',
        {},
        { admins: pairWorld({ password: undefined }) },
      );

      login('115-with-no-client-key-the-lockout-is-keyed-to-the-default', {
        clientKey: null,
      });

      // Admin 6, stored first, has no email and a hash of password C: a read
      // whose email clause also matched a missing email, and reached admin 6
      // first, would answer it, and password A fails on it.
      login(
        '116-an-admin-stored-first-without-an-email-is-passed-over-and-admin-2-signs-in',
        {},
        { admins: emaillessFirstWorld(HASH.C) },
      );

      // The email matches no admin, and admin 6 (no email) holds a hash of the
      // password given: a read that also matched a missing email would find
      // admin 6 alone and sign in as it, in whatever order it read.
      login(
        '117-an-unknown-email-is-refused-though-an-admin-without-an-email-has-that-password',
        { email: 'nobody@example.invalid' },
        { admins: emaillessFirstWorld(HASH.A) },
      );
    });

    // --- the admin by email (MCP exchange) ---

    const byEmail = (name: string, email: string, plan: StepPlan = {}) =>
      step(
        name,
        { service: 'UserAdminService', method: 'findByEmail', email },
        () => service.findByEmail(email),
        { admins: pairWorld(), ...plan },
      );

    describe('findByEmail', () => {
      byEmail(
        '201-an-exact-email-answers-the-admin-without-its-hash',
        'admin-2@example.invalid',
      );
      byEmail('202-an-unknown-email-answers-null', 'nobody@example.invalid');
      byEmail(
        '203-an-email-in-another-case-answers-null',
        'ADMIN-2@example.invalid',
      );
      byEmail(
        '204-an-admin-stored-without-a-role-or-a-generation-answers-the-defaults',
        'admin-2@example.invalid',
        {
          admins: pairWorld({ role: undefined, session_version: undefined }),
        },
      );
      byEmail('205-the-read-fails', 'admin-2@example.invalid', {
        installs: [failQuery(UserAdmin.name, 'findOne', 1)],
      });
      // Admin 6, stored first, has no email: a read whose email clause also
      // matched a missing email, and reached admin 6 first, would answer it.
      byEmail(
        '206-an-admin-stored-first-without-an-email-is-passed-over-for-the-exact-email',
        'admin-2@example.invalid',
        { admins: emaillessFirstWorld(HASH.C) },
      );
      // The email matches no admin: such a read would answer admin 6 alone.
      byEmail(
        '207-an-unknown-email-answers-null-though-an-admin-without-an-email-is-stored',
        'nobody@example.invalid',
        { admins: emaillessFirstWorld(HASH.C) },
      );
    });

    // --- the admin by id (GET /admin/profile) ---

    const byId = (name: string, id: string, plan: StepPlan = {}) =>
      step(
        name,
        { service: 'UserAdminService', method: 'findById', id },
        () => service.findById(id),
        { admins: pairWorld(), ...plan },
      );

    describe('findById', () => {
      byId('301-an-id-answers-the-admin-without-its-hash', hex(2));
      byId('302-an-unknown-id-answers-null', UNKNOWN_ID);
      byId('303-a-text-that-is-not-an-id-rejects-before-any-read', 'not-an-id');
      byId(
        '304-an-admin-stored-without-a-role-a-generation-or-a-scope-answers-the-defaults',
        hex(2),
        {
          admins: pairWorld({
            role: undefined,
            session_version: undefined,
            scope: undefined,
          }),
        },
      );
      byId('305-the-read-fails', hex(2), {
        installs: [failQuery(UserAdmin.name, 'findById', 1)],
      });
    });

    // --- the display name (PATCH /admin/profile) ---

    const rename = (
      name: string,
      username: string,
      shown: string,
      plan: StepPlan & { id?: string } = {},
    ) => {
      const id = plan.id ?? hex(2);
      step(
        name,
        {
          service: 'UserAdminService',
          method: 'updateOwnProfile',
          id,
          username: shown,
          actor: SELF,
        },
        () => service.updateOwnProfile(id, username, SELF),
        { admins: pairWorld(), ...plan },
      );
    };

    describe('updateOwnProfile', () => {
      // The twin has another name: a previous read that lost its `_id`
      // clause audits the twin's name.
      rename(
        '401-a-display-name-is-trimmed-written-and-audited-with-the-previous-name',
        '  Renamed Admin  ',
        '  Renamed Admin  ',
        { admins: pairWorld({}, { username: 'Synthetic Admin 1' }) },
      );
      rename(
        '402-a-name-of-one-character-after-trimming-is-refused-before-any-read',
        '  a  ',
        '  a  ',
      );
      rename('403-a-name-of-two-characters-is-written', 'ab', 'ab');
      rename(
        '404-a-name-of-eighty-characters-is-written',
        'n'.repeat(80),
        '<80 times n>',
      );
      rename(
        '405-a-name-of-eighty-one-characters-is-refused-before-any-read',
        'n'.repeat(81),
        '<81 times n>',
      );
      rename(
        '406-an-unknown-admin-is-refused-before-any-write',
        'Renamed Admin',
        'Renamed Admin',
        { id: UNKNOWN_ID },
      );
      rename(
        '407-an-admin-removed-after-the-read-is-refused-and-nothing-is-audited',
        'Renamed Admin',
        'Renamed Admin',
        {
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              'admin 2 is deleted',
              async () =>
                app
                  .side()
                  .collection(app.collectionOf(UserAdmin.name))
                  .deleteOne({ _id: adminId(2) }),
            ),
          ],
        },
      );
      rename('408-the-previous-read-fails', 'Renamed Admin', 'Renamed Admin', {
        installs: [failQuery(UserAdmin.name, 'findById', 1)],
      });
      rename('409-the-name-write-fails', 'Renamed Admin', 'Renamed Admin', {
        installs: [failQuery(UserAdmin.name, 'findByIdAndUpdate', 1)],
      });
      rename(
        '410-the-audit-write-fails-after-the-name-is-written',
        'Renamed Admin',
        'Renamed Admin',
        { installs: [failCreate(AdminActivityEvent.name, 1)] },
      );
      // `$set` creates a field the row lacks.
      rename(
        '411-an-admin-stored-without-a-name-gets-one',
        'Renamed Admin',
        'Renamed Admin',
        { admins: pairWorld({ username: undefined }) },
      );
      // The summary falls back to the new name.
      rename(
        '412-an-admin-stored-without-an-email-is-audited-by-the-new-name',
        'Renamed Admin',
        'Renamed Admin',
        { admins: pairWorld({ email: undefined }) },
      );
      rename(
        '413-a-text-that-is-not-an-id-rejects-before-any-write',
        'Renamed Admin',
        'Renamed Admin',
        { id: 'not-an-id' },
      );
      // Admin 3 is stored between the read (none) and the write: the read's
      // refusal alone stops the write (`!updated` would not).
      rename(
        '414-an-admin-stored-after-the-read-is-refused-before-any-write',
        'Renamed Admin',
        'Renamed Admin',
        {
          id: hex(3),
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              'admin 3 is stored',
              async () =>
                app
                  .side()
                  .collection(app.collectionOf(UserAdmin.name))
                  .insertOne(adminRow(3)),
            ),
          ],
        },
      );
    });

    // --- the own password (POST /admin/change-password) ---

    const changePassword = (
      name: string,
      args: { current?: string; next?: string; id?: string },
      plan: StepPlan = {},
    ) => {
      const id = args.id ?? hex(2);
      const current = args.current ?? PASSWORDS.A;
      const next = args.next ?? PASSWORDS.B;
      step(
        name,
        {
          service: 'UserAdminService',
          method: 'changeOwnPassword',
          id,
          currentPassword: label(current),
          newPassword: label(next),
          actor: SELF,
        },
        () => service.changeOwnPassword(id, current, next, SELF),
        { admins: pairWorld(), ...plan },
      );
    };

    /** Both admins at generation `version` (undefined: stored without one). */
    const atGeneration = (version: unknown) =>
      pairWorld({ session_version: version }, { session_version: version });

    describe('changeOwnPassword', () => {
      changePassword(
        '501-the-current-password-sets-the-new-one-and-moves-the-generation-on',
        {},
      );
      changePassword(
        '502-an-admin-at-generation-zero-is-matched-through-the-stored-zero',
        {},
        { admins: atGeneration(0) },
      );
      // The `$exists: false` branch alone; the `$inc` creates the field.
      changePassword(
        '503-an-admin-stored-with-no-generation-is-matched-and-the-increment-creates-it',
        {},
        { admins: atGeneration(undefined) },
      );
      changePassword(
        '504-a-generation-moved-on-after-the-read-is-refused-and-nothing-commits',
        {},
        {
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              "admin 2's generation moves from 3 to 4",
              rivalAdminWrite(2, { $inc: { session_version: 1 } }),
            ),
          ],
        },
      );
      changePassword(
        '505-at-generation-zero-a-generation-moved-on-after-the-read-is-refused',
        {},
        {
          admins: atGeneration(0),
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              "admin 2's generation moves from 0 to 1",
              rivalAdminWrite(2, { $set: { session_version: 1 } }),
            ),
          ],
        },
      );
      changePassword(
        '506-with-no-generation-a-generation-stored-after-the-read-is-refused',
        {},
        {
          admins: atGeneration(undefined),
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              'admin 2 gets generation 1',
              rivalAdminWrite(2, { $set: { session_version: 1 } }),
            ),
          ],
        },
      );
      // Null is neither the stored 0 nor a missing field.
      changePassword(
        '507-a-generation-stored-as-null-is-refused-and-nothing-commits',
        {},
        { admins: atGeneration(null) },
      );
      changePassword(
        '508-a-fractional-generation-is-refused-and-nothing-commits',
        {},
        { admins: atGeneration(1.5) },
      );
      changePassword(
        '509-a-negative-generation-is-refused-and-nothing-commits',
        {},
        { admins: atGeneration(-1) },
      );
      changePassword(
        '510-generation-one-is-matched-exactly',
        {},
        { admins: atGeneration(1) },
      );
      changePassword(
        '511-the-largest-safe-generation-is-matched-exactly',
        {},
        { admins: atGeneration(Number.MAX_SAFE_INTEGER) },
      );
      changePassword(
        '512-a-generation-past-the-largest-safe-integer-is-refused',
        {},
        { admins: atGeneration(Number.MAX_SAFE_INTEGER + 1) },
      );
      changePassword('514-the-same-password-twice-is-refused-before-any-read', {
        next: PASSWORDS.A,
      });
      changePassword(
        '515-a-current-password-over-seventy-two-bytes-is-refused-before-any-read',
        { current: OVER_LIMIT },
      );
      changePassword(
        '516-a-new-password-over-seventy-two-bytes-is-refused-before-any-read',
        { next: OVER_LIMIT },
      );
      changePassword(
        '517-passwords-of-exactly-seventy-two-bytes-pass-the-length-check',
        { current: PASSWORDS.D72, next: PASSWORDS.B },
        { admins: pairWorld({ password: HASH.D72 }) },
      );
      changePassword('518-an-unknown-admin-is-refused-before-any-session', {
        id: UNKNOWN_ID,
      });
      changePassword(
        '519-a-wrong-current-password-is-refused-before-any-session',
        { current: PASSWORDS.C },
      );
      changePassword(
        '520-an-admin-stored-without-a-password-fails-the-compare',
        {},
        { admins: pairWorld({ password: undefined }) },
      );
      changePassword(
        '521-the-account-write-fails-and-nothing-commits',
        {},
        { installs: [failQuery(UserAdmin.name, 'updateOne', 1)] },
      );
      changePassword(
        '522-the-audit-write-fails-after-the-account-write-and-it-rolls-back',
        {},
        { installs: [failCreate(AdminActivityEvent.name, 1)] },
      );
      changePassword(
        '523-an-audit-row-written-and-then-failed-rolls-every-write-back',
        {},
        { installs: [writeThenThrow(AdminActivityEvent.name)] },
      );
      changePassword(
        '524-a-commit-that-fails-once-runs-the-change-again-and-commits-it-once',
        {},
        { installs: [killSessionAfterCreate(AdminActivityEvent.name)] },
      );
      changePassword(
        '525-the-admin-read-fails-before-any-session',
        {},
        { installs: [failQuery(UserAdmin.name, 'findById', 1)] },
      );
      // The summary falls back to the actor's label.
      changePassword(
        '526-an-admin-stored-without-an-email-is-audited-by-the-actor-label',
        {},
        { admins: pairWorld({ email: undefined }) },
      );
      changePassword(
        '527-a-text-that-is-not-an-id-rejects-before-any-session',
        { id: 'not-an-id' },
      );
      // Both refusals hold: the same password twice comes first.
      changePassword(
        '528-the-same-over-long-password-twice-is-refused-as-the-same-password',
        { current: OVER_LIMIT, next: OVER_LIMIT },
      );
      // The exact shape's missing-field rows: the read finds generation 3, so
      // the write's filter is `session_version: 3`, and before the write a
      // rival leaves the target without a generation (529) or with null (530).
      changePassword(
        '529-a-generation-removed-after-the-read-is-refused-and-nothing-commits',
        {},
        {
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              "admin 2's generation is removed",
              rivalAdminWrite(2, { $unset: { session_version: '' } }),
            ),
          ],
        },
      );
      changePassword(
        '530-a-generation-set-to-null-after-the-read-is-refused-and-nothing-commits',
        {},
        {
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              "admin 2's generation is set to null",
              rivalAdminWrite(2, { $set: { session_version: null } }),
            ),
          ],
        },
      );
    });

    // --- register (POST /admin/register) ---

    const register = (
      name: string,
      args: { email?: string; access?: AdminGeoAccess },
      plan: StepPlan = {},
    ) => {
      const body = {
        email: args.email ?? 'new.admin@example.invalid',
        username: 'New Synthetic Admin',
        password: PASSWORDS.B,
      };
      step(
        name,
        {
          service: 'UserAdminService',
          method: 'register',
          body: { ...body, password: label(body.password) },
          actor: MANAGER,
          access: args.access ?? '<HQ_ACCESS, the default>',
        },
        () =>
          args.access === undefined
            ? service.register(body, MANAGER)
            : service.register(body, MANAGER, args.access),
        { admins: pairWorld(), ...plan },
      );
    };

    describe('register', () => {
      register('601-a-head-office-actor-registers-a-head-office-admin', {});
      register('602-a-head-office-access-given-explicitly-registers-the-same', {
        access: HQ_ACCESS,
      });
      register('603-a-country-actor-is-refused-before-any-write', {
        access: COUNTRY_ACCESS,
      });
      register('604-a-region-actor-is-refused-before-any-write', {
        access: REGION_ACCESS,
      });
      register('605-an-email-already-stored-is-refused-by-the-unique-index', {
        email: 'admin-2@example.invalid',
      });
      register(
        '606-the-admin-write-fails',
        {},
        { installs: [failCreate(UserAdmin.name, 1)] },
      );
      register(
        '607-the-audit-write-fails-after-the-admin-is-stored',
        {},
        { installs: [failCreate(AdminActivityEvent.name, 1)] },
      );
    });

    // --- create (no route) ---

    const create = (
      name: string,
      fields: Row,
      shown: Row,
      plan: StepPlan = {},
    ) =>
      step(
        name,
        {
          service: 'UserAdminService',
          method: 'create',
          fields: shown,
          actor: MANAGER,
        },
        () => service.create(fields as never, MANAGER),
        { admins: pairWorld(), ...plan },
      );

    describe('create', () => {
      create(
        '701-the-fields-are-stored-as-given-and-audited',
        {
          email: 'created.admin@example.invalid',
          username: 'Created Synthetic Admin',
          password: HASH.A,
          role: 'support',
        },
        {
          email: 'created.admin@example.invalid',
          username: 'Created Synthetic Admin',
          password: '<a cost 4 bcrypt hash of password A>',
          role: 'support',
        },
      );
      create(
        '702-an-email-already-stored-is-refused-and-nothing-is-audited',
        {
          email: 'admin-2@example.invalid',
          username: 'Created Synthetic Admin',
          password: HASH.A,
        },
        {
          email: 'admin-2@example.invalid',
          username: 'Created Synthetic Admin',
          password: '<a cost 4 bcrypt hash of password A>',
        },
      );
      create(
        '703-fields-the-schema-requires-are-refused-before-any-write',
        {},
        {},
      );
    });

    // --- findAll (no route) ---

    describe('findAll', () => {
      const list = (name: string, plan: StepPlan = {}) =>
        step(
          name,
          { service: 'UserAdminService', method: 'findAll' },
          () => service.findAll(),
          plan,
        );
      // Stored out of id order: the list keeps the stored (natural) order.
      list('801-every-admin-is-listed-in-stored-order-without-hashes', {
        admins: () => [
          adminRow(5, { role: 'viewer' }),
          without(adminRow(3), 'role', 'session_version', 'scope'),
          adminRow(4, { scope: { kind: 'country', countryCodes: ['TH'] } }),
        ],
      });
      list('802-no-admins-answers-an-empty-list', { admins: () => [] });
      list('803-the-read-fails', {
        admins: pairWorld(),
        installs: [failQuery(UserAdmin.name, 'find', 1)],
      });
    });

    // --- findOne (no route) ---

    describe('findOne', () => {
      const one = (name: string, id: unknown, plan: StepPlan = {}) =>
        step(
          name,
          { service: 'UserAdminService', method: 'findOne', id },
          () => service.findOne(id as number),
          { admins: pairWorld(), ...plan },
        );
      one('901-an-id-answers-the-admin-without-its-hash', hex(2));
      one('902-an-unknown-id-answers-null', UNKNOWN_ID);
      one('903-a-text-that-is-not-an-id-rejects', 'not-an-id');
      one('904-the-read-fails', hex(2), {
        installs: [failQuery(UserAdmin.name, 'findById', 1)],
      });
    });

    // --- update (no route) ---

    describe('update', () => {
      const update = (
        name: string,
        patch: Row,
        plan: StepPlan & { id?: string } = {},
      ) => {
        const id = plan.id ?? hex(2);
        step(
          name,
          {
            service: 'UserAdminService',
            method: 'update',
            id,
            patch,
            actor: MANAGER,
          },
          () =>
            service.update(id as unknown as number, patch as never, MANAGER),
          { admins: pairWorld(), ...plan },
        );
      };
      // The twin has another role: a previous read that lost its `_id`
      // clause audits the twin's role.
      update(
        '1001-a-role-change-is-written-and-audited-with-the-previous-role',
        { role: 'approver' },
        { admins: pairWorld({}, { role: 'viewer' }) },
      );
      update(
        '1002-a-region-scope-is-checked-against-the-regions-and-stored-in-lower-case',
        { scope: { kind: 'region', regionIds: ['SEA'] } },
      );
      update(
        '1003-a-scope-naming-an-unknown-region-is-refused-after-the-read',
        { scope: { kind: 'region', regionIds: ['atlantis'] } },
      );
      update(
        '1004-an-unknown-admin-answers-null-and-nothing-is-audited',
        {
          role: 'approver',
        },
        { id: UNKNOWN_ID },
      );
      update('1005-fields-outside-the-schema-are-not-stored', {
        role: 'support',
        expectedRole: 'superadmin',
      });
      update(
        '1006-the-previous-read-fails',
        { role: 'approver' },
        {
          installs: [failQuery(UserAdmin.name, 'findById', 1)],
        },
      );
      update(
        '1007-the-write-fails',
        { role: 'approver' },
        {
          installs: [failQuery(UserAdmin.name, 'findByIdAndUpdate', 1)],
        },
      );
      update(
        '1008-the-audit-write-fails-after-the-write',
        { role: 'approver' },
        {
          installs: [failCreate(AdminActivityEvent.name, 1)],
        },
      );
      // The previous read fills the default role, which the audit names.
      update(
        '1009-a-role-written-to-an-admin-stored-without-one',
        { role: 'approver' },
        { admins: pairWorld({ role: undefined }) },
      );
      // The summary falls back to the stored name.
      update(
        '1010-an-admin-stored-without-an-email-is-audited-by-name',
        { role: 'approver' },
        { admins: pairWorld({ email: undefined }) },
      );
      // Admin 3 is stored between the read (none) and the write: the write
      // finds it, and the audit has no previous role.
      update(
        '1011-an-admin-stored-after-the-read-is-written-with-no-previous-role',
        { role: 'approver' },
        {
          id: hex(3),
          installs: [
            afterQuery(
              UserAdmin.name,
              'findById',
              1,
              'admin 3 is stored',
              async () =>
                app
                  .side()
                  .collection(app.collectionOf(UserAdmin.name))
                  .insertOne(adminRow(3)),
            ),
          ],
        },
      );
    });

    // --- remove (no route) ---

    describe('remove', () => {
      const remove = (name: string, id: string, plan: StepPlan = {}) =>
        step(
          name,
          { service: 'UserAdminService', method: 'remove', id },
          () => service.remove(id as unknown as number),
          { admins: pairWorld(), ...plan },
        );
      remove('1101-an-id-deletes-that-admin-only', hex(2));
      remove('1102-an-unknown-id-deletes-nothing', UNKNOWN_ID);
      remove('1103-a-text-that-is-not-an-id-rejects', 'not-an-id');
      remove('1104-the-delete-fails', hex(2), {
        installs: [failQuery(UserAdmin.name, 'deleteOne', 1)],
      });
    });
  },
);
