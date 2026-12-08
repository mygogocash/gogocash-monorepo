import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { INestApplication } from '@nestjs/common';

import type { RecordedRequest } from '../test-support/recorded-response';
import { SupportWebhookController } from './support-webhook.controller';
import { PostgresSupportLineAutoAckAdapter } from './support-line-auto-ack.postgres.adapter';
import {
  seedMessageRow,
  seedThreadRow,
} from './testing/support-inbox-postgres-harness';
import {
  assertAllStepsReplayed,
  createSupportInboxHttpApp,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedFullUserRow,
  startSupportRecordedPgEnv,
  replaySupportHttpStep,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

jest.mock('./support-inbox-postgres.shared', () => {
  const actual = jest.requireActual<
    typeof import('./support-inbox-postgres.shared')
  >('./support-inbox-postgres.shared');
  const { Types: MongooseTypes } =
    jest.requireActual<typeof import('mongoose')>('mongoose');
  return {
    ...actual,
    newObjectIdHex: () => new MongooseTypes.ObjectId().toHexString(),
  };
});

const NOW = new Date('2026-11-15T05:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const hexId = (prefix: string, n: number) =>
  `${prefix}${n.toString(16).padStart(24 - prefix.length, '0')}`;
const memberId = (n: number) => hexId('64c0', n);
const threadId = (n: number) => hexId('64c1', n);
const messageId = (n: number) => hexId('64c2', n);

const madeUp = (phrase: string) =>
  createHash('sha256').update(`recorded ${phrase}, not real`).digest('hex');
const LINE_SECRET = madeUp('line channel signing key');
const FACEBOOK_SECRET = madeUp('messenger app signing key');
const FACEBOOK_VERIFY_TOKEN = madeUp('messenger verify token');
const LINE_TOKEN = 'test-token-not-real';

const LINE_SENDER = (n: number) => `U-recorded-line-sender-${n}`;
const LINE_MESSAGE = (n: number) => `recorded-line-message-${n}`;

const BASE_ENV: Record<string, string | undefined> = {
  LINE_MESSAGING_CHANNEL_SECRET: LINE_SECRET,
  LINE_MESSAGING_CHANNEL_TOKEN: LINE_TOKEN,
  LINE_REPLY_ACK_ENABLED: undefined,
  FACEBOOK_MESSENGER_VERIFY_TOKEN: FACEBOOK_VERIFY_TOKEN,
  FACEBOOK_MESSENGER_APP_SECRET: FACEBOOK_SECRET,
  FACEBOOK_PAGE_ACCESS_TOKEN: undefined,
  SUPPORT_HOURS_JSON: undefined,
};

const RECORDINGS_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'support-webhook',
);

const STEP_NAMES = readdirSync(RECORDINGS_DIR)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.replace(/\.json$/, ''))
  .sort();

const gate = createSupportRecordedPgGate('support-webhook');
const describePostgres = gate.describePostgres;

const storeError = (what: string) => new Error(`the ${what} is down`);
const coded = (code: number) =>
  Object.assign(new Error(`coded error ${code}`), { code });

