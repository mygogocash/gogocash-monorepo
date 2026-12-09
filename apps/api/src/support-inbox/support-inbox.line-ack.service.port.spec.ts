import { createHmac } from 'node:crypto';

import { Types } from 'mongoose';

import { captureEveryLog } from '../test-support/capture-every-log';

import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';
import { SupportInboxService } from './support-inbox.service';
import { renderLineAutoAck } from './support-line-auto-ack';
import type {
  InsertLineAutoAckResult,
  LineAckThread,
} from './support-line-auto-ack.port';
import { LINE_REPLY_URL } from './support-provider-client';
import { MongoSupportInboxStoreAdapter } from './support-inbox-store.mongo.adapter';
import { MongoSupportInboxMemberAdapter } from './support-inbox-member.mongo.adapter';

/**
 * #6468 Part 6: `SupportInboxService`'s LINE auto-ack on a STUB port, so CI
 * (which skips the replica-set specs) runs every branch that reads a port
 * answer: the thread read, the member's language, the claim that is lost, the
 * release after a refusal, the stored ack that is a `duplicate`, and each port
 * method failing alone. The other models are stand-ins that only serve the
 * inbound store, and refuse the calls that moved: a call that bypasses the port
 * fails here.
 *
 * It also carries #6780's review Low (L1): a never-logged test of the moved
 * methods (`sendLineAutoAck`, `lineAckLocale` and `recordLineAutoAck`, reached
 * through `ingestLineWebhook`) that sees all six Nest levels on the instance
 * and on the static `Logger`, `console` and both streams, on a webhook body
 * that holds the member's words.
 */

const SECRET = 'line-port-spec-secret';
const CHANNEL_TOKEN = 'line-port-spec-channel-token';
const SENDER = 'U-line-port-spec-sender';
const MESSAGE_ID = 'line-port-spec-message-1';
const REPLY_TOKEN = 'line-port-spec-reply-token';
const MEMBER_TEXT = 'My refund for order 4417 never arrived, call me back';
const THREAD_ID = '64e100000000000000000001';
const MEMBER_ID = '64e000000000000000000001';

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const RETAIN_UNTIL = new Date(NOW.getTime() + 730 * 24 * HOUR_MS);

// The product's own copy, taken from the renderer so this file stays ASCII. The
// recorded webhook steps pin the exact characters.
const THAI_ACK = renderLineAutoAck('th', null, NOW).text;
const ENGLISH_ACK = renderLineAutoAck('en', null, NOW).text;

type PortCall = { method: string; args: unknown[] };

type Overrides = {
  thread?: LineAckThread | null;
  locale?: string | null;
  claim?: boolean;
  stored?: InsertLineAutoAckResult;
  failing?: Partial<Record<PortMethod, unknown>>;
};

type PortMethod =
  | 'findLineThread'
  | 'claimAckSlot'
  | 'releaseAckSlot'
  | 'findMemberLocale'
  | 'insertAck'
  | 'extendThreadActivity';

const linkedThread = (over: Partial<LineAckThread> = {}): LineAckThread => ({
  _id: THREAD_ID,
  last_auto_ack_at: null,
  gogocash_user_id: null,
  ...over,
});

/** A store error that names the member's words, as a driver error can. */
function storeError(code: string | number | undefined, what: string): Error {
  const error = new Error(`${what} failed for ${MEMBER_TEXT}`);
  if (code !== undefined) Object.assign(error, { code });
  return error;
}

