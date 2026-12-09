import path from 'node:path';

import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { PostgresQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.postgres.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { StoredMediaService } from 'src/media/stored-media.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { PostgresReferralAdapter } from './referral.postgres.adapter';
import { ReferralPort } from './referral.port';
import { PostgresUserAccountAdapter } from './user-account.postgres.adapter';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-p7');

const RECORDED_AT = new Date('2026-11-16T05:00:00.000Z');
const REVOKED_AT = new Date('2026-11-16T06:00:00.000Z');

const MEMBER = new Types.ObjectId('639907a00000000000000001');
const OTHER = new Types.ObjectId('639907a00000000000000002');
const THIRD = new Types.ObjectId('639907a00000000000000003');
const FOURTH = new Types.ObjectId('639907a00000000000000004');
const VISIT_MEMBER = new Types.ObjectId('639907a00000000000000011');
const VISIT_OTHER = new Types.ObjectId('639907a00000000000000012');
const FIXTURE_IDS = new Set([
  MEMBER.toHexString(),
  OTHER.toHexString(),
  THIRD.toHexString(),
  FOURTH.toHexString(),
  VISIT_MEMBER.toHexString(),
  VISIT_OTHER.toHexString(),
]);

async function withEnv(
  vars: Record<string, string | null>,
  run: () => Promise<unknown>,
): Promise<unknown> {
  const before: Record<string, string | undefined> = { ...process.env };
  for (const [key, value] of Object.entries(vars)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(process.env),
    ])) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
}

function pinObjectIds(step: number): void {
  const ctor = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  ctor.PROCESS_UNIQUE = Uint8Array.from([0x63, 0x99, 0x07, step & 0xff, 0x0a]);
  ctor.index = 0;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return Array.prototype.map.call(value, plain);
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
      const hex = bson.toHexString();
      return {
        $oid: FIXTURE_IDS.has(hex) ? hex : 'assigned-by-the-server',
      };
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

function storeDown(): Error {
  return Object.assign(new Error('users store is down'), {
    name: 'MongoServerError',
  });
}

function thrownAnswer(error: unknown): unknown {
  if (
    error &&
    typeof error === 'object' &&
    'getResponse' in error &&
    typeof (error as { getResponse?: unknown }).getResponse === 'function'
  ) {
    const http = error as {
      name?: string;
      getStatus: () => number;
      getResponse: () => unknown;
    };
    return {
      threw: http.name ?? 'Error',
      status: http.getStatus(),
      response: plain(http.getResponse()),
    };
  }
  const err = error as { name?: string; message?: string; code?: unknown };
  return {
    threw: err.name ?? 'Error',
    message: err.message ?? '',
    code: err.code ?? null,
  };
}

function stripMongooseVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMongooseVersion);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__v') continue;
      out[k] = stripMongooseVersion(v);
    }
    return out;
  }
  return value;
}

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: plain(await run()) };
  } catch (error) {
    return thrownAnswer(error);
  }
}

