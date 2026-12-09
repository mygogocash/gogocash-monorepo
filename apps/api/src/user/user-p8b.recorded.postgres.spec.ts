import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { StoredMediaService } from 'src/media/stored-media.service';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { PostgresQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.postgres.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { PostgresReferralAdapter } from './referral.postgres.adapter';
import { ReferralPort } from './referral.port';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  insertUserPgRow,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserAccountAdapter } from './user-account.postgres.adapter';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_AT = new Date('2026-12-05T05:00:00.000Z');
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-p8b');

const MEMBER = new Types.ObjectId('6399b8000000000000000001');
const INVITER = new Types.ObjectId('6399b8000000000000000002');
const DECOY = new Types.ObjectId('6399b8000000000000000003');
const CLAIM = new Types.ObjectId('6399b8000000000000000011');
const OUTBOX_EXISTING = new Types.ObjectId('6399b8000000000000000021');
const OUTBOX_DECOY = new Types.ObjectId('6399b8000000000000000022');
const FIXTURE_IDS = new Set(
  [MEMBER, INVITER, DECOY, CLAIM, OUTBOX_EXISTING, OUTBOX_DECOY].map((id) =>
    id.toHexString(),
  ),
);
const MEMBER_IDS = [MEMBER, INVITER, DECOY].map((id) => id.toHexString());

const SOURCE_TYPE = 'account_registration';
const recoveryEventId = (id: Types.ObjectId) =>
  `account:${id.toHexString()}:phone_verified:v1`;

function pinObjectIds(step: number): void {
  const ctor = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  ctor.PROCESS_UNIQUE = Uint8Array.from([0x63, 0x99, 0xb8, step & 0xff, 0x0b]);
  ctor.index = 0;
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (Array.isArray(value)) return Array.prototype.map.call(value, plain);
  if (value && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      const hex = bson.toHexString();
      return {
        $oid: FIXTURE_IDS.has(hex) ? hex : 'assigned-by-the-server',
      };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function stripMongooseVersion(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMongooseVersion);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__v') continue;
      out[k] = stripMongooseVersion(v);
    }
    return out;
  }
  return value;
}

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: plain(await run()) };
  } catch (error) {
    const err = error as { name?: string; message?: string; code?: unknown };
    return {
      threw: err.name ?? 'Error',
      message: err.message ?? '',
      code: err.code ?? null,
    };
  }
}