describe('SupportInboxService LINE auto-ack on a stub port (#6468 Part 6)', () => {
  beforeEach(() => {
    process.env.LINE_MESSAGING_CHANNEL_SECRET = SECRET;
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = CHANNEL_TOKEN;
    process.env.LINE_REPLY_ACK_ENABLED = '1';
    delete process.env.SUPPORT_HOURS_JSON;
    // Only Date is faked: the ack's `now` is a fixed instant.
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
  });

  afterEach(() => {
    delete process.env.LINE_MESSAGING_CHANNEL_SECRET;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
    delete process.env.LINE_REPLY_ACK_ENABLED;
    delete process.env.SUPPORT_HOURS_JSON;
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /**
   * The service over a stub port that records each call in order and answers
   * as `over` says, with stand-in models that only serve the inbound store.
   */
  function world(over: Overrides = {}) {
    const calls: PortCall[] = [];
    const answer = (method: PortMethod, value: unknown) => {
      return (...args: unknown[]) => {
        calls.push({ method, args });
        const failure = over.failing?.[method];
        return failure === undefined
          ? Promise.resolve(value)
          : Promise.reject(failure);
      };
    };
    const port = {
      findLineThread: answer(
        'findLineThread',
        over.thread === undefined ? linkedThread() : over.thread,
      ),
      claimAckSlot: answer('claimAckSlot', over.claim ?? true),
      releaseAckSlot: answer('releaseAckSlot', undefined),
      findMemberLocale: answer('findMemberLocale', over.locale ?? null),
      insertAck: answer('insertAck', over.stored ?? 'inserted'),
      extendThreadActivity: answer('extendThreadActivity', true),
    };
    const thread = {
      _id: new Types.ObjectId(THREAD_ID),
      channel: 'line_oa',
      channel_user_id: SENDER,
      gogocash_user_id: null,
      save: jest.fn(),
    };
    const refused = (name: string) => () => {
      throw new Error(`the moved call ${name} went round the port`);
    };
    const messageModel = {
      collection: { createIndex: async () => 'ok' },
      findOne: jest.fn(async () => null),
      create: jest.fn(async () => ({ _id: new Types.ObjectId() })),
      updateOne: jest.fn(refused('messages.updateOne')),
    };
    const threadModel = {
      collection: { createIndex: async () => 'ok' },
      findOneAndUpdate: jest.fn(async () => thread),
      findOne: jest.fn(refused('threads.findOne')),
      updateOne: jest.fn(refused('threads.updateOne')),
    };
    const userModel = {
      findOne: jest.fn(() => ({
        select: () => ({ lean: async () => null }),
      })),
      findById: jest.fn(refused('users.findById')),
    };
    const service = new SupportInboxService(
      new MongoSupportInboxMemberAdapter(userModel as never),
      new MongoSupportInboxMemberRecordsAdapter(
        {} as never,
        undefined as never,
        {} as never,
      ),
      port as never,
      {} as never,
      {} as never,
      {} as never,
      new MongoSupportInboxStoreAdapter(
        threadModel as never,
        messageModel as never,
      ),
    );

    function event(timestamp = NOW.getTime() - 60_000) {
      return {
        type: 'message',
        mode: 'active',
        timestamp,
        replyToken: REPLY_TOKEN,
        deliveryContext: { isRedelivery: false },
        source: { userId: SENDER, type: 'user' },
        message: { id: MESSAGE_ID, type: 'text', text: MEMBER_TEXT },
      };
    }

    function ingest(post: jest.Mock) {
      const payload = { events: [event()] };
      const rawBody = Buffer.from(JSON.stringify(payload));
      const signature = createHmac('sha256', SECRET)
        .update(rawBody)
        .digest('base64');
      return service.ingestLineWebhook(
        { rawBody, signature, payload },
        { post },
      );
    }

    const portCalls = (method: PortMethod) =>
      calls.filter((call) => call.method === method);
    return {
      service,
      calls,
      messageModel,
      threadModel,
      userModel,
      ingest,
      portCalls,
    };
  }

  const answers = (status: number) =>
    jest.fn(async (_url: string, _init?: unknown) => ({
      ok: status >= 200 && status < 300,
      status,
    }));

  /** What the ack asked LINE to send: the text of the one reply it made. */
  const sentText = (post: jest.Mock) => {
    const [url, init] = post.mock.calls[0] as [string, { body: string }];
    expect(url).toBe(LINE_REPLY_URL);
    return (JSON.parse(init.body) as { messages: Array<{ text: string }> })
      .messages[0].text;
  };

  it('reads the sender thread, claims the slot, replies, stores the ack and moves the thread, in that order, with these arguments', async () => {
    const w = world();
    const post = answers(200);

    await expect(w.ingest(post)).resolves.toEqual({ accepted: 1 });

    expect(w.calls.map((call) => call.method)).toEqual([
      'findLineThread',
      'claimAckSlot',
      'insertAck',
      'extendThreadActivity',
    ]);
    expect(w.calls[0].args).toEqual([SENDER]);
    expect(w.calls[1].args).toEqual([
      { threadId: THREAD_ID, previous: null, now: NOW },
    ]);
    expect(post).toHaveBeenCalledTimes(1);
    expect(sentText(post)).toBe(THAI_ACK);
    expect(w.calls[2].args).toEqual([
      {
        threadId: THREAD_ID,
        providerMessageId: `ack:${MESSAGE_ID}`,
        body: THAI_ACK,
        locale: 'th',
        hours: 'unset',
      },
    ]);
    expect(w.calls[3].args).toEqual([
      { threadId: THREAD_ID, at: NOW, retainUntil: RETAIN_UNTIL },
    ]);
  });

  it('reads no member for an unlinked thread, and the member by id for a linked one', async () => {
    const unlinked = world();
    await unlinked.ingest(answers(200));
    expect(unlinked.portCalls('findMemberLocale')).toEqual([]);

    const linked = world({
      thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
      locale: 'en',
    });
    await linked.ingest(answers(200));
    expect(linked.portCalls('findMemberLocale').map((c) => c.args)).toEqual([
      [MEMBER_ID],
    ]);
  });

  it.each<[string, string | null, string, string]>([
    // what the port answers, what the ack is written in, the text
    ['en', 'en', 'en', ENGLISH_ACK],
    ['th', 'th', 'th', THAI_ACK],
    ['vi', 'vi', 'en', ENGLISH_ACK],
    ['a language support does not write', 'xx', 'th', THAI_ACK],
    ['no language stored', null, 'th', THAI_ACK],
    ['an empty language', '', 'th', THAI_ACK],
  ])(
    'writes the ack for a member with %s in the language the port answered: %s is %s',
    async (_name, locale, written, text) => {
      const w = world({
        thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
        locale,
      });
      const post = answers(200);

      await w.ingest(post);

      expect(sentText(post)).toBe(text);
      expect(
        (w.portCalls('insertAck')[0].args[0] as { locale: string }).locale,
      ).toBe(written);
    },
  );

  it('sends no ack when the sender has no thread: no member read, no claim, no reply, nothing stored', async () => {
    const w = world({ thread: null });
    const post = answers(200);

    await expect(w.ingest(post)).resolves.toEqual({ accepted: 1 });

    expect(w.calls.map((call) => call.method)).toEqual(['findLineThread']);
    expect(post).not.toHaveBeenCalled();
  });

  it.each<[string, Date | null, boolean]>([
    ['never acked', null, true],
    ['eleven hours ago', new Date(NOW.getTime() - 11 * HOUR_MS), false],
    ['exactly twelve hours ago', new Date(NOW.getTime() - 12 * HOUR_MS), false],
    [
      'twelve hours and a millisecond ago',
      new Date(NOW.getTime() - 12 * HOUR_MS - 1),
      true,
    ],
    ['in the future (clock skew)', new Date(NOW.getTime() + HOUR_MS), false],
  ])(
    'a thread last acked %s is answered only when more than 12 hours have passed',
    async (_name, lastAck, due) => {
      const w = world({ thread: linkedThread({ last_auto_ack_at: lastAck }) });
      const post = answers(200);

      await w.ingest(post);

      expect(post).toHaveBeenCalledTimes(due ? 1 : 0);
      expect(w.portCalls('claimAckSlot')).toHaveLength(due ? 1 : 0);
      if (due) {
        // The claim wins only against the value the service read.
        expect(w.portCalls('claimAckSlot')[0].args).toEqual([
          { threadId: THREAD_ID, previous: lastAck, now: NOW },
        ]);
      }
    },
  );

  it('ends the ack when the claim is lost to another webhook: no reply, no release, nothing stored', async () => {
    const w = world({ claim: false });
    const post = answers(200);

    await expect(w.ingest(post)).resolves.toEqual({ accepted: 1 });

    expect(w.calls.map((call) => call.method)).toEqual([
      'findLineThread',
      'claimAckSlot',
    ]);
    expect(post).not.toHaveBeenCalled();
  });

  it.each<[string, boolean, () => jest.Mock, string]>([
    [
      'a 400',
      true,
      () => answers(400),
      'support.line_ack result=failed reason=http_error status=400',
    ],
    [
      'a 429',
      true,
      () => answers(429),
      'support.line_ack result=failed reason=http_error status=429',
    ],
    [
      'a 503',
      false,
      () => answers(503),
      'support.line_ack result=unknown reason=http_error status=503',
    ],
    [
      'a timeout',
      false,
      () =>
        jest.fn(async () => {
          throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
        }),
      'support.line_ack result=unknown reason=timeout status=none',
    ],
    [
      'a network error',
      false,
      () =>
        jest.fn(async () => {
          throw new Error('socket hang up');
        }),
      'support.line_ack result=unknown reason=network status=none',
    ],
  ])(
    'after %s from LINE the slot is released: %s. The claimed time and the earlier ack are put back when it is, and the outcome is logged',
    async (_name, released, post, line) => {
      const earlier = new Date(NOW.getTime() - 13 * HOUR_MS);
      const w = world({ thread: linkedThread({ last_auto_ack_at: earlier }) });
      const logs = captureEveryLog();
      try {
        await w.ingest(post());

        expect(w.portCalls('releaseAckSlot')).toHaveLength(released ? 1 : 0);
        if (released) {
          expect(w.portCalls('releaseAckSlot')[0].args).toEqual([
            { threadId: THREAD_ID, claimedAt: NOW, previous: earlier },
          ]);
        }
        // Nothing is stored for an ack LINE did not confirm.
        expect(w.portCalls('insertAck')).toEqual([]);
        expect(w.portCalls('extendThreadActivity')).toEqual([]);
        expect(
          logs.calls.filter((call) => call.via === 'Logger.prototype.warn'),
        ).toEqual([{ via: 'Logger.prototype.warn', args: [line] }]);
      } finally {
        logs.restore();
      }
    },
  );

  it('puts a released slot back to none when the thread had no earlier ack', async () => {
    const w = world();

    await w.ingest(answers(400));

    expect(w.portCalls('releaseAckSlot')[0].args).toEqual([
      { threadId: THREAD_ID, claimedAt: NOW, previous: null },
    ]);
  });

  it('treats a stored ack that is a duplicate as done: the thread is not moved and nothing is logged as a failure', async () => {
    const w = world({ stored: 'duplicate' });
    const logs = captureEveryLog();
    try {
      await expect(w.ingest(answers(200))).resolves.toEqual({ accepted: 1 });

      expect(w.calls.map((call) => call.method)).toEqual([
        'findLineThread',
        'claimAckSlot',
        'insertAck',
      ]);
      expect(logs.calls.filter((call) => call.via.endsWith('.error'))).toEqual(
        [],
      );
    } finally {
      logs.restore();
    }
  });

  it.each<[PortMethod, unknown, unknown, string[], string, boolean]>([
    // the method that fails, its failure, the post answer, the calls that
    // still happen, the one error line, whether LINE was called
    [
      'findLineThread',
      storeError('E-READ', 'the thread read'),
      200,
      ['findLineThread'],
      'support.line_ack result=error code=E-READ',
      false,
    ],
    [
      'claimAckSlot',
      storeError(undefined, 'the claim'),
      200,
      ['findLineThread', 'claimAckSlot'],
      'support.line_ack result=error code=unknown',
      false,
    ],
    [
      'releaseAckSlot',
      storeError(91, 'the release'),
      400,
      ['findLineThread', 'claimAckSlot', 'releaseAckSlot'],
      'support.line_ack result=error code=91',
      true,
    ],
    [
      'insertAck',
      storeError(121, 'the ack write'),
      200,
      ['findLineThread', 'claimAckSlot', 'insertAck'],
      'support.line_ack_record_failed code=121',
      true,
    ],
    [
      'extendThreadActivity',
      storeError(undefined, 'the thread bump'),
      200,
      ['findLineThread', 'claimAckSlot', 'insertAck', 'extendThreadActivity'],
      'support.line_ack_record_failed code=unknown',
      true,
    ],
  ])(
    '%s failing alone: the webhook still answers, nothing after it runs, and one error line carries only the code',
    async (method, failure, status, ran, line, replied) => {
      const w = world({ failing: { [method]: failure } });
      const post = answers(status as number);
      const logs = captureEveryLog();
      try {
        await expect(w.ingest(post)).resolves.toEqual({ accepted: 1 });

        expect(w.calls.map((call) => call.method)).toEqual(ran);
        expect(post).toHaveBeenCalledTimes(replied ? 1 : 0);
        expect(
          logs.calls
            .filter((call) => call.via === 'Logger.prototype.error')
            .map((call) => call.args),
        ).toEqual([[line]]);
        // The error's message names the member's words; the line never does.
        expect(logs.dump()).not.toContain(MEMBER_TEXT);
      } finally {
        logs.restore();
      }
    },
  );

  it('keeps the two copies apart, so the text checks above can tell the languages apart', () => {
    expect(THAI_ACK).not.toBe(ENGLISH_ACK);
    expect(THAI_ACK.length).toBeGreaterThan(0);
    expect(ENGLISH_ACK.length).toBeGreaterThan(0);
  });

  it.each<[PortMethod]>([['insertAck'], ['extendThreadActivity']])(
    'ends the record quietly when %s throws a duplicate key, as main did for either write: nothing is logged as a failure',
    async (method) => {
      const w = world({
        failing: { [method]: storeError(11000, 'the duplicate') },
      });
      const logs = captureEveryLog();
      try {
        await expect(w.ingest(answers(200))).resolves.toEqual({ accepted: 1 });

        expect(
          logs.calls.filter((call) => call.via.endsWith('.error')),
        ).toEqual([]);
      } finally {
        logs.restore();
      }
    },
  );

  it('logs a store refusal that only looks like a duplicate (11001 and a text 11000) as the failure it is', async () => {
    for (const code of [11001, '11000']) {
      const w = world({
        failing: { insertAck: storeError(code as never, 'x') },
      });
      const logs = captureEveryLog();
      try {
        await w.ingest(answers(200));

        expect(
          logs.calls
            .filter((call) => call.via === 'Logger.prototype.error')
            .map((call) => call.args),
        ).toEqual([[`support.line_ack_record_failed code=${code}`]]);
      } finally {
        logs.restore();
      }
    }
  });

  it('fails the member language read alone: no claim, no reply, and the webhook still answers', async () => {
    const w = world({
      thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
      failing: { findMemberLocale: storeError('E-USER', 'the member read') },
    });
    const post = answers(200);

    await expect(w.ingest(post)).resolves.toEqual({ accepted: 1 });

    expect(w.calls.map((call) => call.method)).toEqual([
      'findLineThread',
      'findMemberLocale',
    ]);
    expect(post).not.toHaveBeenCalled();
  });

  it('reaches the thread, the ack and the member only through the port: the models that served them are never called', async () => {
    const w = world({
      thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
      locale: 'en',
    });

    await w.ingest(answers(200));

    expect(w.threadModel.findOne).not.toHaveBeenCalled();
    expect(w.threadModel.updateOne).not.toHaveBeenCalled();
    expect(w.userModel.findById).not.toHaveBeenCalled();
    expect(w.messageModel.updateOne).not.toHaveBeenCalled();
    // The one message the model still writes is the member's own, inbound.
    expect(w.messageModel.create).toHaveBeenCalledTimes(1);
    expect(
      (
        w.messageModel.create.mock.calls[0] as unknown as [
          { direction: string },
        ]
      )[0].direction,
    ).toBe('inbound');
  });

  describe('never logged (carries #6780 L1)', () => {
    /**
     * Every branch of the moved methods, on a webhook body that holds the
     * member's words, with store errors that name them too. What a log may
     * hold is one of these lines and no other.
     */
    const ALLOWED_LINES =
      /^support\.(index_bootstrap result=ok|inbound channel=line_oa|hours_config_invalid|line_ack result=(sent|skipped reason=not_configured|failed reason=http_error status=\d{3}|unknown reason=(http_error|timeout|network) status=(\d{3}|none)|error code=[A-Za-z0-9-]+)|line_ack_record_failed code=[A-Za-z0-9-]+)$/;

    const SECRETS = [
      MEMBER_TEXT,
      'refund',
      REPLY_TOKEN,
      CHANNEL_TOKEN,
      SENDER,
      MESSAGE_ID,
      THREAD_ID,
      MEMBER_ID,
      SECRET,
    ];

    const branches: Array<[string, () => ReturnType<typeof world>, jest.Mock]> =
      [
        ['a sent ack', () => world(), answers(200)],
        [
          'an ack for a linked member',
          () =>
            world({
              thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
              locale: 'vi',
            }),
          answers(200),
        ],
        ['no thread', () => world({ thread: null }), answers(200)],
        ['a lost claim', () => world({ claim: false }), answers(200)],
        ['a refused ack', () => world(), answers(400)],
        ['an unconfirmed ack', () => world(), answers(503)],
        [
          'a timeout',
          () => world(),
          jest.fn(async () => {
            throw Object.assign(new Error(MEMBER_TEXT), {
              name: 'TimeoutError',
            });
          }),
        ],
        [
          'a network error',
          () => world(),
          jest.fn(async () => {
            throw new Error(`${MEMBER_TEXT} ${REPLY_TOKEN}`);
          }),
        ],
        ['a duplicate ack', () => world({ stored: 'duplicate' }), answers(200)],
        ...(
          [
            'findLineThread',
            'findMemberLocale',
            'claimAckSlot',
            'releaseAckSlot',
            'insertAck',
            'extendThreadActivity',
          ] as PortMethod[]
        ).map((method): [string, () => ReturnType<typeof world>, jest.Mock] => [
          `${method} failing`,
          () =>
            world({
              thread: linkedThread({ gogocash_user_id: MEMBER_ID }),
              locale: 'th',
              failing: { [method]: storeError(500, method) },
            }),
          answers(method === 'releaseAckSlot' ? 400 : 200),
        ]),
      ];

    it('logs nothing of the webhook body, the tokens or the ids at any level, on any channel, in any branch of the moved methods', async () => {
      const logs = captureEveryLog();
      try {
        for (const [, build, post] of branches) {
          await build().ingest(post);
        }
        // The hours warning and the missing channel token are logged too.
        process.env.SUPPORT_HOURS_JSON = '{"days":["sun"],';
        await world().ingest(answers(200));
        process.env.LINE_MESSAGING_CHANNEL_TOKEN = '  ';
        await world().ingest(answers(200));

        expect(logs.writes).toEqual([]);
        // Only the instance logger, only three levels, one string each.
        for (const call of logs.calls) {
          expect([
            'Logger.prototype.log',
            'Logger.prototype.warn',
            'Logger.prototype.error',
          ]).toContain(call.via);
          expect(call.args).toHaveLength(1);
          expect(typeof call.args[0]).toBe('string');
          expect(call.args[0] as string).toMatch(ALLOWED_LINES);
        }
        expect(logs.calls.length).toBeGreaterThan(branches.length);
        const dump = logs.dump();
        for (const secret of SECRETS) expect(dump).not.toContain(secret);
      } finally {
        logs.restore();
      }
    });

    it('sees a log the moved methods would make on every channel: each of the six levels on the instance and on the static Logger, five console methods and both streams', () => {
      // The helper is what the test above leans on: prove it hears each
      // channel, so a log added on one of them would not go unseen.
      const logs = captureEveryLog();
      try {
        const { Logger } =
          jest.requireActual<typeof import('@nestjs/common')>('@nestjs/common');
        const instance = new Logger('probe');
        for (const level of [
          'log',
          'error',
          'warn',
          'debug',
          'verbose',
          'fatal',
        ] as const) {
          instance[level](MEMBER_TEXT);
          Logger[level](MEMBER_TEXT);
        }
        for (const method of [
          'log',
          'info',
          'warn',
          'error',
          'debug',
        ] as const) {
          console[method](MEMBER_TEXT);
        }
        process.stdout.write(`${MEMBER_TEXT}\n`);
        process.stderr.write(`${MEMBER_TEXT}\n`);

        expect(logs.calls.map((call) => call.via).sort()).toEqual(
          [
            ...['log', 'error', 'warn', 'debug', 'verbose', 'fatal'].flatMap(
              (level) => [`Logger.prototype.${level}`, `Logger.${level}`],
            ),
            ...['log', 'info', 'warn', 'error', 'debug'].map(
              (method) => `console.${method}`,
            ),
          ].sort(),
        );
        expect(logs.writes).toHaveLength(2);
        expect(logs.dump()).toContain(MEMBER_TEXT);
      } finally {
        logs.restore();
      }
    });
  });
});
