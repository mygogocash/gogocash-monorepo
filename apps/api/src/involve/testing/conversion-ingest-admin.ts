import type { ClientSession, Connection } from 'mongoose';

import {
  ENV_KEYS,
  OTHER,
  PURCHASE,
  USER,
  caught,
  oid,
  stamp,
  tag,
  useIngestRig,
  type Env,
  type Fail,
  type Rival,
  type Row,
  type ServiceKind,
  type World,
} from './conversion-ingest-recording';

/**
 * What the admin recorded suites of the conversion ingest share (#6466 Part 3):
 * the release, the keep and the keep note, the claim attach and the held click
 * proofs. It sits on the harness the postback and pull suites use
 * (`./conversion-ingest-recording.ts`) and adds only what an admin path needs:
 * the step runner, the held orders as the real service stores them, a decoy
 * neighbour for each, and the transaction an admin service opens around a write.
 *
 * `useAdminRig` is called inside a `describe`, once per spec.
 */

/** An Involve order as the pull reads it: the member tagged, the offer minted. */
export const p = (over: Row = {}): Row => ({
  conversion_id: 7001,
  offer_id: 10,
  merchant_id: 77,
  offer_name: 'Synthetic Shop',
  datetime_conversion: PURCHASE,
  conversion_status: 'pending',
  currency: 'THB',
  sale_amount: 1250.5,
  payout: 37.55,
  aff_sub1: tag(USER),
  ...over,
});

/**
 * Involve sends zone-less local stamps; the row names the instant and the call
 * sends the stamp built from it, so no recording depends on the time zone.
 */
export const wireRow = (row: Row): Row => ({
  ...row,
  ...(row.datetime_conversion instanceof Date
    ? { datetime_conversion: stamp(row.datetime_conversion) }
    : {}),
});

/** What a step may set. */
export type AdminOptions = {
  /** The writer: the legacy one (production today), the task-v2 one, or none. */
  kind?: ServiceKind;
  env?: Env;
  /** The world the step starts from. */
  world?: World;
  /** Stored state made before the step, through the real service. */
  stage?: () => Promise<void>;
  /** One store call that fails, as a one-shot rejection before the driver. */
  fail?: Fail;
  /** A rival writer that acts just before one store call. */
  rival?: Rival;
  /** What the provisional-score queue does during the step. */
  score?: 'on' | 'off' | 'fails';
  /**
   * Words for the recorded call when a failure or a rival is injected, so the
   * file says it itself: an injected failure sends no command of its own.
   */
  injected?: string;
};

/** The stand-in call lists every step records; a spec may add more. */
const BASE_CALL_KEYS = [
  'analytics',
  'notifications',
  'provisionalScore',
  'sponsorAttribution',
  'trackingTaps',
  'partnerNotices',
  'rejectionReasons',
  'revisionFence',
  'durableJournalRequired',
  'assertReady',
  'enabledForIngestion',
  'fx',
  'adminActivity',
] as const;

// ------------------------------------------------------------------ rivals

/** A time the rivals' writes use, later than the clock of any step. */
export const RIVAL_AT = new Date('2026-11-17T07:30:00.000Z');

/**
 * The store call a rival acts before to race a lifecycle write: the guarded
 * write of the order, in both writers.
 */
export const firstWrite: Pick<Rival, 'collection' | 'op'> = {
  collection: 'conversions',
  op: 'findOneAndUpdate',
};

/** A rival that sets fields on order 7001 through the second connection. */
export const rivalSets =
  (fields: Row): Rival['act'] =>
  async (side: Connection) => {
    await side
      .collection('conversions')
      .updateOne({ conversion_id: 7001 }, { $set: fields });
  };

/** A rival that deletes order 7001 through the second connection. */
export const rivalDeletes: Rival['act'] = async (side: Connection) => {
  await side.collection('conversions').deleteOne({ conversion_id: 7001 });
};

/**
 * A writer that keeps on writing: each call moves `updatedAt` to a time the
 * row has not had, so every guarded try of the update guard finds the row
 * moved on. A rival that wrote one value every time would race only once.
 */
export const touching = (): Rival => {
  let n = 0;
  return {
    ...firstWrite,
    act: async (side: Connection) => {
      n += 1;
      await side.collection('conversions').updateOne(
        { conversion_id: 7001 },
        {
          $set: { updatedAt: new Date(RIVAL_AT.getTime() + n * 60_000) },
        },
      );
    },
  };
};

/** An approved order of another member that already holds a merchant order. */
export const orderHeldByAnother = (orderId: string): Row => ({
  // Fixed, so the seeded row sorts before the row the step stores.
  _id: oid('e1', 1),
  conversion_id: 6998,
  source: 'involve',
  offer_id: 10,
  merchant_id: 77,
  user_id: OTHER,
  aff_sub1: tag(OTHER),
  conversion_status: 'approved',
  adv_sub2: orderId,
  currency: 'THB',
  payout: 12,
  sale_amount: 400,
  datetime_conversion: new Date('2026-11-15T05:00:00.000Z'),
  createdAt: new Date('2026-11-15T05:00:00.000Z'),
  updatedAt: new Date('2026-11-15T05:00:00.000Z'),
});

