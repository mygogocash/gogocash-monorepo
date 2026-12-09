import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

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
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import {
  assertAllRecordedStepsReplayed,
  insertUserPgRow,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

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

function thrown(
  error: unknown,
): { ok: false; status?: number } & Record<string, unknown> {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: typeof response === 'string' ? response : jsonReady(response),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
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

describePg(
  'User reader outputs and reads on PostgreSQL 19, part 0b (#6399 / #6424)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    let savedMode: string | undefined;
    let savedQuestIds: string | undefined;
    const replayed = new Set<string>();

    beforeAll(async () => {
      savedMode = process.env.QUEST_PROVISIONAL_SCORE_MODE;
      savedQuestIds = process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
      process.env.QUEST_PROVISIONAL_SCORE_MODE = 'shadow';
      process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = QUEST;
      ctx = await startUserPg('user_read_0b_pg');
    });

    afterAll(async () => {
      if (savedMode === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_MODE;
      } else process.env.QUEST_PROVISIONAL_SCORE_MODE = savedMode;
      if (savedQuestIds === undefined) {
        delete process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS;
      } else process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = savedQuestIds;
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    beforeEach(async () => {
      await truncateUserPgTables(ctx, ['user_mycashback_links', 'users']);
      await insertUserPgRow(ctx, {
        id: FOUND,
        email: 'secret@example.com',
        username: 'recorded-member',
        mobile: '0800000000',
        market: 'TH',
        termsVersionAccepted: TERMS.version,
        termsContentSha256Accepted: SHA,
        termsAcceptedAt: new Date('2026-08-02T00:00:00.000Z'),
        ageAttestedAt: new Date('2026-07-01T00:00:00.000Z'),
        createdAt: JOINED,
        disabled: false,
        walletFrozen: false,
        membershipTier: 'gogopass',
        emailVerified: true,
        verifiedPhoneE164: PHONE,
        mycashbackLinkedIds: [],
        country: 'TH',
        deletionRequestedAt: null,
        anonymizedAt: null,
      });
      await insertUserPgRow(ctx, {
        id: LINKED,
        email: `${LINKED}@example.com`,
        market: 'VN',
        username: 'linked-member',
        createdAt: JOINED,
        mycashbackLinkedIds: [MCB],
        country: 'VN',
        disabled: false,
        anonymizedAt: null,
        deletionRequestedAt: null,
      });
    });

    const livePort = () => new PostgresUserReadAdapter(ctx.pool, ctx.schema);
    const downPort = () =>
      new PostgresUserReadAdapter(ctx.pool, 'missing_schema_down');

    async function replay(name: string, body: () => Promise<unknown>) {
      replayed.add(`${name}.json`);
      let output: { ok: boolean; status?: number } & Record<string, unknown>;
      try {
        output = { ok: true, value: jsonReady(await body()) };
      } catch (error) {
        output = thrown(error);
      }
      const recorded = readRecordedJson<{
        output: { ok: boolean; status?: number } & Record<string, unknown>;
      }>(RECORDED_DIR, name);
      if (
        recorded.output.ok === false &&
        recorded.output.status === undefined
      ) {
        expect(output.ok).toBe(false);
        expect(output.status).toBeUndefined();
      } else {
        expect(output).toStrictEqual(recorded.output);
      }
    }

    function legal(userPort: PostgresUserReadAdapter) {
      return new LegalDocumentService(
        {} as never,
        userPort,
        new MongoLegalDocumentsAdapter(
          {} as never,
          { findOne: () => chain(TERMS) } as never,
          {} as never,
          {} as never,
          { create: async () => [] } as never,
        ),
      );
    }

    function quest(userPort: PostgresUserReadAdapter, userId: unknown) {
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
        {} as never,
        {} as never,
        { findOne: () => chain(null) } as never,
        {} as never,
        {} as never,
        { sourcePayloadHash: () => PAYLOAD_HASH } as never,
        userPort,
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

    function passes(userPort: PostgresUserReadAdapter) {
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
        userPort,
      );
    }

    function claims(userPort: PostgresUserReadAdapter) {
      return new AdminMyCashbackClaimService(
        new MongoAdminMyCashbackClaimAdapter(
          {} as never,
          {} as never,
          {
            find: () => chain([]),
          } as never,
        ),
        {} as never,
        {} as never,
        {} as never,
        userPort,
      );
    }

    function summary(userPort: PostgresUserReadAdapter) {
      const aggregate = () => {
        const query = {
          option: () => query,
          exec: async () => [],
        };
        return query;
      };
      return new MemberSummaryService(
        userPort,
        new MongoMemberSummaryAdapter(
          { aggregate } as never,
          { aggregate } as never,
        ),
      );
    }

    function activity(userPort: PostgresUserReadAdapter) {
      return new MemberActivityService(
        new MongoMemberActivityAdapter(
          {} as never,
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
        userPort,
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
        legal(livePort()).acceptanceStatus(FOUND),
      ));

    it('02-legal-acceptance-missing', () =>
      replay('02-legal-acceptance-missing', () =>
        legal(livePort()).acceptanceStatus(MISSING),
      ));

    it('03-legal-acceptance-invalid', () =>
      replay('03-legal-acceptance-invalid', () =>
        legal(livePort()).acceptanceStatus(NOT_AN_ID),
      ));

    it('04-legal-acceptance-down', () =>
      replay('04-legal-acceptance-down', () =>
        legal(downPort()).acceptanceStatus(FOUND),
      ));

    it('05-legal-decline-found', () =>
      replay('05-legal-decline-found', () =>
        legal(livePort()).declineTerms(FOUND, decline),
      ));

    it('06-legal-decline-missing', () =>
      replay('06-legal-decline-missing', () =>
        legal(livePort()).declineTerms(MISSING, decline),
      ));

    it('07-legal-decline-invalid', () =>
      replay('07-legal-decline-invalid', () =>
        legal(livePort()).declineTerms(NOT_AN_ID, decline),
      ));

    it('08-legal-decline-down', () =>
      replay('08-legal-decline-down', () =>
        legal(downPort()).declineTerms(FOUND, decline),
      ));

    it('09-quest-found', () =>
      replay('09-quest-found', () =>
        quest(livePort(), new Types.ObjectId(FOUND)).prepare(
          questJob() as never,
        ),
      ));

    it('10-quest-missing', () =>
      replay('10-quest-missing', () =>
        quest(livePort(), new Types.ObjectId(MISSING)).prepare(
          questJob() as never,
        ),
      ));

    it('11-quest-invalid', () =>
      replay('11-quest-invalid', () =>
        quest(livePort(), NOT_AN_ID).prepare(questJob() as never),
      ));

    it('12-quest-down', () =>
      replay('12-quest-down', () =>
        quest(downPort(), new Types.ObjectId(FOUND)).prepare(
          questJob() as never,
        ),
      ));

    it('13-gogopass-found', () =>
      replay('13-gogopass-found', () =>
        passes(livePort()).member(FOUND, HQ_ACCESS, NOW, { NODE_ENV: 'test' }),
      ));

    it('14-gogopass-missing', () =>
      replay('14-gogopass-missing', () =>
        passes(livePort()).member(MISSING, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('15-gogopass-invalid', () =>
      replay('15-gogopass-invalid', () =>
        passes(livePort()).member(NOT_AN_ID, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('16-gogopass-down', () =>
      replay('16-gogopass-down', () =>
        passes(downPort()).member(FOUND, HQ_ACCESS, NOW, {
          NODE_ENV: 'test',
        }),
      ));

    it('17-claim-found', () =>
      replay('17-claim-found', () =>
        claims(livePort()).requestClaim(actor, claimDto, HQ_ACCESS),
      ));

    it('18-claim-missing', () =>
      replay('18-claim-missing', () =>
        claims(livePort()).requestClaim(
          actor,
          { ...claimDto, userId: MISSING },
          HQ_ACCESS,
        ),
      ));

    it('19-claim-invalid', () =>
      replay('19-claim-invalid', () =>
        claims(livePort()).requestClaim(
          actor,
          { ...claimDto, userId: NOT_AN_ID },
          HQ_ACCESS,
        ),
      ));

    it('20-claim-down', () =>
      replay('20-claim-down', () =>
        claims(downPort()).requestClaim(actor, claimDto, HQ_ACCESS),
      ));

    it('21-summary-found', () =>
      replay('21-summary-found', () =>
        summary(livePort()).getOne(FOUND, HQ_ACCESS),
      ));

    it('22-summary-missing', () =>
      replay('22-summary-missing', () =>
        summary(livePort()).getOne(MISSING, HQ_ACCESS),
      ));

    it('23-summary-invalid', () =>
      replay('23-summary-invalid', () =>
        summary(livePort()).getOne(NOT_AN_ID, HQ_ACCESS),
      ));

    it('24-summary-down', () =>
      replay('24-summary-down', () =>
        summary(downPort()).getOne(FOUND, HQ_ACCESS),
      ));

    it('25-activity-found', () =>
      replay('25-activity-found', () =>
        activity(livePort()).billing(FOUND, { page: 1, limit: 20 }, HQ_ACCESS),
      ));

    it('26-activity-linked', () =>
      replay('26-activity-linked', () =>
        activity(livePort()).billing(MCB, { page: 1, limit: 20 }, HQ_ACCESS),
      ));

    it('27-activity-missing', () =>
      replay('27-activity-missing', () =>
        activity(livePort()).billing(
          MISSING,
          { page: 1, limit: 20 },
          HQ_ACCESS,
        ),
      ));

    it('28-activity-invalid', () =>
      replay('28-activity-invalid', () =>
        activity(livePort()).billing(
          NOT_AN_ID,
          { page: 1, limit: 20 },
          HQ_ACCESS,
        ),
      ));

    it('29-activity-down', () =>
      replay('29-activity-down', () =>
        activity(downPort()).billing(FOUND, { page: 1, limit: 20 }, HQ_ACCESS),
      ));
  },
);
