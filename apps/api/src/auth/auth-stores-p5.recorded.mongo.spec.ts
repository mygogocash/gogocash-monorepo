import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { MongoEmailOtpAdapter } from './email-otp.mongo.adapter';
import {
  MongoRateLimitHitStore,
  RATE_LIMIT_HITS_COLLECTION,
} from './mongo-rate-limit.store';
import { OtpService } from './otp.service';
import { MongoReauthProofAdapter } from './reauth-proof.mongo.adapter';
import {
  hashReauthProof,
  hashReauthSubject,
  ReauthProofService,
} from './reauth-proof.service';
import {
  EmailOtpVerification,
  EmailOtpVerificationSchema,
  type EmailOtpVerificationDocument,
} from './schemas/email-otp.schema';
import {
  REAUTH_PROOF_COLLECTION,
  ReauthProof,
  ReauthProofSchema,
  type ReauthProofDocument,
} from './schemas/reauth-proof.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

// Keep expired test rows present for boundary cases while building the real
// TTL indexes. They are expired only relative to this test's clock.
const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;
const at = (offset: number) => new Date(NOW.getTime() + offset);

const OTP = 'emailotpverifications';
const PROOFS = REAUTH_PROOF_COLLECTION;
const HITS = RATE_LIMIT_HITS_COLLECTION;
const OTP_VIEW = 'auth_p5_readonly_otp';
const PROOF_VIEW = 'auth_p5_readonly_proofs';
const HITS_VIEW = 'auth_p5_readonly_hits';
const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
const OTHER = new Types.ObjectId('665f0c0ffee0000000000002');
// Store-level identifiers only. No mailbox or live credential is used.
const ADDRESS = 'member-address-fixture';
const OTHER_ADDRESS = 'other-address-fixture';
const CODE = '123456';
const SUBJECT = 'member-subject-fixture';
const PROOF = 'synthetic-proof-fixture';
const BUCKET = 'route:member-fixture';
const OTHER_BUCKET = 'route:other-fixture';

type HitBucket = { _id: string; hits: number[]; expiresAt: Date };

// The service's wildcard import retains the function captured at load time.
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
const crypto = require('node:crypto') as typeof import('node:crypto');

async function outcome(run: () => Promise<unknown>) {
  try {
    const result = await run();
    return { result: result === undefined ? { $undefined: true } : result };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      error: {
        name: error.name,
        message: error.message.replace(
          /auth_stores_p5_[0-9a-f]{24}(?=\.)/g,
          '<recorded-db>',
        ),
        ...('code' in error ? { code: error.code } : {}),
      },
    };
  }
}

const ttlIndex = (key: string) => ({
  key: { [key]: 1 },
  expireAfterSeconds: 0,
});

