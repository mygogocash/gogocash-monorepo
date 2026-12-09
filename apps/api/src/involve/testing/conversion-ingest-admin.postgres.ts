import {
  RIVAL_AT,
  orderHeldByAnother,
  p,
  wireRow,
} from './conversion-ingest-admin';
import {
  ENV_KEYS,
  OTHER,
  PURCHASE,
  USER,
  caught,
  stamp,
  tag,
  usePgIngestRig,
  type Env,
  type Fail,
  type PgSide,
  type Rival,
  type Row,
  type ServiceKind,
  type World,
} from './conversion-ingest-recording.postgres';

export { RIVAL_AT, orderHeldByAnother, p, wireRow };

export type PgRival = Omit<Rival, 'act'> & {
  act: (side: PgSide) => Promise<void>;
};

export type PgAdminOptions = {
  kind?: ServiceKind;
  env?: Env;
  world?: World;
  stage?: () => Promise<void>;
  fail?: Fail;
  rival?: PgRival;
  score?: 'on' | 'off' | 'fails';
  injected?: string;
};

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

export const firstWrite: Pick<PgRival, 'collection' | 'op'> = {
  collection: 'conversions',
  op: 'findOneAndUpdate',
};

export const rivalSets =
  (fields: Row): PgRival['act'] =>
  async (side: PgSide) => {
    await side.setConversionFields([7001], fields);
  };

export const rivalDeletes: PgRival['act'] = async (side: PgSide) => {
  await side.collection('conversions').deleteOne({ conversion_id: 7001 });
};

export const touching = (): PgRival => {
  let n = 0;
  return {
    ...firstWrite,
    act: async (side: PgSide) => {
      n += 1;
      await side.pool.query(
        `UPDATE "${side.schema}".conversions
         SET updated_at = $1::timestamptz,
             version = COALESCE(version, 0) + 1
         WHERE conversion_id = 7001`,
        [new Date(RIVAL_AT.getTime() + n * 60_000).toISOString()],
      );
    },
  };
};

export function usePgAdminRig(options: {
  recordedDir: string;
  schemaPrefix: string;
  fxToUsd: jest.Mock;
  callKeys?: readonly string[];
  notPostgres?: readonly string[];
}) {
  let fxRate: number | null = 0.74;
  let scoreQueue: 'on' | 'off' | 'fails' = 'on';

  const rig = usePgIngestRig({
    recordedDir: options.recordedDir,
    schemaPrefix: options.schemaPrefix,
    fxToUsd: options.fxToUsd,
    fxRate: () => fxRate,
    tapSnapshot: () => undefined,
    callKeys: [...BASE_CALL_KEYS, ...(options.callKeys ?? [])],
    sortCopiedRowKeys: true,
    provisionalScore: () => scoreQueue,
    notPostgres: options.notPostgres,
  });

  beforeEach(() => {
    fxRate = 0.74;
    scoreQueue = 'on';
    for (const key of ENV_KEYS) delete process.env[key];
  });

  async function start(step: PgAdminOptions) {
    await rig.seed(step.world ?? {});
    fxRate = 0.74;
    await step.stage?.();
  }

  const run = (
    name: string,
    call: Record<string, unknown>,
    work: () => Promise<unknown>,
    step: PgAdminOptions = {},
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

  const stagePull =
    (row: Row, env: Env = {}, kind: ServiceKind = 'legacy') =>
    async () => {
      await rig.withEnv(env, () =>
        rig.pick(kind).upsertFromAuthoritativePull(wireRow(row), 'involve'),
      );
    };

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

  const withoutRate = (stage: () => Promise<void>) => async () => {
    fxRate = null;
    try {
      await stage();
    } finally {
      fxRate = 0.74;
    }
  };

  async function inTransaction<T>(
    work: (tx: unknown) => Promise<T>,
  ): Promise<T> {
    return rig.txRun(work);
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
