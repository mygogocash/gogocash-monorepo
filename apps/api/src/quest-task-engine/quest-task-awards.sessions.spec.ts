import { Types } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import {
  MERGE_FAMILY_LINK_PROJECTION,
  MERGED_LIST_PROJECTION,
} from 'src/user/merged-account';

import { MongoQuestTaskAwardsAdapter } from './quest-task-awards.mongo.adapter';
import type { AwardTx } from './quest-task-awards.port';

/**
 * #6921 fix round 1 (M2): every model call the adapter makes for a call in a
 * transaction sends that transaction's session. The MongoDB contract proves
 * it by its rollback answers; this spec holds it in PR CI, over model
 * stand-ins that record each call and answer what the helpers need.
 */
type Call = { model: string; method: string; args: unknown[] };

const SESSION = Object.defineProperty({ id: 'award-session' }, 'transaction', {
  value: { isActive: true },
  enumerable: false,
});
const MEMBER = new Types.ObjectId();
const IDENTITY = `quest:${new Types.ObjectId().toHexString()}:task:shop:user:${MEMBER.toHexString()}`;

function answerFor(model: string, method: string, args: unknown[]): unknown {
  if (method === 'updateOne') {
    return {
      matchedCount: 1,
      modifiedCount: 1,
      upsertedCount: 0,
      upsertedId: null,
    };
  }
  if (method === 'countDocuments') return 0;
  if (method === 'find' || method === 'distinct') return [];
  if (method === 'create') return [{}];
  if (model === 'point' && method === 'findOne') {
    // The ad-double reversal reads the double, then its own remove row.
    const filter = args[0] as { idempotency_key?: { $eq?: unknown } };
    const key = String(filter.idempotency_key?.$eq ?? '');
    return {
      user_id: MEMBER,
      conversion_id: 0,
      point: 30,
      type: key.endsWith(':compensation') ? 'remove' : 'add',
      action: 'quest_task_ad_double',
      idempotency_key: key,
    };
  }
  return null;
}

function standIn(model: string, calls: Call[]): unknown {
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method !== 'string' || method === 'then') return undefined;
        return (...args: unknown[]) => {
          calls.push({ model, method, args });
          const answer = answerFor(model, method, args);
          const query: Record<string, unknown> = {
            lean: () => query,
            sort: () => query,
            populate: () => query,
            select: () => query,
            then: (
              resolve: (value: unknown) => unknown,
              reject: (error: unknown) => unknown,
            ) => Promise.resolve(answer).then(resolve, reject),
          };
          return query;
        };
      },
    },
  );
}

function adapterOver(calls: Call[]): MongoQuestTaskAwardsAdapter {
  return new MongoQuestTaskAwardsAdapter(
    standIn('quest', calls) as never,
    standIn('user', calls) as never,
    standIn('membership', calls) as never,
    standIn('point', calls) as never,
    standIn('ingestion', calls) as never,
    standIn('progress', calls) as never,
    standIn('contribution', calls) as never,
    standIn('conversion', calls) as never,
    standIn('claim', calls) as never,
    standIn('brand', calls) as never,
  );
}

function sendsSession(call: Call): boolean {
  return call.args.some(
    (arg) =>
      arg !== null &&
      typeof arg === 'object' &&
      (arg as { session?: unknown }).session === SESSION,
  );
}

const CALLS: Array<
  [string, (port: MongoQuestTaskAwardsAdapter, tx: AwardTx) => Promise<unknown>]