describePg(
  'user.service User identity paths on PostgreSQL 19 (#6399 Part 7a / #6424)',
  () => {
    jest.setTimeout(180_000);
    let ctx: UserPgContext;
    let service: UserService;
    let down: UserService;
    let retiredDown: UserService;
    let retiredOnlyDown: UserService;
    let avatarDown: UserService;
    let phoneOutboxDown: UserService;

    const replayed = new Set<string>();
    const warningsSource = loggerWarningLog();

    async function buildService(
      userAccountPort: UserAccountPort,
      questOutboxPort?: QuestOutboxPort,
    ): Promise<UserService> {
      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          {
            provide: StoredMediaService,
            useValue: {
              replace: async (
                _file: unknown,
                _folder: unknown,
                previous?: string,
              ) =>
                previous
                  ? 'local-media:avatar-p7a.jpg'
                  : 'local-media:avatar-p7a-fresh.jpg',
              getReadableStream: async () => ({
                contentType: 'image/jpeg',
                stream: { kind: 'stub-stream' },
              }),
              isStoredInFolder: (stored: unknown) =>
                typeof stored === 'string' && stored.startsWith('local-media:'),
            },
          },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
          {
            provide: QuestOutboxPort,
            useValue:
              questOutboxPort ??
              new PostgresQuestOutboxAdapter(ctx.pool, ctx.schema),
          },
          {
            provide: UserAccountPort,
            useValue: userAccountPort,
          },
          {
            provide: ReferralPort,
            useValue: new PostgresReferralAdapter(ctx.pool, ctx.schema),
          },
        ],
      }).compile();
      return moduleRef.get(UserService);
    }

    function downPort(): UserAccountPort {
      const fail = () => Promise.reject(storeDown());
      return new Proxy({} as UserAccountPort, {
        get: (_target, prop) => {
          if (
            typeof prop === 'symbol' ||
            prop === 'then' ||
            prop.startsWith('on')
          ) {
            return undefined;
          }
          return fail;
        },
      });
    }

    function retiredDownPort(
      real: UserAccountPort,
      delegateNormalReads: boolean,
    ): UserAccountPort {
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'exists') {
            return (
              filter: Record<string, unknown>,
              options?: { hint?: string },
            ) => {
              if (options?.hint || 'retired_password_uids' in filter) {
                return Promise.reject(storeDown());
              }
              return delegateNormalReads
                ? target.exists(filter, options as never)
                : Promise.resolve(false);
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }

    function avatarDownPort(real: UserAccountPort): UserAccountPort {
      return new Proxy(real, {
        get(target, prop, receiver) {
          if (prop === 'modifyById' || prop === 'modifyOne') {
            return () => Promise.reject(storeDown());
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }

    function outboxDownPort(): QuestOutboxPort {
      return {
        upsertIfAbsent: () =>
          Promise.reject(
            Object.assign(new Error('outbox store is down'), {
              name: 'MongoServerError',
            }),
          ),
      } as unknown as QuestOutboxPort;
    }

    beforeAll(async () => {
      ctx = await startUserPg('user_p7_pg');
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
      const realPort = new PostgresUserAccountAdapter(ctx.pool, ctx.schema);
      service = await buildService(realPort);
      down = await buildService(downPort());
      retiredDown = await buildService(retiredDownPort(realPort, false));
      retiredOnlyDown = await buildService(retiredDownPort(realPort, true));
      avatarDown = await buildService(avatarDownPort(realPort));
      phoneOutboxDown = await buildService(realPort, outboxDownPort());
    });

    afterAll(async () => {
      jest.useRealTimers();
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    beforeEach(() => {
      delete process.env.QUEST_TASK_V2_ENABLED;
      delete process.env.RETIRED_PASSWORD_UIDS_INDEX_READY;
    });

    async function empty(): Promise<void> {
      await truncateUserPgTables(ctx, [
        'quest_outbox',
        'referralfunneldays',
        'referralvisits',
        'users',
      ]);
    }

    async function insertPgUserDoc(
      doc: Record<string, unknown>,
      withDefaults: boolean,
    ): Promise<void> {
      const tbl = pgTable('users', ctx.schema);
      const id = hexOf(
        (doc._id as Types.ObjectId | string | undefined) ??
          new Types.ObjectId(),
      );
      const now = new Date();
      const row = withDefaults
        ? {
            session_version: 0,
            email_verified: false,
            disabled: false,
            wallet_frozen: false,
            country: 'TH',
            market: 'TH',
            locale: 'en',
            created_at: now,
            updated_at: now,
            ...doc,
          }
        : doc;
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
          id, id_firebase, email, username, country, market, locale, privilege,
          mobile, phone, verified_phone_e164, referral_code, referred_by,
          id_google, id_facebook, id_line, id_telegram, id_password,
          retired_password_uids, email_verified, email_undeliverable_at,
          email_undeliverable_reason, session_version, avatar_url,
          disabled, wallet_frozen, created_at, updated_at
        ) VALUES (
          ${id},
          ${(row.id_firebase as string | undefined) ?? id},
          ${(row.email as string | undefined) ?? null},
          ${(row.username as string | undefined) ?? null},
          ${(row.country as string | undefined) ?? null},
          ${(row.market as string | undefined) ?? null},
          ${(row.locale as string | undefined) ?? null},
          ${(row.privilege as string | undefined) ?? null},
          ${(row.mobile as string | undefined) ?? null},
          ${(row.phone as string | undefined) ?? null},
          ${(row.verified_phone_e164 as string | undefined) ?? null},
          ${(row.referral_code as string | undefined) ?? null},
          ${(row.referred_by as string | undefined) ?? null},
          ${(row.id_google as string | undefined) ?? null},
          ${(row.id_facebook as string | undefined) ?? null},
          ${(row.id_line as string | undefined) ?? null},
          ${(row.id_telegram as string | undefined) ?? null},
          ${(row.id_password as string | undefined) ?? null},
          ${(row.retired_password_uids as string[] | undefined) ?? null},
          ${(row.email_verified as boolean | undefined) ?? null},
          ${(row.email_undeliverable_at as Date | undefined) ?? null},
          ${(row.email_undeliverable_reason as string | undefined) ?? null},
          ${(row.session_version as number | undefined) ?? null},
          ${(row.avatar_url as string | undefined) ?? null},
          ${(row.disabled as boolean | undefined) ?? null},
          ${(row.wallet_frozen as boolean | undefined) ?? null},
          ${(row.created_at as Date | undefined) ?? null},
          ${(row.updated_at as Date | undefined) ?? null}
        )`,
      );
    }

    const createPgUser = (doc: Record<string, unknown>) =>
      insertPgUserDoc(doc, true);
    const insertRawPgUser = (doc: Record<string, unknown>) =>
      insertPgUserDoc(doc, false);

    async function seedUsers(
      member: Record<string, unknown> = {},
      other: Record<string, unknown> = {},
    ): Promise<void> {
      await createPgUser({
        _id: OTHER,
        id_firebase: 'firebase-other',
        email: 'other@example.test',
        username: 'other',
        ...other,
      });
      await createPgUser({
        _id: MEMBER,
        id_firebase: 'firebase-member',
        email: 'member@example.test',
        username: 'member',
        ...member,
      });
    }

    async function seedVisits(forMember: boolean): Promise<void> {
      const tbl = pgTable('referralvisits', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
          id, view_id, referral_code, device, consent_granted,
          steps_reached, trail, first_seen_at, last_seen_at, converted_user_id
        ) VALUES (
          ${hexOf(VISIT_OTHER)}, 'view-other', 'CODEOTHER', 'android', false,
          ${[]}::text[], ${JSON.stringify([])}::jsonb,
          ${RECORDED_AT}, ${RECORDED_AT}, ${hexOf(OTHER)}
        )`,
      );
      if (!forMember) return;
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
          id, view_id, referral_code, device, consent_granted,
          steps_reached, trail, first_seen_at, last_seen_at, converted_user_id
        ) VALUES (
          ${hexOf(VISIT_MEMBER)}, 'view-member', 'CODEMEMBER', 'iphone', true,
          ${['signup_completed']}::text[], ${JSON.stringify([])}::jsonb,
          ${RECORDED_AT}, ${RECORDED_AT}, ${hexOf(MEMBER)}
        )`,
      );
    }

    function itStep(
      file: string,
      title: string,
      method: string,
      args: unknown,
      run: (step: number) => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): void {
      const step = Number(file.split('-', 1)[0]);
      it(`${file} ${title}`, async () => {
        replayed.add(`${file}.json`);
        await empty();
        jest.setSystemTime(RECORDED_AT);
        if (prepare) await prepare();
        await warningsSource.begin();
        pinObjectIds(step);
        const actualOutput = JSON.parse(
          JSON.stringify(await settled(() => run(step))),
        ) as { threw?: string; status?: number };
        const warnings = await warningsSource.end();

        const recorded = readRecordedJson<{
          call: unknown;
          output: { threw?: string; status?: number };
          effects: { warnings?: unknown[] };
        }>(RECORDED_DIR, file);

        expect({
          service: 'UserService',
          method,
          args: JSON.parse(JSON.stringify(plain(args))),
        }).toStrictEqual(recorded.call);

        if (recorded.output.threw && recorded.output.status === undefined) {
          expect(actualOutput.threw).toBeDefined();
          expect(actualOutput.status).toBeUndefined();
        } else {
          expect(stripMongooseVersion(actualOutput)).toStrictEqual(
            stripMongooseVersion(recorded.output),
          );
        }
        if (recorded.effects.warnings !== undefined) {
          expect(warnings).toStrictEqual(recorded.effects.warnings);
        }
      });
    }

    itStep(
      '01-create-insert',
      'v2 off inserts a new firebase account and leaves the other member',
      'createFromFirebase',
      { id_firebase: 'firebase-new', username: 'new-member' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-new',
          username: 'new-member',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '02-create-upsert-same-firebase',
      'a second write for the same firebase id updates that row',
      'createFromFirebase',
      { id_firebase: 'firebase-member', username: 'renamed-member' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-member',
          username: 'renamed-member',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '03-create-v2-refuses',
      'task v2 on refuses before any write',
      'createFromFirebase',
      { id_firebase: 'firebase-blocked', taskV2: true },
      () =>
        withEnv({ QUEST_TASK_V2_ENABLED: 'true' }, () =>
          service.createFromFirebase({
            id_firebase: 'firebase-blocked',
          } as never),
        ),
      () => seedUsers(),
    );

    itStep(
      '04-create-store-down',
      'a down user store rejects the insert',
      'createFromFirebase',
      { id_firebase: 'firebase-new' },
      () => down.createFromFirebase({ id_firebase: 'firebase-new' } as never),
    );

    itStep(
      '05-find-one-found',
      'finds the member by firebase id and not the other member',
      'findOne',
      { id_firebase: 'firebase-member' },
      () => service.findOne({ id_firebase: 'firebase-member' }),
      () => seedUsers(),
    );

    itStep(
      '06-find-one-missing',
      'a firebase id nobody holds is null',
      'findOne',
      { id_firebase: 'firebase-missing' },
      () => service.findOne({ id_firebase: 'firebase-missing' }),
      () => seedUsers(),
    );

    itStep(
      '07-find-one-bad-id',
      'a non-object id is rejected',
      'findOne',
      { _id: 'not-an-id' },
      () => service.findOne({ _id: 'not-an-id' }),
      () => seedUsers(),
    );

    itStep(
      '08-find-one-legacy-no-version',
      'a raw row with no __v still resolves',
      'findOne',
      { id_firebase: 'firebase-legacy' },
      () => service.findOne({ id_firebase: 'firebase-legacy' }),
      async () => {
        await insertRawPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
          username: 'legacy',
        });
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
      },
    );

    itStep(
      '09-find-one-store-down',
      'a down user store rejects the read',
      'findOne',
      { id_firebase: 'firebase-member' },
      () => down.findOne({ id_firebase: 'firebase-member' }),
    );

    itStep(
      '10-count-zero',
      'no row matches',
      'countBy',
      { id_firebase: 'firebase-missing', limit: 2 },
      () => service.countBy({ id_firebase: 'firebase-missing' }, 2),
      () => seedUsers(),
    );

    itStep(
      '11-count-one-decoy',
      'the other member does not count toward this firebase id',
      'countBy',
      { id_firebase: 'firebase-member', limit: 2 },
      () => service.countBy({ id_firebase: 'firebase-member' }, 2),
      () => seedUsers(),
    );

    itStep(
      '12-count-capped',
      'the count stops at the limit',
      'countBy',
      { username: 'twin', limit: 1 },
      () => service.countBy({ username: 'twin' }, 1),
      async () => {
        await seedUsers({ username: 'twin' }, { username: 'twin' });
        await createPgUser({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'not-twin',
        });
      },
    );

    itStep(
      '13-count-store-down',
      'a down user store rejects the count',
      'countBy',
      { id_firebase: 'firebase-member', limit: 2 },
      () => down.countBy({ id_firebase: 'firebase-member' }, 2),
    );

    itStep(
      '14-claim-email-success',
      "re-claims this member's own address and clears an undeliverable mark",
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: '  Member@Example.Test ' },
      () => service.claimVerifiedEmail(MEMBER, '  Member@Example.Test '),
      () =>
        seedUsers({
          email_undeliverable_at: RECORDED_AT,
          email_undeliverable_reason: 'hard_bounce',
        }),
    );

    itStep(
      '15-claim-email-blank',
      'a blank email is refused before the unique index',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: '   ' },
      () => service.claimVerifiedEmail(MEMBER, '   '),
      () => seedUsers(),
    );

    itStep(
      '16-claim-email-missing',
      'a missing member claims nothing',
      'claimVerifiedEmail',
      {
        id: '639907a00000000000000099',
        email: 'free@example.test',
      },
      () =>
        service.claimVerifiedEmail(
          '639907a00000000000000099',
          'free@example.test',
        ),
      () => seedUsers(),
    );

    itStep(
      '17-claim-email-duplicate',
      'an email the other member holds is a conflict and writes nothing',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: 'other@example.test' },
      () => service.claimVerifiedEmail(MEMBER, 'other@example.test'),
      () => seedUsers(),
    );

    itStep(
      '18-claim-email-password-uid',
      'a password uid is stored beside the verified email',
      'claimVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        email: 'pass@example.test',
        passwordUid: 'password-uid-1',
        now: REVOKED_AT.toISOString(),
      },
      () =>
        service.claimVerifiedEmail(
          MEMBER,
          'pass@example.test',
          'password-uid-1',
          REVOKED_AT,
        ),
      () => seedUsers(),
    );

    itStep(
      '19-claim-email-store-down',
      'a down user store rejects the claim and is not a conflict',
      'claimVerifiedEmail',
      { id: MEMBER.toHexString(), email: 'free@example.test' },
      () => down.claimVerifiedEmail(MEMBER, 'free@example.test'),
    );

    itStep(
      '20-replace-email-success',
      'replaces the verified email while it is still the expected one',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '21-replace-email-mismatch',
      'a different current email matches nothing, including the other member',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'stale@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'stale@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }, { email_verified: true }),
    );

    itStep(
      '22-replace-email-duplicate',
      'the other member already holds the new email',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'other@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'other@example.test',
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '23-replace-email-blank',
      'a blank new email is refused before the write',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: '',
        next: '   ',
      },
      () => service.replaceVerifiedEmail(MEMBER, '', '   '),
      () => seedUsers(),
    );

    itStep(
      '24-replace-email-revoke-sessions',
      'a session stamp and retired password uids ride on the same write',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'moved@example.test',
        passwordUid: 'password-uid-2',
        endSessionsAt: REVOKED_AT.toISOString(),
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'moved@example.test',
          'password-uid-2',
          { remove: ['old-password-uid'], retire: ['retired-password-uid'] },
          REVOKED_AT,
        ),
      () => seedUsers({ email_verified: true }),
    );

    itStep(
      '25-replace-email-store-down',
      'a down user store rejects the replace and is not a conflict',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
      },
      () =>
        down.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
    );

    itStep(
      '26-claim-phone-success',
      'claims a free phone and does not touch the other member or their visit',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000001' },
      () => service.claimVerifiedPhone(MEMBER, '+66810000001'),
      async () => {
        await seedUsers();
        await seedVisits(false);
      },
    );

    itStep(
      '27-claim-phone-referrer-and-visit',
      'a referred member with a visit also queues recovery and records the step',
      'claimVerifiedPhone',
      {
        id: MEMBER.toHexString(),
        phone: '+66810000003',
        phoneLoginUid: 'phone-uid-1',
        referredBy: OTHER.toHexString(),
      },
      () => service.claimVerifiedPhone(MEMBER, '+66810000003', 'phone-uid-1'),
      async () => {
        await seedUsers({ referred_by: OTHER.toHexString() });
        await seedVisits(true);
      },
    );

    itStep(
      '28-claim-phone-duplicate',
      'a phone the other member holds is a conflict',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000002' },
      () => service.claimVerifiedPhone(MEMBER, '+66810000002'),
      () =>
        seedUsers(
          {},
          { mobile: '+66810000002', verified_phone_e164: '+66810000002' },
        ),
    );

    itStep(
      '29-claim-phone-missing',
      'a missing member claims no phone and skips the referral step',
      'claimVerifiedPhone',
      { id: '639907a00000000000000099', phone: '+66810000004' },
      () =>
        service.claimVerifiedPhone('639907a00000000000000099', '+66810000004'),
      () => seedUsers(),
    );

    itStep(
      '30-claim-phone-store-down',
      'a down user store rejects the phone claim',
      'claimVerifiedPhone',
      { id: MEMBER.toHexString(), phone: '+66810000005' },
      () => down.claimVerifiedPhone(MEMBER, '+66810000005'),
    );

    itStep(
      '31-firebase-other-holds',
      'another member holding the uid in a login field counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-shared' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared'),
      () => seedUsers({}, { id_google: 'uid-shared' }),
    );

    itStep(
      '32-firebase-only-self',
      'the linking member alone does not count as another holder',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'firebase-member' },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member'),
      () => seedUsers(),
    );

    itStep(
      '33-firebase-fields-subset',
      'only the fields the caller names are searched',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'uid-shared',
        fields: ['id_password'],
      },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared', [
          'id_password',
        ]),
      () => seedUsers({}, { id_google: 'uid-shared' }),
    );

    itStep(
      '34-firebase-empty-uid',
      'an empty uid is refused before a read',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: '   ' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, '   '),
      () => seedUsers(),
    );

    itStep(
      '35-firebase-store-down',
      'a down user store rejects the lookup instead of answering free',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-shared' },
      () => down.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-shared'),
    );

    itStep(
      '36-firebase-retired-off',
      'the retired list is not asked until the index flag is exactly true',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: false },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '37-firebase-retired-on',
      'with the index ready, a retired uid on the other member counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '38-firebase-retired-lookup-down',
      'a failed retired lookup is refused, not answered as free',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredDown.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-retired'),
        ),
    );

    itStep(
      '39-firebase-any-holds',
      'any account holding the uid blocks a new registration',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-shared' },
      () => service.firebaseLoginHeldByAnyAccount('uid-shared'),
      () => seedUsers({}, { id_password: 'uid-shared' }),
    );

    itStep(
      '40-firebase-any-free',
      'a uid nobody holds is free',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-free' },
      () => service.firebaseLoginHeldByAnyAccount('uid-free'),
      () => seedUsers(),
    );

    itStep(
      '41-firebase-any-retired-on',
      'with the index ready, any account retired uid counts',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '42-claim-google-success',
      'claims a free google identity and leaves the other member',
      'claimSocialIdentity',
      {
        id: MEMBER.toHexString(),
        field: 'id_google',
        value: 'google-uid-1',
      },
      () => service.claimSocialIdentity(MEMBER, 'id_google', 'google-uid-1'),
      () => seedUsers(),
    );

    itStep(
      '43-claim-line-duplicate',
      'a LINE handle the other member holds is a conflict',
      'claimSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line', value: 'U-line-taken' },
      () => service.claimSocialIdentity(MEMBER, 'id_line', 'U-line-taken'),
      () => seedUsers({}, { id_line: 'U-line-taken' }),
    );

    itStep(
      '44-claim-social-store-down',
      'a down user store rejects the social claim and is not a conflict',
      'claimSocialIdentity',
      {
        id: MEMBER.toHexString(),
        field: 'id_facebook',
        value: 'facebook-uid-1',
      },
      () => down.claimSocialIdentity(MEMBER, 'id_facebook', 'facebook-uid-1'),
    );

    itStep(
      '45-release-line-success',
      'unsets the LINE handle so the partial index stops tracking it',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => service.releaseSocialIdentity(MEMBER, 'id_line'),
      () => seedUsers({ id_line: 'U-line-mine' }),
    );

    itStep(
      '46-release-line-missing',
      'releasing a missing member changes nothing',
      'releaseSocialIdentity',
      { id: '639907a00000000000000099', field: 'id_telegram' },
      () =>
        service.releaseSocialIdentity(
          '639907a00000000000000099',
          'id_telegram',
        ),
      () => seedUsers({ id_telegram: 'tg-mine' }),
    );

    itStep(
      '47-session-bump',
      'sign-out everywhere bumps the version and stamps the revocation time',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => service.incrementSessionVersion(MEMBER, REVOKED_AT),
      () => seedUsers({ session_version: 4 }),
    );

    itStep(
      '48-session-missing',
      'a missing member bumps nothing',
      'incrementSessionVersion',
      {
        id: '639907a00000000000000099',
        revokedAt: REVOKED_AT.toISOString(),
      },
      () =>
        service.incrementSessionVersion(
          new Types.ObjectId('639907a00000000000000099'),
          REVOKED_AT,
        ),
      () => seedUsers(),
    );

    itStep(
      '49-session-legacy-no-version',
      'a legacy row with no session_version still bumps once',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => service.incrementSessionVersion(MEMBER, REVOKED_AT),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          session_version: 9,
        });
        await insertRawPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
        });
      },
    );

    itStep(
      '50-update-username-and-blank-email',
      'a blank email is unset, and the other member is untouched',
      'update',
      {
        id: MEMBER.toHexString(),
        username: 'member-handle',
        email: '',
      },
      () =>
        service.update(MEMBER, {
          username: 'member-handle',
          email: '',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '51-update-missing',
      'updating a missing member writes nothing',
      'update',
      { id: '639907a00000000000000099', username: 'ghost' },
      () =>
        service.update(new Types.ObjectId('639907a00000000000000099'), {
          username: 'ghost',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '52-update-profile-drops-server-fields',
      'a self-service profile write keeps the handle and drops email and privilege',
      'updateProfile',
      {
        id: MEMBER.toHexString(),
        username: 'self-handle',
        country: 'vn',
        email: 'nope@example.test',
        privilege: 'root',
      },
      () =>
        service.updateProfile(MEMBER, {
          username: 'self-handle',
          country: 'vn',
          email: 'nope@example.test',
          privilege: 'root',
        } as never),
      () => seedUsers(),
    );

    itStep(
      '53-avatar-upload',
      'stores the new avatar url on the member only',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        service.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'local-media:old-avatar.jpg' }),
    );

    itStep(
      '54-avatar-missing-user',
      'a missing member is refused before the media write is stored',
      'uploadProfileAvatar',
      { id: '639907a00000000000000099' },
      () =>
        service.uploadProfileAvatar(
          new Types.ObjectId('639907a00000000000000099'),
          { originalname: 'a.jpg' } as never,
        ),
      () => seedUsers(),
    );

    itStep(
      '55-avatar-store-down',
      'a down user store rejects the avatar read',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        down.uploadProfileAvatar(MEMBER, { originalname: 'a.jpg' } as never),
    );

    itStep(
      '56-avatar-stream-match',
      'a matching avatar ref opens the stream',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-p7a.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:avatar-p7a.jpg'),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '57-avatar-stream-mismatch',
      'a different ref is refused',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:other.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:other.jpg'),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '58-locale-success',
      'sets only the locale and reads it back normalized',
      'updateLocale',
      { id: MEMBER.toHexString(), locale: 'th-TH' },
      () => service.updateLocale(MEMBER.toHexString(), 'th-TH'),
      () => seedUsers(),
    );

    itStep(
      '59-locale-bad-id',
      'a non-object id is refused before a write',
      'updateLocale',
      { id: 'not-an-id', locale: 'en' },
      () => service.updateLocale('not-an-id', 'en'),
      () => seedUsers(),
    );

    itStep(
      '60-locale-missing',
      'a missing member is unauthorized',
      'updateLocale',
      { id: '639907a00000000000000099', locale: 'en' },
      () => service.updateLocale('639907a00000000000000099', 'en'),
      () => seedUsers(),
    );

    itStep(
      '61-locale-store-down',
      'a down user store rejects the locale write',
      'updateLocale',
      { id: MEMBER.toHexString(), locale: 'en' },
      () => down.updateLocale(MEMBER.toHexString(), 'en'),
    );

    itStep(
      '62-country-success',
      'canonicalises the country onto the member only',
      'updateCountry',
      { id: MEMBER.toHexString(), country: 'vn' },
      () => service.updateCountry({ country: 'vn' }, MEMBER.toHexString()),
      () => seedUsers(),
    );

    itStep(
      '63-country-bad-id',
      'a non-object id is rejected before a write',
      'updateCountry',
      { id: 'not-an-id', country: 'vn' },
      () => service.updateCountry({ country: 'vn' }, 'not-an-id'),
      () => seedUsers(),
    );

    itStep(
      '64-country-store-down',
      'a down user store rejects the country write',
      'updateCountry',
      { id: MEMBER.toHexString(), country: 'vn' },
      () => down.updateCountry({ country: 'vn' }, MEMBER.toHexString()),
    );

    itStep(
      '65-create-flag-not-exactly-true',
      'a task-v2 flag that is not exactly true still inserts',
      'createFromFirebase',
      { id_firebase: 'firebase-new', username: 'new-member', taskV2: '1' },
      () =>
        withEnv({ QUEST_TASK_V2_ENABLED: '1' }, () =>
          service.createFromFirebase({
            id_firebase: 'firebase-new',
            username: 'new-member',
          } as never),
        ),
      () => seedUsers(),
    );

    itStep(
      '66-replace-email-unverified',
      'the expected email on an unverified row matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        emailVerified: false,
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: false }, { email_verified: true }),
    );

    itStep(
      '67-firebase-only-facebook',
      'the uid counts when the other member holds it only in id_facebook',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-facebook' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-facebook'),
      () => seedUsers({}, { id_facebook: 'uid-facebook' }),
    );

    itStep(
      '68-firebase-only-firebase-field',
      'the uid counts when the other member holds it only in id_firebase',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-only-firebase' },
      () =>
        service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-only-firebase'),
      () => seedUsers({}, { id_firebase: 'uid-only-firebase' }),
    );

    itStep(
      '69-firebase-only-password',
      'the uid counts when the other member holds it only in id_password',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-password' },
      () => service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-password'),
      () => seedUsers({}, { id_password: 'uid-password' }),
    );

    itStep(
      '70-firebase-any-retired-off',
      'the any-account check does not ask the retired list until the flag is exactly true',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: false },
      () => service.firebaseLoginHeldByAnyAccount('uid-retired'),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '71-claim-social-missing',
      'claiming a social id for a missing member writes nothing',
      'claimSocialIdentity',
      {
        id: '639907a00000000000000099',
        field: 'id_google',
        value: 'google-uid-missing',
      },
      () =>
        service.claimSocialIdentity(
          '639907a00000000000000099',
          'id_google',
          'google-uid-missing',
        ),
      () => seedUsers({}, { id_google: 'google-uid-other' }),
    );

    itStep(
      '72-country-missing',
      'a missing member gets no country write',
      'updateCountry',
      { id: '639907a00000000000000099', country: 'vn' },
      () =>
        service.updateCountry({ country: 'vn' }, '639907a00000000000000099'),
      () => seedUsers(),
    );

    itStep(
      '73-avatar-stream-missing',
      'streaming for a missing member is refused',
      'streamProfileAvatar',
      { id: '639907a00000000000000099', ref: 'local-media:avatar-p7a.jpg' },
      () =>
        service.streamProfileAvatar(
          new Types.ObjectId('639907a00000000000000099'),
          'local-media:avatar-p7a.jpg',
        ),
      () => seedUsers({ avatar_url: 'local-media:avatar-p7a.jpg' }),
    );

    itStep(
      '74-avatar-update-down',
      'a failed avatar update rejects after the read and leaves the row',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        avatarDown.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'local-media:old-avatar.jpg' }),
    );

    itStep(
      '75-firebase-any-retired-lookup-down',
      'a failed any-account retired lookup is refused, not answered as free',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredDown.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
    );

    itStep(
      '76-update-legacy-envelope',
      'a wrapped data envelope is unwrapped before the write',
      'update',
      { id: MEMBER.toHexString(), username: 'enveloped' },
      () =>
        service.update(MEMBER, {
          data: { username: 'enveloped' },
        } as never),
      () => seedUsers(),
    );

    itStep(
      '77-update-profile-legacy-envelope',
      'a self-service profile unwraps a data envelope and still drops privilege',
      'updateProfile',
      {
        id: MEMBER.toHexString(),
        username: 'enveloped-self',
        privilege: 'root',
      },
      () =>
        service.updateProfile(MEMBER, {
          data: { username: 'enveloped-self', privilege: 'root' },
        } as never),
      () => seedUsers(),
    );

    itStep(
      '78-avatar-foreign-ref',
      'a foreign avatar url is replaced without deleting that ref',
      'uploadProfileAvatar',
      { id: MEMBER.toHexString() },
      () =>
        service.uploadProfileAvatar(MEMBER, {
          originalname: 'a.jpg',
        } as never),
      () => seedUsers({ avatar_url: 'https://cdn.example.test/not-ours.jpg' }),
    );

    itStep(
      '79-update-profile-missing',
      'a missing member keeps every profile row',
      'updateProfile',
      { id: '639907a00000000000000099', username: 'ghost-name' },
      () =>
        service.updateProfile(new Types.ObjectId('639907a00000000000000099'), {
          username: 'ghost-name',
        }),
      () => seedUsers(),
    );

    itStep(
      '80-avatar-stream-held-by-other',
      'a ref held only by the other member is not this member avatar',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-other.jpg' },
      () => service.streamProfileAvatar(MEMBER, 'local-media:avatar-other.jpg'),
      () =>
        seedUsers(
          { avatar_url: 'local-media:avatar-member.jpg' },
          { avatar_url: 'local-media:avatar-other.jpg' },
        ),
    );

    itStep(
      '81-firebase-any-only-facebook',
      'any account counts a uid held only in id_facebook',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-facebook' },
      () => service.firebaseLoginHeldByAnyAccount('uid-facebook'),
      () => seedUsers({}, { id_facebook: 'uid-facebook' }),
    );

    itStep(
      '82-firebase-any-only-firebase-field',
      'any account counts a uid held only in id_firebase',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-only-firebase' },
      () => service.firebaseLoginHeldByAnyAccount('uid-only-firebase'),
      () => seedUsers({}, { id_firebase: 'uid-only-firebase' }),
    );

    itStep(
      '83-firebase-retired-self',
      'a uid this member retired does not count as another account',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-self-retired', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-self-retired'),
        ),
      () => seedUsers({ retired_password_uids: ['uid-self-retired'] }),
    );

    itStep(
      '84-firebase-retired-flag-not-exactly-true',
      'a truthy flag that is not the string true does not ask the retired list',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-retired', ready: '1' },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: '1' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-retired'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired'] }),
    );

    itStep(
      '85-count-default-limit',
      'omitting the limit counts two matches, which is the production default',
      'countBy',
      { username: 'twin' },
      () => service.countBy({ username: 'twin' }),
      async () => {
        await seedUsers({ username: 'member' }, { username: 'twin' });
        await createPgUser({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'twin',
        });
      },
    );

    itStep(
      '86-release-line-keeps-google',
      'releasing LINE leaves the Google login on the same member',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => service.releaseSocialIdentity(MEMBER, 'id_line'),
      () => seedUsers({ id_line: 'U-line-mine', id_google: 'google-kept' }),
    );

    itStep(
      '87-claim-phone-outbox-down',
      'a failed recovery outbox is logged and the phone claim still lands',
      'claimVerifiedPhone',
      {
        id: MEMBER.toHexString(),
        phone: '+66810000006',
        referredBy: OTHER.toHexString(),
      },
      () => phoneOutboxDown.claimVerifiedPhone(MEMBER, '+66810000006'),
      async () => {
        await seedUsers({ referred_by: OTHER.toHexString() });
        await seedVisits(true);
      },
    );

    itStep(
      '88-firebase-any-store-down',
      'a down user store rejects the any-account lookup',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-shared' },
      () => down.firebaseLoginHeldByAnyAccount('uid-shared'),
    );

    itStep(
      '89-release-store-down',
      'a down user store rejects releasing a login',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_line' },
      () => down.releaseSocialIdentity(MEMBER, 'id_line'),
    );

    itStep(
      '90-session-store-down',
      'a down user store rejects the session bump',
      'incrementSessionVersion',
      { id: MEMBER.toHexString(), revokedAt: REVOKED_AT.toISOString() },
      () => down.incrementSessionVersion(MEMBER, REVOKED_AT),
    );

    itStep(
      '91-update-store-down',
      'a down user store rejects the account update',
      'update',
      { id: MEMBER.toHexString(), username: 'member-handle' },
      () => down.update(MEMBER, { username: 'member-handle' }),
    );

    itStep(
      '92-update-profile-store-down',
      'a down user store rejects the profile update',
      'updateProfile',
      { id: MEMBER.toHexString(), username: 'member-self' },
      () => down.updateProfile(MEMBER, { username: 'member-self' }),
    );

    itStep(
      '93-stream-store-down',
      'a down user store rejects the avatar stream',
      'streamProfileAvatar',
      { id: MEMBER.toHexString(), ref: 'local-media:avatar-p7a.jpg' },
      () => down.streamProfileAvatar(MEMBER, 'local-media:avatar-p7a.jpg'),
    );

    // The filter is `_id`, the expected email and `email_verified`. `email` is
    // unique, but the expected email comes from the caller: when it is the
    // other member's verified address, only `_id` keeps that row unwritten.
    itStep(
      '94-replace-email-expected-is-other-members',
      "the other member's verified address as the expected one changes no row",
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'other@example.test',
        next: 'next@example.test',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'other@example.test',
          'next@example.test',
        ),
      () => seedUsers({ email_verified: true }, { email_verified: true }),
    );

    // Steps 31 and 67 to 69 hold the uid in each login field for the
    // another-account check. Steps 39, 81 and 82 do it for the any-account
    // check; this is its id_google row.
    itStep(
      '95-firebase-any-only-google',
      'any account counts a uid held only in id_google',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google' },
      () => service.firebaseLoginHeldByAnyAccount('uid-google'),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // The default limit with limit + 1 matching rows, after a row that fails
    // the filter: a default of 1 answers 1, a default of 3 or none answers 3.
    itStep(
      '96-count-default-limit-three-matches',
      'three matches with no limit count as two, the production cap',
      'countBy',
      { username: 'twin' },
      () => service.countBy({ username: 'twin' }),
      async () => {
        await seedUsers({ username: 'twin' }, { username: 'not-twin' });
        await createPgUser({
          _id: THIRD,
          id_firebase: 'firebase-third',
          email: 'third@example.test',
          username: 'twin',
        });
        await createPgUser({
          _id: FOURTH,
          id_firebase: 'firebase-fourth',
          email: 'fourth@example.test',
          username: 'twin',
        });
      },
    );

    // Steps 97, 98 and 101 to 106 store a row lacking a field that a filter
    // or an update of these calls reads, and 99 and 100 give the retired uid
    // a decoy with another value. The other member goes in first, as
    // everywhere.
    //
    // The replace filter matches `email` and `email_verified`, and a member
    // row can lack either: `email` has no default (phone and LINE accounts,
    // or a blank email that `update` unset, step 50), and rows written before
    // its default have no `email_verified`. Each step stores a member row
    // lacking one of them, and the change matches nothing.
    itStep(
      '97-replace-email-legacy-no-verified-flag',
      'a legacy row with the expected address and no email_verified matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        memberLacks: 'email_verified',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
        });
        await insertRawPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
        });
      },
    );

    itStep(
      '98-replace-email-verified-no-address',
      'a verified row with no email matches nothing',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'next@example.test',
        memberLacks: 'email',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'next@example.test',
        ),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
        });
        await createPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          username: 'member',
          email_verified: true,
        });
      },
    );

    // With the index ready, the retired list is asked for this uid. The other
    // member retired a DIFFERENT uid, so only the uid keeps that row out, and
    // both lookups answer that the asked uid is free.
    itStep(
      '99-firebase-retired-on-other-uid',
      'with the index ready, another member who retired a different uid does not count',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-free', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-free'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired-other'] }),
    );

    itStep(
      '100-firebase-any-retired-on-free',
      'with the index ready, a uid no account retired is free for registration',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-free', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-free'),
        ),
      () => seedUsers({}, { retired_password_uids: ['uid-retired-other'] }),
    );

    // Mongoose sends the schema defaults as `$setOnInsert`, which a matched
    // row does not take, so a legacy row keeps lacking them.
    itStep(
      '101-create-upsert-legacy-row',
      'the upsert of a legacy row adds none of the insert defaults to it',
      'createFromFirebase',
      { id_firebase: 'firebase-legacy', username: 'legacy-renamed' },
      () =>
        service.createFromFirebase({
          id_firebase: 'firebase-legacy',
          username: 'legacy-renamed',
        } as never),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
        await insertRawPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-legacy',
          email: 'legacy@example.test',
          username: 'legacy',
        });
      },
    );

    // `$inc` on a missing session_version sets it to 1, as step 49 shows for
    // incrementSessionVersion.
    itStep(
      '102-replace-email-revoke-legacy-no-version',
      'ending sessions on a legacy row with no session_version sets it to 1',
      'replaceVerifiedEmail',
      {
        id: MEMBER.toHexString(),
        expected: 'member@example.test',
        next: 'moved@example.test',
        endSessionsAt: REVOKED_AT.toISOString(),
        memberLacks: 'session_version',
      },
      () =>
        service.replaceVerifiedEmail(
          MEMBER,
          'member@example.test',
          'moved@example.test',
          undefined,
          undefined,
          REVOKED_AT,
        ),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
          email_verified: true,
          session_version: 9,
        });
        await insertRawPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
          email_verified: true,
        });
      },
    );

    // `$unset` of a field the member does not hold is a no-op, and the write
    // still lands. The clock moves on first, so the update stamp shows it.
    itStep(
      '103-release-telegram-not-held',
      'releasing a Telegram login the member does not hold still writes the member',
      'releaseSocialIdentity',
      { id: MEMBER.toHexString(), field: 'id_telegram' },
      () => {
        jest.setSystemTime(REVOKED_AT);
        return service.releaseSocialIdentity(MEMBER, 'id_telegram');
      },
      () => seedUsers({}, { id_telegram: 'tg-other' }),
    );

    itStep(
      '104-update-blank-email-not-held',
      'a blank email for a member with no email still writes the username',
      'update',
      {
        id: MEMBER.toHexString(),
        username: 'member-handle',
        email: '',
        memberLacks: 'email',
      },
      () =>
        service.update(MEMBER, {
          username: 'member-handle',
          email: '',
        } as never),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          email: 'other@example.test',
          username: 'other',
        });
        await createPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          username: 'member',
        });
      },
    );

    // findOne and countBy pass the caller's filter through. Callers send
    // optional fields such as `email` and `id_telegram`, so the row lacking
    // the field goes in first and must not match.
    itStep(
      '105-find-one-by-email-skips-row-without-email',
      'a lookup by email skips the earlier row that has no email',
      'findOne',
      { email: 'member@example.test' },
      () => service.findOne({ email: 'member@example.test' }),
      async () => {
        await createPgUser({
          _id: OTHER,
          id_firebase: 'firebase-other',
          username: 'other',
        });
        await createPgUser({
          _id: MEMBER,
          id_firebase: 'firebase-member',
          email: 'member@example.test',
          username: 'member',
        });
      },
    );

    itStep(
      '106-count-by-telegram-skips-row-without-it',
      'a count by Telegram id leaves out the row that has none',
      'countBy',
      { id_telegram: 'tg-member' },
      () => service.countBy({ id_telegram: 'tg-member' }),
      () => seedUsers({ id_telegram: 'tg-member' }),
    );

    // With the index ready, each lookup answers held when a login field OR
    // the retired list holds the uid. Steps 37 and 41 hold it only in the
    // retired list. Here the other member, stored first, holds it only in
    // `id_google` and has no retired uid, so the hinted partial index has no
    // entry for that row: an answer taken from the retired list alone, or
    // from one lookup hinted to that index, says free. The login-field query
    // answers, and the retired list is not asked.
    itStep(
      '107-firebase-on-other-holds-google',
      'with the index ready, another member holding the uid only in id_google counts',
      'firebaseLoginHeldByAnotherAccount',
      { userId: MEMBER.toHexString(), uid: 'uid-google', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    itStep(
      '108-firebase-any-on-holds-google',
      'with the index ready, any account holding the uid only in id_google counts',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google', ready: true },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnyAccount('uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // The same row with the retired lookup down. The login-field query runs
    // on the real store and finds the holder, so both lookups answer held
    // and the retired list is not asked. A lookup that asks the list first,
    // or asks it as well, is refused here instead of answering.
    itStep(
      '109-firebase-on-other-holds-google-retired-down',
      'with the index ready, a holder in a login field answers before the retired list is asked',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'uid-google',
        ready: true,
        retiredLookup: 'down',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredOnlyDown.firebaseLoginHeldByAnotherAccount(
            MEMBER,
            'uid-google',
          ),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    itStep(
      '110-firebase-any-on-holds-google-retired-down',
      'with the index ready, any holder in a login field answers before the retired list is asked',
      'firebaseLoginHeldByAnyAccount',
      { uid: 'uid-google', ready: true, retiredLookup: 'down' },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          retiredOnlyDown.firebaseLoginHeldByAnyAccount('uid-google'),
        ),
      () => seedUsers({}, { id_google: 'uid-google' }),
    );

    // Every caller of the another-account lookup sends a field list. When the
    // uid is the member's own main login, that list is `id_firebase` and the
    // field being linked (`firebaseLoginFieldsToCheck` in auth.service.ts).
    // The retired list is not one of those fields: with the index ready it is
    // asked whatever the caller names, so the other member, who retired this
    // uid, counts at 111. At 112 the other member holds only a copy in
    // `id_password`, which the caller did not name, and the member's own row
    // is left out: the answer is free.
    itStep(
      '111-firebase-on-own-login-retired-by-other',
      'with the index ready and the fields narrowed, a uid another member retired still counts',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'firebase-member',
        fields: ['id_firebase', 'id_google'],
        ready: true,
        otherHolds: 'retired_password_uids',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member', [
            'id_firebase',
            'id_google',
          ]),
        ),
      () => seedUsers({}, { retired_password_uids: ['firebase-member'] }),
    );

    itStep(
      '112-firebase-on-own-login-copy-in-unnamed-field',
      'with the index ready and the fields narrowed, a copy in a field the caller did not name does not count',
      'firebaseLoginHeldByAnotherAccount',
      {
        userId: MEMBER.toHexString(),
        uid: 'firebase-member',
        fields: ['id_firebase', 'id_google'],
        ready: true,
        otherHolds: 'id_password',
      },
      () =>
        withEnv({ RETIRED_PASSWORD_UIDS_INDEX_READY: 'true' }, () =>
          service.firebaseLoginHeldByAnotherAccount(MEMBER, 'firebase-member', [
            'id_firebase',
            'id_google',
          ]),
        ),
      () => seedUsers({}, { id_password: 'firebase-member' }),
    );
  },
);
