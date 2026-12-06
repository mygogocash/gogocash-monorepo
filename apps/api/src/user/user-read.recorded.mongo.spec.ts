import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoAppChromeAdapter } from 'src/app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { WelcomeEmailService } from 'src/notification/welcome-email.service';
import { ProductAccessGate } from 'src/product-access/product-access-gate';
import { MongoProductAccessAdapter } from 'src/product-access/product-access.mongo.adapter';
import { ProductAccessService } from 'src/product-access/product-access.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { queryReturning } from 'src/test-support/query-returning';

import { MongoMyCashbackClaimAdapter } from './mycashback-claim.mongo.adapter';
import { MyCashbackClaimService } from './mycashback-claim.service';
import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';

/**
 * #6399 Part 0. Records what the unlocked User readers return, and which
 * `users` commands they send, on the code before the read port. The readers
 * are the claim existence check, the product-access market read, and the
 * welcome email's `email_verified` read.
 *
 * Dates are frozen. Member ids are fixed. A second recording of the same
 * code is byte-identical. `lsid` and the database name are not part of a
 * recording.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** 12:00 on 15/11/2026 in Bangkok. */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-read');

const TH_MEMBER = '639900000000000000000001';
const VN_MEMBER = '639900000000000000000002';
const NO_MARKET_MEMBER = '639900000000000000000003';
const NULL_MARKET_MEMBER = '639900000000000000000004';
const ODD_MARKET_MEMBER = '639900000000000000000005';
const BLANK_MARKET_MEMBER = '639900000000000000000006';
const CLAIM_MEMBER = '63990000000000000000000a';
const MISSING_MEMBER = '639900000000000000000099';

const FRESH_VERIFIED = objectIdSecondsBefore(60);
const FRESH_UNVERIFIED = objectIdSecondsBefore(120);
const FRESH_MISSING = objectIdSecondsBefore(180);
const OLD_VERIFIED = objectIdSecondsBefore(400 * 24 * 60 * 60);

