import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreEnginePort } from './quest-provisional-score.engine.port';
import { QuestProvisionalScoreModule } from './quest-provisional-score.module';
import { QuestProvisionalScorePointRefresh } from './quest-provisional-score.point-refresh';
import { QuestProvisionalScoreService } from './quest-provisional-score.service';
import { QuestConversionScoreEvent } from './schemas/quest-conversion-score-event.schema';
import { QuestConversionScoreState } from './schemas/quest-conversion-score-state.schema';
import { QuestProvisionalScoreJob } from './schemas/quest-provisional-score-job.schema';
import { QuestProvisionalScoreLease } from './schemas/quest-provisional-score-lease.schema';
import { QuestUserScoreProjection } from './schemas/quest-user-score-projection.schema';

/**
 * QuestProvisionalScoreModule as Nest builds it (#6929 review H1 and L2).
 * Every model token is a stub that answers with its model's name and logs
 * each call with the session it carried. The connection is a stub whose
 * sessions run the transaction callback once.
 */

const MODEL_NAMES = [
  Quest.name,
  Conversion.name,
  Point.name,
  Offer.name,
  User.name,
  QuestConversionScoreEvent.name,
  QuestConversionScoreState.name,
  QuestUserScoreProjection.name,
  QuestProvisionalScoreJob.name,
  QuestProvisionalScoreLease.name,
];

const QUEST = new Types.ObjectId('64b1000000000000000000a1');
const MEMBER = new Types.ObjectId('64b1000000000000000000b1');
const POINT = new Types.ObjectId('64b1000000000000000000d1');
const POINT_AT = new Date('2026-06-01T00:00:00.000Z');
const ACCEPTED_AT = new Date('2026-06-01T00:05:00.000Z');

const CONFIG = {
  policy: 'tracked_pending_v1',
  state: 'live',
  projection_version: 1,
  window_start_at: new Date('2026-01-01T00:00:00.000Z'),
  window_end_exclusive_at: new Date('2099-01-01T00:00:00.000Z'),
  arrival_grace_end_at: new Date('2099-02-01T00:00:00.000Z'),
  frozen_at: null,
  economics_epoch: 1,
};

type Call = {
  model: string;
  method: string;
  filter?: unknown;
  update?: unknown;
  select?: string;
  session: string;
};

type Answer = (method: string, filter: unknown) => unknown;

function sessionName(options: unknown): string {
  const session = (options as { session?: { name?: string } } | undefined)
    ?.session;
  return session?.name ?? 'none';
}

/** A model stub: each call is logged, and `answer` decides what it reads. */
function recordingModel(name: string, calls: Call[], answer: Answer) {
  const query = (call: Call, value: unknown) => {
    const chain = {
      select: (fields: string) => {
        call.select = fields;
        return chain;
      },
      sort: () => chain,
      limit: () => chain,
      lean: () => Promise.resolve(value),
      then: (
        resolve: (value: unknown) => unknown,
        reject?: (error: unknown) => unknown,
      ) => Promise.resolve(value).then(resolve, reject),
    };
    return chain;
  };
  const read =
    (method: string) =>
    (filter?: unknown, _projection?: unknown, options?: unknown) => {
      const call: Call = {
        model: name,
        method,
        filter,
        session: sessionName(options),
      };
      calls.push(call);
      return query(call, answer(method, filter));
    };
  return {
    find: read('find'),
    findById: read('findById'),
    findOne: read('findOne'),
    findOneAndUpdate: async (
      filter: unknown,
      update: unknown,
      options?: unknown,
    ) => {
      calls.push({
        model: name,
        method: 'findOneAndUpdate',
        filter,
        update,
        session: sessionName(options),
      });
      return answer('findOneAndUpdate', filter);
    },
    updateOne: async (filter: unknown, _update: unknown, options?: unknown) => {
      calls.push({
        model: name,
        method: 'updateOne',
        filter,
        session: sessionName(options),
      });
      return { matchedCount: 1 };
    },
    create: async (docs: unknown[], options?: unknown) => {
      calls.push({
        model: name,
        method: 'create',
        session: sessionName(options),
      });
      return docs;
    },
    collection: {
      countDocuments: async (filter: unknown, options?: unknown) => {
        calls.push({
          model: name,
          method: 'countDocuments',
          filter,
          session: sessionName(options),
        });
        return 0;
      },
    },
  };
}

