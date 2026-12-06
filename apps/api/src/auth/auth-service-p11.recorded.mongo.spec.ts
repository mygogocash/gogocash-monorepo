import { createHash } from 'node:crypto';
import path from 'node:path';

import {
  HttpException,
  Logger,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { ethers } from 'ethers';
import type { CommandStartedEvent } from 'mongodb';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { EmailService } from 'src/email/email.service';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { PdpaConsentService } from 'src/pdpa/pdpa-consent.service';
import { PdpaExportRetentionService } from 'src/pdpa/pdpa-export-retention.service';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { Point } from 'src/point/schemas/point.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { GoGoPassAccountLifecycleService } from 'src/user/gogopass-account-lifecycle.service';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { SpendDataErasureService } from 'src/user/spend-data-erasure.service';
import { UserService } from 'src/user/user.service';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER } from './member-guard-accounts.mongo.adapter';
import { OtpService } from './otp.service';
import { RateLimitGuard } from './rate-limit.guard';
import {
  MobileAuthHandoff,
  MobileAuthHandoffSchema,
} from './schemas/mobile-auth-handoff.schema';
import { SiweNonce, SiweNonceSchema } from './schemas/siwe-nonce.schema';
import {
  TelegramAuthReplay,
  TelegramAuthReplaySchema,
} from './schemas/telegram-auth-replay.schema';
import {
  MongoMobileAuthHandoffAdapter,
  MOBILE_AUTH_HANDOFF_PORT_PROVIDER,
} from './mobile-auth-handoff.mongo.adapter';
import {
  MongoSiweNonceAdapter,
  SIWE_NONCE_PORT_PROVIDER,
} from './siwe-nonce.mongo.adapter';
import {
  MongoTelegramAuthReplayAdapter,
  TELEGRAM_AUTH_REPLAY_PORT_PROVIDER,
} from './telegram-auth-replay.mongo.adapter';

/**
 * #6399 Part 11, PR A: what the eight model calls of `AuthService` send and
 * answer today, on a real replica set, before they move behind the
 * data-access layer (Part 11, PR B):
 *
 * - R1, `consumeTelegramSignature` (`auth.service.ts:1858`): the Telegram and
 *   LINE single-use burn, `TelegramAuthReplay.findOneAndUpdate` (upsert,
 *   `$setOnInsert`, `returnDocument: 'before'`);
 * - S1, `issueMiniPayReauthNonce` (`:2774`): `SiweNonce.create` of a proof
 *   nonce bound to a member and a purpose;
 * - S2, `proveWithMiniPay` (`:2865`): `SiweNonce.findOneAndDelete` of that
 *   proof nonce;
 * - S3, `linkMiniPayIdentity` (`:4069`): `SiweNonce.findOneAndDelete` of a
 *   sign-in nonce;
 * - S4, `issueSiweNonce` (`:4675`): `SiweNonce.create` of a sign-in nonce;
 * - H1, `issueMobileAuthHandoff` (`:4766`): `MobileAuthHandoff.create`;
 * - H2, `exchangeMobileAuthHandoff` (`:4808`):
 *   `MobileAuthHandoff.findOneAndDelete`;
 * - S5, `signInMiniPaySiwe` (`:4971`): `SiweNonce.findOneAndDelete` of a
 *   sign-in nonce.
 *
 * `AuthService` runs with real models and the real `UserService`. The
 * stand-ins are Firebase verification (B steps only), the identity registry
 * and the re-sign-in proof store, which only answer. Wallet signatures are
 * real (ethers) from fixed test keys. The B steps call the three sign-in
 * routes over HTTP and record a digest of the response bytes (the Plan's rule
 * for Parts 7, 8, 10 and 11).
 *
 * Each step records:
 * - `commands`: every command on `siwenonces`, `mobileauthhandoffs`,
 *   `telegramauthreplays` and their three refusing views, whole, as the
 *   driver sends it (canonical Extended JSON after a BSON round trip with
 *   `promoteValues: false`), without the per-run fields (`$db`,
 *   `$clusterTime`, `lsid`, `txnNumber`, `recoveryToken`);
 * - `rows`: the rows of those three collections and of `users` that the step
 *   changed;
 * - `logs`: the warn and error lines, with the per-run database name masked;
 * - the answer of each call, or the refusal's class, status and body.
 *
 * A value the service draws at random (a nonce, a hand-off code and its
 * hash) and an id the driver or server generates are replaced by a marker,
 * numbered in order of first appearance. Session tokens are kept only as a
 * SHA-256 digest.
 *
 * Store failures are real server refusals, with no spy: the failing service
 * holds models bound to read-only views of the three collections, so every
 * write is refused by MongoDB (`CommandNotSupportedOnView`).
 *
 * The clock is frozen in 2030, ahead of the server's own clock, so the TTL
 * monitor never deletes a seeded row during a run.
 */

const mockFirebaseTokens = new Map<
  string,
  { project: 'primary' | 'secondary'; decoded: Record<string, unknown> }
>();

// Keep provider I/O outside the replay: a token string answers its fixed
// decoded token, and an unknown string is refused as Firebase would.
jest.mock('src/auth/firebase-admin.provider', () => ({
  ...jest.requireActual('src/auth/firebase-admin.provider'),
  hasFirebasePrivilegedCredential: () => false,
  verifyFirebaseIdTokenWithProject: async (token: string) => {
    const known = mockFirebaseTokens.get(token);
    if (!known) throw new Error('Decoding Firebase ID token failed');
    return known;
  },
}));

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = mongoUri ? describe : describe.skip;

const NOW = new Date('2030-06-14T05:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const BEFORE = new Date('2030-06-01T05:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const DATABASE = `recorded_auth_service_p11_${process.pid}`;

const USERS = 'users';
const NONCES = 'siwenonces';
const HANDOFFS = 'mobileauthhandoffs';
const REPLAYS = 'telegramauthreplays';
const NONCES_VIEW = 'siwenonces_view';
const HANDOFFS_VIEW = 'mobileauthhandoffs_view';
const REPLAYS_VIEW = 'telegramauthreplays_view';
const WATCHED = new Set([
  NONCES,
  HANDOFFS,
  REPLAYS,
  NONCES_VIEW,
  HANDOFFS_VIEW,
  REPLAYS_VIEW,
]);
const ROW_COLLECTIONS = [NONCES, HANDOFFS, REPLAYS, USERS];

const FIXTURE_PREFIX = '639911';
function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `${FIXTURE_PREFIX}${n.toString(16).padStart(18, '0')}`,
  );
}

const DOMAIN = 'app.example.com';
const CHAIN_ID = 42220;

// Fixed test keys, as the MiniPay unit specs use: never a real wallet.
const testWallet = (byte: string) => new ethers.Wallet(`0x${byte.repeat(32)}`);
const W_MEMBER = testWallet('a1');
const W_OTHER = testWallet('a2');
const W_LINK = testWallet('a3');
const W_NEW = testWallet('a4');
const W_DISABLED = testWallet('a5');
const W_REVOKED = testWallet('a6');
const lower = (signer: ethers.Wallet) => signer.address.toLowerCase();