describeLocalMongo('#6399 Part 5 auth store recordings', () => {
  let connection: Connection;
  let otpModel: Model<EmailOtpVerificationDocument>;
  let proofModel: Model<ReauthProofDocument>;
  let otp: OtpService;
  let readonlyOtp: OtpService;
  let proofs: ReauthProofService;
  let readonlyProofs: ReauthProofService;
  let rates: MongoRateLimitHitStore;
  let codeHash: string;
  let consoleError: jest.SpyInstance | undefined;
  let commands: unknown[];

  const commandLog = mongoCommandLog(
    () => connection,
    [OTP, PROOFS, HITS, OTP_VIEW, PROOF_VIEW, HITS_VIEW],
    (name, command) => {
      const summary = summarizeMongoCommand(name, command);
      if (name === 'insert' && command.insert === HITS) {
        // A bucket id is the caller's key, unlike a generated Mongoose id.
        const docs = command.documents as { _id: string }[];
        return summary.map((row, index) => ({
          ...(row as object),
          key: docs[index]._id,
        }));
      }
      return summary;
    },
  );

  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/auth-stores-p5'),
    {
      effects: {
        stopCommands: {
          begin: () => undefined,
          end: async () => {
            commands = (await commandLog.end()) as unknown[];
            return undefined;
          },
        },
        otpRows: changedRowsIn(() => connection, OTP, { omitInsertedId: true }),
        proofRows: changedRowsIn(() => connection, PROOFS, {
          omitInsertedId: true,
        }),
        buckets: changedRowsIn(() => connection, HITS),
        warnings: loggerWarningLog(),
        errors: {
          begin: () => {
            consoleError = jest
              .spyOn(console, 'error')
              .mockImplementation(() => undefined);
          },
          end: () => {
            const lines = consoleError?.mock.calls ?? [];
            consoleError?.mockRestore();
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
      `auth_stores_p5_${new Types.ObjectId().toHexString()}`,
    );
    connection = await mongoose
      .createConnection(uri, {
        autoCreate: false,
        autoIndex: false,
        monitorCommands: true,
      })
      .asPromise();
    otpModel = connection.model<EmailOtpVerificationDocument>(
      EmailOtpVerification.name,
      EmailOtpVerificationSchema,
    );
    proofModel = connection.model<ReauthProofDocument>(
      ReauthProof.name,
      ReauthProofSchema,
    );
    await otpModel.createCollection();
    await proofModel.createCollection();
    await otpModel.createIndexes();
    await proofModel.createIndexes();
    await connection.createCollection(HITS);

    for (const [view, viewOn] of [
      [OTP_VIEW, OTP],
      [PROOF_VIEW, PROOFS],
      [HITS_VIEW, HITS],
    ]) {
      await connection.db!.createCollection(view, { viewOn, pipeline: [] });
    }
    // #6399 Part 5 PR B: the services reach the models through their adapters.
    readonlyOtp = new OtpService(
      new MongoEmailOtpAdapter(
        connection.model<EmailOtpVerificationDocument>(
          'RecordedReadonlyOtp',
          EmailOtpVerificationSchema,
          OTP_VIEW,
        ),
      ),
    );
    readonlyProofs = new ReauthProofService(
      new MongoReauthProofAdapter(
        connection.model<ReauthProofDocument>(
          'RecordedReadonlyProofs',
          ReauthProofSchema,
          PROOF_VIEW,
        ),
      ),
    );
    otp = new OtpService(new MongoEmailOtpAdapter(otpModel));
    proofs = new ReauthProofService(new MongoReauthProofAdapter(proofModel));
    rates = new MongoRateLimitHitStore(connection);
    // Bcrypt's real compare still runs against the fixed synthetic seed.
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
    await Promise.all(
      [OTP, PROOFS, HITS].map((name) =>
        connection.collection(name).deleteMany({}),
      ),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(async () => {
    try {
      expect(replay.unreplayed()).toEqual([]);
    } finally {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    }
  });

  const seedOtp = async (
    fields: Partial<EmailOtpVerification> = {},
    id = MEMBER,
  ) => {
    await connection.collection(OTP).insertOne({
      _id: id,
      email: ADDRESS,
      otpHash: codeHash,
      expiresAt: at(FIVE_MINUTES),
      attempts: 0,
      failedTotal: 0,
      lockedUntil: null,
      verified: false,
      ...fields,
    });
  };
  const seedProof = async (fields: Partial<ReauthProof> = {}, id = MEMBER) => {
    await connection.collection(PROOFS).insertOne({
      _id: id,
      proof_hash: hashReauthProof(PROOF),
      user_id: MEMBER,
      purpose: 'phone_change',
      method: 'phone_code',
      subject_hash: hashReauthSubject(SUBJECT),
      status: 'issued',
      issued_at: at(-MINUTE),
      expires_at: at(MINUTE),
      ...fields,
    });
  };
  const seedHits = async (hits: number[], key = BUCKET) => {
    await connection
      .collection<HitBucket>(HITS)
      .insertOne({ _id: key, hits, expiresAt: at(FIVE_MINUTES) });
  };

  const issueOtp = async (service = otp) => {
    const synchronousCrypto = crypto as {
      randomInt: (min: number, max: number) => number;
    };
    jest.spyOn(synchronousCrypto, 'randomInt').mockReturnValue(Number(CODE));
    const hash = jest
      .mocked(bcrypt.hash)
      .mockClear()
      .mockResolvedValue(codeHash);
    const result = await outcome(async () => ({
      issued: (await service.createOtp(ADDRESS)) === CODE,
    }));
    if ('result' in result) expect(hash).toHaveBeenCalledWith(CODE, 10);
    return result;
  };
  type ConsumeInput = Parameters<ReauthProofService['consume']>[0];
  const consumeProof = (
    changes: Partial<ConsumeInput> = {},
    service = proofs,
  ) =>
    service.consume({
      proof: PROOF,
      userId: MEMBER.toHexString(),
      purpose: 'phone_change',
      subject: SUBJECT,
      ...changes,
    });
  const consumeHit = (max = 3, key = BUCKET) =>
    rates.tryConsume(key, NOW.getTime(), MINUTE, max);

  async function withWriteValidator(
    collection: string,
    validator: Record<string, unknown>,
    run: () => Promise<void>,
  ) {
    const db = connection.db!;
    await db.command({
      collMod: collection,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    try {
      await run();
    } finally {
      await db.command({
        collMod: collection,
        validator: {},
        validationLevel: 'off',
      });
    }
  }

  function otpIssueStep(
    name: string,
    seed?: () => Promise<void>,
    readonly = false,
  ) {
    it(name, () =>
      replay(
        name,
        { service: 'OtpService', method: 'createOtp' },
        () => issueOtp(readonly ? readonlyOtp : otp),
        seed,
      ),
    );
  }

  function otpVerifyStep(
    name: string,
    matches: boolean,
    seed?: () => Promise<void>,
  ) {
    it(name, () =>
      replay(
        name,
        { service: 'OtpService', method: 'verifyOtp', matches },
        () => outcome(() => otp.verifyOtp(ADDRESS, matches ? CODE : '654321')),
        seed,
      ),
    );
  }

  otpIssueStep('01-otp-issue-new', () =>
    seedOtp({ email: OTHER_ADDRESS, lockedUntil: at(MINUTE) }, OTHER),
  );
  otpIssueStep('02-otp-resend-at-cooldown', () =>
    seedOtp({
      attempts: 4,
      otpHash: 'prior-code-fixture',
      failedTotal: 7,
      expiresAt: at(FIVE_MINUTES - MINUTE),
    }),
  );
  otpIssueStep('03-otp-resend-before-cooldown', () =>
    seedOtp({
      expiresAt: at(FIVE_MINUTES - MINUTE + 1),
    }),
  );
  otpIssueStep('04-otp-send-locked', () =>
    seedOtp({
      expiresAt: at(-1),
      lockedUntil: at(MINUTE),
      failedTotal: 15,
    }),
  );
  otpIssueStep('05-otp-send-clears-served-lock', () =>
    seedOtp({
      expiresAt: NOW,
      lockedUntil: NOW,
      failedTotal: 15,
      attempts: 5,
    }),
  );
  otpIssueStep('06-otp-send-write-error', undefined, true);

  otpVerifyStep('07-otp-verify-valid', true, () =>
    seedOtp({ failedTotal: 8, attempts: 2, lockedUntil: at(-1) }),
  );
  otpVerifyStep('08-otp-verify-wrong', false, () =>
    seedOtp({
      failedTotal: 13,
      attempts: 3,
    }),
  );
  otpVerifyStep('09-otp-verify-locks-at-total-limit', false, () =>
    seedOtp({
      failedTotal: 14,
      attempts: 3,
    }),
  );
  otpVerifyStep('10-otp-verify-no-row', true);
  otpVerifyStep('11-otp-verify-another-address', true, () =>
    seedOtp({ email: OTHER_ADDRESS }),
  );
  otpVerifyStep('12-otp-verify-at-expiry', true, () =>
    seedOtp({ expiresAt: NOW }),
  );
  otpVerifyStep('13-otp-verify-already-verified', true, () =>
    seedOtp({ verified: true }),
  );
  otpVerifyStep('14-otp-verify-at-attempt-limit', true, () =>
    seedOtp({ attempts: 5 }),
  );
  otpVerifyStep('15-otp-verify-locked', true, () =>
    seedOtp({
      expiresAt: at(-1),
      lockedUntil: at(MINUTE),
    }),
  );

  const issueInput = {
    userId: MEMBER.toHexString(),
    purpose: 'phone_change',
    method: 'phone_code',
    subject: SUBJECT,
  } as const;
  for (const [name, readonly] of [
    ['16-proof-issue', false],
    ['17-proof-issue-write-error', true],
  ] as const) {
    it(name, () =>
      replay(name, { service: 'ReauthProofService', method: 'issue' }, () =>
        outcome(async () => {
          // Only the service's synchronous proof draw gets a deterministic
          // buffer; callback draws and unrelated sizes still use real entropy.
          const randomBytes = crypto.randomBytes;
          jest
            .spyOn(crypto, 'randomBytes')
            .mockImplementation(((
              size: number,
              callback?: Parameters<typeof randomBytes>[1],
            ) =>
              callback
                ? randomBytes(size, callback)
                : size === 32
                  ? Buffer.alloc(32, 7)
                  : randomBytes(size)) as typeof randomBytes);
          const result = await (readonly ? readonlyProofs : proofs).issue(
            issueInput,
          );
          return {
            issued: result.proof === Buffer.alloc(32, 7).toString('base64url'),
            expiresAt: result.expiresAt,
          };
        }),
      ),
    );
  }

  function proofStep(
    name: string,
    input: Partial<ConsumeInput> = {},
    seed?: () => Promise<void>,
    readonly = false,
  ) {
    it(name, () =>
      replay(
        name,
        { service: 'ReauthProofService', method: 'consume' },
        () =>
          outcome(() =>
            consumeProof(input, readonly ? readonlyProofs : proofs),
          ),
        seed,
      ),
    );
  }
  proofStep(
    '18-proof-consume-at-issued-after',
    { issuedAfter: at(-MINUTE), subject: ' MEMBER-SUBJECT-FIXTURE ' },
    () => seedProof(),
  );
  proofStep(
    '19-proof-consume-subject-mismatch',
    { subject: 'different-subject-fixture' },
    () => seedProof(),
  );
  proofStep('20-proof-consume-spent', {}, () =>
    seedProof({ status: 'consumed', consumed_at: at(-1) }),
  );
  proofStep('21-proof-consume-at-expiry', {}, () =>
    seedProof({ expires_at: NOW }),
  );
  proofStep(
    '22-proof-consume-before-issued-after',
    { issuedAfter: at(-MINUTE + 1) },
    () => seedProof(),
  );
  proofStep('23-proof-consume-wrong-member', {}, () =>
    seedProof({ user_id: OTHER }),
  );
  proofStep('24-proof-consume-wrong-purpose', {}, () =>
    seedProof({ purpose: 'email_change' }),
  );
  proofStep(
    '25-proof-consume-wrong-proof',
    { proof: 'different-proof-fixture' },
    () => seedProof(),
  );
  proofStep(
    '26-proof-consume-bad-member-id',
    { userId: 'invalid-member-id' },
    () => seedProof(),
  );
  proofStep('27-proof-consume-blank', { proof: '  ' }, () => seedProof());
  proofStep('28-proof-consume-missing', {});
  proofStep('29-proof-consume-write-error', {}, () => seedProof(), true);

  function hitStep(name: string, max: number, seed?: () => Promise<void>) {
    it(name, () =>
      replay(
        name,
        { service: 'MongoRateLimitHitStore', method: 'tryConsume', max },
        () => outcome(() => consumeHit(max)),
        seed,
      ),
    );
  }
  const cutoff = NOW.getTime() - MINUTE;
  const recent = NOW.getTime() - 1;
  hitStep('30-hits-create-first-bucket', 1, () =>
    seedHits([recent], OTHER_BUCKET),
  );
  hitStep('31-hits-append-prunes-cutoff', 3, () =>
    seedHits([cutoff - 1, cutoff, recent]),
  );
  hitStep('32-hits-deny-at-cap', 2, () =>
    seedHits([cutoff, recent - 1, recent]),
  );
  hitStep('33-hits-reuse-empty-window', 1, () =>
    seedHits([cutoff - 1, cutoff]),
  );

  function onReadonlyHits<T>(run: () => Promise<T>) {
    const original = connection.collection.bind(connection);
    const spy = jest
      .spyOn(connection, 'collection')
      .mockImplementation((name, options) =>
        original(name === HITS ? HITS_VIEW : name, options),
      );
    return run().finally(() => spy.mockRestore());
  }

  const hitWriteError = '34-hits-write-error';
  it(hitWriteError, () =>
    replay(
      hitWriteError,
      { service: 'MongoRateLimitHitStore', method: 'tryConsume' },
      () => outcome(() => onReadonlyHits(() => consumeHit())),
    ),
  );

  const indexStep = '35-hits-ensure-ttl-index';
  it(indexStep, () =>
    replay(
      indexStep,
      { service: 'MongoRateLimitHitStore', method: 'ensureIndexes' },
      async () => {
        await rates.ensureIndexes();
        return connection.collection(HITS).listIndexes().toArray();
      },
    ),
  );

  const indexError = '36-hits-index-error-warns';
  it(indexError, () =>
    replay(
      indexError,
      { service: 'MongoRateLimitHitStore', method: 'ensureIndexes' },
      () => outcome(() => onReadonlyHits(() => rates.ensureIndexes())),
    ),
  );

  otpVerifyStep('37-otp-verify-legacy-missing-expiry', true, async () => {
    await seedOtp();
    await connection
      .collection(OTP)
      .updateOne({ _id: MEMBER }, { $unset: { expiresAt: 1 } });
  });
  proofStep('38-proof-consume-legacy-missing-expiry', {}, async () => {
    await seedProof();
    await connection
      .collection(PROOFS)
      .updateOne({ _id: MEMBER }, { $unset: { expires_at: 1 } });
  });
  proofStep(
    '39-proof-consume-invalid-issued-after',
    {
      issuedAfter: new Date(NaN),
      proof: ` ${PROOF} `,
    },
    () => seedProof({ method: 'password' }),
  );
  hitStep('40-hits-legacy-missing-hit-list', 1, async () => {
    await seedHits([]);
    await connection
      .collection<{ _id: string }>(HITS)
      .updateOne({ _id: BUCKET }, { $unset: { hits: 1 } });
  });
  const otpVerifyError = '41-otp-verify-write-error';
  it(otpVerifyError, () =>
    replay(
      otpVerifyError,
      { service: 'OtpService', method: 'verifyOtp' },
      () => outcome(() => readonlyOtp.verifyOtp(ADDRESS, CODE)),
      () => seedOtp(),
    ),
  );

  const otpFinalWriteError = '42-otp-verify-final-write-error';
  // The guess reservation keeps verified false. Only marking it true fails.
  it(otpFinalWriteError, () =>
    withWriteValidator(OTP, { verified: false }, () =>
      replay(
        otpFinalWriteError,
        { service: 'OtpService', method: 'verifyOtp', matches: true },
        () => outcome(() => otp.verifyOtp(ADDRESS, CODE)),
        () => seedOtp({ failedTotal: 2 }),
      ),
    ),
  );

  const hitRetryExhausted = '43-hits-deny-after-insert-retries';
  it(hitRetryExhausted, () =>
    replay(
      hitRetryExhausted,
      { service: 'MongoRateLimitHitStore', method: 'tryConsume', max: 1 },
      async () => {
        const buckets = connection.collection<HitBucket>(HITS);
        const insertOne = buckets.insertOne.bind(buckets);
        // Keep the competing writes outside the store's command recording.
        const competitor = new mongoose.mongo.MongoClient(
          localMongoDatabaseUri(baseMongoUri!, connection.name),
        );
        const competingBuckets = competitor.db().collection<HitBucket>(HITS);
        let lostInserts = 0;
        const insert = jest
          .spyOn(buckets, 'insertOne')
          .mockImplementation(async (document, options) => {
            await competingBuckets.insertOne({
              _id: BUCKET,
              hits: [cutoff, recent],
              expiresAt: at(FIVE_MINUTES),
            });
            try {
              return await insertOne(document, options);
            } catch (error) {
              expect(error).toMatchObject({ code: 11000 });
              lostInserts += 1;
              // Remove the first four winners before the next attempt's read.
              if (lostInserts < 5) {
                await competingBuckets.deleteOne({ _id: BUCKET });
              }
              throw error;
            }
          });
        try {
          const result = await consumeHit(1);
          expect(lostInserts).toBe(5);
          return { result };
        } finally {
          insert.mockRestore();
          await competitor.close();
        }
      },
      () => seedHits([recent - 1], OTHER_BUCKET),
    ),
  );

  it.each([
    {
      name: '44-otp-verify-counter-write-error',
      validator: { failedTotal: { $lte: 13 } },
      failedTotal: 13,
    },
    {
      name: '45-otp-verify-lock-write-error',
      validator: { lockedUntil: null },
      failedTotal: 14,
    },
  ])('$name', ({ name, validator, failedTotal }) =>
    withWriteValidator(OTP, validator, () =>
      replay(
        name,
        { service: 'OtpService', method: 'verifyOtp', matches: false },
        () => outcome(() => otp.verifyOtp(ADDRESS, '654321')),
        () => seedOtp({ failedTotal, attempts: 3 }),
      ),
    ),
  );

  const hitInsertError = '46-hits-first-bucket-insert-error';
  it(hitInsertError, () =>
    withWriteValidator(HITS, { hits: { $size: 0 } }, () =>
      replay(
        hitInsertError,
        { service: 'MongoRateLimitHitStore', method: 'tryConsume', max: 1 },
        () => outcome(() => consumeHit(1)),
      ),
    ),
  );

  it.each([
    [OTP, 'expiresAt'],
    [PROOFS, 'expires_at'],
    [HITS, 'expiresAt'],
  ])('%s has its production TTL key and expiry', async (collection, field) => {
    if (collection === HITS) await rates.ensureIndexes();
    const indexes = await connection
      .collection(collection)
      .listIndexes()
      .toArray();
    const ttl = indexes.filter((index) => 'expireAfterSeconds' in index);
    expect(
      ttl.map(({ key, expireAfterSeconds }) => ({ key, expireAfterSeconds })),
    ).toEqual([ttlIndex(field)]);
    expect(ttl[0].partialFilterExpression).toBeUndefined();
  });

  it('spends one proof once under concurrent calls', async () => {
    await seedProof();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => consumeProof()),
    );
    expect(results.filter((result) => result.ok)).toEqual([
      { ok: true, method: 'phone_code' },
    ]);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array.from({ length: 7 }, () => ({ ok: false, reason: 'PROOF_INVALID' })),
    );
    expect(
      await connection.collection(PROOFS).findOne({ _id: MEMBER }),
    ).toMatchObject({
      status: 'consumed',
      consumed_at: NOW,
    });
  });

  it('reserves no more than the per-code guess budget under concurrent calls', async () => {
    await seedOtp({ attempts: 4, failedTotal: 10 });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => otp.verifyOtp(ADDRESS, '654321')),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: false },
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason.message).toBe(
          'Maximum verification attempts exceeded. Please request a new OTP.',
        );
      }
    }
    expect(
      await connection.collection(OTP).findOne({ _id: MEMBER }),
    ).toMatchObject({
      attempts: 5,
      failedTotal: 11,
      verified: false,
    });
  });

  it('keeps one new rate bucket and enforces its cap under concurrent calls', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => consumeHit()),
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(3);
    expect(results.filter((result) => !result.allowed)).toEqual(
      Array.from({ length: 9 }, () => ({
        allowed: false,
        recent: Array(3).fill(NOW.getTime()),
      })),
    );
    expect(await connection.collection(HITS).find().toArray()).toEqual([
      {
        _id: BUCKET,
        hits: Array(3).fill(NOW.getTime()),
        expiresAt: at(60 * MINUTE),
      },
    ]);
  });
});