type StubSession = {
  name: string;
  ended: number;
  withTransaction: (fn: () => Promise<unknown>) => Promise<void>;
  endSession: () => Promise<void>;
};

async function buildModule(
  answers: Record<string, Answer>,
): Promise<{
  moduleRef: TestingModule;
  calls: Call[];
  sessions: StubSession[];
}> {
  const calls: Call[] = [];
  const sessions: StubSession[] = [];
  const connection = {
    close: async () => undefined,
    startSession: async () => {
      const session: StubSession = {
        name: `port-session-${sessions.length + 1}`,
        ended: 0,
        withTransaction: async (fn) => {
          await fn();
        },
        endSession: async () => {
          session.ended += 1;
        },
      };
      sessions.push(session);
      return session;
    },
  };
  let builder = Test.createTestingModule({
    imports: [
      MongooseModule.forRoot('mongodb://127.0.0.1:27017/unused', {
        autoCreate: false,
        autoIndex: false,
      }),
      QuestProvisionalScoreModule,
    ],
  })
    .overrideProvider(getConnectionToken())
    .useValue(connection);
  for (const name of MODEL_NAMES) {
    const answer =
      answers[name] ?? ((method) => (method === 'find' ? [] : null));
    builder = builder
      .overrideProvider(getModelToken(name))
      .useValue(recordingModel(name, calls, answer));
  }
  return { moduleRef: await builder.compile(), calls, sessions };
}

/** A port read's answer, or the reason it refused, as a value. */
function answerOf(read: () => Promise<unknown>): Promise<unknown> {
  return Promise.resolve()
    .then(read)
    .catch((error: Error) => `refused: ${error.message}`);
}

