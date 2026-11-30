import { getModelToken } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { resolveMarketAvailability } from '@gogocash/contracts';
import type { Request } from 'express';
import mongoose, { Types, type Connection } from 'mongoose';

import { ReferralsService } from 'src/admin/referrals/referrals.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { generateReferralCode } from 'src/common/referral-code';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { MongoAccountRegistrationAdapter } from 'src/quest-task-engine/account-registration.mongo.adapter';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from 'src/quest-task-engine/schemas/quest-account-transition.schema';
import {
  QuestOutbox,
  QuestOutboxSchema,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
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
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  ReferralClaim,
  ReferralClaimSchema,
} from './schemas/referral-claim.schema';
import {
  ReferralCodeEntry,
  ReferralCodeEntrySchema,
} from './schemas/referral-code-entry.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, UserSchema } from './schemas/user.schema';
import { UserController } from './user.controller';
import { UserService } from './user.service';

jest.mock('src/common/referral-code', () => ({
  ...jest.requireActual<object>('src/common/referral-code'),
  generateReferralCode: jest.fn(),
}));

type Row = Record<string, unknown>;
const id = (n: number) =>
  new Types.ObjectId(`646702${n.toString(16).padStart(18, '0')}`);
const INVITER = id(1);
const FRIEND = id(2);
const OTHER = id(3);
const CLOSED = id(4);
const NEW_MEMBER = id(5);
const CLAIM = id(6);
const NOW = new Date('2026-11-29T05:00:00.000Z');
const JOINED = new Date('2026-11-20T05:00:00.000Z');
const BEFORE_JOIN = new Date('2026-11-19T05:00:00.000Z');
const CODE = 'K7M2QX';
const NEW_CODE = 'A2D4N7';

const USERS = 'users';
const CLAIMS = 'referralclaims';
const VISITS = 'referralvisits';
const ENTRIES = 'referralcodeentries';
const PROGRAMME = 'referralprogrammes';
const OUTBOX = 'quest_outbox';
const TERMS = 'terms_acceptances';
const DECISIONS = 'terms_decisions';
const TRANSITIONS = 'quest_account_transitions';
const WRITTEN = [USERS, CLAIMS, ENTRIES, OUTBOX, TERMS, DECISIONS, TRANSITIONS];
const OUTBOX_VIEW = 'referral_read_only_outbox';
const USERS_VIEW = 'referral_read_only_users';
const TRANSACTION = 'transaction';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function request(member: Types.ObjectId): Request {
  return { user: { sub: member.toHexString() } } as unknown as Request;
}

function member(memberId: Types.ObjectId, fields: Row = {}): Row {
  return {
    _id: memberId,
    id_firebase: `synthetic-member-${memberId}`,
    createdAt: JOINED,
    ...fields,
  };
}

function report(fields: Row = {}): Row {
  return {
    _id: CLAIM,
    inviter_id: INVITER,
    claimant_id: FRIEND,
    createdAt: JOINED,
    named_by: 'user_id',
    status: 'pending',
    masked: 'member details withheld',
    ...fields,
  };
}

function summarize(commandName: string, command: Row): unknown[] {
  if (
    commandName === 'commitTransaction' ||
    commandName === 'abortTransaction'
  ) {
    return [{ op: commandName, collection: TRANSACTION }];
  }
  // BSON exposes the driver's ordered sort document and wire values.
  const { BSON } = mongoose.mongo;
  const wire = BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  );
  return summarizeMongoCommand(commandName, wire).map((value) => {
    const row = value as Row;
    const phase =
      command.autocommit === false
        ? command.startTransaction === true
          ? 'starts transaction'
          : 'in transaction'
        : 'outside transaction';
    return {
      ...row,
      ...(wire.sort ? { sort: Object.entries(wire.sort) } : {}),
      phase,
    };
  });
}

async function failureOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { name: error.name, code: 'code' in error ? error.code : null };
  }
  throw new Error('Expected this call to fail');
}