> = [
  [
    'ingestionFindOne',
    (port, tx) =>
      port.ingestionFindOne({ source_type: 'a', source_event_id: 'b' }, tx),
  ],
  ['ingestionCreate', (port, tx) => port.ingestionCreate({ status: 'p' }, tx)],
  [
    'ingestionUpdateOne',
    (port, tx) =>
      port.ingestionUpdateOne({ _id: MEMBER }, { $set: { status: 'p' } }, tx),
  ],
  ['questFind', (port, tx) => port.questFind({ reward_model: 'task_v2' }, tx)],
  [
    'questUpdateOne',
    (port, tx) => port.questUpdateOne({ _id: MEMBER }, { $set: {} }, tx),
  ],
  ['questFindById', (port, tx) => port.questFindById(MEMBER, tx)],
  ['userFindById', (port, tx) => port.userFindById(MEMBER, null, tx, false)],
  [
    'userFindById, lean',
    (port, tx) =>
      port.userFindById(MEMBER, MERGE_FAMILY_LINK_PROJECTION, tx, true),
  ],
  [
    'userFindLean',
    (port, tx) =>
      port.userFindLean({ _id: { $in: [MEMBER] } }, MERGED_LIST_PROJECTION, tx),
  ],
  [
    'userUpdateOne',
    (port, tx) =>
      port.userUpdateOne(
        { _id: MEMBER, merged_into_user_id: null },
        { $inc: { quest_task_award_lock_seq: 1 } },
        tx,
      ),
  ],
  ['refuseMerged', (port, tx) => port.refuseMerged(MEMBER, tx)],
  ['mergeLinkLoader', (port, tx) => port.mergeLinkLoader(tx)(MEMBER)],
  ['progressFindOne', (port, tx) => port.progressFindOne({}, null, tx)],
  [
    'progressUpdateOne',
    (port, tx) => port.progressUpdateOne({}, { $set: {} }, tx, true),
  ],
  ['progressCount', (port, tx) => port.progressCount({}, tx)],
  [
    'progressDistinct',
    (port, tx) => port.progressDistinct('referee_user_id', {}, tx),
  ],
  [
    'membershipFindOne, empty',
    (port, tx) => port.membershipFindOne({}, tx, 'empty'),
  ],
  [
    'membershipFindOne, undefined',
    (port, tx) => port.membershipFindOne({}, tx, 'undefined'),
  ],
  ['conversionFindOne', (port, tx) => port.conversionFindOne({}, null, tx)],
  [
    'conversionUpdateOne',
    (port, tx) => port.conversionUpdateOne({}, { $set: {} }, tx, false),
  ],
  ['conversionCount', (port, tx) => port.conversionCount({}, tx)],
  [
    'contributionFindOne',
    (port, tx) => port.contributionFindOne({}, { _id: 1 }, tx),
  ],
  ['contributionCreate', (port, tx) => port.contributionCreate({}, tx)],
  [
    'pointUpdateOne',
    (port, tx) =>
      port.pointUpdateOne(
        { idempotency_key: 'k' },
        { $setOnInsert: { idempotency_key: 'k' } },
        tx,
        true,
      ),
  ],
  [
    'pointFindOne',
    (port, tx) => port.pointFindOne({ idempotency_key: 'k' }, null, tx),
  ],
  ['reverseAdDouble', (port, tx) => port.reverseAdDouble(IDENTITY, tx)],
  ['approvedClaims', (port, tx) => port.approvedClaims(MEMBER, tx)],
];

describe('MongoQuestTaskAwardsAdapter sends the transaction session (#6921 fix round 1, M2)', () => {
  it.each(CALLS)(
    '%s sends the session on every model call',
    async (_name, call) => {
      const calls: Call[] = [];
      await call(adapterOver(calls), mongoTokenFor(SESSION as never));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.filter((made) => !sendsSession(made))).toEqual([]);
    },
  );

  it('the ad-double reversal reads the double, writes its remove row and reads it back, all in the session', async () => {
    const calls: Call[] = [];
    await adapterOver(calls).reverseAdDouble(
      IDENTITY,
      mongoTokenFor(SESSION as never),
    );
    expect(
      calls.map((made) => `${made.model}.${made.method}:${sendsSession(made)}`),
    ).toEqual([
      'point.findOne:true',
      'point.updateOne:true',
      'point.findOne:true',
    ]);
  });
});