function objectIdSecondsBefore(seconds: number): Types.ObjectId {
  return Types.ObjectId.createFromTime(
    Math.floor(RECORDED_NOW.getTime() / 1000) - seconds,
  );
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON, with object keys sorted so a re-record is stable. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

const DROPPED_COMMAND_FIELDS = new Set(['$clusterTime', '$db', 'lsid']);

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

/**
 * The `users` commands one step sends. Session and database fields stay
 * out. A scan with an empty filter is not a caller.
 */
function usersCommands(connection: () => Connection) {
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const command = event.command;
        const collection =
          command.find ??
          command.count ??
          command.aggregate ??
          command.distinct;
        if (collection !== 'users') return;
        if (event.commandName === 'getMore') return;
        if (
          event.commandName === 'find' &&
          command.filter &&
          typeof command.filter === 'object' &&
          !Array.isArray(command.filter) &&
          Object.keys(command.filter as object).length === 0
        ) {
          return;
        }
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(command[key]);
        }
        seen.push(kept);
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

describeLocalMongo(
  'User reader outputs and reads, recorded (#6399 Part 0)',
  () => {
    jest.setTimeout(60_000);
    const database = `recorded_user_read_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: Model<User>;
    let savedSwitch: string | undefined;
    const replayed = new Set<string>();
    const commands = () => usersCommands(() => connection);

    beforeAll(async () => {
      savedSwitch = process.env.WELCOME_EMAIL_ENABLED;
      process.env.WELCOME_EMAIL_ENABLED = '1';
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      userModel = connection.model(User.name, UserSchema) as Model<User>;
      await userModel.createCollection();
    });

    afterAll(async () => {
      if (savedSwitch === undefined) delete process.env.WELCOME_EMAIL_ENABLED;
      else process.env.WELCOME_EMAIL_ENABLED = savedSwitch;
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json') && !replayed.has(file))
            .sort()
        : [];
      if (orphans.length > 0) {
        throw new Error(
          `No step replayed ${orphans.join(', ')} in ${RECORDED_DIR}.`,
        );
      }
    });

    beforeEach(async () => {
      await userModel.collection.deleteMany({});
      await userModel.collection.insertMany([
        member(TH_MEMBER, { market: 'TH', email_verified: true }),
        member(VN_MEMBER, { market: 'VN', email_verified: true }),
        member(NO_MARKET_MEMBER, { email_verified: false }),
        member(NULL_MARKET_MEMBER, { market: null, email_verified: false }),
        member(ODD_MARKET_MEMBER, {
          market: 'Thailand',
          email_verified: false,
        }),
        member(BLANK_MARKET_MEMBER, { market: '', email_verified: false }),
        member(CLAIM_MEMBER, { market: 'TH', email_verified: true }),
        member(FRESH_VERIFIED, { market: 'TH', email_verified: true }),
        member(FRESH_UNVERIFIED, { market: 'VN', email_verified: false }),
        member(OLD_VERIFIED, { market: 'TH', email_verified: true }),
      ]);
    });

    const recorder = commands();

    async function replay(name: string, body: () => Promise<unknown>) {
      replayed.add(`${name}.json`);
      recorder.begin();
      let output: unknown;
      try {
        output = { ok: true, value: await body() };
      } catch (error) {
        output = thrown(error);
      }
      const live = { output, reads: recorder.end() };
      const file = path.join(RECORDED_DIR, `${name}.json`);
      if (!existsSync(file)) {
        if (process.env.RECORD_RESPONSES !== '1') {
          throw new Error(
            `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
          );
        }
        mkdirSync(RECORDED_DIR, { recursive: true });
        writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, {
          flag: 'wx',
        });
        return;
      }
      const recorded = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      expect(live).toStrictEqual(recorded);
    }

    function gate(mode: 'everyone' | 'off' = 'everyone') {
      const accessModel = {
        findOne: ({ product }: { product: string }) =>
          queryReturning(
            mode === 'off' && product === 'spend'
              ? { product, mode: 'off' }
              : { product, mode: 'everyone' },
          ),
      };
      const grantModel = {
        find: () => queryReturning([]),
      };
      const switches = queryReturning([
        { market: 'TH', slot: 'feature.spend', destination: 'live' },
        { market: 'TH', slot: 'feature.compare', destination: 'live' },
        { market: 'VN', slot: 'feature.spend', destination: 'live' },
        { market: 'VN', slot: 'feature.compare', destination: 'live' },
      ]);
      (switches as { maxTimeMS: (ms: number) => unknown }).maxTimeMS = () =>
        switches;
      const entryModel = { find: () => switches };
      const access = new ProductAccessService(
        new MongoProductAccessAdapter(
          accessModel as never,
          grantModel as never,
          {} as never,
        ),
      );
      const chrome = new AppChromeService(
        new MongoAppChromeAdapter(entryModel as never),
        {} as never,
        {} as never,
      );
      return new ProductAccessGate(
        access,
        chrome,
        new MongoUserReadAdapter(userModel as never),
      );
    }

    function claims() {
      const service = new MyCashbackClaimService(
        new MongoMyCashbackClaimAdapter({} as never, userModel, {
          find: () => ({
            select: () => ({
              limit: () => ({
                lean: () => ({ exec: async () => [] }),
              }),
            }),
          }),
        } as never),
        new MongoUserReadAdapter(userModel as never),
        { sendOtp: async () => undefined } as never,
      );
      return service;
    }

    function openClaims() {
      const service = claims();
      jest
        .spyOn(
          service as unknown as { assertNewLinkingClosed: () => void },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
      return service;
    }

    function welcome() {
      const sent: unknown[] = [];
      const service = new WelcomeEmailService(
        new MongoUserReadAdapter(userModel as never),
        {
          dispatch: async (input: unknown) => {
            sent.push(input);
            return { status: 'sent' };
          },
        } as never,
      );
      return { service, sent };
    }

    it('01-gate-admits-thailand', () =>
      replay('01-gate-admits-thailand', () =>
        gate().admit('spend', TH_MEMBER),
      ));

    it('02-gate-admits-vietnam', () =>
      replay('02-gate-admits-vietnam', () => gate().admit('spend', VN_MEMBER)));

    it('03-gate-missing-market-is-thailand', () =>
      replay('03-gate-missing-market-is-thailand', () =>
        gate().admit('spend', NO_MARKET_MEMBER),
      ));

    it('04-gate-null-market-is-thailand', () =>
      replay('04-gate-null-market-is-thailand', () =>
        gate().admit('spend', NULL_MARKET_MEMBER),
      ));

    it('05-gate-missing-member', () =>
      replay('05-gate-missing-member', () =>
        gate().admit('spend', MISSING_MEMBER),
      ));

    it('06-gate-odd-market-refused', () =>
      replay('06-gate-odd-market-refused', () =>
        gate().admit('spend', ODD_MARKET_MEMBER),
      ));

    it('07-gate-blank-market-refused', () =>
      replay('07-gate-blank-market-refused', () =>
        gate().admit('spend', BLANK_MARKET_MEMBER),
      ));

    it('08-gate-product-off-reads-nothing', () =>
      replay('08-gate-product-off-reads-nothing', () =>
        gate('off').allows('spend', TH_MEMBER),
      ));

    it('09-gate-visitor-reads-no-member', () =>
      replay('09-gate-visitor-reads-no-member', () =>
        gate().admit('compare', null, {
          allowGuestWhenEveryone: true,
          guestCountry: 'vn',
        }),
      ));

    it('10-welcome-fresh-verified', () =>
      replay('10-welcome-fresh-verified', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_VERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('11-welcome-fresh-unverified', () =>
      replay('11-welcome-fresh-unverified', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_UNVERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('12-welcome-fresh-missing', () =>
      replay('12-welcome-fresh-missing', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_MISSING.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('13-welcome-old-account-reads-nothing', () =>
      replay('13-welcome-old-account-reads-nothing', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          OLD_VERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('14-welcome-switch-off-reads-nothing', () =>
      replay('14-welcome-switch-off-reads-nothing', async () => {
        delete process.env.WELCOME_EMAIL_ENABLED;
        try {
          const box = welcome();
          await box.service.sendToFreshMember(
            FRESH_VERIFIED.toHexString(),
            RECORDED_NOW,
          );
          return box.sent;
        } finally {
          process.env.WELCOME_EMAIL_ENABLED = '1';
        }
      }));

    it('15-claim-closed-reads-nothing', () =>
      replay('15-claim-closed-reads-nothing', () =>
        claims().requestEmailClaim(CLAIM_MEMBER, 'member@example.com'),
      ));

    it('16-claim-member-exists', () =>
      replay('16-claim-member-exists', () =>
        openClaims().requestEmailClaim(CLAIM_MEMBER, 'member@example.com'),
      ));

    it('17-claim-member-missing', () =>
      replay('17-claim-member-missing', () =>
        openClaims().requestEmailClaim(MISSING_MEMBER, 'member@example.com'),
      ));

    it('18-claim-invalid-id', () =>
      replay('18-claim-invalid-id', () =>
        openClaims().requestEmailClaim(
          'not-an-object-id',
          'member@example.com',
        ),
      ));
  },
);

function member(
  id: string | Types.ObjectId,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const _id = typeof id === 'string' ? new Types.ObjectId(id) : id;
  return {
    _id,
    id_firebase: _id.toHexString(),
    email: `${_id.toHexString()}@example.com`,
    username: `user-${_id.toHexString()}`,
    name: 'Recorded Member',
    ...fields,
  };
}
