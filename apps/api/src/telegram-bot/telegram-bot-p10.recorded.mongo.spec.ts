import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { CommandStartedEvent } from 'mongodb';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { TelegramBotService } from './telegram-bot.service';
import { MongoTelegramMemberAdapter } from './telegram-member.mongo.adapter';

/**
 * #6399 Part 10, PR A: what `TelegramBotService.loginUser`
 * (`telegram-bot.service.ts:438`, its one `User` read) sends and answers
 * today, on a real replica set, before the read moves behind the data-access
 * layer (Part 10, PR B). The service is built with a real `Model<User>`; the
 * bot, the JWT service and the cache are not reached by `loginUser`.
 *
 * Each step records:
 * - `commands`: every command on `users` and `users_broken`, whole, as the
 *   driver sends it (canonical Extended JSON), without the per-run fields;
 * - `rows`: the `users` rows the step changed (the read writes none);
 * - `logs`: every log, warn and error line, with the error argument's class
 *   and message, and the per-run database name masked;
 * - the answer of each call: the three fields the bot reads from it (`_id`,
 *   `email`, `mobile`) in canonical Extended JSON, so a value that stops being
 *   cast by the schema (a number stored in `email`) changes the file; or the
 *   error's class and message.
 *
 * The store failure is a real server refusal: a read through the view
 * `users_broken`, which fails every row.
 */

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;

const NOW = new Date('2026-12-05T05:00:00.000Z');
const DATABASE = `recorded_telegram_bot_p10_${process.pid}`;

const USERS = 'users';
const BROKEN_READS = 'users_broken';
const WATCHED = new Set([USERS, BROKEN_READS]);

function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(`639910${n.toString(16).padStart(18, '0')}`);
}

const T_MEMBER = fixtureId(0x70);
const T_NUMBER_MAIL = fixtureId(0x71);
const T_OTHER = fixtureId(0x72);

/** Every `users` row a step may read, seeded raw (no schema cast). */
function seedRows(): Record<string, unknown>[] {
  return [
    {
      _id: T_MEMBER,
      id_firebase: 'telegram_1001',
      username: 'Telegram member',
      email: 'tg@example.com',
      mobile: '+66800000201',
    },
    {
      _id: T_NUMBER_MAIL,
      id_firebase: 'telegram_1002',
      // A number where the schema says String: a cast read answers '12345'.
      email: 12345,
      mobile: '+66800000202',
    },
    {
      _id: T_OTHER,
      id_firebase: 'telegram_1003',
      email: 'other@example.com',
      mobile: '+66800000203',
    },
  ];
}

const { BSON } = mongoose.mongo;

/** As the driver puts it on the wire, in canonical Extended JSON. */
function wire(value: Record<string, unknown>): unknown {
  return BSON.EJSON.serialize(
    BSON.deserialize(BSON.serialize(value, { ignoreUndefined: false }), {
      promoteValues: false,
    }),
    { relaxed: false },
  );
}

/** A value in canonical Extended JSON (a number and its text differ). */
function ejson(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  return (
    BSON.EJSON.serialize({ value }, { relaxed: false }) as { value: unknown }
  ).value;
}

function masked(text: string): string {
  return text.split(DATABASE).join('<db>');
}

function errorJson(error: unknown): Record<string, unknown> {
  const named = error as { constructor?: { name?: string }; message?: unknown };
  return {
    class: named?.constructor?.name ?? typeof error,
    message: masked(String(named?.message ?? error)),
  };
}

function commandLog(connection: () => Connection): EffectSource {
  let seen: unknown[] = [];
  const started = ({ commandName, command }: CommandStartedEvent): void => {
    if (!WATCHED.has(command[commandName] as string)) return;
    const {
      $db: _database,
      $clusterTime: _clusterTime,
      lsid: _session,
      txnNumber: _transactionNumber,
      recoveryToken: _recoveryToken,
      ...body
    } = command;
    seen.push({ command: commandName, body: wire(body) });
  };
  return {
    begin() {
      seen = [];
      connection().getClient().on('commandStarted', started);
    },
    end() {
      connection().getClient().off('commandStarted', started);
      return seen.splice(0);
    },
  };
}

function changedRows(connection: () => Connection): EffectSource {
  let before = '';
  const read = async () =>
    JSON.stringify(
      BSON.EJSON.serialize(
        await connection()
          .db!.collection(USERS)
          .find({}, { sort: { _id: 1 }, promoteValues: false })
          .toArray(),
        { relaxed: false },
      ),
    );
  return {
    async begin() {
      before = await read();
    },
    async end() {
      return (await read()) === before ? [] : [JSON.parse(await read())];
    },
  };
}