// MiniPay members.
const M_MINIPAY = fixtureId(1);
const M_REVOKED = fixtureId(2);
const M_LINKER = fixtureId(3);
const M_DISABLED = fixtureId(4);
const M_OTHER_MEMBER = fixtureId(5);
// Hand-off members.
const M_HANDOFF_FULL = fixtureId(0x10);
const M_HANDOFF_BARE = fixtureId(0x11);
const M_HANDOFF_DISABLED = fixtureId(0x12);
const M_HANDOFF_MISSING = fixtureId(0x13);
const M_EXCHANGE = fixtureId(0x14);
const M_EXCHANGE_DISABLED = fixtureId(0x15);
const M_EXCHANGE_MERGED = fixtureId(0x16);
const M_EXCHANGE_MISSING = fixtureId(0x17);
// B: the sign-in, refresh and sign-out-everywhere routes.
const B_MEMBER = fixtureId(0x60);

/** Every `users` row a step may read, seeded raw (no schema cast). */
function seedUsers(): Record<string, unknown>[] {
  return [
    {
      _id: M_MINIPAY,
      id_firebase: `minipay:${lower(W_MEMBER)}`,
      provider: 'minipay',
      address: lower(W_MEMBER),
      session_version: 2,
      createdAt: BEFORE,
    },
    {
      _id: M_REVOKED,
      id_firebase: `minipay:${lower(W_REVOKED)}`,
      provider: 'minipay',
      address: lower(W_REVOKED),
      sessions_revoked_at: ago(60_000),
      createdAt: BEFORE,
    },
    {
      _id: M_LINKER,
      id_firebase: 'fixture-uid-linker',
      provider: 'google.com',
      email: 'linker@example.com',
      email_verified: true,
      createdAt: BEFORE,
    },
    {
      _id: M_DISABLED,
      id_firebase: `minipay:${lower(W_DISABLED)}`,
      provider: 'minipay',
      address: lower(W_DISABLED),
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_OTHER_MEMBER,
      id_firebase: `minipay:${lower(W_OTHER)}`,
      provider: 'minipay',
      address: lower(W_OTHER),
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_FULL,
      id_firebase: 'fixture-uid-handoff-full',
      provider: 'line',
      email: 'handoff@example.com',
      username: 'Fixture hand-off',
      country: 'TH',
      market: 'TH',
      mobile: '0800000111',
      address: '0x00000000000000000000000000000000000000f1',
      wallet: '0x00000000000000000000000000000000000000f2',
      birthdate: '1990-01-02',
      gender: 'other',
      id_telegram: '100000111',
      avatar_url: 'https://example.com/avatar.png',
      membership_tier: 'gold',
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_BARE,
      id_firebase: 'fixture-uid-handoff-bare',
      provider: '  ',
      createdAt: BEFORE,
    },
    {
      _id: M_HANDOFF_DISABLED,
      id_firebase: 'fixture-uid-handoff-disabled',
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE,
      id_firebase: 'fixture-uid-exchange',
      provider: 'google.com',
      session_version: 3,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE_DISABLED,
      id_firebase: 'fixture-uid-exchange-disabled',
      disabled: true,
      createdAt: BEFORE,
    },
    {
      _id: M_EXCHANGE_MERGED,
      id_firebase: 'fixture-uid-exchange-merged',
      merged_into_user_id: M_EXCHANGE,
      createdAt: BEFORE,
    },
    {
      _id: B_MEMBER,
      id_firebase: 'fixture-login',
      username: 'Fixture member',
      country: 'TH',
      market: 'TH',
      session_version: 4,
      createdAt: BEFORE,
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

function masked(text: string): string {
  return text.split(DATABASE).join('<db>');
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Values a step drew at random, replaced in its recording by a marker. */
const drawn: Array<[raw: string, marker: string]> = [];

/**
 * Fields of an inserted document whose value was drawn at random and never
 * returned, because the insert was refused (the store-failure steps only).
 */
const drawnInInserts: Array<[field: string, marker: string]> = [];

function markDrawnInserts(sent: unknown[]): void {
  for (const entry of sent) {
    const { command, body } = entry as {
      command: string;
      body: { documents?: Record<string, unknown>[] };
    };
    if (command !== 'insert') continue;
    for (const document of body.documents ?? []) {
      for (const [field, marker] of drawnInInserts) {
        const value = document[field];
        if (typeof value === 'string') drawn.push([value, marker]);
      }
    }
  }
}

/**
 * Replace every drawn value with its marker and every generated id (one with
 * no fixture prefix) with `<new-id-N>`, numbered in order of first appearance.
 */
function unmasked<T>(value: T, ids: Map<string, string>): T {
  let text = JSON.stringify(value);
  if (text === undefined) return value;
  for (const [raw, marker] of drawn) text = text.split(raw).join(marker);
  text = text.replace(/"\$oid":"([0-9a-f]{24})"/g, (whole, hex: string) => {
    if (hex.startsWith(FIXTURE_PREFIX)) return whole;
    if (!ids.has(hex)) ids.set(hex, `<new-id-${ids.size + 1}>`);
    return `"$oid":"${ids.get(hex)}"`;
  });
  return JSON.parse(text) as T;
}

function errorJson(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      class: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const named = error as {
    constructor?: { name?: string };
    message?: unknown;
    code?: unknown;
  };
  return {
    class: named?.constructor?.name ?? typeof error,
    ...(typeof named?.code === 'number' ? { code: named.code } : {}),
    message: masked(String(named?.message ?? error)),
  };
}

/** One call: its answer, or the refusal. */
async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { answer: (await run()) ?? null };
  } catch (error) {
    return { refused: errorJson(error) };
  }
}

function commandLog(connection: () => Connection): {
  begin(): void;
  end(): unknown[];
} {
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

type RowChange = {
  collection: string;
  op: 'inserted' | 'updated' | 'deleted';
  row: unknown;
};

function sortedFields(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map((key) => [key, row[key]]),
  );
}

function changedRows(connection: () => Connection): EffectSource {
  let before = new Map<string, string>();
  const read = async () => {
    const all = new Map<string, string>();
    for (const name of ROW_COLLECTIONS) {
      const rows = await connection()
        .db!.collection(name)
        .find({}, { sort: { _id: 1 }, promoteValues: false })
        .toArray();
      for (const row of rows) {
        all.set(
          `${name}\u0000${String(row._id)}`,
          JSON.stringify(
            sortedFields(
              BSON.EJSON.serialize(row, { relaxed: false }) as Record<
                string,
                unknown
              >,
            ),
          ),
        );
      }
    }
    return all;
  };
  return {
    async begin() {
      before = await read();
    },
    async end(): Promise<RowChange[]> {
      const after = await read();
      const changes: RowChange[] = [];
      for (const [key, text] of after) {
        const collection = key.split('\u0000')[0];
        const prior = before.get(key);
        if (prior === undefined)
          changes.push({ collection, op: 'inserted', row: JSON.parse(text) });
        else if (prior !== text)
          changes.push({ collection, op: 'updated', row: JSON.parse(text) });
      }
      for (const [key, text] of before) {
        if (!after.has(key))
          changes.push({
            collection: key.split('\u0000')[0],
            op: 'deleted',
            row: JSON.parse(text),
          });
      }
      return changes;
    },
  };
}

/** An EIP-4361 message in the shape apps/app/src/auth/minipaySiwe.ts builds. */
function siweMessage(fields: {
  address: string;
  nonce: string;
  issuedAt?: Date;
  domain?: string;
}): string {
  const domain = fields.domain ?? DOMAIN;
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    fields.address,
    '',
    "Confirm it's you on GoGoCash.",
    '',
    `URI: https://${domain}`,
    'Version: 1',
    `Chain ID: ${CHAIN_ID}`,
    `Nonce: ${fields.nonce}`,
    `Issued At: ${(fields.issuedAt ?? ago(30_000)).toISOString()}`,
  ].join('\n');
}

/** The wallet signs the message, as MiniPay's personal_sign does. */
function signed(
  signer: ethers.Wallet,
  nonce: string,
  extra: { address?: string; issuedAt?: Date; domain?: string } = {},
): { message: string; signature: string } {
  const message = siweMessage({
    address: extra.address ?? signer.address,
    nonce,
    issuedAt: extra.issuedAt,
    domain: extra.domain,
  });
  return { message, signature: signer.signMessageSync(message) };
}

type ReplayBurn = {
  consumeTelegramSignature(
    scope: 'widget' | 'miniapp' | 'line_id_token',
    signature: string,
    expiresAtSec: number,
  ): Promise<void>;
};

describeMongo('AuthService model calls before the Part 11 move', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let users: Model<User>;
  let nonces: Model<SiweNonce>;
  let handoffs: Model<MobileAuthHandoff>;
  let replays: Model<TelegramAuthReplay>;
  let app: INestApplication;
  let service: AuthService;
  let failing: AuthService;
  const jwt = new JwtService();
  const logs: string[] = [];
  const db = () => connection;
  const commands = commandLog(db);
  const rows = changedRows(db);
  const envBefore = { ...process.env };
  const replay = recordedServiceCalls(
    path.join(__dirname, '..', 'test-support', 'recorded', 'auth-service-p11'),
    {
      effects: {
        mongo: {
          async begin() {
            logs.length = 0;
            await rows.begin();
            commands.begin();
          },
          async end() {
            // Stop listening before the row read, so only the step's own
            // commands are logged.
            const sent = commands.end();
            markDrawnInserts(sent);
            return unmasked(
              { commands: sent, rows: await rows.end(), logs: [...logs] },
              new Map(),
            );
          },
        },
      },
    },
  );

  /** Stand-ins that only answer: the identity registry and the proof store. */
  const identities = {
    findByProviderExternal: async () => null,
    link: async () => undefined,
  };
  const reauthProofs = {
    issue: async (input: { purpose: string; method: string }) => ({
      proof: `fixture-proof-${input.method}-${input.purpose}`,
      expiresAt: new Date(NOW.getTime() + 10 * 60_000),
    }),
  };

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
    process.env.JWT_SECRET = 'part-eleven-test-signing-material';
    process.env.ANALYTICS_ACTOR_HMAC_SECRET =
      'part-eleven-test-analytics-material';
    process.env.MINIPAY_ENABLED = 'true';
    process.env.SIWE_EXPECTED_DOMAIN = DOMAIN;
    process.env.CHAIN_ID_WITHDRAW_CELO = String(CHAIN_ID);
    for (const key of [
      'FIREBASE_SERVICE_ACCOUNT_JSON',
      'ADD_SIGN_IN_STEP_UP_ENABLED',
      'PHONE_ADD_STEP_UP_ENABLED',
      'USER_IDENTITIES_READ_PRIMARY',
    ]) {
      delete process.env[key];
    }
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(mongoUri!, DATABASE), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    users = connection.model<User>(User.name, UserSchema);
    nonces = connection.model<SiweNonce>(SiweNonce.name, SiweNonceSchema);
    handoffs = connection.model<MobileAuthHandoff>(
      MobileAuthHandoff.name,
      MobileAuthHandoffSchema,
    );
    replays = connection.model<TelegramAuthReplay>(
      TelegramAuthReplay.name,
      TelegramAuthReplaySchema,
    );
    expect([
      nonces.collection.collectionName,
      handoffs.collection.collectionName,
      replays.collection.collectionName,
    ]).toEqual([NONCES, HANDOFFS, REPLAYS]);
    // The indexes production builds (the unique keys and the TTLs), so every
    // seed obeys them and a duplicate is refused as in production.
    for (const model of [users, nonces, handoffs, replays] as Model<never>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    // Read-only views: every write through them is refused by MongoDB.
    for (const [view, on] of [
      [NONCES_VIEW, NONCES],
      [HANDOFFS_VIEW, HANDOFFS],
      [REPLAYS_VIEW, REPLAYS],
    ]) {
      await connection.db!.createCollection(view, { viewOn: on, pipeline: [] });
    }

    const outsideStep = { deleteMany: async () => ({ deletedCount: 0 }) };
    const passGuard = { canActivate: () => true };
    const testing = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        UserService,
        AuthService,
        MEMBER_GUARD_ACCOUNTS_PORT_PROVIDER,
        SIWE_NONCE_PORT_PROVIDER,
        TELEGRAM_AUTH_REPLAY_PORT_PROVIDER,
        MOBILE_AUTH_HANDOFF_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: users },
        { provide: getModelToken(SiweNonce.name), useValue: nonces },
        { provide: getModelToken(MobileAuthHandoff.name), useValue: handoffs },
        { provide: getModelToken(TelegramAuthReplay.name), useValue: replays },
        ...[
          DataExportClaim,
          NotificationDelivery,
          PushDevice,
          NotificationPreference,
          PushOutbox,
          UserMyCashback,
          Point,
        ].map(({ name }) => ({ provide: getModelToken(name), useValue: {} })),
        ...[QuestTaskActivity, WithdrawMethod].map(({ name }) => ({
          provide: getModelToken(name),
          useValue: outsideStep,
        })),
        {
          provide: StoredMediaService,
          useValue: { isStoredInFolder: () => false },
        },
        {
          provide: GoGoPassAccountLifecycleService,
          useValue: { prepareAnonymization: async () => undefined },
        },
        {
          provide: SpendDataErasureService,
          useValue: { purgeForUser: async () => undefined },
        },
        {
          provide: PdpaExportRetentionService,
          useValue: { purgeExportsForUser: async () => undefined },
        },
        { provide: JwtService, useValue: jwt },
        { provide: ConfigService, useValue: {} },
        { provide: AccountRegistrationService, useValue: {} },
        { provide: LegalDocumentService, useValue: {} },
        { provide: OtpService, useValue: {} },
        { provide: EmailService, useValue: {} },
        {
          provide: AnalyticsService,
          useValue: { capture: async () => undefined },
        },
        {
          provide: NotificationService,
          useValue: { dispatch: async () => undefined },
        },
        {
          provide: PdpaConsentService,
          useValue: { detachUserOnAccountDeletion: async () => 0 },
        },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(passGuard)
      .overrideGuard(RolesGuard)
      .useValue(passGuard)
      .overrideGuard(RateLimitGuard)
      .useValue(passGuard)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(passGuard)
      .compile();
    app = testing.createNestApplication({ logger: false });
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();

    const userService = testing.get(UserService);
    const build = (models: {
      nonces: Model<SiweNonce>;
      replays: Model<TelegramAuthReplay>;
      handoffs: Model<MobileAuthHandoff>;
    }) =>
      new AuthService(
        {} as never,
        userService,
        jwt,
        new MongoSiweNonceAdapter(models.nonces as never),
        new MongoTelegramAuthReplayAdapter(models.replays as never),
        new MongoMobileAuthHandoffAdapter(models.handoffs as never),
        {} as never,
        {} as never,
        identities as never,
        reauthProofs as never,
      );
    service = build({ nonces, replays, handoffs });
    failing = build({
      nonces: connection.model<SiweNonce>(
        'SiweNonceRefused',
        SiweNonceSchema,
        NONCES_VIEW,
      ),
      replays: connection.model<TelegramAuthReplay>(
        'TelegramAuthReplayRefused',
        TelegramAuthReplaySchema,
        REPLAYS_VIEW,
      ),
      handoffs: connection.model<MobileAuthHandoff>(
        'MobileAuthHandoffRefused',
        MobileAuthHandoffSchema,
        HANDOFFS_VIEW,
      ),
    });
  });

  beforeEach(async () => {
    jest.setSystemTime(NOW);
    mockFirebaseTokens.clear();
    drawn.length = 0;
    drawnInInserts.length = 0;
    for (const level of ['warn', 'error'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((message: unknown) => {
          logs.push(`${level}: ${masked(String(message))}`);
        });
    }
    for (const name of [NONCES, HANDOFFS, REPLAYS, USERS]) {
      await connection.db!.collection(name).deleteMany({});
    }
    await connection.db!.collection(USERS).insertMany(seedUsers());
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    jest.useRealTimers();
    await app?.close();
    if (connection?.readyState === 1) {
      await connection.dropDatabase();
      await connection.close();
    }
    for (const key of Object.keys(process.env)) {
      if (!(key in envBefore)) delete process.env[key];
    }
    Object.assign(process.env, envBefore);
    expect(replay.unreplayed()).toEqual([]);
  });

  const hex = (id: Types.ObjectId) => id.toHexString();

  /** A nonce row as GET /auth/siwe-nonce (no user, no purpose) or a proof stores it. */
  async function seedNonce(row: {
    id: number;
    nonce: string;
    address: string;
    createdAt: Date;
    userId?: Types.ObjectId;
    purpose?: string;
  }): Promise<void> {
    await connection.db!.collection(NONCES).insertOne({
      _id: fixtureId(0x100 + row.id),
      nonce: row.nonce,
      address: row.address,
      ...(row.userId ? { user_id: row.userId } : {}),
      ...(row.purpose ? { purpose: row.purpose } : {}),
      createdAt: row.createdAt,
      updatedAt: row.createdAt,
      __v: 0,
    });
  }

  /** A hand-off as `issueMobileAuthHandoff` stores it, from fixed inputs. */
  function handoffKeys(tag: string) {
    const code = sha256(`p11-code-${tag}`);
    const codeVerifier = sha256(`p11-verifier-${tag}`);
    const state = sha256(`p11-state-${tag}`).slice(0, 32);
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    return { code, codeVerifier, state, codeChallenge };
  }

  async function seedHandoff(row: {
    id: number;
    tag: string;
    userId: Types.ObjectId;
    createdAt: Date;
    session?: Record<string, unknown>;
  }): Promise<ReturnType<typeof handoffKeys>> {
    const keys = handoffKeys(row.tag);
    await connection.db!.collection(HANDOFFS).insertOne({
      _id: fixtureId(0x200 + row.id),
      code_hash: sha256(keys.code),
      code_challenge: keys.codeChallenge,
      state_hash: sha256(keys.state),
      user_id: hex(row.userId),
      session: row.session ?? { _id: hex(row.userId), provider: 'google.com' },
      createdAt: row.createdAt,
      updatedAt: row.createdAt,
      __v: 0,
    });
    return keys;
  }

  const exchange = (
    through: AuthService,
    keys: { code: string; codeVerifier: string; state: string },
  ) =>
    outcome(async () => {
      const answer = await through.exchangeMobileAuthHandoff({
        code: keys.code,
        code_verifier: keys.codeVerifier,
        state: keys.state,
      });
      const { access_token, refresh_token, ...session } = answer;
      // The session pair is kept only as digests, access first. The key
      // avoids the scanner's credential words: these are not credentials.
      return {
        ...session,
        minted_sha256: [
          sha256(String(access_token)),
          sha256(String(refresh_token)),
        ],
      };
    });

  /** A MiniPay sign-in answer: the account it opened and the pair's digests. */
  const signIn = (through: AuthService, payload: Record<string, unknown>) =>
    outcome(async () => {
      const answer = await through.signInMiniPaySiwe(payload as never);
      return {
        userId: String(answer.user._id),
        address: (answer.user as { address?: unknown }).address ?? null,
        provider: (answer.user as { provider?: unknown }).provider ?? null,
        is_new_user: answer.is_new_user,
        auth_flow: answer.auth_flow,
        // Digests of the session pair, access first (see `exchange`).
        minted_sha256: [sha256(answer.token), sha256(answer.refresh_token)],
      };
    });

  const burn = (through: AuthService) => {
    const guard = through as unknown as ReplayBurn;
    return guard.consumeTelegramSignature.bind(through);
  };

  // ---- R1: consumeTelegramSignature (auth.service.ts:1858) ----

  it('r1-01-a-first-redemption-stores-the-digest', async () => {
    await replay(
      'r1-01-a-first-redemption-stores-the-digest',
      {
        site: 'R1',
        scope: 'widget',
        signature: 'fixture-telegram-hash-1',
        expiresAtSec: NOW_S + 60,
      },
      () =>
        outcome(() =>
          burn(service)('widget', 'fixture-telegram-hash-1', NOW_S + 60),
        ),
    );
  });

  it('r1-02-a-second-redemption-is-refused', async () => {
    await replay(
      'r1-02-a-second-redemption-is-refused',
      {
        site: 'R1',
        before: 'the same widget signature was redeemed once',
        scope: 'widget',
        signature: 'fixture-telegram-hash-2',
      },
      () =>
        outcome(() =>
          burn(service)('widget', 'fixture-telegram-hash-2', NOW_S + 120),
        ),
      () => burn(service)('widget', 'fixture-telegram-hash-2', NOW_S + 60),
    );
  });

  it('r1-03-each-scope-has-its-own-slot', async () => {
    await replay(
      'r1-03-each-scope-has-its-own-slot',
      {
        site: 'R1',
        signature: 'fixture-telegram-hash-3',
        calls: ['widget', 'miniapp', 'line_id_token', 'widget again'],
      },
      async () => ({
        widget: await outcome(() =>
          burn(service)('widget', 'fixture-telegram-hash-3', NOW_S + 60),
        ),
        miniapp: await outcome(() =>
          burn(service)('miniapp', 'fixture-telegram-hash-3', NOW_S + 86_400),
        ),
        line: await outcome(() =>
          burn(service)('line_id_token', 'fixture-telegram-hash-3', NOW_S),
        ),
        widgetAgain: await outcome(() =>
          burn(service)('widget', 'fixture-telegram-hash-3', NOW_S + 60),
        ),
      }),
    );
  });

  it('r1-04-an-empty-signature-sends-nothing', async () => {
    await replay(
      'r1-04-an-empty-signature-sends-nothing',
      { site: 'R1', calls: ['empty string', 'a number'] },
      async () => ({
        empty: await outcome(() => burn(service)('widget', '', NOW_S + 60)),
        number: await outcome(() =>
          burn(service)('widget', 12345 as unknown as string, NOW_S + 60),
        ),
      }),
    );
  });

  it('r1-05-two-concurrent-redemptions-one-wins', async () => {
    await replay(
      'r1-05-two-concurrent-redemptions-one-wins',
      {
        site: 'R1',
        scope: 'miniapp',
        signature: 'fixture-telegram-hash-5',
        calls: 'two at once; the outcomes are listed sorted',
      },
      async () => {
        const both = await Promise.all([
          outcome(() =>
            burn(service)('miniapp', 'fixture-telegram-hash-5', NOW_S + 60),
          ),
          outcome(() =>
            burn(service)('miniapp', 'fixture-telegram-hash-5', NOW_S + 60),
          ),
        ]);
        return both
          .map((one) => JSON.stringify(one))
          .sort()
          .map((one) => JSON.parse(one) as unknown);
      },
    );
  });

  it('r1-06-a-stored-digest-past-its-expiry-is-still-refused', async () => {
    const digest = sha256('widget:fixture-telegram-hash-6');
    await replay(
      'r1-06-a-stored-digest-past-its-expiry-is-still-refused',
      {
        site: 'R1',
        before: 'the digest is stored with expires_at one second before NOW',
        scope: 'widget',
        signature: 'fixture-telegram-hash-6',
      },
      () =>
        outcome(() =>
          burn(service)('widget', 'fixture-telegram-hash-6', NOW_S + 60),
        ),
      async () => {
        await connection.db!.collection(REPLAYS).insertOne({
          _id: fixtureId(0x300),
          signature_digest: digest,
          expires_at: ago(1_000),
          createdAt: BEFORE,
          updatedAt: BEFORE,
          __v: 0,
        });
      },
    );
  });

  it('r1-07-store-failure-is-refused-as-unavailable', async () => {
    await replay(
      'r1-07-store-failure-is-refused-as-unavailable',
      {
        site: 'R1',
        through: REPLAYS_VIEW,
        calls: ['widget', 'line_id_token'],
      },
      async () => ({
        widget: await outcome(() =>
          burn(failing)('widget', 'fixture-telegram-hash-7', NOW_S + 60),
        ),
        line: await outcome(() =>
          burn(failing)('line_id_token', 'fixture-telegram-hash-7', NOW_S),
        ),
      }),
    );
  });

  // ---- S4: issueSiweNonce (auth.service.ts:4675) ----

  /** Issue a sign-in nonce; the nonce is drawn at random, so it is marked. */
  const issueSignInNonce = (through: AuthService, address: string) =>
    outcome(async () => {
      const { nonce } = await through.issueSiweNonce(address);
      drawn.push([nonce, '<nonce>']);
      return { nonce, isHex32: /^[0-9a-f]{32}$/.test(nonce) };
    });

  it('s4-01-a-sign-in-nonce-is-stored-for-the-lower-cased-address', async () => {
    await replay(
      's4-01-a-sign-in-nonce-is-stored-for-the-lower-cased-address',
      {
        site: 'S4',
        address: `  ${W_MEMBER.address}  `,
      },
      async () =>
        unmasked(
          await issueSignInNonce(service, `  ${W_MEMBER.address}  `),
          new Map(),
        ),
    );
  });

  it('s4-02-refused-with-nothing-stored', async () => {
    await replay(
      's4-02-refused-with-nothing-stored',
      {
        site: 'S4',
        calls: ['malformed address', 'MiniPay off'],
      },
      async () => ({
        malformed: await outcome(() => service.issueSiweNonce('0x1234')),
        off: await outcome(async () => {
          process.env.MINIPAY_ENABLED = 'false';
          return service.issueSiweNonce(W_MEMBER.address);
        }),
      }),
    );
  });

  it('s4-03-store-failure-is-thrown', async () => {
    await replay(
      's4-03-store-failure-is-thrown',
      { site: 'S4', through: NONCES_VIEW, address: W_MEMBER.address },
      async () => {
        drawnInInserts.push(['nonce', '<nonce>']);
        return issueSignInNonce(failing, W_MEMBER.address);
      },
    );
  });

  // ---- S5: signInMiniPaySiwe (auth.service.ts:4971) ----

  it('s5-01-a-fresh-nonce-signs-the-wallet-in-once', async () => {
    const proof = signed(W_MEMBER, 'p11nonceS501');
    const payload = { address: W_MEMBER.address, ...proof };
    await replay(
      's5-01-a-fresh-nonce-signs-the-wallet-in-once',
      {
        site: 'S5',
        member: 'M_MINIPAY',
        before: 'a sign-in nonce for the wallet, stored a minute ago',
        calls: ['first', 'the same message again'],
      },
      async () => ({
        first: await signIn(service, payload),
        again: await signIn(service, payload),
      }),
      () =>
        seedNonce({
          id: 0x51,
          nonce: 'p11nonceS501',
          address: lower(W_MEMBER),
          createdAt: ago(60_000),
        }),
    );
  });

  it('s5-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused', async () => {
    const call = (nonce: string) =>
      signIn(service, {
        address: W_MEMBER.address,
        ...signed(W_MEMBER, nonce),
      });
    await replay(
      's5-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused',
      {
        site: 'S5',
        member: 'M_MINIPAY',
        calls: [
          'a proof nonce for this member and wallet',
          'a nonce for another wallet',
          'a nonce stored 300001 ms ago',
          'a nonce stored exactly 300000 ms ago',
        ],
      },
      async () => ({
        proofNonce: await call('p11nonceS502a'),
        otherWallet: await call('p11nonceS502b'),
        tooOld: await call('p11nonceS502c'),
        atTheBoundary: await call('p11nonceS502d'),
      }),
      async () => {
        await seedNonce({
          id: 0x52a,
          nonce: 'p11nonceS502a',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x52b,
          nonce: 'p11nonceS502b',
          address: lower(W_OTHER),
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x52c,
          nonce: 'p11nonceS502c',
          address: lower(W_MEMBER),
          createdAt: ago(300_001),
        });
        await seedNonce({
          id: 0x52d,
          nonce: 'p11nonceS502d',
          address: lower(W_MEMBER),
          createdAt: ago(300_000),
        });
      },
    );
  });

  it('s5-03-a-new-wallet-without-age-attestation-keeps-its-nonce', async () => {
    await replay(
      's5-03-a-new-wallet-without-age-attestation-keeps-its-nonce',
      {
        site: 'S5',
        wallet: 'W_NEW (no account)',
        before: 'a sign-in nonce for the wallet',
      },
      () =>
        signIn(service, {
          address: W_NEW.address,
          ...signed(W_NEW, 'p11nonceS503'),
        }),
      () =>
        seedNonce({
          id: 0x53,
          nonce: 'p11nonceS503',
          address: lower(W_NEW),
          createdAt: ago(60_000),
        }),
    );
  });

  it('s5-04-a-disabled-account-spends-the-nonce-and-is-refused', async () => {
    await replay(
      's5-04-a-disabled-account-spends-the-nonce-and-is-refused',
      {
        site: 'S5',
        member: 'M_DISABLED',
        before: 'a sign-in nonce for the wallet',
      },
      () =>
        signIn(service, {
          address: W_DISABLED.address,
          ...signed(W_DISABLED, 'p11nonceS504'),
        }),
      () =>
        seedNonce({
          id: 0x54,
          nonce: 'p11nonceS504',
          address: lower(W_DISABLED),
          createdAt: ago(60_000),
        }),
    );
  });

  it('s5-05-a-signature-refused-before-the-burn-sends-nothing', async () => {
    await replay(
      's5-05-a-signature-refused-before-the-burn-sends-nothing',
      {
        site: 'S5',
        member: 'M_MINIPAY',
        before: 'a sign-in nonce for the wallet',
        calls: ['signed by another wallet', 'for another site', 'stale'],
      },
      async () => ({
        otherSigner: await signIn(service, {
          address: W_MEMBER.address,
          ...signed(W_OTHER, 'p11nonceS505', { address: W_MEMBER.address }),
        }),
        otherSite: await signIn(service, {
          address: W_MEMBER.address,
          ...signed(W_MEMBER, 'p11nonceS505', { domain: 'evil.example.org' }),
        }),
        stale: await signIn(service, {
          address: W_MEMBER.address,
          ...signed(W_MEMBER, 'p11nonceS505', { issuedAt: ago(300_001) }),
        }),
      }),
      () =>
        seedNonce({
          id: 0x55,
          nonce: 'p11nonceS505',
          address: lower(W_MEMBER),
          createdAt: ago(60_000),
        }),
    );
  });

  it('s5-06-store-failure-is-thrown', async () => {
    await replay(
      's5-06-store-failure-is-thrown',
      {
        site: 'S5',
        member: 'M_MINIPAY',
        through: NONCES_VIEW,
        before: 'a sign-in nonce for the wallet',
      },
      () =>
        signIn(failing, {
          address: W_MEMBER.address,
          ...signed(W_MEMBER, 'p11nonceS506'),
        }),
      () =>
        seedNonce({
          id: 0x56,
          nonce: 'p11nonceS506',
          address: lower(W_MEMBER),
          createdAt: ago(60_000),
        }),
    );
  });

  // ---- S3: linkMiniPayIdentity (auth.service.ts:4069) ----

  const link = (through: AuthService, nonce: string, at?: Date) =>
    outcome(() =>
      through.linkMiniPayIdentity(hex(M_LINKER), {
        address: W_LINK.address,
        ...signed(W_LINK, nonce, { issuedAt: at }),
      } as never),
    );

  it('s3-01-a-sign-in-nonce-links-the-wallet-once', async () => {
    await replay(
      's3-01-a-sign-in-nonce-links-the-wallet-once',
      {
        site: 'S3',
        member: 'M_LINKER',
        before: 'a sign-in nonce for the wallet, stored a minute ago',
        calls: ['first', 'the same message again'],
      },
      async () => ({
        first: await link(service, 'p11nonceS301'),
        again: await link(service, 'p11nonceS301'),
      }),
      () =>
        seedNonce({
          id: 0x31,
          nonce: 'p11nonceS301',
          address: lower(W_LINK),
          createdAt: ago(60_000),
        }),
    );
  });

  it('s3-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused', async () => {
    await replay(
      's3-02-a-proof-nonce-another-wallet-or-an-old-nonce-is-refused',
      {
        site: 'S3',
        member: 'M_LINKER',
        calls: [
          'a proof nonce for this member and wallet',
          'a nonce for another wallet',
          'a nonce stored 300001 ms ago',
          'a nonce stored exactly 300000 ms ago',
        ],
      },
      async () => ({
        proofNonce: await link(service, 'p11nonceS302a'),
        otherWallet: await link(service, 'p11nonceS302b'),
        tooOld: await link(service, 'p11nonceS302c'),
        atTheBoundary: await link(service, 'p11nonceS302d'),
      }),
      async () => {
        await seedNonce({
          id: 0x32a,
          nonce: 'p11nonceS302a',
          address: lower(W_LINK),
          userId: M_LINKER,
          purpose: 'minipay_link',
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x32b,
          nonce: 'p11nonceS302b',
          address: lower(W_OTHER),
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x32c,
          nonce: 'p11nonceS302c',
          address: lower(W_LINK),
          createdAt: ago(300_001),
        });
        await seedNonce({
          id: 0x32d,
          nonce: 'p11nonceS302d',
          address: lower(W_LINK),
          createdAt: ago(300_000),
        });
      },
    );
  });

  it('s3-03-store-failure-is-thrown', async () => {
    await replay(
      's3-03-store-failure-is-thrown',
      {
        site: 'S3',
        member: 'M_LINKER',
        through: NONCES_VIEW,
        before: 'a sign-in nonce for the wallet',
      },
      () => link(failing, 'p11nonceS303'),
      () =>
        seedNonce({
          id: 0x33,
          nonce: 'p11nonceS303',
          address: lower(W_LINK),
          createdAt: ago(60_000),
        }),
    );
  });

  // ---- S1: issueMiniPayReauthNonce (auth.service.ts:2774) ----

  /** Issue a proof nonce; the nonce is drawn at random, so it is marked. */
  const issueProofNonce = (
    through: AuthService,
    userId: Types.ObjectId,
    purpose: string,
  ) =>
    outcome(async () => {
      const { nonce } = await through.issueMiniPayReauthNonce({
        userId: hex(userId),
        purpose: purpose as never,
      });
      drawn.push([nonce, '<nonce>']);
      return { nonce, isHex32: /^[0-9a-f]{32}$/.test(nonce) };
    });

  const stepUpOn = () => {
    process.env.ADD_SIGN_IN_STEP_UP_ENABLED = '1';
  };

  it('s1-01-a-proof-nonce-is-stored-for-the-member-wallet-and-purpose', async () => {
    await replay(
      's1-01-a-proof-nonce-is-stored-for-the-member-wallet-and-purpose',
      {
        site: 'S1',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        switch: 'ADD_SIGN_IN_STEP_UP_ENABLED=1',
      },
      async () => {
        stepUpOn();
        return unmasked(
          await issueProofNonce(service, M_MINIPAY, 'payout_wallet'),
          new Map(),
        );
      },
    );
  });

  it('s1-02-refused-with-nothing-stored', async () => {
    await replay(
      's1-02-refused-with-nothing-stored',
      {
        site: 'S1',
        calls: [
          'switches off',
          'unknown purpose',
          'a member with no MiniPay main login',
          'MiniPay off',
          'a disabled member',
        ],
      },
      async () => ({
        switchesOff: await issueProofNonce(service, M_MINIPAY, 'phone_add'),
        unknownPurpose: await (async () => {
          stepUpOn();
          return issueProofNonce(service, M_MINIPAY, 'not_a_purpose');
        })(),
        noMiniPayLogin: await issueProofNonce(
          service,
          M_LINKER,
          'payout_wallet',
        ),
        miniPayOff: await (async () => {
          process.env.MINIPAY_ENABLED = 'false';
          const answer = await issueProofNonce(
            service,
            M_MINIPAY,
            'payout_wallet',
          );
          process.env.MINIPAY_ENABLED = 'true';
          return answer;
        })(),
        disabled: await issueProofNonce(service, M_DISABLED, 'payout_wallet'),
      }),
    );
  });

  it('s1-03-store-failure-is-thrown', async () => {
    await replay(
      's1-03-store-failure-is-thrown',
      {
        site: 'S1',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        through: NONCES_VIEW,
      },
      async () => {
        stepUpOn();
        drawnInInserts.push(['nonce', '<nonce>']);
        return issueProofNonce(failing, M_MINIPAY, 'payout_wallet');
      },
    );
  });

  // ---- S2: proveWithMiniPay (auth.service.ts:2865) ----

  const prove = (
    through: AuthService,
    member: Types.ObjectId,
    signer: ethers.Wallet,
    nonce: string,
    purpose = 'payout_wallet',
    extra: { issuedAt?: Date; domain?: string } = {},
  ) =>
    outcome(() =>
      through.proveForSignInAdd({
        userId: hex(member),
        purpose: purpose as never,
        miniPay: signed(signer, nonce, extra) as never,
      }),
    );

  it('s2-01-a-fresh-proof-nonce-is-spent-once', async () => {
    await replay(
      's2-01-a-fresh-proof-nonce-is-spent-once',
      {
        site: 'S2',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        before: 'a proof nonce for the member, wallet and purpose',
        calls: ['first', 'the same message again'],
      },
      async () => {
        stepUpOn();
        return {
          first: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS201'),
          again: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS201'),
        };
      },
      () =>
        seedNonce({
          id: 0x21,
          nonce: 'p11nonceS201',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        }),
    );
  });

  it('s2-02-the-nonce-must-match-the-member-wallet-and-purpose', async () => {
    await replay(
      's2-02-the-nonce-must-match-the-member-wallet-and-purpose',
      {
        site: 'S2',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        calls: [
          'a nonce for another member',
          'a nonce for another purpose',
          'a sign-in nonce',
          'a nonce for another wallet',
        ],
      },
      async () => {
        stepUpOn();
        return {
          otherMember: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS202a',
          ),
          otherPurpose: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS202b',
          ),
          signInNonce: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS202c',
          ),
          otherWallet: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS202d',
          ),
        };
      },
      async () => {
        await seedNonce({
          id: 0x22a,
          nonce: 'p11nonceS202a',
          address: lower(W_MEMBER),
          userId: M_OTHER_MEMBER,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x22b,
          nonce: 'p11nonceS202b',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'phone_add',
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x22c,
          nonce: 'p11nonceS202c',
          address: lower(W_MEMBER),
          createdAt: ago(60_000),
        });
        await seedNonce({
          id: 0x22d,
          nonce: 'p11nonceS202d',
          address: lower(W_OTHER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        });
      },
    );
  });

  it('s2-03-the-five-minute-boundary', async () => {
    await replay(
      's2-03-the-five-minute-boundary',
      {
        site: 'S2',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        calls: ['stored 300001 ms ago', 'stored exactly 300000 ms ago'],
      },
      async () => {
        stepUpOn();
        return {
          tooOld: await prove(service, M_MINIPAY, W_MEMBER, 'p11nonceS203a'),
          atTheBoundary: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS203b',
          ),
        };
      },
      async () => {
        await seedNonce({
          id: 0x23a,
          nonce: 'p11nonceS203a',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(300_001),
        });
        await seedNonce({
          id: 0x23b,
          nonce: 'p11nonceS203b',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(300_000),
        });
      },
    );
  });

  it('s2-04-a-nonce-before-sign-out-everywhere-is-refused', async () => {
    await replay(
      's2-04-a-nonce-before-sign-out-everywhere-is-refused',
      {
        site: 'S2',
        member: 'M_REVOKED (signed out everywhere 60000 ms ago)',
        purpose: 'payout_wallet',
        calls: ['stored 120000 ms ago', 'stored exactly 60000 ms ago'],
      },
      async () => {
        stepUpOn();
        return {
          beforeSignOut: await prove(
            service,
            M_REVOKED,
            W_REVOKED,
            'p11nonceS204a',
          ),
          atSignOut: await prove(
            service,
            M_REVOKED,
            W_REVOKED,
            'p11nonceS204b',
          ),
        };
      },
      async () => {
        await seedNonce({
          id: 0x24a,
          nonce: 'p11nonceS204a',
          address: lower(W_REVOKED),
          userId: M_REVOKED,
          purpose: 'payout_wallet',
          createdAt: ago(120_000),
        });
        await seedNonce({
          id: 0x24b,
          nonce: 'p11nonceS204b',
          address: lower(W_REVOKED),
          userId: M_REVOKED,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        });
      },
    );
  });

  it('s2-05-a-signature-refused-before-the-burn-sends-nothing', async () => {
    await replay(
      's2-05-a-signature-refused-before-the-burn-sends-nothing',
      {
        site: 'S2',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        before: 'a proof nonce for the member, wallet and purpose',
        calls: ['signed by another wallet', 'for another site', 'stale'],
      },
      async () => {
        stepUpOn();
        return {
          otherSigner: await prove(service, M_MINIPAY, W_OTHER, 'p11nonceS205'),
          otherSite: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS205',
            'payout_wallet',
            { domain: 'evil.example.org' },
          ),
          stale: await prove(
            service,
            M_MINIPAY,
            W_MEMBER,
            'p11nonceS205',
            'payout_wallet',
            { issuedAt: ago(300_001) },
          ),
        };
      },
      () =>
        seedNonce({
          id: 0x25,
          nonce: 'p11nonceS205',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        }),
    );
  });

  it('s2-06-store-failure-is-refused', async () => {
    await replay(
      's2-06-store-failure-is-refused',
      {
        site: 'S2',
        member: 'M_MINIPAY',
        purpose: 'payout_wallet',
        through: NONCES_VIEW,
        before: 'a proof nonce for the member, wallet and purpose',
      },
      async () => {
        stepUpOn();
        return prove(failing, M_MINIPAY, W_MEMBER, 'p11nonceS206');
      },
      () =>
        seedNonce({
          id: 0x26,
          nonce: 'p11nonceS206',
          address: lower(W_MEMBER),
          userId: M_MINIPAY,
          purpose: 'payout_wallet',
          createdAt: ago(60_000),
        }),
    );
  });

  // ---- H1: issueMobileAuthHandoff (auth.service.ts:4766) ----

  /** Issue a hand-off; the code is drawn at random, so it and its hash are marked. */
  const issueHandoff = (
    through: AuthService,
    userId: string,
    tag: string,
    override: { state?: string; codeChallenge?: string } = {},
  ) => {
    const keys = handoffKeys(tag);
    return outcome(async () => {
      const answer = await through.issueMobileAuthHandoff({
        userId,
        state: override.state ?? keys.state,
        codeChallenge: override.codeChallenge ?? keys.codeChallenge,
      });
      drawn.push([sha256(answer.code), '<code-hash>']);
      drawn.push([answer.code, '<code>']);
      return {
        ...answer,
        codeIsHex64: /^[0-9a-f]{64}$/.test(answer.code),
      };
    });
  };

  it('h1-01-the-code-is-stored-hashed-with-every-session-field', async () => {
    await replay(
      'h1-01-the-code-is-stored-hashed-with-every-session-field',
      { site: 'H1', member: 'M_HANDOFF_FULL', tag: 'h101' },
      async () =>
        unmasked(
          await issueHandoff(service, hex(M_HANDOFF_FULL), 'h101'),
          new Map(),
        ),
    );
  });

  it('h1-02-a-bare-account-stores-its-id-and-the-default-provider', async () => {
    await replay(
      'h1-02-a-bare-account-stores-its-id-and-the-default-provider',
      {
        site: 'H1',
        member: 'M_HANDOFF_BARE (a blank provider)',
        tag: 'h102',
        userId: `  ${hex(M_HANDOFF_BARE)}  `,
      },
      async () =>
        unmasked(
          await issueHandoff(service, `  ${hex(M_HANDOFF_BARE)}  `, 'h102'),
          new Map(),
        ),
    );
  });

  it('h1-03-refused-with-nothing-stored', async () => {
    await replay(
      'h1-03-refused-with-nothing-stored',
      {
        site: 'H1',
        calls: [
          'a user id that is not an id',
          'a state that is not 32 hex characters',
          'a challenge that is not 43 base64url characters',
          'a disabled member',
          'no member',
        ],
      },
      async () => ({
        badUserId: await issueHandoff(service, 'not-an-id', 'h103'),
        badState: await issueHandoff(service, hex(M_HANDOFF_FULL), 'h103', {
          state: 'zz'.repeat(16),
        }),
        badChallenge: await issueHandoff(service, hex(M_HANDOFF_FULL), 'h103', {
          codeChallenge: 'short',
        }),
        disabled: await issueHandoff(service, hex(M_HANDOFF_DISABLED), 'h103'),
        missing: await issueHandoff(service, hex(M_HANDOFF_MISSING), 'h103'),
      }),
    );
  });

  it('h1-04-store-failure-is-thrown', async () => {
    await replay(
      'h1-04-store-failure-is-thrown',
      {
        site: 'H1',
        member: 'M_HANDOFF_FULL',
        through: HANDOFFS_VIEW,
        tag: 'h104',
      },
      async () => {
        drawnInInserts.push(['code_hash', '<code-hash>']);
        return issueHandoff(failing, hex(M_HANDOFF_FULL), 'h104');
      },
    );
  });

  // ---- H2: exchangeMobileAuthHandoff (auth.service.ts:4808) ----

  it('h2-01-a-fresh-code-exchanges-once', async () => {
    let keys = handoffKeys('h201');
    await replay(
      'h2-01-a-fresh-code-exchanges-once',
      {
        site: 'H2',
        member: 'M_EXCHANGE',
        before: 'a hand-off stored a minute ago',
        calls: ['first', 'the same code again'],
      },
      async () => ({
        first: await exchange(service, keys),
        again: await exchange(service, keys),
      }),
      async () => {
        keys = await seedHandoff({
          id: 0x21,
          tag: 'h201',
          userId: M_EXCHANGE,
          createdAt: ago(60_000),
          session: {
            _id: hex(M_EXCHANGE),
            provider: 'google.com',
            email: 'exchange@example.com',
            market: 'TH',
            wallet_linked: true,
            region: null,
          },
        });
      },
    );
  });

  it('h2-02-every-key-must-match', async () => {
    const keys = handoffKeys('h202');
    const other = handoffKeys('h202-other');
    await replay(
      'h2-02-every-key-must-match',
      {
        site: 'H2',
        member: 'M_EXCHANGE',
        before: 'a hand-off stored a minute ago',
        calls: [
          'another code',
          'another verifier',
          'another state',
          'the code upper-cased',
          'all three keys',
        ],
      },
      async () => ({
        otherCode: await exchange(service, { ...keys, code: other.code }),
        otherVerifier: await exchange(service, {
          ...keys,
          codeVerifier: other.codeVerifier,
        }),
        otherState: await exchange(service, { ...keys, state: other.state }),
        upperCode: await exchange(service, {
          ...keys,
          code: keys.code.toUpperCase(),
        }),
        allThree: await exchange(service, keys),
      }),
      async () => {
        await seedHandoff({
          id: 0x22,
          tag: 'h202',
          userId: M_EXCHANGE,
          createdAt: ago(60_000),
        });
      },
    );
  });

  it('h2-03-the-two-minute-boundary', async () => {
    const tooOld = handoffKeys('h203a');
    const atTheBoundary = handoffKeys('h203b');
    await replay(
      'h2-03-the-two-minute-boundary',
      {
        site: 'H2',
        member: 'M_EXCHANGE',
        calls: ['stored 120001 ms ago', 'stored exactly 120000 ms ago'],
      },
      async () => ({
        tooOld: await exchange(service, tooOld),
        atTheBoundary: await exchange(service, atTheBoundary),
      }),
      async () => {
        await seedHandoff({
          id: 0x23a,
          tag: 'h203a',
          userId: M_EXCHANGE,
          createdAt: ago(120_001),
        });
        await seedHandoff({
          id: 0x23b,
          tag: 'h203b',
          userId: M_EXCHANGE,
          createdAt: ago(120_000),
        });
      },
    );
  });

  it('h2-04-a-disabled-merged-or-missing-account-spends-the-code-and-is-refused', async () => {
    const disabled = handoffKeys('h204a');
    const merged = handoffKeys('h204b');
    const missing = handoffKeys('h204c');
    await replay(
      'h2-04-a-disabled-merged-or-missing-account-spends-the-code-and-is-refused',
      {
        site: 'H2',
        calls: ['M_EXCHANGE_DISABLED', 'M_EXCHANGE_MERGED', 'no account'],
      },
      async () => ({
        disabled: await exchange(service, disabled),
        merged: await exchange(service, merged),
        missing: await exchange(service, missing),
      }),
      async () => {
        await seedHandoff({
          id: 0x24a,
          tag: 'h204a',
          userId: M_EXCHANGE_DISABLED,
          createdAt: ago(60_000),
        });
        await seedHandoff({
          id: 0x24b,
          tag: 'h204b',
          userId: M_EXCHANGE_MERGED,
          createdAt: ago(60_000),
        });
        await seedHandoff({
          id: 0x24c,
          tag: 'h204c',
          userId: M_EXCHANGE_MISSING,
          createdAt: ago(60_000),
        });
      },
    );
  });

  it('h2-05-malformed-input-sends-nothing', async () => {
    const keys = handoffKeys('h205');
    await replay(
      'h2-05-malformed-input-sends-nothing',
      {
        site: 'H2',
        calls: ['a short code', 'a verifier that is not hex', 'a short state'],
      },
      async () => ({
        shortCode: await exchange(service, { ...keys, code: 'abc' }),
        badVerifier: await exchange(service, {
          ...keys,
          codeVerifier: 'zz'.repeat(32),
        }),
        shortState: await exchange(service, { ...keys, state: 'abc' }),
      }),
    );
  });

  it('h2-06-store-failure-is-thrown', async () => {
    const keys = handoffKeys('h206');
    await replay(
      'h2-06-store-failure-is-thrown',
      {
        site: 'H2',
        member: 'M_EXCHANGE',
        through: HANDOFFS_VIEW,
        before: 'a hand-off stored a minute ago',
      },
      () => exchange(failing, keys),
      async () => {
        await seedHandoff({
          id: 0x26,
          tag: 'h206',
          userId: M_EXCHANGE,
          createdAt: ago(60_000),
        });
      },
    );
  });

  // ---- B: sign-in, refresh and sign-out-everywhere, byte for byte ----

  describe('the sign-in routes', () => {
    /** A Firebase ID token that verifies to `decoded`. */
    const firebase = (token: string, decoded: Record<string, unknown>) => {
      mockFirebaseTokens.set(token, { project: 'primary', decoded });
      return token;
    };
    const bTokens = {
      refresh: () =>
        jwt.sign(
          {
            userId: hex(B_MEMBER),
            firebaseId: 'fixture-login',
            session_version: 4,
            typ: 'refresh',
          },
          { secret: process.env.JWT_SECRET, expiresIn: '1h' },
        ),
      access: () =>
        jwt.sign(
          {
            userId: hex(B_MEMBER),
            firebaseId: 'fixture-login',
            session_version: 4,
          },
          { secret: process.env.JWT_SECRET, expiresIn: '1h' },
        ),
    };

    const steps: {
      name: string;
      route: string;
      status: number;
      body?: () => Record<string, unknown>;
      bearer?: () => string;
    }[] = [
      {
        name: 'b-01-sign-in-bytes',
        route: 'log-in',
        status: 201,
        body: () => ({ country: 'TH' }),
        bearer: () =>
          firebase('b-01', {
            uid: 'fixture-login',
            auth_time: NOW_S - 60,
            firebase: { sign_in_provider: 'google.com' },
          }),
      },
      {
        name: 'b-02-refresh-bytes',
        route: 'refresh',
        status: 201,
        body: () => ({ refresh_token: bTokens.refresh() }),
      },
      {
        name: 'b-03-sign-out-everywhere-bytes',
        route: 'sign-out-everywhere',
        status: 201,
        bearer: bTokens.access,
      },
    ];

    for (const { name, route, status, body, bearer } of steps) {
      it(name, async () => {
        const url = `/auth/${route}`;
        await replay(name, { method: 'POST', path: url }, async () => {
          const pending = request(app.getHttpServer()).post(url);
          if (bearer) pending.set('Authorization', `Bearer ${bearer()}`);
          if (body) pending.send(body());
          const response = await pending;
          expect(response.status).toBe(status);
          // Compare the actual HTTP bytes, including key order and the full
          // signed values. Only the digest of the synthetic response is kept.
          return {
            status: response.status,
            contentType: response.headers['content-type'],
            sha256: sha256(response.text),
            byteLength: Buffer.byteLength(response.text),
          };
        });
      });
    }
  });
});
