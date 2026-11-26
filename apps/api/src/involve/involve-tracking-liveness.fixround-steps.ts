import { ConflictException, HttpException } from '@nestjs/common';
import { Types, type Connection, type Model } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';
import type { CatalogueActivityWriter } from 'src/affiliate/catalogue-visibility';
import type { Offer } from 'src/offer/schemas/offer.schema';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  asCaller,
  failCalls,
  rejectCalls,
} from '../admin/brand-grouping/testing/recording-kit';
import type { Row } from '../admin/brand-grouping/testing/recorded-effects';
import type { InvolveTrackingHopObservation } from './involve-tracking-hop';
import type { InvolveTrackingLivenessCron } from './involve-tracking-liveness.cron';
import { persistHopObservationAndMaybeHide } from './involve-tracking-liveness-persist';
import type { InvolveTrackingLivenessService } from './involve-tracking-liveness.service';
import type { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';

/**
 * Recorded steps 41-95 for the #6915 fix round. The recorded spec's describe
 * calls `registerInvolveLivenessFixRoundSteps` once. A second describe would
 * make the other suite's JSON look like orphans.
 */
export type FixRoundHooks = {
  seams: {
    extraFeed: Row[];
    feedLoadError: Error | null;
    programmeRules: { assertGoLiveAllowed: () => Promise<unknown> };
  };
  caller: Row;
  approver: Row;
  oid: (n: number) => Types.ObjectId;
  runId: (n: number) => Types.ObjectId;
  stepBase: Date;
  replacementPreview: string;
  offerSeed: (n: number, extra?: Row) => Row;
  merchantHop: InvolveTrackingHopObservation;
  pausedHop: InvolveTrackingHopObservation;
  get: (path: string) => RecordedRequest;
  post: (path: string, body?: unknown) => RecordedRequest;
  side: () => Connection;
  offers: () => Model<Offer>;
  runs: () => Model<InvolveTrackingLivenessRun>;
  liveness: () => InvolveTrackingLivenessService;
  cron: () => InvolveTrackingLivenessCron;
  nestApp: () => { get(token: unknown): unknown };
  runStep: (
    name: string,
    req: RecordedRequest,
    prep?: () => void | Promise<void>,
  ) => Promise<void>;
  runCall: (
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prep?: () => void | Promise<void>,
  ) => Promise<void>;
  seedRelinkCandidate: () => Promise<void>;
  probeHop: jest.Mock;
  accessProbe: jest.Mock;
  setFeedWarm: (value: boolean) => void;
};

const LONG_REASON = 'Synthetic override reason long enough to pass validation.';
const ACCESS_NETWORK = {
  class: 'unknown',
  status: null,
  host: null,
  error: 'network',
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

type RunDoc = {
  status?: string;
  error_code?: string | null;
  completed?: number;
  total?: number;
  counts?: Record<string, number>;
};

type IndexState = {
  indexSetup?: Promise<void>;
  indexSetupError?: unknown;
  ensureIndexReady: () => Promise<void>;
  drainInFlight?: Promise<void>;
};

function errorCode(error: unknown): { code: string } {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body === 'object' && body && 'code' in body) {
      return { code: String((body as { code: unknown }).code) };
    }
  }
  return { code: error instanceof Error ? error.message : String(error) };
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function updateSet(args: unknown[]): Record<string, unknown> {
  const update = args[1] as { $set?: Record<string, unknown> } | undefined;
  return update?.$set ?? {};
}

function failWhere(
  target: object,
  method: string,
  pred: (args: unknown[]) => boolean,
  message = 'mongo down',
): jest.SpyInstance {
  const record = target as Record<string, (...args: unknown[]) => unknown>;
  const original = record[method]!;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    if (pred(args)) throw new Error(message);
    return original.apply(this, args);
  });
}

function rejectWhere(
  target: object,
  method: string,
  pred: (args: unknown[]) => boolean,
  message = 'mongo down',
): jest.SpyInstance {
  const record = target as Record<string, (...args: unknown[]) => unknown>;
  const original = record[method]!;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    if (pred(args)) return Promise.reject(new Error(message));
    return original.apply(this, args);
  });
}

function isProgress(args: unknown[]): boolean {
  const set = updateSet(args);
  return 'completed' in set && !('status' in set);
}

