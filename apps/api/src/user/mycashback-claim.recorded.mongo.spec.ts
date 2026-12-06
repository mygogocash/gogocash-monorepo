import path from 'node:path';

import { HttpException, Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { EmailService } from 'src/email/email.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import { MYCASHBACK_CLAIM_PORT_PROVIDER } from './mycashback-claim.mongo.adapter';
import { MyCashbackClaimService } from './mycashback-claim.service';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from './schemas/mycashback-claim-otp.schema';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import { UserReadPort } from './user-read.port';

/**
 * #6399 Part 12, PR A: the member MyCashback claim service, recorded before
 * its data access moves behind ports.
 *
 * New linking is closed (2 Aug 2026): the routes' guard and the service's own
 * gate both refuse with 403, and steps 01 to 03 record that refusal with no
 * command sent. Every later step lifts the service's gate for that step only
 * (the existing unit spec does the same) to record the reads and writes the
 * move will change: the MyCashback account lookups (`usermycashbacks`), the
 * link holder check and the link write (`users`), and the claim code upsert,
 * read, attempt count, consume and give-up delete (`mycashbackclaimotps`).
 */

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const at = (offset: number) => new Date(NOW.getTime() + offset);

const OTPS = 'mycashbackclaimotps';
const USERS = 'users';
const ACCOUNTS = 'usermycashbacks';
const BROKEN_ACCOUNTS = 'p12_failing_usermycashbacks';
const BROKEN_OTPS = 'p12_failing_mycashbackclaimotps';
const DB_PREFIX = 'user_mycashback_claim_p12_';

const oid = (hex: string) => new Types.ObjectId(hex);
const MEMBER = oid('6650000000000000000a0001');
const OTHER_MEMBER = oid('6650000000000000000a0002');
const RIVAL = oid('6650000000000000000a0003');
const MISSING_MEMBER = oid('6650000000000000000a0009');
const ACCOUNT_A = oid('6650000000000000000b0001');
const ACCOUNT_B = oid('6650000000000000000b0002');
const ACCOUNT_C = oid('6650000000000000000b0003');
const ACCOUNT_D = oid('6650000000000000000b0004');
const DECOY_ACCOUNT = oid('6650000000000000000b0009');
const MEMBER_CODE_ROW = oid('6650000000000000000c0001');
const OTHER_CODE_ROW = oid('6650000000000000000c0002');

// Synthetic contacts only: a reserved test domain and an unassigned range.
const ADDRESS = 'claim-owner@example.test';
const MIXED_CASE_ADDRESS = 'Claim-Owner@Example.test';
const OTHER_ADDRESS = 'someone-else@example.test';
const PHONE_E164 = '+66800000001';
const PHONE_NATIONAL = '0800000001';
const OTHER_PHONE_NATIONAL = '0800000002';
const PHONE_TOKEN = 'synthetic-firebase-token-fixture';
const CODE = '123456';
const WRONG_CODE = '654321';

jest.mock('src/auth/firebase-admin.provider', () => ({
  verifyFirebaseIdToken: jest.fn(),
}));

// The service's wildcard import keeps the function captured at load time.
jest.mock('bcrypt', () => {
  const bcrypt = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  // A typed arrow picks the promise overload of hash. jest.fn(bcrypt.hash)
  // infers the last overload, the callback form that returns void.
  return {
    ...bcrypt,
    hash: jest.fn((value: string, rounds: number) =>
      bcrypt.hash(value, rounds),
    ),
  };
});

const bcrypt = require('bcrypt') as Pick<
  typeof import('bcrypt'),
  'hashSync'
> & {
  hash: (value: string, rounds: number) => Promise<string>;
};
const crypto = require('node:crypto') as {
  randomInt: (min: number, max: number) => number;
};

function errorShape(error: Error) {
  const scrub = (text: string) =>
    text.replace(new RegExp(`${DB_PREFIX}[0-9a-f]{24}`, 'g'), '<recorded-db>');
  return {
    name: error.name,
    message: scrub(error.message),
    ...(error instanceof HttpException
      ? { status: error.getStatus(), response: error.getResponse() }
      : {}),
    ...('code' in error ? { code: error.code } : {}),
  };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    const result = await run();
    return { result: result === undefined ? { $undefined: true } : result };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: errorShape(error) };
  }
}