export function useAdminRig(options: {
  recordedDir: string;
  databasePrefix: string;
  baseMongoUri: string;
  /** The exchange-rate stand-in the spec's `jest.mock('src/utils/helper')` calls. */
  fxToUsd: jest.Mock;
  /** More stand-in call lists, after the shared ones. */
  callKeys?: readonly string[];
}) {
  let fxRate: number | null = 0.74;
  let scoreQueue: 'on' | 'off' | 'fails' = 'on';

  const rig = useIngestRig({
    recordedDir: options.recordedDir,
    databasePrefix: options.databasePrefix,
    baseMongoUri: options.baseMongoUri,
    fxToUsd: options.fxToUsd,
    fxRate: () => fxRate,
    tapSnapshot: () => undefined,
    callKeys: [...BASE_CALL_KEYS, ...(options.callKeys ?? [])],
    sideConnection: true,
    sortRowKeys: true,
    sortCopiedRowKeys: true,
    provisionalScore: () => scoreQueue,
  });

  beforeEach(() => {
    fxRate = 0.74;
    scoreQueue = 'on';
    for (const key of ENV_KEYS) delete process.env[key];
  });

  /** Reset and seed the world, then run the stage that stores earlier state. */
  async function start(step: AdminOptions) {
    await rig.seed(step.world ?? {});
    fxRate = 0.74;
    await step.stage?.();
  }

  /**
   * One recorded step: the clock, the environment, the rival and the failure
   * are set for `work` alone and restored after it.
   */
  const run = (
    name: string,
    call: Record<string, unknown>,
    work: () => Promise<unknown>,
    step: AdminOptions = {},
  ) =>
    rig.replay(
      name,
      {
        ...call,
        kind: step.kind ?? 'legacy',
        env: step.env ?? {},
        ...(step.injected ? { injected: step.injected } : {}),
      },
      async () => {
        scoreQueue = step.score ?? 'on';
        try {
          return await caught(() =>
            rig.withEnv(step.env ?? {}, () =>
              rig.withRival(step.rival, () => rig.withFailure(step.fail, work)),
            ),
          );
        } finally {
          scoreQueue = 'on';
        }
      },
      () => start(step),
    );

  /** Store an order the way production does: through the partner pull. */
  const stagePull =
    (row: Row, env: Env = {}, kind: ServiceKind = 'legacy') =>
    async () => {
      await rig.withEnv(env, () =>
        rig.pick(kind).upsertFromAuthoritativePull(wireRow(row), 'involve'),
      );
    };

  /** Store an order the way production does: through the Involve postback. */
  const stagePostback =
    (over: Record<string, string | undefined> = {}, env: Env = {}) =>
    async () => {
      await rig.withEnv(env, () =>
        rig.pick('legacy').upsertFromPostback({
          conversion_id: '7001',
          offer_id: '10',
          offer_name: 'Synthetic Shop',
          datetime_conversion: stamp(PURCHASE),
          payout: '37.55',
          sale_amount: '1250.5',
          aff_sub: tag(USER),
          ...over,
        }),
      );
    };

  /**
   * Another member's order in the same state, stored first so it sorts first:
   * a write that loses its conversion id clause (or its member) lands on this
   * one instead, and the recording shows it. The order keys are left out, so
   * the two orders never hold one merchant order.
   */
  const withNeighbour =
    (row: Row, env: Env = {}, kind: ServiceKind = 'legacy') =>
    async () => {
      const neighbour: Row = {
        ...row,
        conversion_id: 6999,
        ...(row.aff_sub1 === undefined ? {} : { aff_sub1: tag(OTHER) }),
      };
      for (const key of ['adv_sub1', 'adv_sub2', 'adv_sub3', 'adv_sub4']) {
        delete neighbour[key];
      }
      await stagePull(neighbour, env, kind)();
      await stagePull(row, env, kind)();
    };

  /** Store with no exchange rate, as a pull does when the lookup finds none. */
  const withoutRate = (stage: () => Promise<void>) => async () => {
    fxRate = null;
    try {
      await stage();
    } finally {
      fxRate = 0.74;
    }
  };

  /**
   * The transaction an admin service opens around a write that takes a
   * session (`AdminMoneyOperationsService.inTransaction`): a started session,
   * `withTransaction`, the session ended after.
   */
  async function inTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await rig.connection().startSession();
    try {
      let result: T | undefined;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result as T;
    } finally {
      await session.endSession();
    }
  }

  return {
    rig,
    run,
    stagePull,
    stagePostback,
    withNeighbour,
    withoutRate,
    inTransaction,
  };
}