describeLocalMongo(
  'referral claims and registration before the port (#6467 Part 2)',
  () => {
    jest.setTimeout(60_000);

    const database = `recorded_referral_claims_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let side: Connection;
    let app: TestingModule;
    let userRoutes: UserController;
    let users: ReturnType<typeof models>['users'];
    let claims: ReturnType<typeof models>['claims'];
    let outbox: ReturnType<typeof models>['outbox'];
    let registrationAdapter: MongoAccountRegistrationAdapter;
    let readOnlyUsers: typeof users;
    let readOnlyOutbox: typeof outbox;

    function models() {
      return {
        users: connection.model(User.name, UserSchema, USERS),
        claims: connection.model(
          ReferralClaim.name,
          ReferralClaimSchema,
          CLAIMS,
        ),
        visits: connection.model(
          ReferralVisit.name,
          ReferralVisitSchema,
          VISITS,
        ),
        entries: connection.model(
          ReferralCodeEntry.name,
          ReferralCodeEntrySchema,
          ENTRIES,
        ),
        programme: connection.model(
          ReferralProgramme.name,
          ReferralProgrammeSchema,
          PROGRAMME,
        ),
        outbox: connection.model(QuestOutbox.name, QuestOutboxSchema, OUTBOX),
        terms: connection.model(
          TermsAcceptance.name,
          TermsAcceptanceSchema,
          TERMS,
        ),
        decisions: connection.model(
          TermsDecision.name,
          TermsDecisionSchema,
          DECISIONS,
        ),
        transitions: connection.model(
          QuestAccountTransition.name,
          QuestAccountTransitionSchema,
          TRANSITIONS,
        ),
      };
    }

    const rawWarnings = loggerWarningLog();
    const warnings = {
      begin: rawWarnings.begin,
      async end() {
        const lines = (await rawWarnings.end()) as string[][];
        return lines.map((line) =>
          line.map((part) => part.replaceAll(database, '<database>')),
        );
      },
    };
    const commands = mongoCommandLog(
      () => connection,
      [...WRITTEN, VISITS, PROGRAMME, USERS_VIEW, OUTBOX_VIEW, TRANSACTION],
      summarize,
    );
    const rows = Object.fromEntries(
      WRITTEN.map((name) => [
        name,
        changedRowsIn(() => side, name, { omitInsertedId: true }),
      ]),
    );
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/referral-claims`,
      { effects: { ...rows, warnings, commands } },
    );

    beforeAll(async () => {
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      const options = { autoCreate: false, autoIndex: false };
      connection = await mongoose
        .createConnection(uri, {
          ...options,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose.createConnection(uri, options).asPromise();

      const mongo = connection.db!;
      const hello = await mongo.admin().command({ hello: 1 });
      expect(mongo.databaseName).toBe(database);
      expect(hello.setName).toBeDefined();

      const real = models();
      ({ users, claims, outbox } = real);
      for (const model of Object.values(real)) {
        await model.createCollection();
        await model.createIndexes();
      }
      await mongo.createCollection(USERS_VIEW, { viewOn: USERS });
      await mongo.createCollection(OUTBOX_VIEW, { viewOn: OUTBOX });
      readOnlyUsers = connection.model(
        'ReferralReadOnlyUser',
        UserSchema,
        USERS_VIEW,
      );
      readOnlyOutbox = connection.model(
        'ReferralReadOnlyOutbox',
        QuestOutboxSchema,
        OUTBOX_VIEW,
      );

      registrationAdapter = new MongoAccountRegistrationAdapter(
        users,
        real.terms,
        real.decisions,
        real.transitions,
        outbox,
      );
      app = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: StoredMediaService, useValue: {} },
          { provide: GoGoPassAccountLifecycleService, useValue: {} },
          { provide: getModelToken(UserMyCashback.name), useValue: {} },
          { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
          { provide: getModelToken(WithdrawMethod.name), useValue: {} },
          ...[
            users,
            claims,
            real.visits,
            real.entries,
            real.programme,
            outbox,
          ].map((model) => ({
            provide: getModelToken(model.modelName),
            useValue: model,
          })),
        ],
      }).compile();

      const service = app.get(UserService);
      // Keep the two original Promise.all read batches independent of socket order.
      const evidenceReader = service as unknown as {
        routeEvidenceFor: (...args: unknown[]) => Promise<unknown>;
      };
      const routeEvidenceFor =
        evidenceReader.routeEvidenceFor.bind(evidenceReader);
      jest
        .spyOn(evidenceReader, 'routeEvidenceFor')
        .mockImplementation((...args) =>
          commands.concurrently(() => routeEvidenceFor(...args)),
        );
      const bonusEligible = service.ownReferralBonusEligible.bind(service);
      jest
        .spyOn(service, 'ownReferralBonusEligible')
        .mockImplementation((memberId) =>
          commands.concurrently(() => bonusEligible(memberId)),
        );
      userRoutes = new UserController(service, {} as never, {} as never);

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

    afterAll(async () => {
      jest.useRealTimers();
      jest.restoreAllMocks();
      await app?.close();
      await side?.close();
      if (connection?.readyState === 1) await connection.dropDatabase();
      await connection?.close();
    });

    beforeEach(async () => {
      jest.mocked(generateReferralCode).mockReset().mockReturnValue(NEW_CODE);
      for (const name of [...WRITTEN, VISITS, PROGRAMME]) {
        await side.collection(name).deleteMany({});
      }
      await side
        .collection(USERS)
        .insertMany([
          member(INVITER, { referral_code: CODE }),
          member(FRIEND, { referral_bonus_eligible: true }),
          member(OTHER),
        ]);
    });

    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ) {
      it(name, () => replay(name, call, run, prepare));
    }

    function fileClaim(
      name: string,
      target: Types.ObjectId,
      prepare?: () => Promise<void>,
    ) {
      const body = { method: 'user_id' as const, value: target.toHexString() };
      step(
        name,
        { method: 'POST', path: '/user/referral-claim', body, member: INVITER },
        () => userRoutes.fileReferralClaim(body, request(INVITER)),
        prepare,
      );
    }

    fileClaim('01-file-claim-with-a-visit-before-signup', FRIEND, async () => {
      await side.collection(VISITS).insertMany([
        {
          _id: id(9),
          view_id: 'synthetic-other-view',
          converted_user_id: OTHER,
          referral_code: CODE,
          first_seen_at: BEFORE_JOIN,
          converted_at: JOINED,
        },
        {
          _id: id(10),
          view_id: 'synthetic-friend-view',
          converted_user_id: FRIEND,
          referral_code: CODE,
          first_seen_at: BEFORE_JOIN,
          converted_at: JOINED,
        },
      ]);
    });
    fileClaim('02-file-claim-with-a-visit-after-signup', FRIEND, async () => {
      await side.collection(VISITS).insertOne({
        _id: id(9),
        view_id: 'synthetic-friend-view',
        converted_user_id: FRIEND,
        referral_code: CODE,
        first_seen_at: NOW,
        converted_at: NOW,
      });
    });
    fileClaim('03-file-unmatched-claim', id(99));
    fileClaim('04-refuse-claim-held-by-another-inviter', FRIEND, async () => {
      await side.collection(CLAIMS).insertOne(report({ inviter_id: OTHER }));
    });
    fileClaim('05-refuse-a-self-claim', INVITER);
    fileClaim('06-refuse-a-referral-cycle', FRIEND, async () => {
      await side
        .collection(USERS)
        .updateOne({ _id: INVITER }, { $set: { referred_by: String(FRIEND) } });
    });

    step(
      '10-list-only-the-members-own-reports-newest-first',
      { method: 'GET', path: '/user/referral-claim', member: INVITER },
      () => userRoutes.getReferralClaim(request(INVITER)),
      async () => {
        await side.collection(CLAIMS).insertMany([
          report({
            _id: id(21),
            inviter_id: OTHER,
            claimant_id: OTHER,
            createdAt: NOW,
          }),
          report({
            _id: id(22),
            status: 'approved',
            named_by: '',
            createdAt: NOW,
          }),
          report({
            _id: id(23),
            status: 'unmatched',
            createdAt: BEFORE_JOIN,
          }),
          report({ _id: id(24), status: 'approved', createdAt: NOW }),
          report({ _id: id(25), status: 'rejected', masked: null }),
          report({
            _id: id(26),
            status: 'pending',
            createdAt: new Date(NOW.getTime() + 1),
          }),
          report({ _id: id(27), status: 'not_found', createdAt: null }),
        ]);
      },
    );

    function nameInviter(
      name: string,
      code: string,
      prepare?: () => Promise<void>,
    ) {
      const body = { code };
      step(
        name,
        {
          method: 'POST',
          path: '/user/referral-inviter',
          body,
          member: FRIEND,
        },
        () => userRoutes.nameMyInviter(body, request(FRIEND)),
        prepare,
      );
    }

    nameInviter('20-name-inviter-and-return-eligible-bonus', 'k7m2-qx');
    nameInviter('21-name-inviter-and-return-bonus-on-hold', CODE, async () => {
      await side
        .collection(PROGRAMME)
        .insertOne({ _id: id(29), referral_bonus_paused: true });
    });
    nameInviter('22-record-a-code-that-could-not-be-resolved', 'K7M2QY');
    nameInviter(
      '23-record-a-code-for-a-member-who-already-has-an-inviter',
      CODE,
      async () => {
        await side
          .collection(USERS)
          .updateOne({ _id: FRIEND }, { $set: { referred_by: String(OTHER) } });
      },
    );

    function admin(memberStore = users, outboxStore = outbox) {
      return new ReferralsService(
        memberStore,
        {} as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        claims,
        undefined,
        undefined,
        outboxStore as unknown as ConstructorParameters<
          typeof ReferralsService
        >[9],
      );
    }

    const approve = { adminId: 'synthetic-admin-6467', approve: true };
    function settle(
      name: string,
      input: Parameters<ReferralsService['decideReferralClaim']>[1],
      claim: Row,
      run: () => Promise<unknown> = () =>
        admin().decideReferralClaim(String(CLAIM), input, HQ_ACCESS),
    ) {
      step(
        name,
        { method: 'decideReferralClaim', claim: CLAIM, input },
        run,
        async () => {
          await side.collection(CLAIMS).insertOne(claim);
        },
      );
    }

    settle('30-admin-approves-a-pending-claim', approve, report());
    settle(
      '31-admin-rejects-without-touching-the-member',
      { ...approve, approve: false, reason: 'synthetic review' },
      report(),
    );
    const unmatched = report({ status: 'unmatched' });
    delete unmatched.claimant_id;
    settle(
      '32-admin-approves-an-unmatched-claim-with-a-member',
      { ...approve, friendId: String(FRIEND) },
      unmatched,
    );
    settle(
      '33-admin-refuses-a-claim-already-decided',
      approve,
      report({ status: 'approved' }),
    );
    settle(
      '34-admin-puts-claim-back-when-member-write-fails',
      approve,
      report(),
      () =>
        failureOf(() =>
          admin(readOnlyUsers).decideReferralClaim(
            String(CLAIM),
            approve,
            HQ_ACCESS,
          ),
        ),
    );
    settle(
      '35-admin-approval-stands-when-join-outbox-refuses',
      approve,
      report(),
      () =>
        admin(users, readOnlyOutbox).decideReferralClaim(
          String(CLAIM),
          approve,
          HQ_ACCESS,
        ),
    );

    function registration(journal: boolean, abort: boolean) {
      const topology = {
        durableJournalRequired: async () => journal,
        assertReady: async () => {},
      };
      const revisionFence = {
        async freezeMatchingInSession() {
          if (abort) throw new Error('Synthetic referral registration abort');
        },
      };
      const availability = {
        getAvailability: async () =>
          resolveMarketAvailability([{ market: 'TH', launched: true }]),
      };
      return new AccountRegistrationService(
        connection,
        users,
        registrationAdapter,
        topology as never,
        revisionFence as never,
        availability as never,
        undefined,
        undefined,
        async () => 30,
        async () => true,
      );
    }

    function register(
      name: string,
      referralId: string,
      {
        journal = false,
        abort = false,
        prepare,
      }: {
        journal?: boolean;
        abort?: boolean;
        prepare?: () => Promise<void>;
      } = {},
    ) {
      const input = {
        source: 'firebase:google.com',
        referral_id: referralId,
        occurred_at: NOW,
        user: {
          _id: NEW_MEMBER,
          id_firebase: 'synthetic-new-member',
          provider: 'google.com',
          country: 'TH',
          market: 'TH',
          terms_version_accepted: '2.2',
          terms_content_sha256_accepted: '0123456789abcdef'.repeat(4),
          terms_accepted_at: NOW,
        },
      };
      step(
        name,
        { method: 'registerVerified', journal, input },
        async () => {
          const run = () =>
            registration(journal, abort).registerVerified(input);
          return abort ? failureOf(run) : run();
        },
        prepare,
      );
    }

    register(
      '40-register-with-code-in-legacy-session-and-allocate-after-commit',
      'k7m2-qx',
    );
    register(
      '41-register-with-merged-code-in-journal-session-and-retry-allocation',
      'Z3C8TY',
      {
        journal: true,
        prepare: async () => {
          jest.mocked(generateReferralCode).mockReturnValueOnce(CODE);
          await side.collection(USERS).insertOne(
            member(CLOSED, {
              referral_code: 'Z3C8TY',
              merged_into_user_id: INVITER,
            }),
          );
        },
      },
    );
    register(
      '42-aborted-journal-registration-leaves-no-referral-or-code',
      CODE,
      {
        journal: true,
        abort: true,
      },
    );
    register('43-register-with-unresolved-code-without-an-inviter', 'Z3C8TY');
    register(
      '44-existing-registration-skips-referral-resolution-and-allocation',
      CODE,
      {
        prepare: async () => {
          await side.collection(USERS).insertOne(
            member(NEW_MEMBER, {
              id_firebase: 'synthetic-new-member',
              terms_version_accepted: '2.2',
              terms_content_sha256_accepted: '0123456789abcdef'.repeat(4),
              terms_accepted_at: NOW,
            }),
          );
        },
      },
    );

    afterAll(() => {
      expect(replay.unreplayed()).toEqual([]);
    });
  },
);
