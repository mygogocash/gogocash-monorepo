import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { PostgresClosedBetaInviteAdapter } from './closed-beta-invite.postgres.adapter';
import {
  ClosedBetaInviteService,
  type ClosedBetaInviteInput,
} from './closed-beta-invite.service';
import {
  checkF6Replayed,
  installPgQueryHooks,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
} from './testing/admin-f6-recording.postgres';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[closed-beta-invite recorded postgres spec] skipped: ${skipReason}`,
  );
}

const DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'closed-beta-invite',
);
const SCHEMA = 'public';
const URL_OK = 'https://play.example.invalid/apps/testing/synthetic';
const VERSION = '0.3.1';

const memberHex = (n: number): string =>
  `64028c01${n.toString(16).padStart(16, '0')}`;

type Sent = {
  to: string;
  locale: string;
  url: string;
  userId: string;
  appVersion: string;
};

describePostgres('ClosedBetaInvite recorded parity (postgres 19)', () => {
  jest.setTimeout(60_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  const replayed = new Set<string>();
  const logEffect = everyLogEffect();

  const sendBetaInvite = jest.fn<
    Promise<{ providerMessageId: string }>,
    [Sent]
  >();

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
      new PostgresClosedBetaInviteAdapter(pool, SCHEMA),
    );

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 4);
    pool = pg.pool;

    const members: Array<[number, string]> = [
      [1, 'Known.Member@Example.invalid'],
      [2, 'plus+tag.synthetic@example.invalid'],
      [3, 'plusstagxsynthetic@example.invalid'],
      [4, 'x.start.synthetic@example.invalid'],
      [5, 'end.synthetic@example.invalid.invalid'],
    ];
    for (const [n, email] of members) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".users (id, id_firebase, email, market, created_at, extra)
         VALUES ($1, $2, $3, 'TH', '2026-09-01T00:00:00.000Z'::timestamptz, '{}'::jsonb)`,
        [memberHex(n), `synthetic-firebase-closed-beta-${n}`, email],
      );
    }
  });

  afterAll(async () => {
    try {
      checkF6Replayed(DIR, replayed);
    } finally {
      await pg?.stop();
    }
  });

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

  async function step(
    name: string,
    input: ClosedBetaInviteInput,
    refusals: Record<string, unknown> = {},
  ): Promise<void> {
    const file = `${name}.json`;
    replayed.add(file);
    const recorded = JSON.parse(readFileSync(path.join(DIR, file), 'utf8')) as {
      output: unknown;
      effects: {
        sends: Sent[];
        logs: unknown[];
      };
    };

    emailAnswers(refusals);
    await logEffect.begin();
    const out = await settle(input);
    const logs = await logEffect.end();

    expect(JSON.parse(JSON.stringify(out))).toStrictEqual(recorded.output);
    expect(sendBetaInvite.mock.calls.map(([opts]) => opts)).toStrictEqual(
      recorded.effects.sends,
    );
    expect(JSON.parse(JSON.stringify(logs))).toStrictEqual(
      recorded.effects.logs,
    );
  }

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
        'known.member@example.invalid': new EmailDeliveryError('rate_limited'),
        'nobody.synthetic@example.invalid': 'refused',
      },
    ));

  it('10 a failed read rejects the call after the earlier recipient was sent', async () => {
    const restore = installPgQueryHooks(pool, [
      {
        match: /SELECT id[\s\S]*FROM[\s\S]*users/i,
        call: 2,
        reject: new Error('mongo down'),
      },
    ]);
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
});
