import path from 'node:path';

import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  commandLog,
  storeFailures,
  type Row,
} from 'src/admin/member-activity/testing/recorded-effects';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoClosedBetaInviteAdapter } from './closed-beta-invite.mongo.adapter';
import {
  ClosedBetaInviteService,
  type ClosedBetaInviteInput,
} from './closed-beta-invite.service';

/**
 * #6402 Part 8: what `ClosedBetaInviteService.sendInvites` returns, sends,
 * logs and reads, recorded on the code BEFORE the root file
 * `admin/closed-beta-invite.service.ts` moves behind the data-access layer.
 *
 * The Part 4 recordings cover the universal search and member activity only,
 * so this file records the one read the service makes: a member by email
 * (`User.findOne` with an anchored, case-insensitive, escaped pattern, lean,
 * no projection), skipped when the recipient carries a member id. The route
 * that calls it is a superadmin batch sender with no recorded suite, so the
 * service call itself is replayed.
 *
 * Each step records the call, the answer (or the error it threw), and four
 * effects: every driver command sent to `users` as its whole wire text
 * (`commandLog`, which keeps key order and every option), the emails handed to
 * the email stand-in, every Nest log call, and the reads a store failure was
 * injected into. `EmailService` is a stand-in: no step reaches a provider.
 * Every member is synthetic and none changes during a step.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'closed-beta-invite',
);

/** A fixed 24-hex member id: `64028c` marks this Part 8 spec. */
const memberHex = (n: number): string =>
  `64028c01${n.toString(16).padStart(16, '0')}`;

const member = (n: number, email: string): Row => ({
  _id: new Types.ObjectId(memberHex(n)),
  id_firebase: `synthetic-firebase-closed-beta-${n}`,
  email,
  market: 'TH',
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
});

/**
 * The members the steps look up, and the decoys of the one read. A decoy
 * matches the pattern only when one part of it (an anchor, the case flag, the
 * escape) is gone.
 */
const MEMBERS: Row[] = [
  // 1: a member whose email is stored in mixed case. Only the case flag finds
  // it for a recipient typed in another case.
  member(1, 'Known.Member@Example.invalid'),
  // 2: an address holding `+` and `.`, which the pattern escapes.
  member(2, 'plus+tag.synthetic@example.invalid'),
  // 3: decoy, escape: what the unescaped pattern of member 2's address matches
  // (`s+` takes `ss`, and `.` takes `x`).
  member(3, 'plusstagxsynthetic@example.invalid'),
  // 4: decoy, start anchor: holds `start.synthetic@example.invalid` after its
  // start. No member has that address itself.
  member(4, 'x.start.synthetic@example.invalid'),
  // 5: decoy, end anchor: holds `end.synthetic@example.invalid` before its
  // end. No member has that address itself.
  member(5, 'end.synthetic@example.invalid.invalid'),
];

const URL_OK = 'https://play.example.invalid/apps/testing/synthetic';
const VERSION = '0.3.1';

type Sent = {
  to: string;
  locale: string;
  url: string;
  userId: string;
  appVersion: string;
};