/** An upserted row's fields come back in an order the server picks. */
function withSortedKeys(source: ReturnType<typeof changedRowsIn>) {
  const sorted = (row: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(row)
        .sort()
        .map((key) => [key, row[key]]),
    );
  return {
    begin: () => source.begin(),
    end: async () =>
      (
        (await source.end()) as { op: string; row: Record<string, unknown> }[]
      ).map((change) => ({ ...change, row: sorted(change.row) })),
  };
}

describeLocalMongo('#6399 Part 12 member MyCashback claim recordings', () => {
  let connection: Connection;
  let competitor: Connection;
  let otpModel: Model<MyCashbackClaimOtp>;
  let userModel: Model<User>;
  let accountModel: Model<UserMyCashback>;
  let brokenAccountModel: Model<UserMyCashback>;
  let brokenOtpModel: Model<MyCashbackClaimOtp>;
  let raceUserModel: Model<User>;
  let holderReadFailsUserModel: Model<User>;
  let deleteFailsOtpModel: Model<MyCashbackClaimOtp>;
  let codeHash: string;
  let commands: unknown[];
  let raceArmed = false;
  let errorSpy: jest.SpyInstance | undefined;

  const emailService = { sendOtp: jest.fn() };

  const commandLog = mongoCommandLog(
    () => connection,
    [OTPS, USERS, ACCOUNTS, BROKEN_ACCOUNTS, BROKEN_OTPS],
  );

  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/user-mycashback-claim'),
    {
      effects: {
        stopCommands: {
          begin: () => undefined,
          end: async () => {
            commands = (await commandLog.end()) as unknown[];
            return undefined;
          },
        },
        codeRows: withSortedKeys(
          changedRowsIn(() => connection, OTPS, { omitInsertedId: true }),
        ),
        memberRows: changedRowsIn(() => connection, USERS),
        accountRows: changedRowsIn(() => connection, ACCOUNTS),
        emails: {
          begin: () => undefined,
          end: () => emailService.sendOtp.mock.calls,
        },
        // The code and the cost the service hashed it with.
        codeHashes: {
          begin: () => undefined,
          end: () => jest.mocked(bcrypt.hash).mock.calls,
        },
        phoneTokens: {
          begin: () => undefined,
          end: () => jest.mocked(verifyFirebaseIdToken).mock.calls,
        },
        warnings: loggerWarningLog(),
        errors: {
          begin: () => {
            errorSpy = jest
              .spyOn(Logger.prototype, 'error')
              .mockImplementation(() => undefined);
          },
          end: () => {
            const lines = (errorSpy?.mock.calls ?? []).map((call) =>
              call.map((part) => String(part)),
            );
            errorSpy?.mockRestore();
            errorSpy = undefined;
            return lines;
          },
        },
        commands: {
          begin: () => commandLog.begin(),
          end: () => commands,
        },
      },
    },
  );

  beforeAll(async () => {
    const uri = localMongoDatabaseUri(
      baseMongoUri!,
      `${DB_PREFIX}${new Types.ObjectId().toHexString()}`,
    );
    connection = await mongoose
      .createConnection(uri, {
        autoCreate: false,
        autoIndex: false,
        monitorCommands: true,
      })
      .asPromise();
    // The lost race's winner writes here, so its insert is not a command of
    // the step.
    competitor = await mongoose
      .createConnection(uri, { autoCreate: false, autoIndex: false })
      .asPromise();

    otpModel = connection.model<MyCashbackClaimOtp>(
      MyCashbackClaimOtp.name,
      MyCashbackClaimOtpSchema,
    );
    userModel = connection.model<User>(User.name, UserSchema);
    accountModel = connection.model<UserMyCashback>(
      UserMyCashback.name,
      UserMyCashbackSchema,
    );
    for (const model of [otpModel, userModel, accountModel]) {
      await (model as Model<unknown>).createCollection();
    }
    await userModel.createIndexes();
    await accountModel.createIndexes();
    // MongoDB refuses `$ne` in a partial index, so the schema's one-live-code
    // index cannot be built on any server. The recordings run on every other
    // claim code index the schema declares.
    const refused: string[] = [];
    for (const [key, options] of MyCashbackClaimOtpSchema.indexes()) {
      try {
        await connection
          .collection(OTPS)
          .createIndex(
            key as Record<string, 1>,
            options as Record<string, unknown>,
          );
      } catch (error) {
        if ((error as { code?: number }).code !== 67) throw error;
        refused.push(String(options.name));
      }
    }
    expect(refused).toEqual(['uniq_live_mycashback_claim_contact']);
    await createFailingView(connection, ACCOUNTS, BROKEN_ACCOUNTS);
    brokenAccountModel = connection.model<UserMyCashback>(
      'RecordedFailingUserMyCashback',
      UserMyCashbackSchema,
      BROKEN_ACCOUNTS,
    );

    await createFailingView(connection, OTPS, BROKEN_OTPS);
    brokenOtpModel = connection.model<MyCashbackClaimOtp>(
      'RecordedFailingMyCashbackClaimOtp',
      MyCashbackClaimOtpSchema,
      BROKEN_OTPS,
    );

    // The same `users` collection, where only the link holder read fails. The
    // service's other `users` reads filter on `_id` and are not touched.
    const holderReadSchema = UserSchema.clone();
    holderReadSchema.pre('findOne', function () {
      const query = this as unknown as {
        getFilter: () => Record<string, unknown>;
      };
      if ('mycashback_linked_ids' in query.getFilter()) {
        throw new Error('synthetic holder read failure');
      }
    });
    holderReadFailsUserModel = connection.model<User>(
      'RecordedHolderReadFailsUser',
      holderReadSchema,
      USERS,
    );

    // The same code collection, where only a delete fails: a validator cannot
    // refuse a delete, so a hook stands in for the store.
    const deleteFailsSchema = MyCashbackClaimOtpSchema.clone();
    deleteFailsSchema.pre('deleteOne', function () {
      throw new Error('synthetic code delete failure');
    });
    deleteFailsOtpModel = connection.model<MyCashbackClaimOtp>(
      'RecordedDeleteFailsMyCashbackClaimOtp',
      deleteFailsSchema,
      OTPS,
    );

    // The same `users` collection, with one hook: after the holder check for
    // ACCOUNT_C, a rival takes that account before the link write is sent.
    const raceSchema = UserSchema.clone();
    raceSchema.post('findOne', async function () {
      const query = this as unknown as {
        getFilter: () => Record<string, unknown>;
      };
      const linked = query.getFilter().mycashback_linked_ids;
      if (!raceArmed || !(linked instanceof Types.ObjectId)) return;
      if (!linked.equals(ACCOUNT_C)) return;
      raceArmed = false;
      await competitor.collection(USERS).insertOne({
        _id: RIVAL,
        id_firebase: 'firebase-uid-fixture-rival',
        mycashback_linked_ids: [ACCOUNT_C],
      });
    });
    raceUserModel = connection.model<User>(
      'RecordedRaceUser',
      raceSchema,
      USERS,
    );

    // bcrypt's real compare still runs against this fixed synthetic seed.
    codeHash = bcrypt.hashSync(CODE, '$2b$04$' + '.'.repeat(22));
  });

  beforeEach(async () => {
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
    raceArmed = false;
    emailService.sendOtp.mockReset();
    jest.mocked(verifyFirebaseIdToken).mockReset();
    jest.spyOn(crypto, 'randomInt').mockReturnValue(Number(CODE));
    jest.mocked(bcrypt.hash).mockClear().mockResolvedValue(codeHash);
    await Promise.all(
      [OTPS, USERS, ACCOUNTS].map((name) =>
        connection.collection(name).deleteMany({}),
      ),
    );
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    for (const name of [OTPS, USERS]) {
      await connection.db!.command({
        collMod: name,
        validator: {},
        validationLevel: 'off',
      });
    }
  });

  afterAll(async () => {
    try {
      expect(replay.unreplayed()).toEqual([]);
    } finally {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
      if (competitor) await competitor.close();
    }
  });

  async function serviceWith(
    models: {
      users?: Model<User>;
      accounts?: Model<UserMyCashback>;
      otps?: Model<MyCashbackClaimOtp>;
    } = {},
  ): Promise<MyCashbackClaimService> {
    const users = models.users ?? userModel;
    const testing = await Test.createTestingModule({
      providers: [
        MyCashbackClaimService,
        MYCASHBACK_CLAIM_PORT_PROVIDER,
        {
          provide: getModelToken(MyCashbackClaimOtp.name),
          useValue: models.otps ?? otpModel,
        },
        { provide: getModelToken(User.name), useValue: users },
        {
          provide: getModelToken(UserMyCashback.name),
          useValue: models.accounts ?? accountModel,
        },
        {
          provide: UserReadPort,
          useValue: new MongoUserReadAdapter(users as never),
        },
        { provide: EmailService, useValue: emailService },
      ],
    }).compile();
    return testing.get(MyCashbackClaimService);
  }

  /** Lifts the service's closed gate for one step, to reach what it guards. */
  function liftClosedGate() {
    jest
      .spyOn(
        MyCashbackClaimService.prototype as unknown as {
          assertNewLinkingClosed: () => void;
        },
        'assertNewLinkingClosed',
      )
      .mockImplementation(() => undefined);
  }

  const seedMember = (id = MEMBER, linked: Types.ObjectId[] = []) =>
    connection.collection(USERS).insertOne({
      _id: id,
      username: `member-${id.toHexString().slice(-4)}`,
      id_firebase: `firebase-uid-fixture-${id.toHexString().slice(-4)}`,
      ...(linked.length > 0 ? { mycashback_linked_ids: linked } : {}),
    });
  const seedAccounts = (
    rows: { _id: Types.ObjectId; email?: string; phoneNumber?: string }[],
  ) =>
    connection.collection(ACCOUNTS).insertMany(
      rows.map((row) => ({
        buyerId: `buyer-fixture-${row._id.toHexString().slice(-4)}`,
        username: `mycashback-${row._id.toHexString().slice(-4)}`,
        ...row,
      })),
    );
  const seedCode = (fields: Record<string, unknown> = {}) =>
    connection.collection(OTPS).insertOne({
      _id: MEMBER_CODE_ROW,
      userId: MEMBER,
      channel: 'email',
      target: ADDRESS,
      otpHash: codeHash,
      expiresAt: at(5 * MINUTE),
      attempts: 0,
      verified: false,
      linkedMyCashbackIds: [],
      conflictedMyCashbackIds: [],
      verifiedAt: null,
      createdAt: at(-5 * MINUTE),
      updatedAt: at(-5 * MINUTE),
      ...fields,
    });
  const manyAccounts = (count: number, contact: Record<string, string>) =>
    Array.from({ length: count }, (_, index) => ({
      _id: oid(`6650000000000000000d${String(index + 1).padStart(4, '0')}`),
      ...contact,
    }));

  /** Every write to `collection` fails validation (code 121) in this step. */
  const refuseWritesTo = (collection: string) =>
    connection.db!.command({
      collMod: collection,
      validator: { p12_never_written: { $exists: true } },
      validationLevel: 'strict',
      validationAction: 'error',
    });

  type Step = {
    name: string;
    method: 'requestEmailClaim' | 'verifyEmailClaim' | 'claimByPhoneToken';
    gate: 'closed' | 'lifted';
    args: readonly string[];
    seed?: () => Promise<unknown>;
    models?: {
      users?: () => Model<User>;
      accounts?: () => Model<UserMyCashback>;
      otps?: () => Model<MyCashbackClaimOtp>;
    };
    before?: () => void;
  };

  function step(definition: Step) {
    it(definition.name, () =>
      replay(
        definition.name,
        {
          service: 'MyCashbackClaimService',
          method: definition.method,
          gate: definition.gate,
        },
        async () => {
          const service = await serviceWith({
            users: definition.models?.users?.(),
            accounts: definition.models?.accounts?.(),
            otps: definition.models?.otps?.(),
          });
          if (definition.gate === 'lifted') liftClosedGate();
          definition.before?.();
          const call = service[definition.method] as (
            ...args: string[]
          ) => Promise<unknown>;
          return outcome(() => call.apply(service, [...definition.args]));
        },
        definition.seed
          ? async () => {
              await definition.seed!();
            }
          : undefined,
      ),
    );
  }

  const memberId = MEMBER.toHexString();

  // The gate as it is today: 403 before any read or write.
  step({
    name: '01-closed-email-request',
    method: 'requestEmailClaim',
    gate: 'closed',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
    },
  });
  step({
    name: '02-closed-email-verify',
    method: 'verifyEmailClaim',
    gate: 'closed',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode();
    },
  });
  step({
    name: '03-closed-phone-claim',
    method: 'claimByPhoneToken',
    gate: 'closed',
    args: [memberId, PHONE_TOKEN],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, phoneNumber: PHONE_NATIONAL }]);
    },
  });

  // Requesting a code by email.
  step({
    name: '10-request-member-id-not-an-object-id',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: ['not-an-object-id', ADDRESS],
  });
  step({
    name: '11-request-member-missing',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [MISSING_MEMBER.toHexString(), ADDRESS],
    seed: () => seedMember(),
  });
  step({
    name: '12-request-address-not-valid',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, 'not-an-address'],
    seed: () => seedMember(),
  });
  step({
    name: '13-request-no-account-and-mixed-case-stored-address-not-found',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ` ${MIXED_CASE_ADDRESS} `],
    seed: async () => {
      await seedMember();
      await seedAccounts([
        { _id: DECOY_ACCOUNT, email: MIXED_CASE_ADDRESS },
        { _id: ACCOUNT_B, email: OTHER_ADDRESS },
      ]);
    },
  });
  step({
    name: '14-request-sends-a-new-code',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, MIXED_CASE_ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([
        { _id: ACCOUNT_A, email: ADDRESS },
        { _id: ACCOUNT_B, email: OTHER_ADDRESS },
      ]);
    },
  });
  step({
    name: '15-request-replaces-the-members-earlier-code',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode({
        otpHash: 'earlier-code-fixture',
        attempts: 3,
        expiresAt: at(-MINUTE),
        linkedMyCashbackIds: [ACCOUNT_B],
      });
    },
  });
  step({
    name: '16-request-while-another-members-code-is-live',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedMember(OTHER_MEMBER);
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode({ _id: OTHER_CODE_ROW, userId: OTHER_MEMBER });
    },
  });
  step({
    name: '17-request-send-certainly-failed-gives-the-code-up',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
    },
    before: () =>
      emailService.sendOtp.mockRejectedValue(
        new EmailDeliveryError('rejected'),
      ),
  });
  step({
    name: '18-request-send-may-have-arrived-keeps-the-code',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
    },
    before: () =>
      emailService.sendOtp.mockRejectedValue(new EmailDeliveryError('network')),
  });
  step({
    name: '19-request-too-many-accounts-for-one-address',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts(manyAccounts(21, { email: ADDRESS }));
    },
  });
  step({
    name: '20-request-account-read-fails',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: () => seedMember(),
    models: { accounts: () => brokenAccountModel },
  });
  step({
    name: '21-request-code-write-fails',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await refuseWritesTo(OTPS);
    },
  });

  step({
    name: '21x-request-send-certainly-failed-and-the-code-delete-fails',
    method: 'requestEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
    },
    models: { otps: () => deleteFailsOtpModel },
    before: () =>
      emailService.sendOtp.mockRejectedValue(
        new EmailDeliveryError('rejected'),
      ),
  });

  // Verifying the emailed code and linking the accounts.
  step({
    name: '30-verify-no-code',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ _id: OTHER_CODE_ROW, userId: OTHER_MEMBER });
    },
  });
  step({
    name: '31-verify-code-expired',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ expiresAt: at(-1) });
    },
  });
  step({
    name: '32-verify-code-already-verified',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ verified: true });
    },
  });
  step({
    name: '33-verify-code-already-consumed',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ otpHash: 'consumed' });
    },
  });
  step({
    name: '34-verify-at-the-attempt-limit',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ attempts: 5 });
    },
  });
  step({
    name: '35-verify-wrong-code-counts-an-attempt',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, WRONG_CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ attempts: 2 });
    },
  });
  step({
    name: '35x-verify-wrong-code-counter-write-fails',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, WRONG_CODE],
    seed: async () => {
      await seedMember();
      await seedCode({ attempts: 2 });
      await refuseWritesTo(OTPS);
    },
  });
  step({
    name: '36-verify-links-new-keeps-held-and-refuses-taken-accounts',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ` ${MIXED_CASE_ADDRESS} `, ` ${CODE} `],
    seed: async () => {
      await seedMember(MEMBER, [ACCOUNT_B]);
      await seedMember(OTHER_MEMBER, [ACCOUNT_C]);
      await seedAccounts([
        { _id: ACCOUNT_A, email: ADDRESS },
        { _id: ACCOUNT_B, email: ADDRESS },
        { _id: ACCOUNT_C, email: ADDRESS },
        { _id: DECOY_ACCOUNT, email: MIXED_CASE_ADDRESS },
        { _id: ACCOUNT_D, email: OTHER_ADDRESS },
      ]);
      await seedCode({ attempts: 4, expiresAt: NOW });
    },
  });
  step({
    name: '37-verify-lost-race-on-the-link-index-refuses-that-account',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([
        { _id: ACCOUNT_A, email: ADDRESS },
        { _id: ACCOUNT_C, email: ADDRESS },
      ]);
      await seedCode();
    },
    models: { users: () => raceUserModel },
    before: () => {
      raceArmed = true;
    },
  });
  step({
    name: '37x-verify-lost-race-does-not-stop-the-account-after-it',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      // C comes first, so the account after the refusal must still link.
      await seedAccounts([
        { _id: ACCOUNT_C, email: ADDRESS },
        { _id: ACCOUNT_A, email: ADDRESS },
      ]);
      await seedCode();
    },
    models: { users: () => raceUserModel },
    before: () => {
      raceArmed = true;
    },
  });
  step({
    name: '38-verify-link-write-fails-and-the-code-stays-unspent',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode();
      await refuseWritesTo(USERS);
    },
  });
  step({
    name: '39-verify-no-account-left-consumes-the-code',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedCode();
    },
  });

  step({
    name: '39x-verify-consume-write-fails-and-the-code-stays-unspent',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode();
      await refuseWritesTo(OTPS);
    },
  });
  step({
    name: '39y-verify-holder-read-fails',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode();
    },
    models: { users: () => holderReadFailsUserModel },
  });
  step({
    name: '39z-verify-code-read-fails',
    method: 'verifyEmailClaim',
    gate: 'lifted',
    args: [memberId, ADDRESS, CODE],
    seed: async () => {
      await seedMember();
      await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      await seedCode();
    },
    models: { otps: () => brokenOtpModel },
  });

  // Claiming with a phone proven through Firebase.
  const phoneToken = (claims: Record<string, unknown>) => () =>
    jest.mocked(verifyFirebaseIdToken).mockResolvedValue(claims as never);
  step({
    name: '50-phone-token-blank',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, '   '],
    seed: () => seedMember(),
  });
  step({
    name: '51-phone-token-rejected',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, PHONE_TOKEN],
    seed: () => seedMember(),
    before: () =>
      jest
        .mocked(verifyFirebaseIdToken)
        .mockRejectedValue(new Error('synthetic token expired')),
  });
  step({
    name: '52-phone-token-from-another-provider',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, PHONE_TOKEN],
    seed: () => seedMember(),
    before: phoneToken({
      firebase: { sign_in_provider: 'password' },
      phone_number: PHONE_E164,
    }),
  });
  step({
    name: '53-phone-links-both-stored-forms-and-refuses-a-taken-account',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, ` ${PHONE_TOKEN} `],
    seed: async () => {
      await seedMember();
      await seedMember(OTHER_MEMBER, [ACCOUNT_C]);
      await seedAccounts([
        { _id: ACCOUNT_A, phoneNumber: PHONE_NATIONAL },
        { _id: ACCOUNT_B, phoneNumber: PHONE_E164 },
        { _id: ACCOUNT_C, phoneNumber: PHONE_NATIONAL },
        { _id: DECOY_ACCOUNT, phoneNumber: OTHER_PHONE_NATIONAL },
      ]);
    },
    before: phoneToken({
      firebase: { sign_in_provider: 'phone' },
      phone_number: PHONE_E164,
    }),
  });
  step({
    name: '54-phone-no-account',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, PHONE_TOKEN],
    seed: async () => {
      await seedMember();
      await seedAccounts([
        { _id: DECOY_ACCOUNT, phoneNumber: OTHER_PHONE_NATIONAL },
      ]);
    },
    before: phoneToken({
      firebase: { sign_in_provider: 'phone' },
      phone_number: PHONE_E164,
    }),
  });
  step({
    name: '55-phone-too-many-accounts-for-one-number',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, PHONE_TOKEN],
    seed: async () => {
      await seedMember();
      await seedAccounts(manyAccounts(21, { phoneNumber: PHONE_NATIONAL }));
    },
    before: phoneToken({
      firebase: { sign_in_provider: 'phone' },
      phone_number: PHONE_E164,
    }),
  });
  step({
    name: '56-phone-account-read-fails',
    method: 'claimByPhoneToken',
    gate: 'lifted',
    args: [memberId, PHONE_TOKEN],
    seed: () => seedMember(),
    models: { accounts: () => brokenAccountModel },
    before: phoneToken({
      firebase: { sign_in_provider: 'phone' },
      phone_number: PHONE_E164,
    }),
  });
});