describe('QuestProvisionalScoreModule wiring (#6929 review H1, L2)', () => {
  const saved = {
    mode: process.env.QUEST_PROVISIONAL_SCORE_MODE,
    consumer: process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED,
    ids: process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS,
  };

  afterEach(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('QUEST_PROVISIONAL_SCORE_MODE', saved.mode);
    restore('QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED', saved.consumer);
    restore('QUEST_PROVISIONAL_SCORE_QUEST_IDS', saved.ids);
  });

  it('builds the score service and the scanner on the module engine and transaction port', async () => {
    const answers = Object.fromEntries(
      MODEL_NAMES.map((name) => [
        name,
        ((method) => (method === 'find' ? [name] : { model: name })) as Answer,
      ]),
    );
    const { moduleRef } = await buildModule(answers);
    try {
      const service = moduleRef.get(QuestProvisionalScoreService);
      const wired = service as unknown as {
        engine: QuestProvisionalScoreEnginePort;
        transactions: unknown;
      };
      const engine = wired.engine;
      const id = new Types.ObjectId('64b1000000000000000000f1');
      expect({
        quest: await answerOf(() => engine.findQuestById(id)),
        conversion: await answerOf(() => engine.findConversionById(id)),
        point: await answerOf(() => engine.findPointById(id)),
        offers: await answerOf(() => engine.findOffers({})),
        event: await answerOf(() => engine.findEvent({})),
        state: await answerOf(() => engine.findState({})),
        projection: await answerOf(() => engine.findProjection({})),
        lease: await answerOf(() =>
          engine.acquirePointGapLease('k', ACCEPTED_AT, 'owner', ACCEPTED_AT),
        ),
      }).toEqual({
        quest: { model: Quest.name },
        conversion: { model: Conversion.name },
        point: { model: Point.name },
        offers: [Offer.name],
        event: { model: QuestConversionScoreEvent.name },
        state: { model: QuestConversionScoreState.name },
        projection: { model: QuestUserScoreProjection.name },
        lease: { model: QuestProvisionalScoreLease.name },
      });
      expect(engine).toBe(moduleRef.get(QuestProvisionalScoreEnginePort));
      expect(wired.transactions).toBeInstanceOf(MongoTransactionAdapter);
      expect(wired.transactions).toBe(moduleRef.get(TransactionPort));

      const scanner = moduleRef.get(QuestProvisionalScorePointRefresh);
      const scannerFields = scanner as unknown as {
        engine: unknown;
        scoreService: unknown;
      };
      expect(scannerFields.engine).toBe(engine);
      expect(scannerFields.scoreService).toBe(service);
    } finally {
      await moduleRef.close();
    }
  });

  it('a point refresh through the Nest-built service runs on the transaction port session', async () => {
    process.env.QUEST_PROVISIONAL_SCORE_MODE = 'live';
    process.env.QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED = 'true';
    process.env.QUEST_PROVISIONAL_SCORE_QUEST_IDS = QUEST.toHexString();
    const quest = { _id: QUEST, provisional_scoring: CONFIG, tasks: [] };
    const referral = {
      _id: POINT,
      user_id: MEMBER,
      point: 5,
      action: 'referral',
      type: 'add',
      createdAt: POINT_AT,
      updatedAt: POINT_AT,
      idempotency_key: `referral:add:${POINT.toHexString()}`,
    };
    const activeState = {
      frozen_score: 120,
      merchant_id: 8,
      source_payload_hash: 'a'.repeat(64),
    };
    const { moduleRef, calls, sessions } = await buildModule({
      [Point.name]: (method, filter) => {
        if (method === 'findById') return referral;
        const isReferralRead = Array.isArray((filter as { $or?: unknown }).$or);
        return isReferralRead ? [referral] : [];
      },
      [Quest.name]: (method) => (method === 'find' ? [quest] : quest),
      [QuestConversionScoreState.name]: (method) =>
        method === 'find' ? [activeState] : null,
      [Offer.name]: (method) =>
        method === 'find' ? [{ merchant_id: 8, extra_point: 3 }] : null,
      [QuestUserScoreProjection.name]: (method, filter) =>
        method === 'findOneAndUpdate'
          ? { ...(filter as object), score: 'stored' }
          : null,
    });
    try {
      const service = moduleRef.get(QuestProvisionalScoreService);
      expect(
        await service.refreshPointDerivedProjection(POINT, ACCEPTED_AT),
      ).toBe(1);

      expect(sessions).toHaveLength(1);
      expect(sessions[0]?.ended).toBe(1);
      expect(
        calls.map((call) => `${call.model}.${call.method} ${call.session}`),
      ).toEqual([
        `${Point.name}.findById none`,
        `${Quest.name}.find none`,
        `${Point.name}.findById port-session-1`,
        `${Quest.name}.findById port-session-1`,
        `${QuestConversionScoreState.name}.find port-session-1`,
        `${Offer.name}.find port-session-1`,
        `${Point.name}.find port-session-1`,
        `${Point.name}.find port-session-1`,
        `${QuestUserScoreProjection.name}.findOneAndUpdate port-session-1`,
      ]);
      const upsert = calls.find((call) => call.method === 'findOneAndUpdate');
      expect(upsert?.filter).toEqual({
        quest_id: QUEST,
        user_id: MEMBER,
        projection_version: 1,
      });
      const update = upsert?.update as {
        $set: Record<string, unknown>;
        $setOnInsert: Record<string, unknown>;
      };
      // 120 frozen + 3 from merchant 8's offer + 5 referral. 123 is under
      // 300, so there is no threshold bonus.
      expect({
        conversion_points: update.$set.conversion_points,
        merchant_bonus_points: update.$set.merchant_bonus_points,
        threshold_bonus_points: update.$set.threshold_bonus_points,
        referral_points: update.$set.referral_points,
        social_points: update.$set.social_points,
        score: update.$set.score,
        active_merchant_ids: update.$set.active_merchant_ids,
        projected_at: update.$set.projected_at,
      }).toEqual({
        conversion_points: 120,
        merchant_bonus_points: 3,
        threshold_bonus_points: 0,
        referral_points: 5,
        social_points: 0,
        score: 128,
        active_merchant_ids: [8],
        projected_at: ACCEPTED_AT,
      });
      expect(update.$setOnInsert).toEqual({
        quest_id: QUEST,
        user_id: MEMBER,
        projection_version: 1,
      });
    } finally {
      await moduleRef.close();
    }
  });
});