describeLocalMongo(
  'closed-beta invite sender, recorded calls (#6402 Part 8)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let users: Model<User>;
    const conn = () => connection;
    const failures = storeFailures(conn);

    const sendBetaInvite = jest.fn<
      Promise<{ providerMessageId: string }>,
      [Sent]
    >();
    /** The emails handed to the stand-in during one step, in order. */
    const sends: EffectSource = {
      begin: () => undefined,
      end: () => sendBetaInvite.mock.calls.map(([opts]) => opts),
    };

    const replay = recordedServiceCalls(DIR, {
      effects: {
        commands: commandLog(conn, () => ['users']),
        sends,
        logs: everyLogEffect(),
        failedCalls: failures.source,
      },
    });

    /**
     * The stand-in answers every send with a numbered message id, except the
     * addresses in `refusals`, whose send rejects with the value given.
     */
    const emailAnswers = (refusals: Record<string, unknown> = {}) => {
      let n = 0;
      sendBetaInvite.mockReset();
      sendBetaInvite.mockImplementation(async (opts) => {
        n += 1;
        if (Object.prototype.hasOwnProperty.call(refusals, opts.to)) {
          throw refusals[opts.to];
        }
        return { providerMessageId: `synthetic-message-${n}` };
      });
    };

    const service = () =>
      new ClosedBetaInviteService(
        { sendBetaInvite } as never,
        new MongoClosedBetaInviteAdapter(users),
      );

    beforeAll(async () => {
      const database = `recorded_closed_beta_invite_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      users = connection.model<User>(User.name, UserSchema);
      await users.createCollection();
      // The schema's own indexes, so every seed obeys the unique ones.
      await users.createIndexes();
      if (users.collection.collectionName !== 'users') {
        throw new Error(
          `member collection is ${users.collection.collectionName}`,
        );
      }
      await connection.collection('users').insertMany(MEMBERS as never);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      checkEveryStepReplayed(replay.unreplayed(), DIR, jestRunFilter());
    });

    const call = (input: ClosedBetaInviteInput) => ({
      service: 'ClosedBetaInviteService',
      method: 'sendInvites',
      input,
    });

    /** The answer, or what the call threw. */
    const settle = async (input: ClosedBetaInviteInput) => {
      try {
        return { answer: await service().sendInvites(input) };
      } catch (error) {
        return {
          threw: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    };

    /** One recorded call of `sendInvites`, with the stand-in reset first. */
    const step = (
      name: string,
      input: ClosedBetaInviteInput,
      refusals: Record<string, unknown> = {},
    ) =>
      replay(
        name,
        call(input),
        () => settle(input),
        async () => {
          emailAnswers(refusals);
        },
      );

    const invite = (
      recipients: ClosedBetaInviteInput['recipients'],
      extra: Partial<ClosedBetaInviteInput> = {},
    ): ClosedBetaInviteInput => ({
      url: URL_OK,
      appVersion: VERSION,
      recipients,
      ...extra,
    });

    it('01 a known email typed in capitals finds the member stored in mixed case', () =>
      step(
        '01-a-known-email-typed-in-capitals-finds-the-member-stored-in-mixed-case',
        invite([{ email: 'KNOWN.MEMBER@example.INVALID', locale: 'th' }]),
      ));

    it('02 an unknown email sends with the pending chip', () =>
      step(
        '02-an-unknown-email-sends-with-the-pending-chip',
        invite([{ email: 'nobody.synthetic@example.invalid' }]),
      ));

    it('03 an email with a plus and dots finds its own member and not the pattern decoy', () =>
      step(
        '03-an-email-with-a-plus-and-dots-finds-its-own-member-and-not-the-pattern-decoy',
        invite([{ email: 'plus+tag.synthetic@example.invalid', locale: 'en' }]),
      ));

    it('04 an email held after the start of a longer address finds no member', () =>
      step(
        '04-an-email-held-after-the-start-of-a-longer-address-finds-no-member',
        invite([{ email: 'start.synthetic@example.invalid' }]),
      ));

    it('05 an email held before the end of a longer address finds no member', () =>
      step(
        '05-an-email-held-before-the-end-of-a-longer-address-finds-no-member',
        invite([{ email: 'end.synthetic@example.invalid' }]),
      ));

    it('06 an explicit member id is trimmed and sent with no read', () =>
      step(
        '06-an-explicit-member-id-is-trimmed-and-sent-with-no-read',
        invite([
          {
            email: 'known.member@example.invalid',
            userId: '  synthetic-chip-id  ',
          },
        ]),
      ));

    it('07 a blank member id reads the member by email', () =>
      step(
        '07-a-blank-member-id-reads-the-member-by-email',
        invite([{ email: 'known.member@example.invalid', userId: '   ' }]),
      ));

    it('08 a dry run reads each recipient and sends nothing', () =>
      step(
        '08-a-dry-run-reads-each-recipient-and-sends-nothing',
        invite(
          [
            { email: 'known.member@example.invalid' },
            { email: 'nobody.synthetic@example.invalid' },
          ],
          { dryRun: true },
        ),
      ));

    it('09 a send that fails is answered per recipient and logs only the failure kind', () =>
      step(
        '09-a-send-that-fails-is-answered-per-recipient-and-logs-only-the-failure-kind',
        invite([
          { email: 'known.member@example.invalid' },
          { email: 'nobody.synthetic@example.invalid' },
          { email: 'plus+tag.synthetic@example.invalid' },
        ]),
        {
          'known.member@example.invalid': new EmailDeliveryError(
            'rate_limited',
          ),
          'nobody.synthetic@example.invalid': 'refused',
        },
      ));

    it('10 a failed read rejects the call after the earlier recipient was sent', async () => {
      const restore = failures.failOn(User, 'findOne', 2, {
        matches: (args) =>
          typeof args[0] === 'object' && args[0] !== null && 'email' in args[0],
      });
      try {
        await step(
          '10-a-failed-read-rejects-the-call-after-the-earlier-recipient-was-sent',
          invite([
            { email: 'known.member@example.invalid' },
            { email: 'nobody.synthetic@example.invalid' },
          ]),
        );
      } finally {
        restore();
      }
    });

    it('11 an address with no at sign fails with no read and the next is sent', () =>
      step(
        '11-an-address-with-no-at-sign-fails-with-no-read-and-the-next-is-sent',
        invite([
          { email: 'no-at-sign-synthetic' },
          { email: 'nobody.synthetic@example.invalid' },
        ]),
      ));

    it('12 a join link that is not https is refused before any read', () =>
      step(
        '12-a-join-link-that-is-not-https-is-refused-before-any-read',
        invite([{ email: 'known.member@example.invalid' }], {
          url: 'http://play.example.invalid/apps/testing/synthetic',
        }),
      ));
  },
);