describePg(
  'user.service referral phone-verified recovery on PostgreSQL 19 (#6399 Part 8b / #6424)',
  () => {
    jest.setTimeout(180_000);
    let ctx: UserPgContext;
    let service: UserService;
    let bare: UserService;
    let refuseOutboxInsert = false;
    const replayed = new Set<string>();
    const logsSource = everyLogEffect();

    async function buildService(withOutboxPort: boolean): Promise<UserService> {
      const baseOutbox = new PostgresQuestOutboxAdapter(ctx.pool, ctx.schema);
      const outboxPort: QuestOutboxPort = {
        upsertIfAbsent: async (row) => {
          if (refuseOutboxInsert) {
            throw new Error('Document failed validation');
          }
          return baseOutbox.upsertIfAbsent(row);
        },
      } as unknown as QuestOutboxPort;

      const moduleRef = await Test.createTestingModule({
        providers: [
          UserService,
          { provide: StoredMediaService, useValue: {} },
          {
            provide: GoGoPassAccountLifecycleService,
            useValue: { prepareAnonymization: jest.fn() },
          },
          ...(withOutboxPort
            ? [{ provide: QuestOutboxPort, useValue: outboxPort }]
            : []),
          {
            provide: UserAccountPort,
            useValue: new PostgresUserAccountAdapter(ctx.pool, ctx.schema),
          },
          {
            provide: ReferralPort,
            useValue: new PostgresReferralAdapter(ctx.pool, ctx.schema),
          },
        ],
      }).compile();
      return moduleRef.get(UserService);
    }

    beforeAll(async () => {
      ctx = await startUserPg('user_p8b_pg');
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      service = await buildService(true);
      bare = await buildService(false);
    });

    afterAll(async () => {
      jest.useRealTimers();
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    async function empty(): Promise<void> {
      refuseOutboxInsert = false;
      await truncateUserPgTables(ctx, [
        'referralclaims',
        'quest_outbox',
        'users',
      ]);
    }

    async function seed(
      member: { referred_by?: string | null } = {
        referred_by: INVITER.toHexString(),
      },
    ): Promise<void> {
      await insertUserPgRow(ctx, {
        id: DECOY,
        idFirebase: 'firebase-p8b-decoy',
        email: 'decoy.p8b@example.test',
        username: 'decoy_p8b',
        country: 'TH',
        market: 'TH',
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
      await ctx.db.execute(
        pgSql`UPDATE ${pgTable('users', ctx.schema)} SET referred_by = ${INVITER.toHexString()} WHERE id = ${hexOf(DECOY)}`,
      );
      await insertUserPgRow(ctx, {
        id: INVITER,
        idFirebase: 'firebase-p8b-inviter',
        email: 'inviter.p8b@example.test',
        username: 'inviter_p8b',
        country: 'TH',
        market: 'TH',
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
      await insertUserPgRow(ctx, {
        id: MEMBER,
        idFirebase: 'firebase-p8b-member',
        email: 'member.p8b@example.test',
        username: 'member_p8b',
        country: 'TH',
        market: 'TH',
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
      if (member.referred_by) {
        await ctx.db.execute(
          pgSql`UPDATE ${pgTable('users', ctx.schema)} SET referred_by = ${member.referred_by} WHERE id = ${hexOf(MEMBER)}`,
        );
      }

      await ctx.db.execute(
        pgSql`INSERT INTO ${pgTable('quest_outbox', ctx.schema)} (
          id, source_type, source_event_id, aggregate_id, event_type,
          transition_version, occurred_at, payload, status, attempts,
          available_at, created_at, updated_at
        ) VALUES (
          ${hexOf(OUTBOX_DECOY)},
          ${SOURCE_TYPE},
          ${recoveryEventId(DECOY)},
          ${hexOf(DECOY)},
          'phone_verified',
          1,
          ${RECORDED_AT},
          ${JSON.stringify({
            user_id: DECOY.toHexString(),
            referrer_id: INVITER.toHexString(),
            base_referral_reconciliation_required: true,
          })}::jsonb,
          'pending',
          0,
          ${RECORDED_AT},
          ${RECORDED_AT},
          ${RECORDED_AT}
        )`,
      );
    }

    function itStep(
      file: string,
      title: string,
      args: Record<string, unknown>,
      run: () => Promise<unknown>,
      prepare: () => Promise<void>,
    ): void {
      const step = Number(file.split('-', 1)[0]);
      it(`${file} ${title}`, async () => {
        replayed.add(`${file}.json`);
        jest.setSystemTime(RECORDED_AT);
        pinObjectIds(step);
        await empty();
        await prepare();
        await logsSource.begin();
        pinObjectIds(step);
        const actualOutput = JSON.parse(JSON.stringify(await settled(run)));
        await logsSource.end();

        const recorded = readRecordedJson<{
          call: unknown;
          output: unknown;
        }>(RECORDED_DIR, file);
        expect({
          service: 'UserService',
          method: 'claimVerifiedPhone',
          args: JSON.parse(JSON.stringify(args)),
        }).toStrictEqual(recorded.call);
        expect(stripMongooseVersion(actualOutput)).toStrictEqual(
          stripMongooseVersion(recorded.output),
        );
      });
    }

    const referred = {
      id: MEMBER.toHexString(),
      referredBy: INVITER.toHexString(),
      questOutboxPort: 'absent',
    };

    itStep(
      '01-fallback-inserts-the-recovery-row',
      'upserts one recovery row for a referred member',
      { ...referred, phone: '+66800000081', questOutboxModel: 'present' },
      () => service.claimVerifiedPhone(MEMBER, '+66800000081'),
      () => seed(),
    );

    itStep(
      '02-fallback-leaves-an-existing-row-unchanged',
      'an upsert onto a stored row under the same key leaves it as it was and logs nothing',
      { ...referred, phone: '+66800000082', questOutboxModel: 'present' },
      () => service.claimVerifiedPhone(MEMBER, '+66800000082'),
      async () => {
        await seed();
        const existingAt = new Date('2026-11-20T05:00:00.000Z');
        const completedAt = new Date('2026-11-20T05:01:00.000Z');
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('quest_outbox', ctx.schema)} (
            id, source_type, source_event_id, aggregate_id, event_type,
            transition_version, occurred_at, payload, status, attempts,
            available_at, completed_at, created_at, updated_at
          ) VALUES (
            ${hexOf(OUTBOX_EXISTING)},
            ${SOURCE_TYPE},
            ${recoveryEventId(MEMBER)},
            ${hexOf(MEMBER)},
            'phone_verified',
            1,
            ${existingAt},
            ${JSON.stringify({
              user_id: MEMBER.toHexString(),
              referrer_id: INVITER.toHexString(),
              stored_before: 'the earlier recovery',
            })}::jsonb,
            'completed',
            1,
            ${existingAt},
            ${completedAt},
            ${existingAt},
            ${existingAt}
          )`,
        );
      },
    );

    itStep(
      '03-fallback-refused-write-is-logged-and-the-claim-lands',
      'a store refusal of the upsert is logged and the phone claim still answers',
      {
        ...referred,
        phone: '+66800000083',
        questOutboxModel: 'present',
        outboxValidator: 'refuses every insert',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000083'),
      async () => {
        await seed();
        refuseOutboxInsert = true;
      },
    );

    itStep(
      '04-member-without-an-inviter-queues-nothing',
      'a member with no referred_by sends no claim read and no outbox command',
      {
        id: MEMBER.toHexString(),
        phone: '+66800000084',
        questOutboxPort: 'absent',
        questOutboxModel: 'present',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000084'),
      () => seed({ referred_by: null }),
    );

    itStep(
      '05-credit-resting-on-the-inviter-word-queues-nothing',
      'an approved automatic claim resting on the inviter report holds the recovery',
      {
        ...referred,
        phone: '+66800000085',
        questOutboxModel: 'present',
        claim: 'approved, decided_by auto, evidence inviter_reported',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000085'),
      async () => {
        await seed();
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('referralclaims', ctx.schema)} (
            id, claimant_id, inviter_id, named_by, evidence, status, decided_by, decided_at
          ) VALUES (
            ${hexOf(CLAIM)},
            ${hexOf(MEMBER)},
            ${hexOf(INVITER)},
            'user_id',
            'inviter_reported',
            'approved',
            'auto',
            ${RECORDED_AT}
          )`,
        );
      },
    );

    itStep(
      '06-own-id-as-inviter-queues-nothing',
      'a member whose referred_by is their own id queues nothing',
      {
        id: MEMBER.toHexString(),
        referredBy: MEMBER.toHexString(),
        phone: '+66800000086',
        questOutboxPort: 'absent',
        questOutboxModel: 'present',
      },
      () => service.claimVerifiedPhone(MEMBER, '+66800000086'),
      () => seed({ referred_by: MEMBER.toHexString() }),
    );

    itStep(
      '07-no-model-and-no-port-queues-nothing',
      'a service with neither the model nor the port claims the phone and queues nothing',
      { ...referred, phone: '+66800000087', questOutboxModel: 'absent' },
      () => bare.claimVerifiedPhone(MEMBER, '+66800000087'),
      () => seed(),
    );

    it('no recorded log line carries a full member id', () => {
      expect(existsSync(RECORDED_DIR)).toBe(true);
      for (const file of readdirSync(RECORDED_DIR).filter((name) =>
        name.endsWith('.json'),
      )) {
        const data = JSON.parse(
          readFileSync(path.join(RECORDED_DIR, file), 'utf8'),
        ) as { effects: { logs?: unknown[] } };
        const logs = JSON.stringify(data.effects.logs ?? []);
        for (const id of MEMBER_IDS) {
          expect({ file, id, inLogs: logs.includes(id) }).toEqual({
            file,
            id,
            inLogs: false,
          });
        }
      }
    });
  },
);
