import { HttpException, Module } from '@nestjs/common';
import type { Connection } from 'mongoose';

import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import type { Row } from '../brand-grouping/testing/recorded-effects';
import {
  duplicateKeyError,
  sha256Hex,
  stepClock,
  useIdentityApp,
  withInstalled,
  type StepOptions,
} from '../testing/admin-identity-recording';
import {
  ADMIN_LOGIN_FAILURES_COLLECTION,
  AdminLoginLockout,
} from './admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from './admin-login-lockout.mongo.adapter';

/**
 * #6402 Part 13a: the sign-in lockout (`AdminLoginLockout`), recorded call by
 * call on today's code before Part 16 moves its raw collection (eight
 * calls, among them the `insertOne` the Plan's list of seven leaves out, and
 * the two indexes built at boot) behind the data-access layer. No route
 * of Part 13a reaches it (the sign-in route is Part 13b's), so each call is
 * a service-call recording (`recordedServiceCalls`): the call, what it
 * answered or threw, and the effects (commands, wire texts, row changes,
 * logs, injected failures).
 *
 * THE STREAK IDS. The account streak's id is the sha256 of the normalized
 * email and a client streak's id adds the first 32 hex digits of the sha256
 * of the client key. A 64-hex value in a recording reads as a secret, so the
 * recording writes each as a marker (`<account of ...>`, `<client ...>`),
 * but only where the value equals the hash this spec computes itself from
 * the address and the key (trimmed and lower-cased, as the code is meant to):
 * a value the code hashed another way stays as it is and fails the replay.
 *
 * THE CLOCK. Every streak expires a day after its last attempt (TTL index),
 * so the step clock is in 2099 (see the kit). The lockout reads `Date.now()`
 * for `now`; locks are seeded relative to each step's own clock.
 *
 * THE DECOYS. Every step stores the streaks of another account and another
 * client of the same account. No attempt reads or changes them and a
 * success leaves them; a password reset removes every streak of its own
 * account (that other client's included) and leaves the other account's. A
 * rival that counts between a read and the write makes the compare-and-set
 * miss.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

@Module({ providers: [AdminLoginLockout, ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER] })
class AdminLoginLockoutRecordedModule {}

const EMAIL = 'admin-1@example.invalid';
const OTHER_EMAIL = 'admin-2@example.invalid';
const CLIENT = '203.0.113.10';
const OTHER_CLIENT = '203.0.113.20';
const THIRD_CLIENT = '203.0.113.30';

/** The account streak id, as this spec computes it. */
const account = (email: string) => sha256Hex(email.trim().toLowerCase());
/** The client streak id of `email` and `client`, as this spec computes it. */
const clientStreak = (email: string, client: string) =>
  `${account(email)}:${sha256Hex(client).slice(0, 32)}`;

const MARKERS: Array<[string, string]> = [];
for (const email of [EMAIL, OTHER_EMAIL]) {
  MARKERS.push([account(email), `<account of ${email}>`]);
}
for (const client of [CLIENT, OTHER_CLIENT, THIRD_CLIENT]) {
  MARKERS.push([sha256Hex(client).slice(0, 32), `<client ${client}>`]);
}
for (const email of [EMAIL, OTHER_EMAIL]) {
  // The account-wide warning names the first 12 digits only.
  MARKERS.push([
    account(email).slice(0, 12),
    `<account of ${email}, first 12>`,
  ]);
}

/** Every string inside `value` with each known streak hash as its marker. */
function marked(value: unknown): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const [hash, marker] of MARKERS) text = text.split(hash).join(marker);
    return text;
  }
  if (Array.isArray(value)) return value.map(marked);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[marked(key) as string] = marked(inner);
    }
    return out;
  }
  return value;
}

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
    const failure = error as Error;
    return marked({ threw: failure.name, message: failure.message });
  }
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** One streak row, its expiry a day after `at`. */
function streak(id: string, failures: number, at: Date, row: Row = {}): Row {
  return {
    _id: id,
    failures,
    lockedUntil: null,
    expiresAt: new Date(at.getTime() + DAY),
    ...row,
  };
}