describePostgres('SupportWebhookController (recorded postgres)', () => {
  jest.setTimeout(120_000);

  let env: SupportRecordedPgEnv;
  let app: INestApplication;
  const replayed = new Set<string>();
  const realFetch = globalThis.fetch.bind(globalThis);
  let providerAnswer: { ok: boolean; status: number } | Error = {
    ok: true,
    status: 200,
  };

  function setEnv(values: Record<string, string | undefined>): void {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  async function seedLineThread(
    sender: string,
    n: number,
    over: Record<string, unknown> = {},
  ): Promise<void> {
    await seedThreadRow(env.pool, {
      _id: threadId(n),
      channel: 'line_oa',
      channel_user_id: sender,
      gogocash_user_id: null,
      linked_how: null,
      status: 'open',
      last_inbound_at: at(-3 * HOUR_MS),
      messaging_window_ends_at: null,
      last_message_at: at(-3 * HOUR_MS),
      retain_until: at(730 * DAY_MS),
      createdAt: at(-4 * HOUR_MS),
      updatedAt: at(-3 * HOUR_MS),
      ...over,
    });
  }

  async function seedMember(
    n: number,
    idLine: string | null,
    over: Record<string, unknown> = {},
  ): Promise<void> {
    await seedFullUserRow(env.pool, {
      _id: memberId(n),
      ...(idLine === null ? {} : { id_line: idLine }),
      ...over,
    });
  }

  async function seedStoredMessage(
    n: number,
    threadN: number,
    channel: string,
    providerMessageId: string,
    over: Record<string, unknown> = {},
  ): Promise<void> {
    await seedMessageRow(env.pool, {
      _id: messageId(n),
      thread_id: threadId(threadN),
      channel,
      provider_message_id: providerMessageId,
      direction: 'inbound',
      body: 'Hello, my order is missing',
      sent_by_admin_id: null,
      kind: 'text',
      delivery_kind: null,
      createdAt: at(-HOUR_MS),
      updatedAt: at(-HOUR_MS),
      ...over,
    });
  }

  async function arrangeStep(name: string): Promise<jest.SpyInstance[]> {
    const spies: jest.SpyInstance[] = [];
    setEnv(BASE_ENV);
    providerAnswer = { ok: true, status: 200 };

    const num = Number(name.split('-')[0]);
    if ((num >= 20 && num <= 55) || (num >= 74 && num <= 84)) {
      setEnv({ LINE_REPLY_ACK_ENABLED: '1' });
    }

    switch (name) {
      case '05-line-signing-secret-not-configured':
        setEnv({ LINE_MESSAGING_CHANNEL_SECRET: undefined });
        break;
      case '09-line-redelivered-message-is-not-stored-again':
        await seedLineThread(LINE_SENDER(11), 13);
        await seedStoredMessage(1, 13, 'line_oa', LINE_MESSAGE(11));
        break;
      case '10-line-sender-with-an-id-line-is-linked-on-the-first-message':
        await seedMember(1, LINE_SENDER(12), { locale: 'en' });
        break;
      case '21-ack-linked-member-with-english-is-answered-in-english':
        await seedMember(2, LINE_SENDER(21), { locale: 'en' });
        break;
      case '22-ack-linked-member-with-thai-is-answered-in-thai':
        await seedMember(3, LINE_SENDER(22), { locale: 'th' });
        break;
      case '23-ack-linked-member-with-vietnamese-is-answered-in-english':
        await seedMember(4, LINE_SENDER(23), { locale: 'vi' });
        break;
      case '24-ack-linked-member-without-a-locale-is-answered-in-thai':
        await seedMember(5, LINE_SENDER(24));
        break;
      case '25-ack-linked-member-with-an-unknown-locale-is-answered-in-thai':
        await seedMember(6, LINE_SENDER(25), { locale: 'xx' });
        break;
      case '26-ack-linked-member-with-a-locale-that-is-not-text-is-answered-in-thai':
        await seedMember(7, LINE_SENDER(26), { locale: null });
        break;
      case '27-ack-thread-linked-to-a-member-that-is-gone-is-answered-in-thai':
        await seedLineThread(LINE_SENDER(27), 1, {
          gogocash_user_id: memberId(99),
          linked_how: 'admin',
        });
        break;
      case '28-ack-inside-support-hours-says-the-hours':
        setEnv({
          SUPPORT_HOURS_JSON: '{"days":["sun"],"open":"09:00","close":"18:00"}',
        });
        await seedMember(8, LINE_SENDER(28), { locale: 'en' });
        break;
      case '29-ack-outside-support-hours-says-the-team-is-offline':
        setEnv({
          SUPPORT_HOURS_JSON:
            '{"days":["mon","tue"],"open":"09:00","close":"18:00"}',
        });
        await seedMember(9, LINE_SENDER(29), { locale: 'en' });
        break;
      case '30-ack-support-hours-config-that-is-invalid-is-warned-about-and-left-out':
        setEnv({
          SUPPORT_HOURS_JSON: '{"days":["sun"],"open":"18:00","close":"09:00"}',
        });
        break;
      case '31-ack-channel-token-not-configured-skips-before-any-read':
        setEnv({ LINE_MESSAGING_CHANNEL_TOKEN: '  ' });
        break;
      case '35-ack-thread-with-no-ack-field-at-all-is-answered':
        await seedLineThread(LINE_SENDER(36), 2);
        break;
      case '36-ack-thread-with-a-null-last-ack-is-answered':
        await seedLineThread(LINE_SENDER(37), 3, { last_auto_ack_at: null });
        break;
      case '37-ack-last-ack-eleven-hours-ago-is-not-answered-again':
        await seedLineThread(LINE_SENDER(38), 4, {
          last_auto_ack_at: at(-11 * HOUR_MS),
        });
        break;
      case '38-ack-last-ack-exactly-twelve-hours-ago-is-not-answered-again':
        await seedLineThread(LINE_SENDER(39), 5, {
          last_auto_ack_at: at(-12 * HOUR_MS),
        });
        break;
      case '39-ack-last-ack-twelve-hours-and-a-millisecond-ago-is-answered':
        await seedLineThread(LINE_SENDER(40), 6, {
          last_auto_ack_at: at(-12 * HOUR_MS - 1),
        });
        break;
      case '40-ack-last-ack-in-the-future-is-not-answered':
        await seedLineThread(LINE_SENDER(41), 7, {
          last_auto_ack_at: at(HOUR_MS),
        });
        break;
      case '41-ack-only-the-senders-own-thread-is-read-and-claimed':
        await seedLineThread(LINE_SENDER(42), 8, { channel: 'messenger' });
        await seedLineThread(LINE_SENDER(99), 9);
        break;
      case '42-ack-thread-that-is-gone-before-the-ack-reads-it-is-skipped': {
        const orig = PostgresSupportLineAutoAckAdapter.prototype.findLineThread;
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'findLineThread',
            )
            .mockImplementationOnce(async function (
              this: PostgresSupportLineAutoAckAdapter,
              ...args
            ) {
              await env.pool.query('DELETE FROM support_threads');
              return orig.apply(this, args);
            }),
        );
        break;
      }
      case '43-ack-another-webhook-claims-the-slot-first': {
        const orig = PostgresSupportLineAutoAckAdapter.prototype.findLineThread;
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'findLineThread',
            )
            .mockImplementationOnce(async function (
              this: PostgresSupportLineAutoAckAdapter,
              ...args
            ) {
              const row = await orig.apply(this, args);
              await env.pool.query(
                `UPDATE support_threads
                 SET last_auto_ack_at = $2, last_auto_ack_at_is_null = NULL
                 WHERE channel = 'line_oa' AND channel_user_id = $1`,
                [LINE_SENDER(44), at(-1_000).toISOString()],
              );
              return row;
            }),
        );
        break;
      }
      case '44-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-none':
        providerAnswer = { ok: false, status: 400 };
        break;
      case '45-ack-line-refuses-with-a-4xx-and-the-slot-goes-back-to-the-earlier-ack':
        providerAnswer = { ok: false, status: 429 };
        await seedLineThread(LINE_SENDER(46), 10, {
          last_auto_ack_at: at(-13 * HOUR_MS),
        });
        break;
      case '46-ack-line-answers-5xx-and-the-slot-stays-claimed':
        providerAnswer = { ok: false, status: 503 };
        break;
      case '47-ack-line-times-out-and-the-slot-stays-claimed':
        providerAnswer = Object.assign(new Error('the request timed out'), {
          name: 'TimeoutError',
        });
        break;
      case '48-ack-network-error-leaves-the-slot-claimed':
        providerAnswer = storeError('network');
        break;
      case '49-ack-thread-read-fails':
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'findLineThread',
            )
            .mockRejectedValueOnce(storeError('thread read')),
        );
        break;
      case '50-ack-member-read-fails':
        await seedMember(10, LINE_SENDER(51), { locale: 'en' });
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'findMemberLocale',
            )
            .mockRejectedValueOnce(storeError('member read')),
        );
        break;
      case '51-ack-claim-fails':
        spies.push(
          jest
            .spyOn(PostgresSupportLineAutoAckAdapter.prototype, 'claimAckSlot')
            .mockRejectedValueOnce(storeError('thread claim')),
        );
        break;
      case '52-ack-release-fails-after-line-refused':
        providerAnswer = { ok: false, status: 400 };
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'releaseAckSlot',
            )
            .mockRejectedValueOnce(storeError('thread release')),
        );
        break;
      case '53-ack-row-already-stored-is-a-silent-duplicate':
        await seedLineThread(LINE_SENDER(54), 11);
        await seedMessageRow(env.pool, {
          _id: messageId(900),
          thread_id: threadId(11),
          channel: 'line_oa',
          provider_message_id: `ack:${LINE_MESSAGE(54)}`,
          direction: 'outbound',
          body: 'An ack stored before',
          sent_by_admin_id: null,
          kind: 'auto_reply',
          system_code: 'ack',
          system_vars: { locale: 'th', hours: 'unset' },
          delivery_kind: 'line_reply',
          delivery_state: 'sent',
          createdAt: at(-HOUR_MS),
          updatedAt: at(-HOUR_MS),
        });
        break;
      case '54-ack-row-refused-by-the-store-logs-its-code':
        spies.push(
          jest
            .spyOn(PostgresSupportLineAutoAckAdapter.prototype, 'insertAck')
            .mockRejectedValueOnce(coded(121)),
        );
        break;
      case '55-ack-thread-bump-fails-after-the-row-is-stored':
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'extendThreadActivity',
            )
            .mockRejectedValueOnce(storeError('thread bump')),
        );
        break;
      case '74-ack-legacy-thread-with-only-its-key-and-times-is-answered':
        await seedLineThread(LINE_SENDER(101), 21, {
          gogocash_user_id: undefined,
          linked_how: undefined,
          messaging_window_ends_at: undefined,
          last_message_at: undefined,
          retain_until: undefined,
        });
        break;
      case '75-ack-thread-linked-by-a-hex-string-reads-the-member-language':
        await seedMember(21, null, { locale: 'en' });
        await seedLineThread(LINE_SENDER(102), 22, {
          gogocash_user_id: memberId(21),
          gogocash_user_id_is_string: true,
        });
        break;
      case '76-ack-thread-linked-by-text-that-is-no-id-fails-the-member-read':
        await seedLineThread(LINE_SENDER(103), 23, {
          gogocash_user_id: 'not-an-object-id',
          gogocash_user_id_is_string: true,
        });
        break;
      case '77-ack-last-ack-stored-as-text-that-is-a-date-is-never-claimed':
        await seedLineThread(LINE_SENDER(104), 24);
        await env.pool.query(
          `UPDATE support_threads
           SET last_auto_ack_at = NULL, last_auto_ack_at_text = $2, last_auto_ack_at_is_null = NULL
           WHERE id = $1`,
          [threadId(24), '2026-11-14T00:00:00.000Z'],
        );
        break;
      case '78-ack-last-ack-stored-as-text-that-is-no-date-is-never-claimed':
        await seedLineThread(LINE_SENDER(105), 25);
        await env.pool.query(
          `UPDATE support_threads
           SET last_auto_ack_at = NULL, last_auto_ack_at_text = $2, last_auto_ack_at_is_null = NULL
           WHERE id = $1`,
          [threadId(25), 'yesterday'],
        );
        break;
      case '79-ack-row-write-raises-11001-and-is-logged':
        spies.push(
          jest
            .spyOn(PostgresSupportLineAutoAckAdapter.prototype, 'insertAck')
            .mockRejectedValueOnce(coded(11001)),
        );
        break;
      case '80-ack-row-write-raises-a-bare-11000-and-stays-quiet':
        spies.push(
          jest
            .spyOn(PostgresSupportLineAutoAckAdapter.prototype, 'insertAck')
            .mockRejectedValueOnce(coded(11000)),
        );
        break;
      case '81-ack-thread-bump-raises-11000-and-stays-quiet':
        spies.push(
          jest
            .spyOn(
              PostgresSupportLineAutoAckAdapter.prototype,
              'extendThreadActivity',
            )
            .mockRejectedValueOnce(coded(11000)),
        );
        break;
      case '82-ack-member-locale-in-capitals-is-answered-in-thai':
        await seedMember(22, LINE_SENDER(109), { locale: 'TH' });
        break;
      case '84-ack-sender-id-with-pattern-characters-is-matched-as-text':
        await seedLineThread('U-a-sender-the-pattern-would-match', 26);
        break;
      case '60-facebook-verify-not-configured':
        setEnv({ FACEBOOK_MESSENGER_VERIFY_TOKEN: undefined });
        break;
      case '69-facebook-post-app-secret-not-configured':
        setEnv({ FACEBOOK_MESSENGER_APP_SECRET: undefined });
        break;
      case '71-facebook-redelivered-message-is-not-stored-again':
        await seedLineThread('recorded-psid-5', 14, { channel: 'messenger' });
        await seedStoredMessage(
          2,
          14,
          'messenger',
          'recorded-messenger-message-5',
        );
        break;
      case '72-facebook-echo-of-a-page-message-is-stored-as-outbound':
        await seedLineThread('recorded-psid-6', 12, { channel: 'messenger' });
        break;
      default:
        break;
    }

    spies.push(
      jest.spyOn(globalThis, 'fetch').mockImplementation((async () => {
        if (providerAnswer instanceof Error) throw providerAnswer;
        return {
          ok: providerAnswer.ok,
          status: providerAnswer.status,
        };
      }) as never),
    );
    return spies;
  }

  beforeAll(async () => {
    process.env.JWT_ADMIN_SECRET = 'recorded-secret';
    setEnv(BASE_ENV);
    env = await startSupportRecordedPgEnv('support_webhook_rec');
    app = await createSupportInboxHttpApp(env.pool, {
      controllers: [SupportWebhookController],
      rawBody: true,
    });
    jest.useFakeTimers({
      now: NOW,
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
  }, 60_000);

  afterAll(async () => {
    globalThis.fetch = realFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
    await app?.close();
    await env?.close();
    if (!gate.skipReason) {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    }
  }, 60_000);

  it.each(STEP_NAMES)('%s', async (name) => {
    await env.reset();
    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    objectId.PROCESS_UNIQUE = new Uint8Array([1, 2, 3, 4, 5]);
    objectId.index = 0;

    const spies = await arrangeStep(name);
    const recorded = readRecordedJson<{ request: RecordedRequest }>(
      RECORDINGS_DIR,
      name,
    );
    try {
      await replaySupportHttpStep(
        app,
        RECORDINGS_DIR,
        name,
        recorded.request,
        replayed,
        { ignoreErrorBodyOn500: true },
      );
    } finally {
      for (const s of spies) s.mockRestore();
      setEnv(BASE_ENV);
    }
  });
});