describeMongo('TelegramBotService.loginUser before the Part 10 move', () => {
  jest.setTimeout(90_000);
  let connection: Connection;
  let service: TelegramBotService;
  let brokenService: TelegramBotService;
  const logs: unknown[] = [];
  const db = () => connection;
  const commands = commandLog(db);
  const rows = changedRows(db);
  const replay = recordedServiceCalls(
    path.join(__dirname, '..', 'test-support', 'recorded', 'telegram-bot-p10'),
    {
      effects: {
        mongo: {
          async begin() {
            logs.length = 0;
            await rows.begin();
            commands.begin();
          },
          async end() {
            const sent = commands.end();
            return { commands: sent, rows: await rows.end(), logs: [...logs] };
          },
        },
      },
    },
  );

  beforeAll(async () => {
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
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, DATABASE), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    const users: Model<User> = connection.model<User>(User.name, UserSchema);
    await users.createCollection();
    // The indexes production builds, so every seed obeys the unique keys.
    await users.createIndexes();
    await createFailingView(connection, USERS, BROKEN_READS);
    const brokenReads = connection.model<User>(
      'UserBrokenReads',
      UserSchema,
      BROKEN_READS,
    );
    // `loginUser` reaches none of the bot, the JWT service or the cache.
    service = new TelegramBotService(
      {} as never,
      new MongoTelegramMemberAdapter(users),
      {} as never,
      {} as never,
    );
    brokenService = new TelegramBotService(
      {} as never,
      new MongoTelegramMemberAdapter(brokenReads),
      {} as never,
      {} as never,
    );
  });

  beforeEach(async () => {
    jest.setSystemTime(NOW);
    for (const level of ['log', 'warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown, ...rest: unknown[]) => {
          logs.push({
            level,
            message: masked(String(message)),
            ...(rest.length > 0
              ? {
                  rest: rest.map((value) =>
                    value instanceof Error ? errorJson(value) : value,
                  ),
                }
              : {}),
          });
        });
    }
    await connection.db!.collection(USERS).deleteMany({});
    await connection.db!.collection(USERS).insertMany(seedRows());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    jest.useRealTimers();
    if (connection?.readyState === 1) {
      await connection.dropDatabase();
      await connection.close();
    }
    expect(replay.unreplayed()).toEqual([]);
  });

  /** One `loginUser` call: the fields the bot reads from it, or the error. */
  async function loginUser(
    identifier: string,
    isEmail: boolean,
    through: TelegramBotService = service,
  ): Promise<unknown> {
    try {
      const user = await through.loginUser(identifier, isEmail);
      return {
        answer: {
          _id: ejson(user._id),
          email: ejson(user.email),
          mobile: ejson(user.mobile),
        },
      };
    } catch (error) {
      return { error: errorJson(error) };
    }
  }

  it('t1-01-found-by-email', async () => {
    await replay(
      't1-01-found-by-email',
      { method: 'loginUser', identifier: 'tg@example.com', isEmail: true },
      () => loginUser('tg@example.com', true),
    );
  });

  it('t1-02-found-by-mobile', async () => {
    await replay(
      't1-02-found-by-mobile',
      { method: 'loginUser', identifier: '+66800000201', isEmail: false },
      () => loginUser('+66800000201', false),
    );
  });

  it('t1-03-a-stored-field-is-cast-as-the-schema-says', async () => {
    await replay(
      't1-03-a-stored-field-is-cast-as-the-schema-says',
      {
        method: 'loginUser',
        identifier: '+66800000202',
        isEmail: false,
        stored: { email: 12345 },
      },
      () => loginUser('+66800000202', false),
    );
  });

  it('t1-04-the-identifier-matches-exactly', async () => {
    const calls: [string, boolean][] = [
      ['TG@example.com', true],
      ['tg@example.co', true],
      [' tg@example.com', true],
      ['t.@example.com', true],
      ['+66800000201', true],
      ['tg@example.com', false],
      ['+6680000020', false],
    ];
    await replay(
      't1-04-the-identifier-matches-exactly',
      {
        method: 'loginUser',
        calls: calls.map(([identifier, isEmail]) => ({ identifier, isEmail })),
      },
      async () => {
        const out: unknown[] = [];
        for (const [identifier, isEmail] of calls)
          out.push(await loginUser(identifier, isEmail));
        return out;
      },
    );
  });

  it('t1-05-no-account-is-refused', async () => {
    await replay(
      't1-05-no-account-is-refused',
      { method: 'loginUser', identifier: 'nobody@example.com', isEmail: true },
      () => loginUser('nobody@example.com', true),
    );
  });

  it('t1-06-store-failure-is-thrown', async () => {
    await replay(
      't1-06-store-failure-is-thrown',
      {
        method: 'loginUser',
        identifier: 'tg@example.com',
        isEmail: true,
        through: BROKEN_READS,
      },
      () => loginUser('tg@example.com', true, brokenService),
    );
  });
});