function isTotal(args: unknown[]): boolean {
  const set = updateSet(args);
  return 'total' in set && !('status' in set) && !('completed' in set);
}

function isSucceeded(args: unknown[]): boolean {
  return updateSet(args).status === 'succeeded';
}

function isFailedWrite(args: unknown[]): boolean {
  return updateSet(args).status === 'failed';
}

function isProbesDisabledWrite(args: unknown[]): boolean {
  return updateSet(args).error_code === 'TRACKING_LIVENESS_PROBES_DISABLED';
}

function isRelinkFeedWrite(args: unknown[]): boolean {
  return updateSet(args).error_code === 'RELINK_NO_CANDIDATE';
}

function hopOnly(args: unknown[], hopClass: string): boolean {
  const set = updateSet(args);
  return (
    set.tracking_hop_class === hopClass &&
    !('partner_availability' in set) &&
    !('partner_hidden_was_live' in set)
  );
}

export function registerInvolveLivenessFixRoundSteps(
  hooks: FixRoundHooks,
): void {
  const runs = () => hooks.side().collection('involve_tracking_liveness_runs');
  const offers = () => hooks.side().collection('offers');

  async function seedRun(
    id: number,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await runs().insertOne({
      _id: hooks.runId(id),
      kind: 'catalog_probe',
      status: 'queued',
      total: 0,
      completed: 0,
      counts: {},
      error_code: null,
      actor_type: 'admin',
      actor_id: 'recorder-admin',
      actor_label: 'recorder@example.invalid',
      country_set: 'all',
      progressed_at: hooks.stepBase,
      createdAt: hooks.stepBase,
      updatedAt: hooks.stepBase,
      ...extra,
    });
  }

  async function readRun(id: number): Promise<RunDoc> {
    const doc = await runs().findOne({ _id: hooks.runId(id) });
    return (doc ?? {}) as RunDoc;
  }

  async function drain(id: number): Promise<RunDoc> {
    await hooks.liveness().drainNextRun();
    return readRun(id);
  }

  async function withProbesOff(run: () => Promise<void>): Promise<void> {
    const prev = process.env.TRACKING_LIVENESS_PROBES_ENABLED;
    process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
    try {
      await run();
    } finally {
      if (prev === undefined)
        delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
      else process.env.TRACKING_LIVENESS_PROBES_ENABLED = prev;
    }
  }

  function persist(input: {
    offerN: number;
    observation: InvolveTrackingHopObservation;
    actor?: 'admin' | 'system';
    label?: string;
  }) {
    return persistHopObservationAndMaybeHide({
      offerModel: hooks.offers() as never,
      offerId: hooks.oid(input.offerN) as never,
      observation: input.observation,
      actor:
        input.actor === 'system'
          ? {
              type: 'system',
              id: 'cron:tracking-liveness',
              label: 'catalog-probe',
            }
          : { type: 'admin', id: 'recorder', label: 'recorder' },
      now: hooks.stepBase,
      activity: hooks
        .nestApp()
        .get(AdminActivityService) as CatalogueActivityWriter,
      label: input.label,
    });
  }

  async function insertOffers(from: number, to: number): Promise<void> {
    const rows = [];
    for (let n = from; n <= to; n += 1) rows.push(hooks.offerSeed(n));
    await offers().insertMany(rows);
  }

  async function freshHidePrep(): Promise<void> {
    await offers().updateOne(
      { _id: hooks.oid(3) },
      {
        $set: {
          status: 'pending_review',
          partner_availability: 'available',
        },
      },
    );
  }

  const id = (n: number) => hooks.oid(n).toHexString();
  const list = '/admin/tracking-liveness';

  it('41-relink-ambiguous', () =>
    hooks.runStep(
      '41-relink-ambiguous',
      hooks.post(`${list}/${id(2)}/relink`),
      async () => {
        hooks.seams.extraFeed.push({
          offer_id: 8803,
          merchant_id: 103950,
          offer_name: 'Synthetic Trip',
          preview_url: hooks.replacementPreview,
          tracking_link: 'https://invl.me/synthetic/replacement-2',
        });
        hooks.setFeedWarm(true);
        await hooks.seedRelinkCandidate();
      },
    ));

  it('42-get-one-invalid-id', () =>
    hooks.runStep(
      '42-get-one-invalid-id',
      hooks.get(`${list}/not-an-object-id`),
    ));

  it('43-relink-not-involve', () =>
    hooks.runStep(
      '43-relink-not-involve',
      hooks.post(`${list}/${id(4)}/relink`),
    ));

  it('44-get-run-invalid-id', () =>
    hooks.runStep(
      '44-get-run-invalid-id',
      hooks.get(`${list}/runs/not-an-object-id`),
    ));

  it('45-catalog-probe-probes-off', () =>
    withProbesOff(() =>
      hooks.runStep(
        '45-catalog-probe-probes-off',
        hooks.post(`${list}/catalog-probe`),
      ),
    ));

  it('46-relink-probes-off', () =>
    withProbesOff(() =>
      hooks.runStep(
        '46-relink-probes-off',
        hooks.post(`${list}/${id(2)}/relink`),
        async () => {
          hooks.setFeedWarm(true);
          await hooks.seedRelinkCandidate();
        },
      ),
    ));

  it('47-unhide-probes-off', () =>
    withProbesOff(() =>
      hooks.runStep(
        '47-unhide-probes-off',
        hooks.post(`${list}/${id(2)}/unhide`, {}),
      ),
    ));

  it('48-unhide-override-forbidden', () =>
    asCaller(hooks.caller, hooks.approver, () =>
      hooks.runStep(
        '48-unhide-override-forbidden',
        hooks.post(`${list}/${id(2)}/unhide`, {
          override: true,
          reason: LONG_REASON,
        }),
      ),
    ));

  it('49-unhide-reason-short', () =>
    hooks.runStep(
      '49-unhide-reason-short',
      hooks.post(`${list}/${id(2)}/unhide`, {
        override: true,
        reason: 'short',
      }),
    ));

  it('50-unhide-not-in-feed', () =>
    hooks.runStep(
      '50-unhide-not-in-feed',
      hooks.post(`${list}/${id(1)}/unhide`, {}),
      () => {
        hooks.probeHop.mockResolvedValue(hooks.merchantHop);
      },
    ));

  it('51-list-geo-vn', () =>
    asCaller(
      hooks.caller,
      { scope: { kind: 'country', countryCodes: ['VN'] } },
      () =>
        hooks.runStep(
          '51-list-geo-vn',
          hooks.get(`${list}?page=1&limit=10`),
          async () => {
            await offers().insertOne(
              hooks.offerSeed(12, { countries_iso: ['VN'], offer_id: 8812 }),
            );
          },
        ),
    ));

  it('52-list-geo-empty', () =>
    hooks.runCall('52-list-geo-empty', 'listHealth', async () => {
      const access: AdminGeoAccess = {
        scope: { kind: 'region', regionIds: ['sea'] },
        countrySet: [],
      };
      const page = await hooks
        .liveness()
        .listHealth({ page: 1, limit: 10 }, access);
      return { total: page.total };
    }));

  it('53-cron-disabled', () =>
    hooks.runCall(
      '53-cron-disabled',
      'drainTrackingLivenessRuns',
      async () => {
        process.env.CRON_ENABLED = 'false';
        await hooks.cron().drainTrackingLivenessRuns();
        const row = await readRun(10);
        return { status: row.status ?? null };
      },
      () => seedRun(10),
    ));

  it('54-cron-drain-threw', () =>
    hooks.runCall(
      '54-cron-drain-threw',
      'drainTrackingLivenessRuns',
      async () => {
        const spy = jest
          .spyOn(hooks.liveness(), 'drainNextRun')
          .mockRejectedValue(new Error('drain down'));
        try {
          await hooks.cron().drainTrackingLivenessRuns();
          return { caught: true };
        } finally {
          spy.mockRestore();
        }
      },
    ));

  it('55-cron-guard-entry-count', () =>
    hooks.runCall(
      '55-cron-guard-entry-count',
      'drainTrackingLivenessRuns',
      async () => {
        let calls = 0;
        const live = hooks.liveness() as unknown as IndexState;
        const cron = hooks.cron() as unknown as {
          drainInFlight?: Promise<void>;
        };
        live.drainInFlight = undefined;
        cron.drainInFlight = undefined;
        const spy = jest
          .spyOn(hooks.liveness(), 'drainNextRun')
          .mockImplementation(() => {
            calls += 1;
            return new Promise((resolve) => {
              setImmediate(resolve);
            });
          });
        try {
          const first = hooks.cron().drainTrackingLivenessRuns();
          const second = hooks.cron().drainTrackingLivenessRuns();
          await first;
          await second;
          return { calls };
        } finally {
          spy.mockRestore();
          live.drainInFlight = undefined;
          cron.drainInFlight = undefined;
        }
      },
    ));

  it('56-relink-scan-duplicate', () =>
    hooks.runStep(
      '56-relink-scan-duplicate',
      hooks.post(`${list}/relink-scan`),
      () => seedRun(11, { kind: 'relink_scan' }),
    ));

  it('57-catalog-sync-duplicate', () =>
    hooks.runStep(
      '57-catalog-sync-duplicate',
      hooks.post(`${list}/catalog-sync`),
      () => seedRun(12, { kind: 'catalog_sync' }),
    ));

  it('58-enqueue-create-rejected', async () => {
    const spy = rejectCalls(hooks.runs(), 'create', [1]);
    try {
      await hooks.runStep(
        '58-enqueue-create-rejected',
        hooks.post(`${list}/catalog-probe`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('59-duplicate-findone-rejected', async () => {
    const createSpy = jest
      .spyOn(hooks.runs(), 'create')
      .mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
      );
    const findSpy = failCalls(hooks.runs(), 'findOne', [1]);
    try {
      await hooks.runStep(
        '59-duplicate-findone-rejected',
        hooks.post(`${list}/catalog-probe`),
      );
    } finally {
      createSpy.mockRestore();
      findSpy.mockRestore();
    }
  });

  it('60-index-not-ready', async () => {
    const live = hooks.liveness() as unknown as IndexState;
    live.indexSetup = undefined;
    live.indexSetupError = undefined;
    const spy = rejectCalls(hooks.runs(), 'createIndexes', [1]);
    try {
      await hooks.runCall(
        '60-index-not-ready',
        'ensureIndexReady',
        async () => {
          try {
            await live.ensureIndexReady();
            return { code: 'ready' };
          } catch (error) {
            return errorCode(error);
          }
        },
      );
    } finally {
      spy.mockRestore();
      live.indexSetupError = undefined;
      live.indexSetup = Promise.resolve();
    }
  });

  it('61-drain-catalog-find-failed', async () => {
    const spy = failCalls(hooks.offers(), 'find', [1]);
    try {
      await hooks.runCall(
        '61-drain-catalog-find-failed',
        'drainNextRun',
        () => drain(13),
        () => seedRun(13),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('62-relink-feed-load-failed', () =>
    hooks.runCall(
      '62-relink-feed-load-failed',
      'drainNextRun',
      async () => {
        hooks.seams.feedLoadError = new Error('feed down');
        try {
          return await drain(14);
        } finally {
          hooks.seams.feedLoadError = null;
        }
      },
      () => seedRun(14, { kind: 'relink_scan' }),
    ));

  it('63-catalog-probe-progress-batch', () =>
    hooks.runCall(
      '63-catalog-probe-progress-batch',
      'drainNextRun',
      () => drain(17),
      async () => {
        await Promise.all([seedRun(17), insertOffers(5, 11)]);
      },
    ));

  it('64-hide-paused-hidden-zero', () =>
    hooks.runCall(
      '64-hide-paused-hidden-zero',
      'hidePausedActiveCatalog',
      async () => ({
        hidden: await hooks.liveness().hidePausedActiveCatalog(),
      }),
      () => {
        hooks.probeHop.mockResolvedValue(hooks.merchantHop);
        hooks.accessProbe.mockResolvedValue(ACCESS_NETWORK);
      },
    ));

  it('65-persist-fresh-hide', () =>
    hooks.runCall(
      '65-persist-fresh-hide',
      'persistHopObservationAndMaybeHide',
      () =>
        persist({
          offerN: 3,
          observation: hooks.pausedHop,
          actor: 'system',
          label: 'Synthetic Brand 3',
        }),
      freshHidePrep,
    ));

  it('66-persist-fresh-hide-store-failure', () =>
    hooks.runCall(
      '66-persist-fresh-hide-store-failure',
      'persistHopObservationAndMaybeHide',
      async () => {
        const spy = rejectWhere(
          hooks.offers(),
          'updateOne',
          (args) => updateSet(args).partner_hidden_was_live === false,
        );
        try {
          await persist({
            offerN: 3,
            observation: hooks.pausedHop,
            actor: 'system',
            label: 'Synthetic Brand 3',
          });
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
      freshHidePrep,
    ));

  it('67-list-aggregate-store-failure', async () => {
    const spy = failCalls(hooks.offers(), 'aggregate', [1]);
    try {
      await hooks.runStep(
        '67-list-aggregate-store-failure',
        hooks.get(`${list}?page=2&limit=2`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('68-summary-aggregate-store-failure', async () => {
    const spy = failWhere(hooks.offers(), 'aggregate', (args) => {
      const pipeline = args[0];
      return (
        Array.isArray(pipeline) &&
        pipeline.some(
          (stage) =>
            (stage as { $group?: { _id?: unknown } }).$group?._id ===
            '$tracking_hop_class',
        )
      );
    });
    try {
      await hooks.runStep(
        '68-summary-aggregate-store-failure',
        hooks.get(`${list}?page=1&limit=10`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('69-summary-count-store-failure', async () => {
    const spy = failWhere(
      hooks.offers(),
      'countDocuments',
      (args) =>
        (args[0] as { partner_availability?: string } | undefined)
          ?.partner_availability === 'unavailable',
    );
    try {
      await hooks.runStep(
        '69-summary-count-store-failure',
        hooks.get(`${list}?page=1&limit=10`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('70-summary-last-probe-store-failure', async () => {
    const spy = failCalls(hooks.runs(), 'findOne', [1]);
    try {
      await hooks.runStep(
        '70-summary-last-probe-store-failure',
        hooks.get(`${list}?page=1&limit=10`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('71-get-run-store-failure', async () => {
    const spy = failCalls(hooks.runs(), 'findById', [1]);
    try {
      await hooks.runStep(
        '71-get-run-store-failure',
        hooks.get(`${list}/runs/${hooks.runId(27)}`),
        () =>
          seedRun(27, {
            status: 'succeeded',
            finished_at: new Date('2099-01-01T00:00:00.000Z'),
          }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('72-relink-write-store-failure', async () => {
    const spy = rejectCalls(hooks.offers(), 'updateOne', [1]);
    try {
      await withProbesOff(() =>
        hooks.runStep(
          '72-relink-write-store-failure',
          hooks.post(`${list}/${id(2)}/relink`),
          async () => {
            hooks.setFeedWarm(true);
            await hooks.seedRelinkCandidate();
          },
        ),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('73-unhide-override-store-failure', async () => {
    const spy = rejectCalls(hooks.offers(), 'updateOne', [1]);
    try {
      await hooks.runStep(
        '73-unhide-override-store-failure',
        hooks.post(`${list}/${id(1)}/unhide`, {
          override: true,
          reason: LONG_REASON,
        }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('74-unhide-write-store-failure', async () => {
    const spy = rejectCalls(hooks.offers(), 'updateOne', [2]);
    try {
      await hooks.runStep(
        '74-unhide-write-store-failure',
        hooks.post(`${list}/${id(2)}/unhide`, {}),
        () => {
          hooks.probeHop.mockResolvedValue(hooks.merchantHop);
        },
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('75-clear-override-store-failure', async () => {
    const spy = rejectCalls(hooks.offers(), 'updateOne', [1]);
    try {
      await hooks.runStep(
        '75-clear-override-store-failure',
        hooks.post(`${list}/${id(1)}/clear-override`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('76-hide-find-store-failure', () =>
    hooks.runCall(
      '76-hide-find-store-failure',
      'hidePausedActiveCatalog',
      async () => {
        const spy = failCalls(hooks.offers(), 'find', [1]);
        try {
          const hidden = await hooks.liveness().hidePausedActiveCatalog();
          return { hidden, error: null };
        } catch (error) {
          return { hidden: null, error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
    ));

  it('77-claim-store-failure', () =>
    hooks.runCall('77-claim-store-failure', 'drainNextRun', async () => {
      const spy = rejectCalls(hooks.runs(), 'findOneAndUpdate', [1]);
      try {
        await hooks.liveness().drainNextRun();
        return { error: null };
      } catch (error) {
        return { error: text(error) };
      } finally {
        spy.mockRestore();
      }
    }));

  it('78-drain-fail-write-store-failure', () =>
    hooks.runCall(
      '78-drain-fail-write-store-failure',
      'drainNextRun',
      async () => {
        const findSpy = failWhere(
          hooks.offers(),
          'find',
          () => true,
          'probe find down',
        );
        const writeSpy = rejectWhere(
          hooks.runs(),
          'updateOne',
          isFailedWrite,
          'fail write down',
        );
        try {
          await hooks.liveness().drainNextRun();
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          findSpy.mockRestore();
          writeSpy.mockRestore();
        }
      },
      () => seedRun(24),
    ));

  it('79-probes-disabled-write-store-failure', () =>
    hooks.runCall(
      '79-probes-disabled-write-store-failure',
      'drainNextRun',
      async () => {
        process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
        const spy = rejectWhere(
          hooks.runs(),
          'updateOne',
          isProbesDisabledWrite,
        );
        try {
          return await drain(15);
        } finally {
          spy.mockRestore();
        }
      },
      () => seedRun(15),
    ));

  it('80-catalog-total-write-store-failure', () =>
    hooks.runCall(
      '80-catalog-total-write-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectWhere(hooks.runs(), 'updateOne', isTotal);
        try {
          return await drain(16);
        } finally {
          spy.mockRestore();
        }
      },
      () => seedRun(16),
    ));

  it('81-catalog-progress-batch-store-failure', () =>
    hooks.runCall(
      '81-catalog-progress-batch-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectWhere(hooks.runs(), 'updateOne', isProgress);
        try {
          const row = await drain(40);
          const offer = await offers().findOne({ _id: hooks.oid(11) });
          return {
            status: row.status ?? null,
            error_code: row.error_code ?? null,
            offer11:
              (offer as { tracking_hop_class?: string } | null)
                ?.tracking_hop_class ?? null,
          };
        } finally {
          spy.mockRestore();
        }
      },
      async () => {
        await Promise.all([seedRun(40), insertOffers(5, 11)]);
      },
    ));

  it('82-catalog-finish-store-failure', () =>
    hooks.runCall(
      '82-catalog-finish-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectWhere(hooks.runs(), 'updateOne', isSucceeded);
        try {
          return await drain(18);
        } finally {
          spy.mockRestore();
        }
      },
      () => seedRun(18),
    ));

  it('83-relink-feed-write-store-failure', () =>
    hooks.runCall(
      '83-relink-feed-write-store-failure',
      'drainNextRun',
      async () => {
        hooks.seams.feedLoadError = new Error('feed down');
        const spy = rejectWhere(hooks.runs(), 'updateOne', isRelinkFeedWrite);
        try {
          return await drain(19);
        } finally {
          spy.mockRestore();
          hooks.seams.feedLoadError = null;
        }
      },
      () => seedRun(19, { kind: 'relink_scan' }),
    ));

  it('84-relink-find-store-failure', async () => {
    const spy = failCalls(hooks.offers(), 'find', [1]);
    try {
      await hooks.runCall(
        '84-relink-find-store-failure',
        'drainNextRun',
        () => drain(20),
        () => seedRun(20, { kind: 'relink_scan' }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('85-relink-finish-store-failure', () =>
    hooks.runCall(
      '85-relink-finish-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectWhere(hooks.runs(), 'updateOne', isSucceeded);
        try {
          return await drain(21);
        } finally {
          spy.mockRestore();
        }
      },
      async () => {
        hooks.setFeedWarm(true);
        await seedRun(21, { kind: 'relink_scan' });
        await hooks.seedRelinkCandidate();
      },
    ));

  it('86-catalog-sync-finish-store-failure', () =>
    hooks.runCall(
      '86-catalog-sync-finish-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectWhere(hooks.runs(), 'updateOne', isSucceeded);
        try {
          return await drain(22);
        } finally {
          spy.mockRestore();
        }
      },
      () => seedRun(22, { kind: 'catalog_sync' }),
    ));

  it('87-persist-merchant-store-failure', () =>
    hooks.runCall(
      '87-persist-merchant-store-failure',
      'persistHopObservationAndMaybeHide',
      async () => {
        const spy = rejectWhere(hooks.offers(), 'updateOne', (args) =>
          hopOnly(args, 'merchant'),
        );
        try {
          await persist({ offerN: 1, observation: hooks.merchantHop });
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
    ));

  it('88-persist-was-live-store-failure', () =>
    hooks.runCall(
      '88-persist-was-live-store-failure',
      'persistHopObservationAndMaybeHide',
      async () => {
        const spy = rejectWhere(
          hooks.offers(),
          'updateOne',
          (args) => updateSet(args).partner_hidden_was_live === true,
        );
        try {
          await persist({ offerN: 1, observation: hooks.pausedHop });
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
    ));

  it('89-persist-already-hidden-store-failure', () =>
    hooks.runCall(
      '89-persist-already-hidden-store-failure',
      'persistHopObservationAndMaybeHide',
      async () => {
        const spy = rejectWhere(hooks.offers(), 'updateOne', (args) => {
          const set = updateSet(args);
          return (
            set.partner_availability === 'unavailable' &&
            !('partner_hidden_was_live' in set)
          );
        });
        try {
          await persist({ offerN: 2, observation: hooks.pausedHop });
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
    ));

  it('90-hide-paused-probes-off', () =>
    hooks.runCall(
      '90-hide-paused-probes-off',
      'hidePausedActiveCatalog',
      async () => {
        process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
        hooks.probeHop.mockResolvedValue(hooks.pausedHop);
        return { hidden: await hooks.liveness().hidePausedActiveCatalog() };
      },
    ));

  it('91-persist-skip-hide-store-failure', () =>
    hooks.runCall(
      '91-persist-skip-hide-store-failure',
      'persistHopObservationAndMaybeHide',
      async () => {
        const spy = rejectWhere(hooks.offers(), 'updateOne', (args) =>
          hopOnly(args, 'paused_interstitial'),
        );
        try {
          await persist({ offerN: 1, observation: hooks.pausedHop });
          return { error: null };
        } catch (error) {
          return { error: text(error) };
        } finally {
          spy.mockRestore();
        }
      },
      async () => {
        await offers().updateOne(
          { _id: hooks.oid(1) },
          { $set: { tracking_liveness_skip_auto_hide: true } },
        );
      },
    ));

  it('92-relink-apply-write-store-failure', () =>
    hooks.runCall(
      '92-relink-apply-write-store-failure',
      'drainNextRun',
      async () => {
        const spy = rejectCalls(hooks.offers(), 'updateOne', [1]);
        try {
          return await drain(26);
        } finally {
          spy.mockRestore();
        }
      },
      async () => {
        hooks.setFeedWarm(true);
        await seedRun(26, { kind: 'relink_scan' });
        await hooks.seedRelinkCandidate();
      },
    ));

  it('93-relink-kept-hidden', () =>
    hooks.runCall(
      '93-relink-kept-hidden',
      'drainNextRun',
      async () => {
        const rules = hooks.seams.programmeRules;
        const prev = rules.assertGoLiveAllowed;
        rules.assertGoLiveAllowed = async () => {
          throw new ConflictException('go-live refused');
        };
        try {
          const row = await drain(25);
          const offer = await offers().findOne({ _id: hooks.oid(2) });
          return {
            status: row.status ?? null,
            error_code: row.error_code ?? null,
            availability:
              (offer as { partner_availability?: string } | null)
                ?.partner_availability ?? null,
            counts: row.counts ?? null,
          };
        } finally {
          rules.assertGoLiveAllowed = prev;
        }
      },
      async () => {
        hooks.setFeedWarm(true);
        await seedRun(25, { kind: 'relink_scan' });
        await hooks.seedRelinkCandidate();
      },
    ));

  it('94-enqueue-audit-store-failure', async () => {
    const activity = hooks
      .nestApp()
      .get(AdminActivityService) as AdminActivityService;
    const spy = jest
      .spyOn(activity, 'appendRequired')
      .mockRejectedValue(new Error('audit down'));
    try {
      await hooks.runStep(
        '94-enqueue-audit-store-failure',
        hooks.post(`${list}/catalog-probe`),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('95-reap-store-failure', () =>
    hooks.runCall('95-reap-store-failure', 'drainNextRun', async () => {
      const spy = rejectCalls(hooks.runs(), 'updateMany', [1]);
      try {
        await hooks.liveness().drainNextRun();
        return { error: null };
      } catch (error) {
        return { error: text(error) };
      } finally {
        spy.mockRestore();
      }
    }));
}