/**
 * The decoys every step stores: another account's streaks and another
 * client of this account, each at two counted attempts.
 */
function decoys(at: Date): Row[] {
  return [
    streak(account(OTHER_EMAIL), 2, at),
    streak(clientStreak(OTHER_EMAIL, CLIENT), 2, at, {
      account: account(OTHER_EMAIL),
    }),
    streak(clientStreak(EMAIL, OTHER_CLIENT), 2, at, {
      account: account(EMAIL),
    }),
  ];
}

describeLocalMongo(
  'the admin sign-in lockout, recorded on real MongoDB',
  () => {
    let lockout: AdminLoginLockout;
    const app = useIdentityApp('admin-login-lockout', baseMongoUri!, {
      module: AdminLoginLockoutRecordedModule,
      guards: [],
      caller: {},
      recorded: () => [ADMIN_LOGIN_FAILURES_COLLECTION],
      seeds: () => ({}),
      transform: marked,
    });

    beforeAll(() => {
      lockout = app.app().get(AdminLoginLockout);
    });

    /** The streaks a step starts from: the decoys plus `rows`, at the step's clock. */
    const streaks =
      (name: string, rows: (at: Date) => Row[] = () => []) =>
      () => {
        const at = new Date(stepClock(name).getTime() - 10 * MINUTE);
        return {
          [ADMIN_LOGIN_FAILURES_COLLECTION]: [...decoys(at), ...rows(at)],
        };
      };

    const reserve = (
      name: string,
      email: string,
      client: string,
      rows?: (at: Date) => Row[],
      around?: StepOptions['around'],
    ) =>
      app.callStep(
        name,
        {
          service: 'AdminLoginLockout',
          method: 'reserveAttempt',
          email,
          client,
        },
        () => outcome(() => lockout.reserveAttempt(email, client)),
        { world: streaks(name, rows), around },
      );

    /** A rival request at the seam: one more counted attempt on `id`. */
    const rivalAttempt = (id: string) => (side: Connection) =>
      side
        .collection<{ _id: string }>(ADMIN_LOGIN_FAILURES_COLLECTION)
        .updateOne({ _id: id }, { $inc: { failures: 1 } });

    describe('the indexes built at boot', () => {
      const build = (name: string, around?: StepOptions['around']) =>
        app.callStep(
          name,
          { service: 'AdminLoginLockout', method: 'onModuleInit' },
          () => outcome(() => lockout.onModuleInit()),
          { world: streaks(name), around },
        );
      build('100-the-boot-builds-the-expiry-and-account-indexes');
      build(
        '101-a-failed-expiry-index-skips-both-indexes-with-a-warning',
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'createIndex', 1),
        ),
      );
      build(
        '102-a-failed-account-index-is-logged-and-skipped',
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'createIndex', 2),
        ),
      );
      build(
        '103-an-index-failure-that-is-not-an-error-is-logged-as-unknown',
        withInstalled(
          app.failRaw(
            ADMIN_LOGIN_FAILURES_COLLECTION,
            'createIndex',
            1,
            'store unreachable',
          ),
        ),
      );
    });

    describe('reserving an attempt', () => {
      reserve('110-a-first-attempt-starts-both-streaks', EMAIL, CLIENT);
      reserve(
        '111-an-address-in-another-case-counts-for-the-same-account',
        ' Admin-1@Example.Invalid ',
        CLIENT,
        (at) => [
          streak(account(EMAIL), 2, at),
          streak(clientStreak(EMAIL, CLIENT), 2, at, {
            account: account(EMAIL),
          }),
        ],
      );
      reserve(
        '112-a-later-attempt-counts-both-streaks-by-compare-and-set',
        EMAIL,
        CLIENT,
        (at) => [
          streak(account(EMAIL), 7, at),
          streak(clientStreak(EMAIL, CLIENT), 2, at, {
            account: account(EMAIL),
          }),
        ],
      );
      reserve(
        '113-the-fifth-attempt-of-one-client-starts-its-first-backoff',
        EMAIL,
        CLIENT,
        (at) => [
          streak(account(EMAIL), 7, at),
          streak(clientStreak(EMAIL, CLIENT), 4, at, {
            account: account(EMAIL),
          }),
        ],
      );
      reserve(
        '114-a-client-in-backoff-is-refused-with-the-seconds-left',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('114').getTime();
          return [
            streak(account(EMAIL), 5, new Date(now)),
            streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
              account: account(EMAIL),
              lockedUntil: new Date(now + 90_500),
            }),
          ];
        },
      );
      reserve(
        '115-a-backoff-that-ends-at-the-step-clock-lets-the-attempt-in',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('115').getTime();
          return [
            streak(account(EMAIL), 5, new Date(now)),
            streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
              account: account(EMAIL),
              lockedUntil: new Date(now),
            }),
          ];
        },
      );
      reserve(
        '116-a-backoff-one-millisecond-from-its-end-refuses-for-a-second',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('116').getTime();
          return [
            streak(account(EMAIL), 5, new Date(now)),
            streak(clientStreak(EMAIL, CLIENT), 5, new Date(now), {
              account: account(EMAIL),
              lockedUntil: new Date(now + 1),
            }),
          ];
        },
      );
      reserve(
        '117-past-five-attempts-a-client-no-longer-counts-for-the-account',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('117').getTime();
          return [
            streak(account(EMAIL), 9, new Date(now)),
            streak(clientStreak(EMAIL, CLIENT), 6, new Date(now), {
              account: account(EMAIL),
              lockedUntil: new Date(now - MINUTE),
            }),
          ];
        },
      );
      reserve(
        '118-a-long-streak-backs-off-fifteen-minutes-at-most',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('118').getTime();
          return [
            streak(account(EMAIL), 9, new Date(now)),
            streak(clientStreak(EMAIL, CLIENT), 20, new Date(now), {
              account: account(EMAIL),
              lockedUntil: new Date(now - MINUTE),
            }),
          ];
        },
      );
      reserve(
        '119-an-account-in-backoff-is-refused-before-any-client-write',
        EMAIL,
        CLIENT,
        () => {
          const now = stepClock('119').getTime();
          return [
            streak(account(EMAIL), 100, new Date(now), {
              lockedUntil: new Date(now + 5 * MINUTE),
            }),
          ];
        },
      );
      reserve(
        '120-the-hundredth-account-attempt-starts-its-backoff-and-warns',
        EMAIL,
        THIRD_CLIENT,
        (at) => [streak(account(EMAIL), 99, at)],
      );
      reserve(
        '121-the-ninety-ninth-account-attempt-neither-backs-off-nor-warns',
        EMAIL,
        THIRD_CLIENT,
        (at) => [streak(account(EMAIL), 98, at)],
      );
      reserve(
        '122-a-streak-raced-between-its-read-and-its-write-is-counted-again',
        EMAIL,
        CLIENT,
        (at) => [
          streak(account(EMAIL), 7, at),
          streak(clientStreak(EMAIL, CLIENT), 2, at, {
            account: account(EMAIL),
          }),
        ],
        withInstalled(
          app.afterRaw(
            ADMIN_LOGIN_FAILURES_COLLECTION,
            'findOne',
            2,
            rivalAttempt(clientStreak(EMAIL, CLIENT)),
          ),
        ),
      );
      reserve(
        '123-a-streak-raced-five-times-backs-off-without-counting',
        EMAIL,
        CLIENT,
        (at) => [
          streak(account(EMAIL), 7, at),
          streak(clientStreak(EMAIL, CLIENT), 1, at, {
            account: account(EMAIL),
          }),
        ],
        withInstalled(
          app.afterRaw(
            ADMIN_LOGIN_FAILURES_COLLECTION,
            'findOne',
            'every',
            rivalAttempt(clientStreak(EMAIL, CLIENT)),
          ),
        ),
      );
      reserve(
        '124-a-rival-first-attempt-stored-first-is-counted-again',
        EMAIL,
        CLIENT,
        (at) => [streak(account(EMAIL), 7, at)],
        withInstalled(
          app.afterRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'findOne', 2, (side) =>
            side.collection<Row>(ADMIN_LOGIN_FAILURES_COLLECTION).insertOne(
              streak(clientStreak(EMAIL, CLIENT), 1, stepClock('124'), {
                account: account(EMAIL),
              }) as never,
            ),
          ),
        ),
      );
      reserve(
        '125-a-duplicate-insert-with-no-stored-streak-is-tried-again',
        EMAIL,
        CLIENT,
        (at) => [streak(account(EMAIL), 7, at)],
        withInstalled(
          app.failRaw(
            ADMIN_LOGIN_FAILURES_COLLECTION,
            'insertOne',
            1,
            duplicateKeyError(),
          ),
        ),
      );
      reserve(
        '126-a-first-insert-that-fails-is-a-store-failure',
        EMAIL,
        CLIENT,
        undefined,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'insertOne', 1),
        ),
      );
      reserve(
        '127-the-account-read-fails',
        EMAIL,
        CLIENT,
        undefined,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'findOne', 1),
        ),
      );
      reserve(
        '128-the-compare-and-set-fails',
        EMAIL,
        CLIENT,
        (at) => [
          streak(account(EMAIL), 7, at),
          streak(clientStreak(EMAIL, CLIENT), 2, at, {
            account: account(EMAIL),
          }),
        ],
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'updateOne', 1),
        ),
      );
      reserve(
        '129-the-account-insert-fails-after-the-client-was-counted',
        EMAIL,
        CLIENT,
        undefined,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'insertOne', 2),
        ),
      );
    });

    describe('a success and a password reset', () => {
      const held = (at: Date) => [
        streak(account(EMAIL), 4, at),
        streak(clientStreak(EMAIL, CLIENT), 4, at, { account: account(EMAIL) }),
        streak(clientStreak(EMAIL, THIRD_CLIENT), 1, at, {
          account: account(EMAIL),
        }),
      ];
      const success = (
        name: string,
        rows?: (at: Date) => Row[],
        around?: StepOptions['around'],
      ) =>
        app.callStep(
          name,
          {
            service: 'AdminLoginLockout',
            method: 'recordSuccess',
            email: EMAIL,
            client: CLIENT,
          },
          () => outcome(() => lockout.recordSuccess(EMAIL, CLIENT)),
          { world: streaks(name, rows), around },
        );
      const clear = (
        name: string,
        rows?: (at: Date) => Row[],
        around?: StepOptions['around'],
      ) =>
        app.callStep(
          name,
          {
            service: 'AdminLoginLockout',
            method: 'clearAccount',
            email: EMAIL,
          },
          () => outcome(() => lockout.clearAccount(EMAIL)),
          { world: streaks(name, rows), around },
        );

      success(
        '130-a-success-clears-this-clients-streak-and-the-account-streak',
        held,
      );
      success('131-a-success-with-no-streak-deletes-nothing');
      success(
        '132-the-client-streak-delete-fails',
        held,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'deleteOne', 1),
        ),
      );
      success(
        '133-the-account-streak-delete-fails-after-the-client-streak',
        held,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'deleteOne', 2),
        ),
      );
      clear('140-a-reset-clears-every-streak-of-the-account', held);
      clear(
        '141-the-account-streak-delete-fails',
        held,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'deleteOne', 1),
        ),
      );
      clear(
        '142-the-client-streaks-delete-fails-after-the-account-streak',
        held,
        withInstalled(
          app.failRaw(ADMIN_LOGIN_FAILURES_COLLECTION, 'deleteMany', 1),
        ),
      );
    });
  },
);
