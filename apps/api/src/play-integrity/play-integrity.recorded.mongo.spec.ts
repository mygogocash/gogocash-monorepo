import type { Connection } from 'mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import {
  installRecordedNonce,
  playIntegrityTrace,
} from './play-integrity-recorded-trace';
import { PlayIntegrityModule } from './play-integrity.module';
import { PLAY_INTEGRITY_CHALLENGE_COLLECTION } from './schemas/play-integrity-challenge.schema';

/**
 * #6399 Part 2. Records POST /play-integrity/challenge: status, body, row
 * changes and driver commands, on the code before the data-access move.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock (`useRecordedApp`).
 * `randomBytes(32)` is a fixed buffer, so the minted nonce does not change
 * between runs. Each step starts from an empty challenge collection: that
 * same nonce hash is unique, and a leftover row would make the next mint a
 * duplicate-key 500. The Google decode is not on this route.
 */
const USER = '64b0000000000000000000a1';
const caller = { sub: USER };

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('play-integrity challenge route, recorded (#6399)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let restoreNonce: () => void;

  const recorded = useRecordedApp('play-integrity', baseMongoUri!, {
    modules: [PlayIntegrityModule],
    guards: [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    user: caller,
    providers: [
      [LegalDocumentService, {}],
      [FirebaseAuthGuard, { canActivate: () => true }],
      [TermsAcceptanceGuard, { canActivate: () => true }],
      [RateLimitGuard, { canActivate: () => true }],
    ],
    env: {
      PLAY_INTEGRITY_MODE: undefined,
      PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER: undefined,
      PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON: undefined,
      PLAY_INTEGRITY_GCP_PROJECT_ID: undefined,
      PLAY_INTEGRITY_CERT_SHA256: undefined,
    },
    mongo: { monitorCommands: true },
    effects: {
      trace: playIntegrityTrace(() => connection),
    },
  });

  beforeAll(() => {
    connection = recorded.connection();
    restoreNonce = installRecordedNonce();
  });

  beforeEach(async () => {
    const db = recorded.connection().db;
    if (!db) throw new Error('recorded connection has no database');
    await db.collection(PLAY_INTEGRITY_CHALLENGE_COLLECTION).deleteMany({});
  });

  afterAll(() => {
    restoreNonce?.();
  });

  function configure(mode: string | undefined, cloud?: string) {
    if (mode === undefined) delete process.env.PLAY_INTEGRITY_MODE;
    else process.env.PLAY_INTEGRITY_MODE = mode;
    if (cloud === undefined) {
      delete process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER;
    } else {
      process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER = cloud;
    }
  }

  const post = (body: unknown): RecordedRequest => ({
    method: 'POST',
    path: '/play-integrity/challenge',
    body,
  });

  it('mode off answers enabled false and writes nothing', () => {
    configure(undefined);
    return recorded.replay(
      '01-mode-off',
      post({ action: 'withdraw.bank_transfer' }),
    );
  });

  it('shadow mints a nonce bound to the idempotency key', () => {
    configure('shadow');
    return recorded.replay(
      '02-shadow-with-key',
      post({
        action: 'withdraw.bank_transfer',
        idempotency_key: 'bank-key-0001',
      }),
    );
  });

  it('shadow without a key omits the cloud project number when it is not digits', () => {
    configure('shadow', 'not-a-project');
    return recorded.replay(
      '03-shadow-no-key',
      post({ action: 'withdraw.method_create' }),
    );
  });

  it('a digits-only cloud project number is returned with the nonce', () => {
    configure('enforce', '123456789012');
    return recorded.replay(
      '04-cloud-project-number',
      post({ action: 'withdraw.create' }),
    );
  });

  it('an unrecognized mode still mints, the same as shadow', () => {
    configure('unrecognized-value');
    return recorded.replay(
      '05-unrecognized-mode',
      post({ action: 'withdraw.manual' }),
    );
  });

  it('an unknown action is a 400', () => {
    configure('shadow');
    return recorded.replay(
      '06-invalid-action',
      post({ action: 'withdraw.everything' }),
    );
  });

  it('a missing action is a 400', () => {
    configure('shadow');
    return recorded.replay('07-missing-action', post({}));
  });

  it('a short idempotency key is a 400', () => {
    configure('shadow');
    return recorded.replay(
      '08-invalid-idempotency-key',
      post({ action: 'withdraw.create', idempotency_key: 'short' }),
    );
  });

  it('an unknown field is a 400', () => {
    configure('shadow');
    return recorded.replay(
      '09-unknown-field',
      post({ action: 'withdraw.create', integrity_token: 'x' }),
    );
  });

  it('a member id that is not an ObjectId is a 401 and writes nothing', async () => {
    configure('shadow');
    const previous = caller.sub;
    caller.sub = 'not-an-object-id';
    try {
      await recorded.replay(
        '10-invalid-member',
        post({ action: 'withdraw.create' }),
      );
    } finally {
      caller.sub = previous;
    }
  });

  it('a blank member id is a 401', async () => {
    configure('shadow');
    const previous = caller.sub;
    caller.sub = '   ';
    try {
      await recorded.replay(
        '11-blank-member',
        post({ action: 'withdraw.create' }),
      );
    } finally {
      caller.sub = previous;
    }
  });

  it('a store that refuses the insert answers 500', async () => {
    configure('require');
    const db = recorded.connection().db;
    if (!db) throw new Error('recorded connection has no database');
    await db
      .collection(PLAY_INTEGRITY_CHALLENGE_COLLECTION)
      .drop()
      .catch(() => undefined);
    const base = `${PLAY_INTEGRITY_CHALLENGE_COLLECTION}_base`;
    await db.createCollection(base);
    await createFailingView(
      recorded.connection(),
      base,
      PLAY_INTEGRITY_CHALLENGE_COLLECTION,
    );
    await recorded.replay(
      '12-store-failure',
      post({ action: 'withdraw.bank_transfer' }),
    );
  });
});
