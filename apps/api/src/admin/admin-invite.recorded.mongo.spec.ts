import { HttpException, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { EmailService } from 'src/email/email.service';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from './activity/schemas/admin-activity-event.schema';
import { ADMIN_INVITE_PORT_PROVIDER } from './admin-invite.mongo.adapter';
import { AdminInviteService } from './admin-invite.service';
import type { Row } from './brand-grouping/testing/recorded-effects';
import type {
  AdminGeoAccess,
  AdminRegionRecord,
} from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import {
  AdminInviteState,
  AdminInviteStateSchema,
} from './schemas/admin-invite-state.schema';
import { AdminToken, AdminTokenSchema } from './schemas/admin-token.schema';
import {
  SEEDED_AT,
  sha256Hex,
  stepClock,
  useIdentityApp,
  withInstalled,
  type Install,
} from './testing/admin-identity-recording';
import { AdminLoginLockout } from './user-admin/admin-login-lockout';
import {
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 17, PR A: what `AdminInviteService` answers, writes and sends,
 * recorded on today's code before Part 17 moves its 17 model calls (the
 * `UserAdmin`, `AdminToken` and `AdminInviteState` models) and the
 * `resetPassword` transaction behind the data-access layer. The four routes
 * that call it (`POST /admin/invite`, `/admin/accept-invite`,
 * `/admin/forgot-password`, `/admin/reset-password`) only hand their body to
 * the service, so each step records one service call (`recordedServiceCalls`
 * through the identity kit): the call, what it answered or threw, and the
 * effects (the commands in order with their transaction, every command as its
 * whole wire text, the row changes of the four collections, every log line,
 * the stand-ins' calls and the failures a step injected).
 *
 * THE APP. `AdminInviteRecordedModule` holds the real service, the real audit
 * service and the real email renderer on the real models. The email sender,
 * the region list (#5650) and the sign-in lockout are stand-ins: their calls
 * are recorded, and they answer what a step plans. The admin app URL is
 * `https://admin.example.invalid/` unless a step unsets it.
 *
 * THE SECRETS. No password, password hash, invite token or reset token is
 * written to a recording. A call is recorded with labels (`<password A>`,
 * `<reset token 41>`), never with the synthetic values it passes. Every
 * other value is written as a marker, and only after this file checked it:
 * - the service's `randomBytes` draws (a lease owner, a raw token) are pinned
 *   per step (`17a0`, the step's number, the draw's number) and each is written
 *   `<random N bytes K of the step>`;
 * - a 64-hex token hash is written `<sha256 of ...>` only when it equals the
 *   sha256 this file computes itself of a pinned draw or of a seeded token;
 * - a bcrypt hash is written `<bcrypt, cost 10, of password A>` only when
 *   `bcrypt.compareSync` accepts that synthetic password for it;
 * - an email's HTML is written as a marker only when it equals the branded
 *   renderer's own output for the role and link the email's text names.
 * A value that is not marked fails the step before anything is written.
 *
 * THE CLOCK. Every step sets its clock (12:00 on 15 Nov 2099 in Bangkok plus
 * its number in minutes) before it stores its rows. Tokens sit in a TTL
 * collection (`expiresAt`), so every date is past the real date and the
 * server never removes a row a step stored or wrote.
 *
 * THE DECOYS. Every read and write a step reaches has a row that differs in
 * one predicate alone, stored BEFORE the row the call should find, so a call
 * that lost that predicate meets the decoy first (natural order) and an
 * answer or a row changes. Where a unique key (`tokenHash`, `email`) forbids
 * a twin, the probe is the presented token itself, stored with the one
 * predicate broken (a reset token presented as an invite, a used one, one
 * that expires at this instant). Each step's comment names its decoys.
 *
 * THE MISSING FIELDS. MongoDB's `{ field: null }` matches a row whose field
 * is null and also a row that has no such field, and `$gt` or `$lte` never
 * matches a row that has no such field. So each null match the calls send
 * (`usedAt` in both token reads, `leaseOwner` and `leaseExpiresAt` in the
 * lease) has a step whose row is stored raw without that field and matches
 * only through it (134, 135, 221, 424), and each expiry read has a step
 * whose row is stored with no `expiresAt` and is refused (222, 425). The
 * other reads and writes of an optional field have theirs too:
 * - the accept refuses a live invite whose state row names no active token,
 *   stored as null (223) or without the field (224): a state row is not the
 *   same as no state row (210);
 * - the lease's `$setOnInsert` writes nothing to a row the lease matches, so
 *   a matched state stored without `activeTokenHash` and `createdAt` still
 *   lacks both after the call (136);
 * - the account write's `$exists: false` does not match a generation stored
 *   as null, so such an admin is refused (426), the twin of 403.
 *
 * THE TRANSACTION. `resetPassword` consumes the token, moves the account's
 * generation and writes the audit row in one transaction. Steps 404 to 422
 * fail it after its first write (a stale generation, a store failure of the
 * account write, an audit write that lands and then throws), and the rows
 * stay as they were; step 420 kills the session after the last write, so the
 * commit fails once and the whole transaction runs again and commits once.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Actor = Parameters<AdminInviteService['invite']>[2];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The synthetic passwords the steps set; a recording names only the label. */
const PASSWORDS = {
  A: 'Synthetic-Pass-17-A',
  B: 'Synthetic-Pass-17-B',
} as const;

/** The synthetic raw tokens the steps present or seed by hash. */
const RAW = {
  invite: (n: number) => `synthetic-invite-token-17-${n}`,
  reset: (n: number) => `synthetic-reset-token-17-${n}`,
};

/** A fixed, synthetic id: `17a` marks Part 17, then a group and a counter. */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `17a${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const adminId = (n: number) => fixedId(1, n);
const tokenId = (n: number) => fixedId(2, n);
const stateId = (n: number) => fixedId(3, n);

// --- markers ---

/** Exact values (a pinned draw, a token hash) and the marker each is written as. */
const MARKERS = new Map<string, string>();
for (let n = 1; n <= 99; n += 1) {
  MARKERS.set(sha256Hex(RAW.invite(n)), `<sha256 of invite token ${n}>`);
  MARKERS.set(sha256Hex(RAW.reset(n)), `<sha256 of reset token ${n}>`);
}
// The hash a blank token would be looked up by (the input guards' decoys).
MARKERS.set(sha256Hex(''), '<sha256 of the empty text>');

const BCRYPT_HASH = /\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g;
const bcryptMarkers = new Map<string, string>();

/** A bcrypt hash as its marker, when one synthetic password matches it. */
function bcryptMarker(hash: string): string {
  const known = bcryptMarkers.get(hash);
  if (known) return known;
  for (const [label, password] of Object.entries(PASSWORDS)) {
    if (bcrypt.compareSync(password, hash)) {
      const marker = `<bcrypt, cost ${hash.slice(4, 6)}, of password ${label}>`;
      bcryptMarkers.set(hash, marker);
      return marker;
    }
  }
  return hash;
}

/** What may not reach a recording unmarked: a long hex run, a bcrypt prefix. */
const UNMARKED = /[0-9a-f]{32,}|\$2[aby]\$/;

/**
 * A transaction the driver runs again starts with the server's last cluster
 * time (`readConcern.afterClusterTime`), which differs on every run: the
 * field stays and its value is a marker (lesson 2026-11-21, #6866).
 */
const CLUSTER_TIME =
  /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g;

function markText(text: string): string {
  let out = text
    .replace(CLUSTER_TIME, '"afterClusterTime":"<server cluster time>"')
    .replace(BCRYPT_HASH, bcryptMarker);
  for (const [value, marker] of MARKERS) {
    if (out.includes(value)) out = out.split(value).join(marker);
  }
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

// --- pinned draws ---

const nodeCrypto =
  jest.requireActual<typeof import('node:crypto')>('node:crypto');
const realRandomBytes = nodeCrypto.randomBytes;

/**
 * The `n`th draw of a step: `17a0`, the step's number, then the draw's
 * number. Its hex and its sha256 are registered as markers.
 */
function pinnedBytes(step: number, n: number, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  bytes[0] = 0x17;
  bytes[1] = 0xa0;
  bytes.writeUInt16BE(step, 2);
  bytes[5] = n;
  const hex = bytes.toString('hex');
  MARKERS.set(hex, `<random ${size} bytes ${n} of the step>`);
  MARKERS.set(
    sha256Hex(hex),
    `<sha256 of random ${size} bytes ${n} of the step>`,
  );
  return bytes;
}

/**
 * Pins every synchronous `randomBytes` draw of one step on the module object
 * the service reads it from (`crypto`, a property read at each call). A draw
 * with a callback (bcrypt's salt) still gets real bytes: its hash is checked
 * against the synthetic passwords instead.
 */
function pinRandomBytes(step: number): () => void {
  let n = 0;
  const spy = jest.spyOn(nodeCrypto, 'randomBytes').mockImplementation(((
    size: number,
    callback?: unknown,
  ) => {
    if (typeof callback === 'function') {
      return (realRandomBytes as (s: number, cb: unknown) => void)(
        size,
        callback,
      );
    }
    n += 1;
    return pinnedBytes(step, n, size);
  }) as never);
  return () => spy.mockRestore();
}

// --- stand-ins ---

/** What the nth send of a step does: fail with a value, or run a hook first. */
type SendPlan = { fail: unknown } | { during: () => Promise<void> };

const config: Record<string, string | undefined> = {
  'env.ADMIN_APP_URL': 'https://admin.example.invalid/',
  'env.EMAIL_LOGO_URL': 'https://media.example.invalid/gogocash-logo.png',
};

const REGIONS: AdminRegionRecord[] = [
  { slug: 'north', label: 'North (synthetic)', countryCodes: ['VN'] },
  {
    slug: 'sea',
    label: 'Southeast Asia (synthetic)',
    countryCodes: ['TH', 'VN', 'PH'],
  },
];

let sendPlans: SendPlan[] = [];
let clearFailure: unknown = undefined;
const standInCalls: Row[] = [];

const emailStandIn = {
  async sendEmail(opts: {
    to: unknown;
    subject: string;
    html?: string;
    text?: string;
    tags?: unknown;
  }): Promise<void> {
    const nth = standInCalls.filter(
      (call) => call.standIn === 'EmailService.sendEmail',
    ).length;
    standInCalls.push({
      standIn: 'EmailService.sendEmail',
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      tags: opts.tags,
      html: opts.html,
    });
    const plan = sendPlans[nth];
    if (plan && 'during' in plan) await plan.during();
    if (plan && 'fail' in plan) throw plan.fail;
  },
};

const scopeStandIn = {
  async listRegions(): Promise<AdminRegionRecord[]> {
    standInCalls.push({ standIn: 'AdminScopeService.listRegions' });
    return REGIONS.map((region) => ({
      ...region,
      countryCodes: [...region.countryCodes],
    }));
  },
};

const lockoutStandIn = {
  async clearAccount(email: string): Promise<void> {
    standInCalls.push({ standIn: 'AdminLoginLockout.clearAccount', email });
    if (clearFailure !== undefined) throw clearFailure;
  },
};

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: AdminToken.name, schema: AdminTokenSchema },
      { name: AdminInviteState.name, schema: AdminInviteStateSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  providers: [
    AdminInviteService,
    // #6402 Part 17: the service reads and writes through its port, and a
    // reset runs on the transaction port, as AdminModule provides them.
    ADMIN_INVITE_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    BrandedEmailRenderer,
    { provide: ConfigService, useValue: { get: (key: string) => config[key] } },
    { provide: EmailService, useValue: emailStandIn },
    { provide: AdminLoginLockout, useValue: lockoutStandIn },
    { provide: AdminScopeService, useValue: scopeStandIn },
  ],
})
class AdminInviteRecordedModule {}

// --- rows ---

type World = { admins?: Row[]; tokens?: Row[]; states?: Row[] };

/** A stored row with `keys` left out (a legacy row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function adminRow(n: number, email: string, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email,
    password: 'not-a-password-hash',
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'hq' },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

function inviteTokenRow(n: number, email: string, at: Date, row: Row = {}) {
  return {
    _id: tokenId(n),
    email,
    tokenHash: sha256Hex(RAW.invite(n)),
    purpose: 'invite',
    role: 'viewer',
    scope: { kind: 'hq' },
    expiresAt: new Date(at.getTime() + 6 * DAY),
    usedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

function resetTokenRow(
  n: number,
  email: string,
  admin: Types.ObjectId,
  at: Date,
  row: Row = {},
): Row {
  return {
    _id: tokenId(n),
    email,
    tokenHash: sha256Hex(RAW.reset(n)),
    purpose: 'reset',
    adminId: admin,
    sessionVersion: 3,
    role: null,
    expiresAt: new Date(at.getTime() + 30 * MINUTE),
    usedAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

function stateRow(n: number, email: string, row: Row = {}): Row {
  return {
    _id: stateId(n),
    email,
    activeTokenHash: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

// --- what a call answered ---

const scrub = (text: string) =>
  text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');

/** What a call answered, or the error it threw, as a recording keeps it. */
async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const answer = await run();
    return marked(JSON.parse(JSON.stringify({ answered: answer ?? null })));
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
    JSON.stringify(args, (_key, value: unknown) =>
      isSession(value) ? '<the transaction session>' : value,
    ),
  );

// --- the spec ---

const INVITEE = 'new.admin@example.invalid';
const ACCEPTOR = 'accept.admin@example.invalid';
const RESETTER = 'reset.admin@example.invalid';

const SUPER: Actor = {
  id: 'synthetic-inviter-17',
  label: 'inviter@example.invalid',
  role: 'superadmin',
};
const APPROVER: Actor = {
  id: 'synthetic-approver-17',
  label: 'approver@example.invalid',
  role: 'approver',
};
const REGION_LEAD_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const COUNTRY_TEAM_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

describeLocalMongo(
  'admin invites and password resets, recorded on real MongoDB (#6402 Part 17)',
  () => {
    let service: AdminInviteService;
    let renderer: BrandedEmailRenderer;
    const injected: Row[] = [];

    /**
     * The stand-ins' calls in the order made. An email's HTML is kept as a
     * marker when it is exactly what the branded renderer makes of the role
     * and the link the email's text names; any other HTML stays as it is and
     * fails the replay.
     */
    const standIns: EffectSource = {
      begin: () => {
        standInCalls.length = 0;
      },
      end: async () => {
        const out: Row[] = [];
        for (const call of standInCalls.splice(0)) {
          if (typeof call.html !== 'string') {
            out.push(call);
            continue;
          }
          const text = String(call.text ?? '');
          const url = /: (\S+) \(expires in /.exec(text)?.[1];
          const role =
            /^You've been invited to GoGoCash Admin as (.*)\. Set your password: /.exec(
              text,
            )?.[1];
          let html: unknown = call.html;
          if (
            url !== undefined &&
            role !== undefined &&
            call.html === (await renderer.renderAdminInvite(role, url))
          ) {
            html = '<the branded admin invite for the role and link in text>';
          } else if (
            url !== undefined &&
            call.html === (await renderer.renderAdminReset(url))
          ) {
            html = '<the branded admin password reset for the link in text>';
          }
          out.push({ ...call, html });
        }
        return out;
      },
    };

    /** The failures and hooks a step installed, in the order they fired. */
    const injections: EffectSource = {
      begin: () => {
        injected.length = 0;
      },
      end: () => injected.splice(0),
    };

    const app = useIdentityApp('admin-invite', baseMongoUri!, {
      module: AdminInviteRecordedModule,
      guards: [],
      caller: {},
      recorded: (collectionOf) =>
        [UserAdmin, AdminToken, AdminInviteState, AdminActivityEvent].map(
          (model) => collectionOf(model.name),
        ),
      // The lease upsert's row gets its `_id` from the server.
      upserted: (collectionOf) => [collectionOf(AdminInviteState.name)],
      seeds: () => ({}),
      effects: { standIns, injected: injections },
      transform: marked,
    });

    beforeAll(() => {
      service = app.app().get(AdminInviteService);
      renderer = app.app().get(BrandedEmailRenderer);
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

    /** The nth call of `name.method` (a query) answers `answer`; nothing is sent. */
    const answerQuery =
      (name: string, method: string, answer: unknown, nth = 1): Install =>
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
              answered: `${name}.${method}`,
              nth,
              with: answer,
              call: safeArgs(args),
            });
            query.exec = () => Promise.resolve(answer);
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
        label: string,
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
              injected.push({ rival: label, after: `${name}.${method}`, nth });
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
     * Every `create` of `name` runs and writes, and the first one then throws:
     * the row was really written with the call's session before the failure.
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

    type StepPlan = {
      world?: (at: Date, step: number) => World;
      installs?: Install[];
      sends?: SendPlan[];
      clearFails?: unknown;
      /** The configured admin app URL for this step; null unsets it. */
      appUrl?: string | null;
      /**
       * Rows stored with a raw `insert` command after the seed: the driver
       * gives a row whose `_id` is null an id of its own, the command does
       * not. Only decoys go here; the code under record never reads them.
       */
      rawRows?: (at: Date) => Array<{ collection: string; row: Row }>;
    };

    /**
     * One recorded call. The clock is set before the rows are stored; the
     * draws are pinned and the stand-ins planned for this step only.
     */
    const step = (
      name: string,
      call: Row,
      run: () => Promise<unknown>,
      plan: StepPlan = {},
    ) => {
      const number = Number.parseInt(name, 10);
      app.callStep(name, call, () => outcome(run), {
        world: (collectionOf) => {
          const at = stepClock(name);
          jest.setSystemTime(at);
          const world = plan.world?.(at, number) ?? {};
          return {
            [collectionOf(UserAdmin.name)]: world.admins ?? [],
            [collectionOf(AdminToken.name)]: world.tokens ?? [],
            [collectionOf(AdminInviteState.name)]: world.states ?? [],
            [collectionOf(AdminActivityEvent.name)]: [],
          };
        },
        around: async (go) => {
          for (const { collection, row } of plan.rawRows?.(stepClock(name)) ??
            []) {
            await app
              .side()
              .db!.command({ insert: collection, documents: [row] });
          }
          const restoreRandom = pinRandomBytes(number);
          sendPlans = plan.sends ?? [];
          clearFailure = plan.clearFails;
          const savedUrl = config['env.ADMIN_APP_URL'];
          if (plan.appUrl !== undefined) {
            config['env.ADMIN_APP_URL'] = plan.appUrl ?? undefined;
          }
          try {
            await withInstalled(...(plan.installs ?? []))(go);
          } finally {
            config['env.ADMIN_APP_URL'] = savedUrl;
            sendPlans = [];
            clearFailure = undefined;
            restoreRandom();
          }
        },
      });
    };

    // --- invite ---

    /**
     * The rows every invite step starts from. Each decoy is stored before
     * the row a call should find:
     * - admin 1 (another email): an admin read that lost `email` finds it;
     * - admin 2 stores `Taken.Admin@Example.Invalid` in mixed case: only the
     *   case-blind collation finds it for a lower-case invite;
     * - state 1 (another email, no lease): a lease that lost `email` takes it;
     * - state 2 (another email, held by the lease owner the step will draw):
     *   a promotion or a release that lost `email` meets it first;
     * - token 1 (another email's invite): a candidate delete that lost `_id`
     *   removes it.
     */
    const inviteWorld =
      (more: (at: Date) => World = () => ({})) =>
      (at: Date, number: number): World => {
        const extra = more(at);
        return {
          admins: [
            adminRow(1, 'decoy.admin@example.invalid'),
            adminRow(2, 'Taken.Admin@Example.Invalid'),
            ...(extra.admins ?? []),
          ],
          states: [
            stateRow(1, 'decoy.state@example.invalid', {
              activeTokenHash: sha256Hex(RAW.invite(90)),
            }),
            stateRow(2, 'decoy.lease@example.invalid', {
              leaseOwner: pinnedBytes(number, 1, 16).toString('hex'),
              leaseExpiresAt: new Date(at.getTime() + MINUTE),
            }),
            ...(extra.states ?? []),
          ],
          tokens: [
            inviteTokenRow(1, 'decoy.admin@example.invalid', at),
            ...(extra.tokens ?? []),
          ],
        };
      };

    const invite = (
      name: string,
      args: {
        email?: string;
        role?: string;
        actor?: Actor;
        scope?: unknown;
        access?: AdminGeoAccess;
      },
      plan: StepPlan & { more?: (at: Date) => World } = {},
    ) => {
      const email = args.email ?? INVITEE;
      const role = args.role ?? 'editor';
      const actor = args.actor ?? SUPER;
      step(
        name,
        {
          service: 'AdminInviteService',
          method: 'invite',
          email,
          role,
          actor,
          scope: args.scope === undefined ? '<none>' : args.scope,
          access: args.access ?? '<HQ_ACCESS, the default>',
        },
        () => service.invite(email, role, actor, args.scope, args.access),
        { world: inviteWorld(plan.more), ...plan },
      );
    };

    /** The invitee's own state row, with `row`. */
    const inviteeState = (row: Row) => stateRow(3, INVITEE, row);

    describe('invite', () => {
      // Token 12 is an invite of the invitee stored with no hash: a retire
      // run with no previous hash (`tokenHash: null`) would remove it.
      invite(
        '101-an-hq-inviter-invites-a-new-email-with-no-scope',
        {},
        {
          more: (at) => ({
            tokens: [inviteTokenRow(12, INVITEE, at, { tokenHash: null })],
          }),
        },
      );

      // Token 2 is an older invite of the same email (another hash), stored
      // before the active token 3: a retire that lost `tokenHash` removes it,
      // and the new candidate too.
      invite(
        '102-an-invite-retires-only-the-previous-active-token',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(3)) }),
            ],
            tokens: [
              inviteTokenRow(2, INVITEE, at, { role: 'support' }),
              inviteTokenRow(3, INVITEE, at),
            ],
          }),
        },
      );

      // The only row with the previous hash is a reset token of the email:
      // a retire that lost `purpose` removes it.
      invite(
        '103-the-retire-leaves-a-reset-token-that-holds-the-previous-hash',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.reset(4)) }),
            ],
            tokens: [resetTokenRow(4, INVITEE, adminId(9), at)],
          }),
        },
      );

      // The only row with the previous hash is another email's invite: a
      // retire that lost `email` removes it.
      invite(
        '104-the-retire-leaves-another-emails-token-that-holds-the-previous-hash',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(5)) }),
            ],
            tokens: [inviteTokenRow(5, 'other.admin@example.invalid', at)],
          }),
        },
      );

      // The previous token was stored with the email in mixed case: only the
      // case-blind collation of the retire removes it.
      invite(
        '105-the-retire-removes-a-previous-token-stored-in-another-case',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(6)) }),
            ],
            tokens: [inviteTokenRow(6, 'New.Admin@Example.Invalid', at)],
          }),
        },
      );

      // The stored pointer has spaces around the hash: trimmed, it still
      // retires the token stored under the plain hash.
      invite(
        '106-a-previous-hash-stored-with-spaces-is-trimmed-and-retired',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({
                activeTokenHash: `  ${sha256Hex(RAW.invite(7))}  `,
              }),
            ],
            tokens: [inviteTokenRow(7, INVITEE, at)],
          }),
        },
      );

      // A blank pointer is no previous token: nothing is retired, not even a
      // token stored under the blank text itself.
      invite(
        '107-a-blank-previous-hash-retires-nothing',
        {},
        {
          more: (at) => ({
            states: [inviteeState({ activeTokenHash: '   ' })],
            tokens: [inviteTokenRow(8, INVITEE, at, { tokenHash: '   ' })],
          }),
        },
      );

      invite(
        '108-a-lease-that-expired-at-this-instant-is-taken',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({
                leaseOwner: 'synthetic-crashed-sender',
                leaseExpiresAt: at,
              }),
            ],
          }),
        },
      );

      invite(
        '109-a-lease-that-expires-a-millisecond-later-answers-in-flight',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({
                leaseOwner: 'synthetic-live-sender',
                leaseExpiresAt: new Date(at.getTime() + 1),
              }),
            ],
          }),
        },
      );

      // Only the `leaseOwner: null` branch of the lease filter matches.
      invite(
        '110-a-lease-with-no-owner-is-taken',
        {},
        {
          more: (at) => ({
            states: [
              inviteeState({
                leaseOwner: null,
                leaseExpiresAt: new Date(at.getTime() + MINUTE),
              }),
            ],
          }),
        },
      );

      // Only the `leaseExpiresAt: null` branch of the lease filter matches.
      invite(
        '111-a-lease-with-no-expiry-is-taken',
        {},
        {
          more: () => ({
            states: [
              inviteeState({
                leaseOwner: 'synthetic-crashed-sender',
                leaseExpiresAt: null,
              }),
            ],
          }),
        },
      );

      invite(
        '112-a-lease-store-failure-is-rethrown-and-nothing-else-runs',
        {},
        { installs: [failQuery(AdminInviteState.name, 'findOneAndUpdate', 1)] },
      );

      invite(
        '113-a-lease-write-that-answers-no-row-is-in-flight',
        {},
        {
          installs: [
            answerQuery(AdminInviteState.name, 'findOneAndUpdate', null, 1),
          ],
        },
      );

      invite(
        '114-an-admin-stored-in-another-case-is-refused-before-any-lease',
        { email: ' TAKEN.ADMIN@example.invalid ' },
      );

      invite('115-a-blank-email-is-refused-before-any-read', {
        email: '   ',
      });

      invite('116-a-role-above-the-inviter-is-refused-before-any-read', {
        actor: APPROVER,
        role: 'super_admin',
      });

      invite('117-an-accountant-from-an-approver-is-refused-before-any-read', {
        actor: APPROVER,
        role: 'accountant',
      });

      invite(
        '118-a-region-lead-with-no-scope-is-refused-after-the-admin-read',
        { actor: APPROVER, access: REGION_LEAD_ACCESS },
      );

      invite('119-a-region-lead-invites-a-country-admin-inside-the-region', {
        actor: APPROVER,
        access: REGION_LEAD_ACCESS,
        scope: { kind: 'country', countryCodes: ['TH'] },
      });

      invite('120-a-region-named-in-upper-case-is-stored-in-lower-case', {
        scope: { kind: 'region', regionIds: ['SEA'] },
      });

      invite('121-an-unknown-region-is-refused-and-nothing-is-written', {
        scope: { kind: 'region', regionIds: ['nowhere'] },
      });

      invite('122-a-country-team-cannot-invite', {
        actor: APPROVER,
        access: COUNTRY_TEAM_ACCESS,
        scope: { kind: 'country', countryCodes: ['TH'] },
      });

      // The send may have reached the inbox: the candidate is promoted, the
      // previous token retired, the audit row marked unconfirmed, and the
      // call answers 503.
      invite(
        '123-a-send-that-may-have-delivered-promotes-and-answers-unconfirmed',
        {},
        {
          sends: [{ fail: new EmailDeliveryError('network') }],
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(9)) }),
            ],
            tokens: [inviteTokenRow(9, INVITEE, at)],
          }),
        },
      );

      // The send was refused: only the candidate is deleted (token 1, stored
      // first, stays), only the invitee's lease is released (state 2 holds
      // the same lease owner and stays held), and the previous token stays
      // the active one.
      invite(
        '124-a-send-that-was-refused-deletes-the-candidate-and-releases-the-lease',
        {},
        {
          sends: [{ fail: new EmailDeliveryError('rejected') }],
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(10)) }),
            ],
            tokens: [inviteTokenRow(10, INVITEE, at)],
          }),
        },
      );

      // A token stored under `_id: null`: a candidate delete run with no
      // candidate (`_id: null`) would remove it.
      invite(
        '125-a-candidate-write-failure-releases-the-lease-and-deletes-nothing',
        {},
        {
          installs: [failCreate(AdminToken.name, 1)],
          rawRows: (at) => [
            {
              collection: 'admintokens',
              row: {
                ...inviteTokenRow(13, 'null.id@example.invalid', at),
                _id: null,
              },
            },
          ],
        },
      );

      invite(
        '126-a-candidate-delete-failure-is-logged-and-the-lease-is-still-released',
        {},
        {
          sends: [{ fail: new Error('render or send failed') }],
          installs: [failQuery(AdminToken.name, 'deleteOne', 1)],
        },
      );

      invite(
        '127-a-lease-release-failure-is-logged-and-the-send-error-wins',
        {},
        {
          sends: [{ fail: new EmailDeliveryError('rejected') }],
          installs: [failQuery(AdminInviteState.name, 'updateOne', 1)],
        },
      );

      // Another sender takes the expired lease while this one sends: the
      // promotion finds no row of this owner, and the release leaves the
      // rival's lease as it is.
      invite(
        '128-a-rival-that-took-the-lease-during-the-send-supersedes-this-invite',
        {},
        {
          sends: [
            {
              during: async () => {
                injected.push({ rival: 'takes the invitee lease' });
                await app
                  .side()
                  .collection('admin_invite_states')
                  .updateOne(
                    { email: INVITEE },
                    {
                      $set: {
                        leaseOwner: 'synthetic-rival-sender',
                        leaseExpiresAt: new Date(
                          stepClock('128').getTime() + 2 * MINUTE,
                        ),
                      },
                    },
                  );
              },
            },
          ],
          more: () => ({ states: [inviteeState({})] }),
        },
      );

      invite(
        '129-a-promotion-store-failure-deletes-the-candidate-and-releases-the-lease',
        {},
        { installs: [failQuery(AdminInviteState.name, 'findOneAndUpdate', 2)] },
      );

      invite(
        '130-a-retire-failure-is-logged-and-the-invite-still-succeeds',
        {},
        {
          installs: [failQuery(AdminToken.name, 'deleteMany', 1)],
          more: (at) => ({
            states: [
              inviteeState({ activeTokenHash: sha256Hex(RAW.invite(11)) }),
            ],
            tokens: [inviteTokenRow(11, INVITEE, at)],
          }),
        },
      );

      invite(
        '131-an-audit-write-failure-after-the-promotion-rejects-the-invite',
        {},
        { installs: [failCreate(AdminActivityEvent.name, 1)] },
      );

      invite(
        '132-with-no-admin-url-configured-the-link-uses-the-production-origin',
        { email: 'plus+tag.admin@example.invalid' },
        { appUrl: null },
      );

      // A second invite of the same email while the first is sending: the
      // lease is held, so the second answers in flight and the first goes on.
      invite(
        '133-a-second-invite-while-the-first-is-sending-answers-in-flight',
        {},
        {
          sends: [
            {
              during: async () => {
                standInCalls.push({
                  secondInvite: await outcome(() =>
                    service.invite(INVITEE, 'viewer', SUPER),
                  ),
                });
              },
            },
          ],
        },
      );

      // The invitee's state row is stored raw with no `leaseOwner` field and
      // a lease that ends a minute later: only the `leaseOwner: null` branch
      // takes it, through the null match on a missing field.
      invite(
        '134-a-lease-stored-without-an-owner-field-is-taken',
        {},
        {
          more: (at) => ({
            states: [
              without(
                inviteeState({
                  leaseExpiresAt: new Date(at.getTime() + MINUTE),
                }),
                'leaseOwner',
              ),
            ],
          }),
        },
      );

      // The invitee's state row is stored raw with an owner and no
      // `leaseExpiresAt` field: only the `leaseExpiresAt: null` branch takes
      // it (`$lte` never matches a missing field).
      invite(
        '135-a-lease-stored-without-an-expiry-field-is-taken',
        {},
        {
          more: () => ({
            states: [
              without(
                inviteeState({ leaseOwner: 'synthetic-crashed-sender' }),
                'leaseExpiresAt',
              ),
            ],
          }),
        },
      );

      // The invitee's state row is stored raw with no lease and no
      // `activeTokenHash` or `createdAt` field: the lease takes it, and its
      // `$setOnInsert` (both fields) writes nothing to a row it matches. The
      // send is refused, so no promotion writes a pointer, and after the
      // release the row still lacks both fields, where a store that filled
      // the missing `$setOnInsert` fields on a match would write them.
      invite(
        '136-a-lease-taken-on-a-state-stored-without-a-pointer-or-creation-date-adds-neither',
        {},
        {
          sends: [{ fail: new EmailDeliveryError('rejected') }],
          more: () => ({
            states: [without(inviteeState({}), 'activeTokenHash', 'createdAt')],
          }),
        },
      );
    });

    // --- accept an invite ---

    /**
     * The rows every accept step starts from, decoys first:
     * - admin 1 (another email): an admin read that lost `email` finds it;
     * - state 1 (another email, another active hash): a state read that lost
     *   `email` reads its hash and refuses;
     * - token 1 (another email's live invite): a token read that lost
     *   `tokenHash`, or a mark-used that lost `_id`, meets it first.
     */
    const acceptWorld =
      (more: (at: Date) => World = () => ({})) =>
      (at: Date): World => {
        const extra = more(at);
        return {
          admins: [
            adminRow(1, 'decoy.admin@example.invalid'),
            ...(extra.admins ?? []),
          ],
          states: [
            stateRow(1, 'decoy.state@example.invalid', {
              activeTokenHash: sha256Hex(RAW.invite(90)),
            }),
            ...(extra.states ?? []),
          ],
          tokens: [
            inviteTokenRow(1, 'decoy.admin@example.invalid', at),
            ...(extra.tokens ?? []),
          ],
        };
      };

    const accept = (
      name: string,
      input: {
        token: number | string;
        /** How the call names a token given as text (no token text is kept). */
        tokenLabel?: string;
        email?: string;
        username?: string;
        password?: keyof typeof PASSWORDS;
      },
      plan: StepPlan & { more?: (at: Date) => World } = {},
    ) => {
      const email = input.email ?? ACCEPTOR;
      const password = input.password ?? 'A';
      const token =
        typeof input.token === 'number' ? RAW.invite(input.token) : input.token;
      step(
        name,
        {
          service: 'AdminInviteService',
          method: 'acceptInvite',
          token:
            typeof input.token === 'number'
              ? `<invite token ${input.token}>`
              : (input.tokenLabel ?? JSON.stringify(input.token)),
          email,
          ...(input.username === undefined ? {} : { username: input.username }),
          password: `<password ${password}>`,
        },
        () =>
          service.acceptInvite({
            token,
            email,
            ...(input.username === undefined
              ? {}
              : { username: input.username }),
            password: PASSWORDS[password],
          }),
        { world: acceptWorld(plan.more), ...plan },
      );
    };

    /** The acceptor's live invite `n` and the state row that names it active. */
    const liveInvite =
      (n: number, row: Row = {}) =>
      (at: Date): World => ({
        states: [
          stateRow(3, ACCEPTOR, { activeTokenHash: sha256Hex(RAW.invite(n)) }),
        ],
        tokens: [
          // The acceptor's older invite, another hash and role, stored first.
          inviteTokenRow(20, ACCEPTOR, at, { role: 'support' }),
          inviteTokenRow(n, ACCEPTOR, at, {
            role: 'editor',
            scope: { kind: 'country', countryCodes: ['TH'] },
            ...row,
          }),
        ],
      });

    /** `liveInvite(n)` with `field` left out of invite `n` (stored raw). */
    const liveInviteWithout =
      (n: number, field: string) =>
      (at: Date): World => {
        const world = liveInvite(n)(at);
        return {
          ...world,
          tokens: world.tokens?.map((row) =>
            String(row._id) === String(tokenId(n)) ? without(row, field) : row,
          ),
        };
      };

    /**
     * `liveInvite(n)` with the acceptor's state row stored as `state` (raw)
     * in place of the one that names invite `n` active.
     */
    const liveInviteUnderState =
      (n: number, state: Row) =>
      (at: Date): World => ({ ...liveInvite(n)(at), states: [state] });

    describe('accept an invite', () => {
      accept(
        '201-a-live-invite-creates-the-admin-and-marks-the-token-used',
        { token: 21, email: ' Accept.Admin@Example.Invalid ' },
        { more: liveInvite(21) },
      );

      accept(
        '202-a-username-is-kept-trimmed',
        { token: 22, username: '  Synthetic Name 17  ' },
        { more: liveInvite(22) },
      );

      // The row of the presented hash is a reset token: a read that lost
      // `purpose` would accept it.
      accept(
        '203-a-reset-token-presented-as-an-invite-is-refused',
        { token: RAW.reset(23), tokenLabel: '<reset token 23>' },
        {
          more: (at) => ({
            tokens: [
              resetTokenRow(23, ACCEPTOR, adminId(9), at, {
                role: 'editor',
                scope: { kind: 'hq' },
              }),
            ],
          }),
        },
      );

      accept(
        '204-a-used-invite-is-refused',
        { token: 24 },
        {
          more: liveInvite(24, {
            usedAt: new Date(stepClock('204').getTime() - HOUR),
          }),
        },
      );

      accept(
        '205-an-invite-that-expires-at-this-instant-is-refused',
        { token: 25 },
        { more: liveInvite(25, { expiresAt: stepClock('205') }) },
      );

      accept(
        '206-an-invite-that-expires-a-millisecond-later-is-accepted',
        { token: 26 },
        {
          more: liveInvite(26, {
            expiresAt: new Date(stepClock('206').getTime() + 1),
          }),
        },
      );

      // The token read has no email predicate: the code compares the stored
      // email itself.
      accept(
        '207-an-invite-of-another-email-is-refused',
        { token: 27 },
        {
          more: (at) => ({
            tokens: [inviteTokenRow(27, 'someone.else@example.invalid', at)],
          }),
        },
      );

      accept(
        '208-an-invite-stored-with-the-email-in-another-case-is-accepted',
        { token: 28 },
        {
          more: (at) => ({
            tokens: [inviteTokenRow(28, 'Accept.Admin@Example.Invalid', at)],
          }),
        },
      );

      accept(
        '209-an-invite-the-state-no-longer-names-active-is-refused',
        { token: 29 },
        {
          more: (at) => ({
            states: [
              stateRow(3, ACCEPTOR, {
                activeTokenHash: sha256Hex(RAW.invite(30)),
              }),
            ],
            tokens: [
              inviteTokenRow(29, ACCEPTOR, at),
              inviteTokenRow(30, ACCEPTOR, at),
            ],
          }),
        },
      );

      accept(
        '210-an-invite-with-no-state-row-is-accepted',
        { token: 31 },
        {
          more: (at) => ({ tokens: [inviteTokenRow(31, ACCEPTOR, at)] }),
        },
      );

      accept(
        '211-an-email-whose-admin-exists-in-another-case-is-refused',
        { token: 32 },
        {
          more: (at) => ({
            admins: [adminRow(3, 'Accept.Admin@Example.Invalid')],
            tokens: [inviteTokenRow(32, ACCEPTOR, at)],
          }),
        },
      );

      // A live invite of the acceptor stored under the hash of the empty
      // text: a call that read the blank token would accept it.
      accept(
        '212-a-blank-token-is-refused-before-any-read',
        { token: '   ' },
        {
          more: (at) => ({
            tokens: [
              inviteTokenRow(70, ACCEPTOR, at, { tokenHash: sha256Hex('') }),
            ],
          }),
        },
      );

      // Invite 33 is stored with an empty email: a call that read on with the
      // blank email would match it.
      accept(
        '213-a-blank-email-is-refused-before-any-read',
        { token: 33, email: '   ' },
        { more: (at) => ({ tokens: [inviteTokenRow(33, '', at)] }) },
      );

      // Another request creates the admin right after this call's check:
      // the create meets the unique email and the token stays unused.
      accept(
        '214-an-admin-created-by-a-rival-after-the-check-fails-the-create',
        { token: 34 },
        {
          more: liveInvite(34),
          installs: [
            afterQuery(
              UserAdmin.name,
              'findOne',
              1,
              'creates the admin of the email',
              () =>
                app
                  .side()
                  .collection('useradmins')
                  .insertOne({
                    _id: adminId(7),
                    username: 'Synthetic Rival',
                    email: ACCEPTOR,
                    password: 'not-a-password-hash',
                    role: 'viewer',
                    session_version: 0,
                    createdAt: SEEDED_AT,
                    updatedAt: SEEDED_AT,
                    __v: 0,
                  }),
            ),
          ],
        },
      );

      accept(
        '215-a-token-read-store-failure-rejects-with-no-write',
        { token: 35 },
        {
          more: liveInvite(35),
          installs: [failQuery(AdminToken.name, 'findOne', 1)],
        },
      );

      accept(
        '216-a-state-read-store-failure-rejects-with-no-write',
        { token: 36 },
        {
          more: liveInvite(36),
          installs: [failQuery(AdminInviteState.name, 'findOne', 1)],
        },
      );

      accept(
        '217-an-admin-read-store-failure-rejects-with-no-write',
        { token: 37 },
        {
          more: liveInvite(37),
          installs: [failQuery(UserAdmin.name, 'findOne', 1)],
        },
      );

      accept(
        '218-an-admin-create-failure-leaves-the-token-unused',
        { token: 38 },
        { more: liveInvite(38), installs: [failCreate(UserAdmin.name, 1)] },
      );

      accept(
        '219-a-mark-used-failure-rejects-after-the-admin-was-created',
        { token: 39 },
        {
          more: liveInvite(39),
          installs: [failQuery(AdminToken.name, 'updateOne', 1)],
        },
      );

      accept(
        '220-an-audit-write-failure-rejects-after-the-token-was-used',
        { token: 40 },
        {
          more: liveInvite(40),
          installs: [failCreate(AdminActivityEvent.name, 1)],
        },
      );

      // Invite 72 is stored raw with no `usedAt` field (the state row names
      // it active): the token read finds it only through the null match on
      // a missing field.
      accept(
        '221-a-live-invite-stored-without-a-used-at-field-is-accepted',
        { token: 72 },
        { more: liveInviteWithout(72, 'usedAt') },
      );

      // Invite 73 is stored raw with no `expiresAt` field (the state row
      // names it active): `$gt` never matches a missing field, so it is
      // refused, where a store that read no expiry as live would accept it.
      accept(
        '222-an-invite-stored-without-an-expiry-field-is-refused',
        { token: 73 },
        { more: liveInviteWithout(73, 'expiresAt') },
      );

      // The acceptor's state row is stored with `activeTokenHash: null`, as
      // the lease's first write of an email leaves it until a promotion: it
      // names no invite active, so the live invite 76 is refused and nothing
      // is written, where a read that took a null pointer for no state row
      // (210) would accept it.
      accept(
        '223-an-invite-whose-state-row-names-no-active-token-is-refused',
        { token: 76 },
        {
          more: liveInviteUnderState(
            76,
            stateRow(3, ACCEPTOR, { activeTokenHash: null }),
          ),
        },
      );

      // The same, with the acceptor's state row stored raw with no
      // `activeTokenHash` field.
      accept(
        '224-an-invite-whose-state-row-has-no-active-token-field-is-refused',
        { token: 77 },
        {
          more: liveInviteUnderState(
            77,
            without(stateRow(3, ACCEPTOR), 'activeTokenHash'),
          ),
        },
      );
    });

    // --- forgot password ---

    /**
     * The rows every forgot-password step starts from, decoys first:
     * - admin 1 (another email, generation 7): an admin read that lost
     *   `email` mints a token for it;
     * - admin 4 is the target, stored as `Reset.Admin@Example.Invalid`;
     * - token 41 (another admin, another email) stays;
     * - token 42 (admin 4, an old email) goes only through the `adminId`
     *   branch of the clear;
     * - token 43 (another admin, the target's email) goes only through the
     *   `email` branch;
     * - token 44 (an invite of the target's email) stays: the `purpose`
     *   predicate;
     * - token 45 (another admin, the email in mixed case) stays: the clear
     *   matches the email exactly.
     */
    const forgotWorld =
      (more: (at: Date) => World = () => ({})) =>
      (at: Date): World => {
        const extra = more(at);
        return {
          admins: [
            adminRow(1, 'decoy.admin@example.invalid', { session_version: 7 }),
            adminRow(4, 'Reset.Admin@Example.Invalid'),
            ...(extra.admins ?? []),
          ],
          tokens: [
            resetTokenRow(41, 'decoy.admin@example.invalid', adminId(1), at),
            resetTokenRow(
              42,
              'old.reset.address@example.invalid',
              adminId(4),
              at,
            ),
            resetTokenRow(43, RESETTER, adminId(8), at),
            inviteTokenRow(44, RESETTER, at),
            resetTokenRow(45, 'Reset.Admin@Example.Invalid', adminId(8), at),
            ...(extra.tokens ?? []),
          ],
        };
      };

    const forgot = (
      name: string,
      email: string,
      plan: StepPlan & { more?: (at: Date) => World } = {},
    ) =>
      step(
        name,
        { service: 'AdminInviteService', method: 'forgotPassword', email },
        () => service.forgotPassword(email),
        { world: forgotWorld(plan.more), ...plan },
      );

    describe('forgot password', () => {
      forgot(
        '301-a-known-email-in-another-case-clears-its-reset-tokens-and-mints-one',
        ' RESET.ADMIN@example.invalid ',
      );

      forgot(
        '302-an-unknown-email-answers-the-same-and-writes-nothing',
        'nobody.admin@example.invalid',
      );

      forgot(
        '303-an-admin-stored-with-no-generation-mints-a-generation-zero-token',
        'legacy.admin@example.invalid',
        {
          more: () => ({
            admins: [
              without(
                adminRow(5, 'legacy.admin@example.invalid'),
                'session_version',
              ),
            ],
          }),
        },
      );

      forgot(
        '304-a-reset-email-failure-is-logged-and-answers-the-same',
        RESETTER,
        { sends: [{ fail: new EmailDeliveryError('rate_limited') }] },
      );

      forgot('305-an-admin-read-store-failure-rejects', RESETTER, {
        installs: [failQuery(UserAdmin.name, 'findOne', 1)],
      });

      forgot(
        '306-a-clear-store-failure-rejects-before-a-token-is-minted',
        RESETTER,
        { installs: [failQuery(AdminToken.name, 'deleteMany', 1)] },
      );

      forgot('307-a-mint-store-failure-rejects-and-sends-nothing', RESETTER, {
        installs: [failCreate(AdminToken.name, 1)],
      });
    });

    // --- reset password ---

    /**
     * The rows every reset step starts from, decoys first:
     * - admin 6 (another email, the target's generation): an account write
     *   that lost `_id` moves it on instead;
     * - admin 4 is the target (`reset.admin@example.invalid`);
     * - token 46 (a live reset token of the same admin, another hash): a
     *   token read that lost `tokenHash` consumes it instead.
     * `version` is the generation both admins and token 46 are stored at.
     */
    const resetWorld =
      (more: (at: Date) => World = () => ({}), version: number | null = 3) =>
      (at: Date): World => {
        const extra = more(at);
        const generation = (row: Row) =>
          version === null
            ? without(row, 'session_version')
            : { ...row, session_version: version };
        return {
          admins: [
            generation(adminRow(6, 'twin.admin@example.invalid')),
            generation(adminRow(4, RESETTER)),
            ...(extra.admins ?? []),
          ],
          tokens: [
            resetTokenRow(46, RESETTER, adminId(4), at, {
              sessionVersion: version ?? 0,
            }),
            ...(extra.tokens ?? []),
          ],
        };
      };

    const reset = (
      name: string,
      input: {
        token: number | string;
        /** How the call names a token given as text (no token text is kept). */
        tokenLabel?: string;
        email?: string;
        password?: 'A' | 'B';
      },
      plan: StepPlan & {
        more?: (at: Date) => World;
        version?: number | null;
      } = {},
    ) => {
      const email = input.email ?? RESETTER;
      const password = input.password ?? 'B';
      const token =
        typeof input.token === 'number' ? RAW.reset(input.token) : input.token;
      step(
        name,
        {
          service: 'AdminInviteService',
          method: 'resetPassword',
          token:
            typeof input.token === 'number'
              ? `<reset token ${input.token}>`
              : (input.tokenLabel ?? JSON.stringify(input.token)),
          email,
          password: `<password ${password}>`,
        },
        () =>
          service.resetPassword({
            token,
            email,
            password: PASSWORDS[password],
          }),
        {
          world: resetWorld(
            plan.more,
            plan.version === undefined ? 3 : plan.version,
          ),
          ...plan,
        },
      );
    };

    /** Admin 4's reset token `n` at generation 3, with `row`. */
    const resetToken =
      (n: number, row: Row = {}) =>
      (at: Date): World => ({
        tokens: [resetTokenRow(n, RESETTER, adminId(4), at, row)],
      });

    /** Admin 4's reset token `n` at generation 3 without `field` (stored raw). */
    const resetTokenWithout =
      (n: number, field: string) =>
      (at: Date): World => ({
        tokens: [without(resetTokenRow(n, RESETTER, adminId(4), at), field)],
      });

    /**
     * `resetWorld` at generation 0 with both admins' `session_version`
     * stored raw as null (the schema requires a number, so only a raw write
     * stores a null).
     */
    const nullGenerationWorld =
      (more: (at: Date) => World) =>
      (at: Date): World => {
        const world = resetWorld(more, 0)(at);
        return {
          ...world,
          admins: world.admins?.map((row) => ({
            ...row,
            session_version: null,
          })),
        };
      };

    describe('reset password', () => {
      reset(
        '401-a-live-token-sets-the-password-and-moves-the-generation-on',
        {
          token: ` ${RAW.reset(47)} `,
          tokenLabel: '<reset token 47, with a space on each side>',
          email: ' Reset.Admin@Example.Invalid ',
        },
        { more: resetToken(47) },
      );

      reset(
        '402-a-generation-zero-token-resets-an-admin-stored-at-zero',
        { token: 48 },
        { version: 0, more: resetToken(48, { sessionVersion: 0 }) },
      );

      reset(
        '403-a-generation-zero-token-resets-an-admin-stored-with-no-generation',
        { token: 49 },
        { version: null, more: resetToken(49, { sessionVersion: 0 }) },
      );

      reset(
        '404-a-token-whose-generation-the-admin-moved-past-is-refused-and-nothing-commits',
        { token: 50 },
        { version: 4, more: resetToken(50, { sessionVersion: 3 }) },
      );

      reset(
        '405-a-generation-zero-token-for-an-admin-at-one-is-refused',
        { token: 51 },
        { version: 1, more: resetToken(51, { sessionVersion: 0 }) },
      );

      // An admin stored under `_id: null` at the token's generation: an
      // account write sent with no admin id would match it.
      reset(
        '406-a-token-with-no-admin-is-refused-and-nothing-commits',
        { token: 52 },
        {
          more: (at) => ({
            tokens: [
              without(resetTokenRow(52, RESETTER, adminId(4), at), 'adminId'),
            ],
          }),
          rawRows: () => [
            {
              collection: 'useradmins',
              row: {
                ...adminRow(8, 'null.id.admin@example.invalid'),
                _id: null,
              },
            },
          ],
        },
      );

      reset(
        '407-a-token-with-no-generation-is-refused-and-nothing-commits',
        { token: 53 },
        {
          more: (at) => ({
            tokens: [
              without(
                resetTokenRow(53, RESETTER, adminId(4), at),
                'sessionVersion',
              ),
            ],
          }),
        },
      );

      // The admins are stored at the token's own generation, so only the
      // integer check refuses it: the account write would match.
      reset(
        '408-a-token-with-a-fractional-generation-is-refused',
        { token: 54 },
        { version: 1.5, more: resetToken(54, { sessionVersion: 1.5 }) },
      );

      // The same, for the sign check.
      reset(
        '409-a-token-with-a-negative-generation-is-refused',
        { token: 55 },
        { version: -1, more: resetToken(55, { sessionVersion: -1 }) },
      );

      // The row of the presented hash is an invite that carries the admin and
      // the generation: a read that lost `purpose` would reset with it.
      reset(
        '410-an-invite-token-presented-as-a-reset-is-refused',
        { token: RAW.invite(56), tokenLabel: '<invite token 56>' },
        {
          more: (at) => ({
            tokens: [
              inviteTokenRow(56, RESETTER, at, {
                adminId: adminId(4),
                sessionVersion: 3,
              }),
            ],
          }),
        },
      );

      reset(
        '411-a-used-token-is-refused',
        { token: 57 },
        {
          more: resetToken(57, {
            usedAt: new Date(stepClock('411').getTime() - MINUTE),
          }),
        },
      );

      reset(
        '412-a-token-that-expires-at-this-instant-is-refused',
        { token: 58 },
        { more: resetToken(58, { expiresAt: stepClock('412') }) },
      );

      reset(
        '413-a-token-that-expires-a-millisecond-later-resets',
        { token: 59 },
        {
          more: resetToken(59, {
            expiresAt: new Date(stepClock('413').getTime() + 1),
          }),
        },
      );

      // The token read matches the email exactly: a read that lost `email`
      // finds this row, and the case-blind check after it lets it through.
      reset(
        '414-a-token-stored-with-the-email-in-another-case-is-refused',
        { token: 60 },
        { more: resetToken(60, { email: 'Reset.Admin@Example.Invalid' }) },
      );

      reset(
        '415-a-token-of-another-email-is-refused',
        { token: 61 },
        { more: resetToken(61, { email: 'twin.admin@example.invalid' }) },
      );

      // A live reset token of admin 4 stored under the hash of the empty
      // text: a call that went on with the blank token would reset with it.
      reset(
        '416-a-blank-token-is-refused-before-any-session',
        { token: '   ' },
        {
          more: (at) => ({
            tokens: [
              resetTokenRow(71, RESETTER, adminId(4), at, {
                tokenHash: sha256Hex(''),
              }),
            ],
          }),
        },
      );

      // Reset token 62 is stored with an empty email: a call that went on
      // with the blank email would match it.
      reset(
        '417-a-blank-email-is-refused-before-any-session',
        { token: 62, email: '   ' },
        {
          more: (at) => ({
            tokens: [resetTokenRow(62, '', adminId(4), at)],
          }),
        },
      );

      reset(
        '418-an-account-write-store-failure-rolls-the-consumed-token-back',
        { token: 63 },
        {
          more: resetToken(63),
          installs: [failQuery(UserAdmin.name, 'updateOne', 1)],
        },
      );

      reset(
        '419-an-audit-row-written-and-then-failed-rolls-every-write-back',
        { token: 64 },
        {
          more: resetToken(64),
          installs: [writeThenThrow(AdminActivityEvent.name)],
        },
      );

      reset(
        '420-a-commit-that-fails-once-runs-the-reset-again-and-commits-it-once',
        { token: 65 },
        {
          more: resetToken(65),
          installs: [killSessionAfterCreate(AdminActivityEvent.name)],
        },
      );

      reset(
        '421-a-token-read-store-failure-rejects-and-nothing-commits',
        { token: 66 },
        {
          more: resetToken(66),
          installs: [failQuery(AdminToken.name, 'findOneAndUpdate', 1)],
        },
      );

      reset(
        '422-a-lockout-clear-failure-is-logged-and-the-reset-still-succeeds',
        { token: 67 },
        {
          more: resetToken(67),
          clearFails: Object.assign(new Error('lockout store down'), {
            name: 'MongoServerError',
          }),
        },
      );

      reset(
        '423-a-lockout-clear-that-rejects-with-no-error-is-logged-as-unknown',
        { token: 69 },
        { more: resetToken(69), clearFails: 'lockout unreachable' },
      );

      // Reset token 74 is stored raw with no `usedAt` field: the consume in
      // the transaction finds it only through the null match on a missing
      // field (token 46, stored first, has another hash).
      reset(
        '424-a-live-reset-link-stored-without-a-used-at-field-resets',
        { token: 74 },
        { more: resetTokenWithout(74, 'usedAt') },
      );

      // Reset token 75 is stored raw with no `expiresAt` field: `$gt` never
      // matches a missing field, so it is refused and nothing commits, where
      // a store that read no expiry as live would reset with it.
      reset(
        '425-a-reset-link-stored-without-an-expiry-field-is-refused-and-nothing-commits',
        { token: 75 },
        { more: resetTokenWithout(75, 'expiresAt') },
      );

      // Admin 4 and its twin are stored raw with `session_version: null`,
      // the twin of 403's missing field: neither `session_version: 0` nor
      // `$exists: false` matches a stored null, so the generation-zero token
      // 78 is refused and nothing commits, where a filter that matched a
      // null (`session_version: null`) would take the row and fail its
      // `$inc`.
      reset(
        '426-a-generation-zero-token-for-an-admin-stored-with-a-null-generation-is-refused',
        { token: 78 },
        { world: nullGenerationWorld(resetToken(78, { sessionVersion: 0 })) },
      );

      it('two resets that present one token at once: one resets, the other is refused, the account moves on once', async () => {
        const at = stepClock('500');
        jest.setSystemTime(at);
        const side = app.side();
        const world = resetWorld(() => resetToken(68)(at))(at);
        for (const [collection, rows] of [
          ['useradmins', world.admins ?? []],
          ['admintokens', world.tokens ?? []],
          ['admin_invite_states', []],
          ['admin_activity_events', []],
        ] as const) {
          await side.collection(collection).deleteMany({});
          if (rows.length > 0) {
            await side
              .collection(collection)
              .insertMany(rows.map((row) => ({ ...row })));
          }
        }
        const restoreRandom = pinRandomBytes(500);
        let settled: PromiseSettledResult<unknown>[];
        try {
          settled = await Promise.allSettled([
            service.resetPassword({
              token: RAW.reset(68),
              email: RESETTER,
              password: PASSWORDS.A,
            }),
            service.resetPassword({
              token: RAW.reset(68),
              email: RESETTER,
              password: PASSWORDS.B,
            }),
          ]);
        } finally {
          restoreRandom();
        }
        const kinds = settled
          .map((result) =>
            result.status === 'fulfilled'
              ? 'reset'
              : `refused ${(result.reason as Error).name}: ${(result.reason as Error).message}`,
          )
          .sort();
        expect(kinds).toEqual([
          'refused BadRequestException: Invalid or expired reset link',
          'reset',
        ]);
        const target = await side
          .collection('useradmins')
          .findOne({ _id: adminId(4) });
        expect(target?.session_version).toBe(4);
        const winners = Object.values(PASSWORDS).filter((password) =>
          bcrypt.compareSync(password, String(target?.password)),
        );
        expect(winners).toHaveLength(1);
        const twin = await side
          .collection('useradmins')
          .findOne({ _id: adminId(6) });
        expect(twin?.session_version).toBe(3);
        const token = await side
          .collection('admintokens')
          .findOne({ _id: tokenId(68) });
        expect(token?.usedAt).toEqual(at);
        const decoy = await side
          .collection('admintokens')
          .findOne({ _id: tokenId(46) });
        expect(decoy?.usedAt).toBeNull();
        const audit = await side
          .collection('admin_activity_events')
          .find({})
          .toArray();
        expect(audit.map((row) => row.action)).toEqual([
          'admin_user.password_reset',
        ]);
      });
    });
  },
);
