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

import { MongoAdminGoGoPassAdapter } from 'src/admin/gogopass/admin-gogopass.mongo.adapter';
import { AdminGoGoPassService } from 'src/admin/gogopass/admin-gogopass.service';
import { MongoMemberActivityAdapter } from 'src/admin/member-activity/member-activity.mongo.adapter';
import { MemberActivityService } from 'src/admin/member-activity/member-activity.service';
import { MongoMemberSummaryAdapter } from 'src/admin/member-summary/member-summary.mongo.adapter';
import { MemberSummaryService } from 'src/admin/member-summary/member-summary.service';
import { MongoAdminMyCashbackClaimAdapter } from 'src/admin/mycashback-claim/admin-mycashback-claim.mongo.adapter';
import { AdminMyCashbackClaimService } from 'src/admin/mycashback-claim/admin-mycashback-claim.service';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { MongoLegalDocumentsAdapter } from 'src/legal-documents/legal-documents.mongo.adapter';
import { TRACKED_PENDING_POLICY } from 'src/quest-provisional-score/quest-provisional-score.policy';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';

/**
 * #6399 Part 0b. Records what the next User readers return, and which
 * `users` commands they send, on the code before those reads move to
 * UserReadPort. Dates and ids are fixed. A second run of the same code is
 * byte-identical. The database name is masked. `$readPreference` is kept.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-read-0b',
);
const SHA = 'a'.repeat(64);
const TERMS = {
  version: '2.3',
  content_sha256: SHA,
  effective_at: new Date('2026-08-01T00:00:00.000Z'),
};
const NOW = new Date('2026-11-15T05:00:00.000Z');
const JOINED = new Date('2026-07-18T16:30:00.000Z');
const QUEST = '63990b000000000000000010';
const CONVERSION = '63990b000000000000000011';
const FOUND = '63990b000000000000000001';
const LINKED = '63990b000000000000000003';
const MCB = '63990b0000000000000000a1';
const MISSING = '63990b000000000000000099';
const NOT_AN_ID = 'not-an-object-id';
const PAYLOAD_HASH = 'b'.repeat(64);
const PHONE = '+66800000000';

const USER_COLLECTIONS = new Set(['users', 'users_down']);
const DROPPED_COMMAND_FIELDS = new Set(['$clusterTime', '$db', 'lsid']);

let databaseName = '';

function mask(text: string): string {
  return databaseName ? text.split(databaseName).join('db') : text;
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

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

function jsonReady(value: unknown): unknown {
  return JSON.parse(JSON.stringify(plain(value)));
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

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
        if (typeof collection !== 'string') return;
        if (!USER_COLLECTIONS.has(collection)) return;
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
    const response = error.getResponse();
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response:
        typeof response === 'string' ? mask(response) : jsonReady(response),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: mask(error instanceof Error ? error.message : String(error)),
  };
}

function chain<T>(value: T) {
  const settle = () => Promise.resolve(value);
  const query: Record<string, unknown> = {
    select: () => query,
    sort: () => query,
    lean: () => query,
    maxTimeMS: () => query,
    limit: () => query,
    collation: () => query,
    session: () => query,
    exec: settle,
    then: (
      onFulfilled?: ((result: T) => unknown) | null,
      onRejected?: ((reason: unknown) => unknown) | null,
    ) => settle().then(onFulfilled, onRejected),
  };
  return query;
}

function member(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    id_firebase: id,
    email: 'secret@example.com',
    username: 'recorded-member',
    name: 'Secret Name',
    mobile: '0800000000',
    market: 'TH',
    ...fields,
  };
}

describeLocalMongo(
  'More User reader outputs and reads, recorded (#6399 Part 0b)',
  () => {
    jest.setTimeout(120_000);
    const database = `recorded_user_read_0b_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: Model<User>;
    let brokenUsers: Model<User>;
    let savedMode: string | undefined;
    let savedQuestIds: string | undefined;
    const replayed = new Set<string>();

    beforeAll(async () => {
      databaseName = database;
      savedMode = process.env.QUEST_PROVISIONAL_SCORE_MODE;
      savedQuestIds = process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = QUEST;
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
      await createFailingView(connection, 'users', 'users_down');
      brokenUsers = connection.model(
        'UserDown',
        UserSchema,
        'users_down',
      ) as Model<User>;
    });

    afterAll(async () => {
      if (savedMode === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
      } else process.env.QUEST_PROVISIONAL_SCORE_MODE = savedMode;
      if (savedQuestIds === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
      } else process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = savedQuestIds;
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
        member(FOUND, {
          terms_version_accepted: TERMS.version,
          terms_content_sha256_accepted: SHA,
          terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
          age_attested_at: new Date('2026-07-01T00:00:00.000Z'),
          createdAt: JOINED,
          disabled: false,
          wallet_frozen: false,
          membership_tier: 'gogopass',
          email_verified: true,
          verified_phone_e164: PHONE,
          mycashback_linked_ids: [],
          country: 'TH',
          deletion_requested_at: null,
          anonymized_at: null,
        }),
        member(LINKED, {
          market: 'VN',
          username: 'linked-member',
          createdAt: JOINED,
          mycashback_linked_ids: [new Types.ObjectId(MCB)],
          country: 'VN',
          disabled: false,
          anonymized_at: null,
          deletion_requested_at: null,
        }),
      ]);
    });

    const recorder = usersCommands(() => connection);

    async function replay(name: string, body: () => Promise<unknown>) {
      replayed.add(`${name}.json`);
      recorder.begin();
      let output: unknown;
      try {
        output = { ok: true, value: jsonReady(await body()) };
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

    function legal(users: Model<User>) {
      // The same stand-ins, behind the real legal adapter (#6396 Part 8).
      return new LegalDocumentService(
        {} as never,
        new MongoUserReadAdapter(users as never),
        new MongoLegalDocumentsAdapter(
          {} as never,
          { findOne: () => chain(TERMS) } as never,
          users as never,
          {} as never,
          { create: async () => [] } as never,
        ),
      );
    }

    function quest(users: Model<User>, userId: unknown) {
      const scoring = {
        policy: TRACKED_PENDING_POLICY,
        state: 'live' as const,
        projection_version: 1,
        window_start_at: new Date('2026-06-01T00:00:00.000Z'),
        window_end_exclusive_at: new Date('2026-08-01T00:00:00.000Z'),
        arrival_grace_end_at: new Date('2026-08-15T00:00:00.000Z'),
        frozen_at: null,
        economics_epoch: 1,
      };
      return new QuestProvisionalScoreService(
        {
          findById: () =>
            chain({
              _id: new Types.ObjectId(QUEST),
              provisional_scoring: scoring,
            }),
        } as never,
        {
          findById: () =>
            chain({
              _id: new Types.ObjectId(CONVERSION),
              conversion_id: 'conv-recorded',
              source: 'involve',
              provider_account: 'default',
              user_id: userId,
              conversion_status: 'pending',
              datetime_conversion: new Date('2026-07-10T04:00:00.000Z'),
              currency: 'THB',
              sale_amount: 100,
              payout: 5,
              merchant_id: 9,
              flagged: true,
            }),
        } as never,
        { find: () => chain([]) } as never,
        {} as never,
        users,
        {} as never,
        { findOne: () => chain(null) } as never,
        {} as never,
        {} as never,
        { sourcePayloadHash: () => PAYLOAD_HASH } as never,
        new MongoUserReadAdapter(users as never),
      );
    }

    function questJob() {
      return {
        quest_id: new Types.ObjectId(QUEST),
        conversion_id: new Types.ObjectId(CONVERSION),
        observed_at: new Date('2026-07-15T04:00:00.000Z'),
        source_payload_hash: PAYLOAD_HASH,
        source_authoritative: false,
      };
    }

    function passes(users: Model<User>) {
      return new AdminGoGoPassService(
        new MongoAdminGoGoPassAdapter(
          {
            findOne: () =>
              chain({
                user_id: new Types.ObjectId(FOUND),
                provider_status: 'active',
                provider_store: 'app_store',
                start_date: new Date('2025-06-01T00:00:00.000Z'),
                end_date: new Date('2026-01-01T00:00:00.000Z'),
                original_purchase_at: new Date('2025-06-01T00:00:00.000Z'),
                will_renew: false,
              }),
          } as never,
          { find: () => chain([]) } as never,
          { find: () => chain([]) } as never,
        ),
        new MongoUserReadAdapter(users as never),
      );
    }

    function claims(users: Model<User>) {
      return new AdminMyCashbackClaimService(
        new MongoAdminMyCashbackClaimAdapter({} as never, users, {
          find: () => chain([]),
        } as never),
        {} as never,
        {} as never,
        {} as never,
        new MongoUserReadAdapter(users as never),
      );
    }

    function summary(users: Model<User>) {
      const aggregate = () => {
        const query = {
          option: () => query,
          exec: async () => [],
        };
        return query;
      };
      return new MemberSummaryService(
        new MongoUserReadAdapter(users as never),
        // #6402 Part 6: the money models sit behind the summary's port adapter.
        new MongoMemberSummaryAdapter(
          { aggregate } as never,
          { aggregate } as never,
        ),
      );
    }

    function activity(users: Model<User>) {
      return new MemberActivityService(
        // #6402 Part 7: the timeline's models sit behind its port's adapter.
        new MongoMemberActivityAdapter(
          users,
          {
            findById: (id: unknown) =>
              chain(String(id) === MCB ? { _id: id } : null),
          } as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
        ),
        {
          pageForMember: async (id: unknown) => ({
            member: id === null || id === undefined ? null : String(id),
          }),
        } as never,
        {} as never,
        {} as never,
        new MongoUserReadAdapter(users as never),
      );
    }

    const decline = { version: TERMS.version, contentSha256: SHA };
    const claimDto = {
      userId: FOUND,
      channel: 'email' as const,
      target: 'member@example.com',
    };
    const actor = { id: 'admin-1', label: 'Recorder' };

    it('01-legal-acceptance-found', () =>
      replay('01-legal-acceptance-found', () =>
        legal(userModel).acceptanceStatus(FOUND),
      ));

    it('02-legal-acceptance-missing', () =>
      replay('02-legal-acceptance-missing', () =>
        legal(userModel).acceptanceStatus(MISSING),
      ));

    it('03-legal-acceptance-invalid', () =>
      replay('03-legal-acceptance-invalid', () =>
        legal(userModel).acceptanceStatus(NOT_AN_ID),
      ));

    it('04-legal-acceptance-down', () =>
      replay('04-legal-acceptance-down', () =>
        legal(brokenUsers).acceptanceStatus(FOUND),
      ));

    it('05-legal-decline-found', () =>
      replay('05-legal-decline-found', () =>
        legal(userModel).declineTerms(FOUND, decline),
      ));

    it('06-legal-decline-missing', () =>
      replay('06-legal-decline-missing', () =>
        legal(userModel).declineTerms(MISSING, decline),
      ));

    it('07-legal-decline-invalid', () =>
      replay('07-legal-decline-invalid', () =>
        legal(userModel).declineTerms(NOT_AN_ID, decline),
      ));

    it('08-legal-decline-down', () =>
      replay('08-legal-decline-down', () =>
        legal(brokenUsers).declineTerms(FOUND, decline),
      ));

    it('09-quest-found', () =>
      replay('09-quest-found', () =>
        quest(userModel, new Types.ObjectId(FOUND)).prepare(
          questJob() as never,
        ),
      ));

    it('10-quest-missing', () =>
      replay('10-quest-missing', () =>
        quest(userModel, new Types.ObjectId(MISSING)).prepare(
          questJob() as never,
        ),
      ));

    it('11-quest-invalid', () =>
      replay('11-quest-invalid', () =>
        quest(userModel, NOT_AN_ID).prepare(questJob() as never),
      ));

    it('12-quest-down', () =>
      replay('12-quest-down', () =>
        quest(brokenUsers, new Types.ObjectId(FOUND)).prepare(
          questJob() as never,
        ),
      ));

    it('13-gogopass-found', () =>
      replay('13-gogopass-found', () =>
        passes(userModel).member(FOUND, HQ_ACCESS, NOW, { NODE_ENV: 'test' }),
      ));

    it('14-gogopass-missing', () =>
      replay('14-gogopass-missing', () =>
        passes(userModel).member(MISSING, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('15-gogopass-invalid', () =>
      replay('15-gogopass-invalid', () =>
        passes(userModel).member(NOT_AN_ID, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('16-gogopass-down', () =>
      replay('16-gogopass-down', () =>
        passes(brokenUsers).member(FOUND, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('17-claim-found', () =>
      replay('17-claim-found', () =>
        claims(userModel).requestClaim(actor, claimDto, HQ_ACCESS),
      ));

    it('18-claim-missing', () =>
      replay('18-claim-missing', () =>
        claims(userModel).requestClaim(
          actor,
          { ...claimDto, userId: MISSING },
          HQ_ACCESS,
        ),
      ));

    it('19-claim-invalid', () =>
      replay('19-claim-invalid', () =>
        claims(userModel).requestClaim(
          actor,
          { ...claimDto, userId: NOT_AN_ID },
          HQ_ACCESS,
        ),
      ));

    it('20-claim-down', () =>
      replay('20-claim-down', () =>
        claims(brokenUsers).requestClaim(actor, claimDto, HQ_ACCESS),
      ));

    it('21-summary-found', () =>
      replay('21-summary-found', () =>
        summary(userModel).getOne(FOUND, HQ_ACCESS),
      ));

    it('22-summary-missing', () =>
      replay('22-summary-missing', () =>
        summary(userModel).getOne(MISSING, HQ_ACCESS),
      ));

    it('23-summary-invalid', () =>
      replay('23-summary-invalid', () =>
        summary(userModel).getOne(NOT_AN_ID, HQ_ACCESS),
      ));

    it('24-summary-down', () =>
      replay('24-summary-down', () =>
        summary(brokenUsers).getOne(FOUND, HQ_ACCESS),
      ));

    it('25-activity-found', () =>
      replay('25-activity-found', () =>
        activity(userModel).billing(FOUND, { page: 1, limit: 20 }, HQ_ACCESS),
      ));

    it('26-activity-linked', () =>
      replay('26-activity-linked', () =>
        activity(userModel).billing(MCB, { page: 1, limit: 20 }, HQ_ACCESS),
      ));

    it('27-activity-missing', () =>
      replay('27-activity-missing', () =>
        activity(userModel).billing(MISSING, { page: 1, limit: 20 }, HQ_ACCESS),
      ));

    it('28-activity-invalid', () =>
      replay('28-activity-invalid', () =>
        activity(userModel).billing(
          NOT_AN_ID,
          { page: 1, limit: 20 },
          HQ_ACCESS,
        ),
      ));

    it('29-activity-down', () =>
      replay('29-activity-down', () =>
        activity(brokenUsers).billing(FOUND, { page: 1, limit: 20 }, HQ_ACCESS),
      ));
  },
);
