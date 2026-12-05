import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import axios from 'axios';
import { Types } from 'mongoose';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { UserReadPort } from 'src/user/user-read.port';

import { InvolveService } from '../involve.service';
import { InvolveCatalogueSyncPort } from '../involve-catalogue-sync.port';
import { InvolveClickWritePort } from '../involve-click-write.port';
import { InvolveMintReservationPort } from '../involve-mint-reservation.port';
import { InvolveReadPort } from '../involve-read.port';
import { InvolveStorageIndexPort } from '../involve-storage-index.port';
import { offerHopPersistPort } from '../involve-tracking-liveness.mongo.adapter';
import { InvolveTrackingLivenessPort } from '../involve-tracking-liveness.port';
import {
  idOf,
  type InvolveCatalogueSyncContractHarness,
  type StoredRow,
} from '../involve-catalogue-sync.port.contract';

/**
 * #6465 Part 10: `InvolveService` sends the catalogue sync's store calls
 * through `InvolveCatalogueSyncPort`, and its three integrity transactions
 * (`findAll`, `importOfferFromFeed`, `syncRecentlyUpdatedOffers`) run on
 * `withIntegrityMutationWithTx`. This suite drives the service's own public
 * methods and reads the programmes outside the service. It runs on two
 * stores, from the port's two contract specs:
 *
 * - `involve-catalogue-sync.port.contract.fake.spec.ts` (CI): the MongoDB
 *   adapter over the in-memory models of Part 9;
 * - `involve-catalogue-sync.port.contract.mongo.spec.ts`: the MongoDB adapter
 *   on a real replica set (`npm run test:mongo`).
 *
 * The service is built through Nest by type, as `InvolveModule` builds it,
 * so the suite does not depend on the order of its constructor arguments.
 * Any token the suite does not provide (main's model tokens, before #6465
 * Part 11) gets a stand-in that throws when the service reaches it itself. The tracking-hop write goes through
 * `InvolveTrackingLivenessPort`: the real MongoDB tracking adapter over an
 * Offer stand-in that records each update. The integrity service is a stand-in:
 * `withNormalWrite` takes the path the test names, the session bridge
 * (`withIntegrityMutation`) throws, and `withIntegrityMutationWithTx` runs on
 * the harness's own transactions, so a run's writes commit or roll back in
 * the store under test. The Involve API is `axios`, stubbed: each call notes
 * whether a run was open when it was sent.
 */

type Row = Record<string, unknown>;

/** The integrity service, as far as the catalogue sync uses it. */
class IntegrityStandIn {
  /** `withNormalWrite` takes the enforced (transactional) path. */
  enforced = false;
  /** Runs open right now. */
  open = 0;
  /** The `ClientSession` of each run's token, in run order. */
  readonly runSessions: unknown[] = [];
  /** Thrown inside the run once `fn` has made its writes. */
  afterWrites: Error | null = null;

  constructor(
    private readonly run: <T>(
      fn: (tx: TransactionToken) => Promise<T>,
    ) => Promise<T>,
  ) {}

  withNormalWrite<T>(paths: {
    legacy: () => Promise<T>;
    enforced: () => Promise<T>;
  }): Promise<T> {
    return this.enforced ? paths.enforced() : paths.legacy();
  }

  withIntegrityMutation(): never {
    throw new Error(
      'InvolveService opened the session bridge (withIntegrityMutation), not withIntegrityMutationWithTx',
    );
  }

  withIntegrityMutationWithTx<T>(
    fn: (tx: TransactionToken) => Promise<T>,
  ): Promise<T> {
    return this.run(async (tx) => {
      this.runSessions.push(mongoSessionOf(tx));
      this.open += 1;
      try {
        const out = await fn(tx);
        if (this.afterWrites) throw this.afterWrites;
        return out;
      } finally {
        this.open -= 1;
      }
    });
  }
}

/** What Nest and Jest read on a provided value without using it. */
const FRAMEWORK_PROBES = new Set([
  'constructor',
  'then',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
  'toJSON',
]);

/**
 * What the service gets for a token the suite does not provide: every
 * member throws. Before #6465 Part 11 these were its seven models (the Offer
 * model's token is `OfferModel`); since then the service asks for none.
 */
function unprovided(token: unknown): unknown {
  const name = typeof token === 'function' ? token.name : String(token);
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol' || FRAMEWORK_PROBES.has(key)) {
          return undefined;
        }
        throw new Error(
          `InvolveService reached ${name} (${key}) itself, not through a port`,
        );
      },
    },
  );
}

/** An Involve page that classifies as the paused interstitial. */
const PAUSED_PAGE =
  '<html><title>Shop is not available - special offer for you</title></html>';

/** An answered id as its hex text (an ObjectId on MongoDB). */
function hex(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

function pick(row: Row | undefined, keys: readonly string[]): Row {
  const out: Row = {};
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key)) {
      out[key] = row[key];
    }
  }
  return out;
}

const SYNCED = ['sync_mode', 'partner_last_sync_state'] as const;
const MANAGED = { sync_mode: 'managed', partner_last_sync_state: 'succeeded' };

/** The switches this suite sets, restored after each case. */
const ENV_KEYS = [
  'TRACKING_LIVENESS_PROBES_ENABLED',
  'PROGRAMME_INTAKE_RULES_ENABLED',
  'PROGRAM_MANUAL_FEE_ENABLED',
  'PROGRAM_CAP_CURRENCY_GUARD_ENABLED',
  'INVOLVE_MARKET',
] as const;

/** The catalogue a full sync meets: one programme of each write path. */
const CLAIMED = idOf(0xb1);
const REFRESHED = idOf(0xb2);
const RELINKED = idOf(0xb4);

const CATALOGUE: Row[] = [
  // Not in the feed under its own id; bound to feed offer 501.
  {
    id: CLAIMED,
    source: 'involve',
    offer_id: 10,
    merchant_id: 10,
    provider_offer_id: 501,
    offer_name: 'Claimed',
    max_cap: 100,
  },
  // In the feed under its own id; it holds a partner currency record.
  {
    id: REFRESHED,
    source: 'involve',
    offer_id: 502,
    merchant_id: 502,
    offer_name: 'Refreshed',
    max_cap: 100,
    currency: 'USD',
    partner_currency_held: { currency: 'USD' },
  },
  // Not in the feed, not bound: its preview host and name find offer 504.
  {
    id: RELINKED,
    source: 'involve',
    offer_id: 20,
    merchant_id: 20,
    offer_name: 'Relink Shop',
    preview_url: 'https://relink.example/home',
    tracking_link: 'https://invol.co/old20',
  },
];

const FEED: Row[] = [
  { offer_id: 501, merchant_id: 501, offer_name: 'Claimed feed', max_cap: 600 },
  {
    offer_id: 502,
    merchant_id: 502,
    offer_name: 'Refreshed',
    max_cap: 500,
    currency: 'THB',
  },
  { offer_id: 503, merchant_id: 503, offer_name: 'New one' },
  {
    offer_id: 504,
    merchant_id: 504,
    offer_name: 'Relink Shop',
    preview_url: 'https://relink.example/shop',
    tracking_link: 'https://invol.co/new504',
  },
];

const PATHS = [
  ['the legacy path', false],
  ['the enforced path', true],
] as const;

export function describeInvolveCatalogueSwitch(
  name: string,
  harness: () => InvolveCatalogueSyncContractHarness,
): void {
  describe(`InvolveService on InvolveCatalogueSyncPort (#6465 Part 10): ${name}`, () => {
    let store: InvolveCatalogueSyncContractHarness;
    let feed: Row[];
    let env: Record<string, string | undefined>;
    /** Each Involve API call: its URL and the runs open when it was sent. */
    let http: Array<{ url: string; open: number }>;
    let integrity: IntegrityStandIn;
    /** The page each tracking hop answers; any other hop answers a plain page. */
    let hopPages: Record<string, string>;

    beforeEach(async () => {
      store = harness();
      await store.reset();
      env = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
      for (const key of ENV_KEYS) delete process.env[key];
      // Probes are HTTP; the cases that need them turn them on.
      process.env.TRACKING_LIVENESS_PROBES_ENABLED = 'false';
      feed = FEED;
      http = [];
      integrity = new IntegrityStandIn((fn) => store.run(fn));
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      jest.spyOn(axios, 'post').mockImplementation((async (url: string) => {
        http.push({ url, open: integrity.open });
        if (url.endsWith('/authenticate')) {
          return { data: { data: { token: 'stub' } } };
        }
        if (
          url.endsWith('/offers/all') ||
          url.endsWith('/offers/last-updated-range')
        ) {
          // The response body is `{ data: { data, nextPage } }`.
          return { data: { data: { data: feed, nextPage: null } } };
        }
        throw new Error(`unexpected Involve call ${url}`);
      }) as never);
      hopPages = {};
      jest.spyOn(axios, 'get').mockImplementation((async (url: string) => {
        http.push({ url, open: integrity.open });
        return {
          status: 200,
          headers: {},
          data: hopPages[url] ?? '<html>ok</html>',
        };
      }) as never);
    });

    afterEach(() => {
      for (const key of ENV_KEYS) {
        if (env[key] === undefined) delete process.env[key];
        else process.env[key] = env[key];
      }
      jest.restoreAllMocks();
    });

    /**
     * The service over this port, with recording stand-ins for its other
     * collaborators. `hopRefusal`, when given, is the error each tracking-hop
     * write rejects with.
     */
    async function build(
      port: InvolveCatalogueSyncPort = store.port(),
      { hopRefusal }: { hopRefusal?: Error } = {},
    ) {
      const cache = new Map<string, unknown>();
      const hopWrites: Array<{ filter: Row; update: Row }> = [];
      // The Offer model under the tracking adapter: it takes only the
      // two-argument `updateOne` the hop writes send, and records each one.
      const hopOffers = new Proxy(
        {},
        {
          get(_target, key) {
            if (typeof key === 'symbol') return undefined;
            if (key === 'updateOne') {
              return (...args: unknown[]) => {
                if (args.length !== 2) {
                  throw new Error(
                    `the tracking adapter sent Offer.updateOne with ${args.length} arguments`,
                  );
                }
                hopWrites.push({
                  filter: args[0] as Row,
                  update: args[1] as Row,
                });
                return hopRefusal
                  ? Promise.reject(hopRefusal)
                  : Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
              };
            }
            throw new Error(`the tracking adapter reached Offer.${key}`);
          },
        },
      );
      const catalogue = {
        readFeedBaseline: jest.fn(async () => 1),
        recordFeedVerdict: jest.fn(async () => undefined),
        hideProgrammesMissingFromFeed: jest.fn(
          async (_sweep: { session?: unknown }) => [] as Row[],
        ),
        clearPartnerCurrencyHeld: jest.fn(
          async (_id: unknown, _session?: unknown) => undefined,
        ),
        writeGuardedCurrency: jest.fn(async () => undefined),
        recordCapCurrency: jest.fn(async () => true),
        recordPartnerCurrencyHeld: jest.fn(async () => undefined),
        findCapPrograms: jest.fn(async () => []),
        claimHeldMark: jest.fn(async () => false),
        releaseHeldMark: jest.fn(async () => undefined),
      };
      const activity = {
        append: jest.fn(async (_entry: Row) => undefined),
        appendRequired: jest.fn(
          async (_entry: Row, _session?: unknown) => undefined,
        ),
      };
      const opsAlerts = { dispatch: jest.fn(async () => ({ status: 'sent' })) };
      const moduleRef = await Test.createTestingModule({
        providers: [
          InvolveService,
          {
            provide: CACHE_MANAGER,
            useValue: {
              get: async (key: string) => cache.get(key),
              set: async (key: string, value: unknown) => {
                cache.set(key, value);
              },
            },
          },
          { provide: CategoryIntegrityService, useValue: integrity },
          { provide: InvolveStorageIndexPort, useValue: {} },
          { provide: InvolveReadPort, useValue: {} },
          { provide: UserReadPort, useValue: {} },
          { provide: InvolveClickWritePort, useValue: {} },
          { provide: AffiliateCataloguePort, useValue: catalogue },
          { provide: InvolveMintReservationPort, useValue: {} },
          { provide: InvolveCatalogueSyncPort, useValue: port },
          {
            provide: InvolveTrackingLivenessPort,
            useValue: offerHopPersistPort(hopOffers as never),
          },
          { provide: OpsAlertService, useValue: opsAlerts },
          { provide: AdminActivityService, useValue: activity },
        ],
      })
        .useMocker(unprovided)
        .compile();
      const service = moduleRef.get(InvolveService);
      const { logger } = service as unknown as { logger: Logger };
      jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      jest.spyOn(logger, 'error').mockImplementation(() => undefined);
      return { service, catalogue, activity, opsAlerts, hopWrites };
    }

    /** A port with some methods replaced; the rest are the store's own. */
    function portWith(
      overrides: Partial<Record<keyof InvolveCatalogueSyncPort, unknown>>,
    ): InvolveCatalogueSyncPort {
      return Object.assign(Object.create(store.port()), overrides);
    }

    const stored = async (): Promise<StoredRow[]> => store.storedOffers();
    const storedById = async (id: string) =>
      (await stored()).find((row) => row._id === id);
    const storedByOfferId = async (offerId: number) =>
      (await stored()).find((row) => row.offer_id === offerId);

    const seedCatalogue = () =>
      store.seedOffers(
        CATALOGUE.map((row) => ({ ...row, id: String(row.id) })),
      );

    /** The tracking-hop hidden alerts the run sent. */
    const hopAlerts = (opsAlerts: { dispatch: jest.Mock }) =>
      (opsAlerts.dispatch.mock.calls as unknown as Array<[Row]>)
        .map(([alert]) => alert)
        .filter(
          (alert) => alert.event === 'ops.affiliate.tracking_hop_hidden_batch',
        );

    /** Each `offer.partner_sync.updated` entry's programme id, as text. */
    const auditedIds = (activity: { append: jest.Mock }) =>
      activity.append.mock.calls
        .map(([entry]) => entry as Row)
        .filter((entry) => entry.action === 'offer.partner_sync.updated')
        .map((entry) => String(entry.entity_id))
        .sort();

    describe('findAll (the monthly catalogue sync)', () => {
      it.each(PATHS)(
        'on %s writes the claimed, refreshed, inserted and relinked programmes through the port',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          await seedCatalogue();
          const { service, activity } = await build();

          await expect(service.findAll()).resolves.toBe(feed);

          expect(integrity.runSessions).toHaveLength(enforced ? 1 : 0);
          // Claimed by its provider offer id: refreshed in place (readClaimedProgramme, writeClaimedProgramme).
          expect(
            pick(await storedById(CLAIMED), [
              'offer_id',
              'provider_offer_id',
              'max_cap',
              ...SYNCED,
            ]),
          ).toStrictEqual({
            offer_id: 10,
            provider_offer_id: 501,
            max_cap: 600,
            ...MANAGED,
          });
          // Stored under its own id: refreshed (readRefreshProgramme, refreshProgramme).
          expect(
            pick(await storedById(REFRESHED), [
              'offer_id',
              'max_cap',
              ...SYNCED,
            ]),
          ).toStrictEqual({ offer_id: 502, max_cap: 500, ...MANAGED });
          // New in the feed: inserted as a review draft (refreshProgramme, upsert).
          expect(
            pick(await storedByOfferId(503), [
              'status',
              'disabled',
              'cashback_allowed',
              'provider_external_id',
              ...SYNCED,
            ]),
          ).toStrictEqual({
            status: 'pending_review',
            disabled: true,
            cashback_allowed: null,
            provider_external_id: '503',
            ...MANAGED,
          });
          // Relinked to offer 504 (relinkTrackingIdentity), then claimed by it.
          const relinked = await storedById(RELINKED);
          expect(
            pick(relinked, [
              'offer_id',
              'provider_offer_id',
              'provider_merchant_id',
              'tracking_link',
              ...SYNCED,
            ]),
          ).toStrictEqual({
            offer_id: 20,
            provider_offer_id: 504,
            provider_merchant_id: 504,
            tracking_link: 'https://invol.co/new504',
            ...MANAGED,
          });
          // A sync never revives a row.
          expect(relinked?.partner_availability).toBeUndefined();
          expect(await stored()).toHaveLength(4);
          // The commercial history names each programme the guard read.
          expect(auditedIds(activity)).toStrictEqual([CLAIMED, REFRESHED]);
        },
      );

      it.each(PATHS)(
        "on %s hands the sweep and the held-currency clear the run's own session",
        async (_path, enforced) => {
          integrity.enforced = enforced;
          await seedCatalogue();
          const { service, catalogue } = await build();

          await service.findAll();

          const session = enforced ? integrity.runSessions[0] : undefined;
          if (enforced) expect(session).toBeDefined();
          expect(catalogue.hideProgrammesMissingFromFeed).toHaveBeenCalledTimes(
            1,
          );
          expect(
            catalogue.hideProgrammesMissingFromFeed.mock.calls[0][0].session,
          ).toBe(session);
          expect(catalogue.clearPartnerCurrencyHeld).toHaveBeenCalledTimes(1);
          const [heldId, heldSession] =
            catalogue.clearPartnerCurrencyHeld.mock.calls[0];
          expect(hex(heldId)).toBe(REFRESHED);
          expect(heldSession).toBe(session);
          // The sweep's record follows the write.
          expect(catalogue.recordFeedVerdict).toHaveBeenCalledTimes(1);
        },
      );

      it('on the enforced path rolls every programme write back when the run fails after its writes', async () => {
        integrity.enforced = true;
        await seedCatalogue();
        const before = await stored();
        const failure = new Error('the run fails after its writes');
        integrity.afterWrites = failure;
        const { service, catalogue } = await build();

        await expect(service.findAll()).rejects.toBe(failure);

        expect(integrity.runSessions).toHaveLength(1);
        expect(await stored()).toStrictEqual(before);
        // Nothing that follows the commit ran.
        expect(catalogue.recordFeedVerdict).not.toHaveBeenCalled();
      });

      it.each(PATHS)(
        "on %s reads Fee Structure's fee through the port and flags a Manual member rate above it",
        async (_path, enforced) => {
          integrity.enforced = enforced;
          process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
          // Fee 30: the 4% partner rate leaves a 2.8% ceiling, under the
          // typed 3% (as involve.manual-fee.spec.ts). Fee 20 would leave 3.2%.
          await store.seedFeeRates([{ id: idOf(0xf1), system: 30 }]);
          const MANUAL = idOf(0xe1);
          await store.seedOffers([
            {
              id: MANUAL,
              source: 'involve',
              offer_id: 4969,
              merchant_id: 4969,
              offer_name: 'Manual',
              fee_mode: 'manual',
              commission_store: 3,
              commissions: [{ Commission: '5%' }],
            },
          ]);
          feed = [
            {
              offer_id: 4969,
              merchant_id: 4969,
              offer_name: 'Manual',
              commissions: [{ Commission: '4%' }],
            },
          ];
          const { service, activity } = await build();

          await service.findAll();

          const flags = activity.append.mock.calls
            .map(([entry]) => entry as Row)
            .filter(
              (entry) => entry.action === 'offer.member_rate.above_partner',
            );
          expect(flags).toHaveLength(1);
          expect(flags[0].entity_id).toBe(MANUAL);
          expect(flags[0].metadata).toMatchObject({ fee_percent: 30 });
        },
      );

      it.each(PATHS)(
        'on %s does not flag the same Manual member rate when the stored fee is 20, not the 30 a missing fee row falls back to',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
          // Fee 20: the 4% partner rate leaves a 3.2% ceiling, over the typed
          // 3%, so nothing is flagged. A service that ignored the stored fee
          // and always used 30 would flag it (2.8% ceiling).
          await store.seedFeeRates([{ id: idOf(0xf1), system: 20 }]);
          await store.seedOffers([
            {
              id: idOf(0xe1),
              source: 'involve',
              offer_id: 4969,
              merchant_id: 4969,
              offer_name: 'Manual',
              fee_mode: 'manual',
              commission_store: 3,
              commissions: [{ Commission: '5%' }],
            },
          ]);
          feed = [
            {
              offer_id: 4969,
              merchant_id: 4969,
              offer_name: 'Manual',
              commissions: [{ Commission: '4%' }],
            },
          ];
          const { service, activity } = await build();

          await service.findAll();

          const flags = activity.append.mock.calls
            .map(([entry]) => entry as Row)
            .filter(
              (entry) => entry.action === 'offer.member_rate.above_partner',
            );
          expect(flags).toHaveLength(0);
        },
      );

      it.each(PATHS)(
        "on %s records the partner's cashback answer for a new programme with the run's own session",
        async (_path, enforced) => {
          integrity.enforced = enforced;
          process.env.PROGRAMME_INTAKE_RULES_ENABLED = '1';
          feed = [
            {
              offer_id: 610,
              merchant_id: 610,
              offer_name: 'Terms',
              description: 'Prohibited Promotion Methods: Cashback',
            },
          ];
          const { service, activity } = await build();

          await service.findAll();

          const inserted = await storedByOfferId(610);
          expect(inserted?.cashback_allowed).toBe(false);
          expect(activity.appendRequired).toHaveBeenCalledTimes(1);
          const [entry, session] = activity.appendRequired.mock.calls[0];
          expect(entry.entity_id).toBe(inserted?._id);
          expect(session).toBe(enforced ? integrity.runSessions[0] : undefined);
          if (enforced) expect(session).toBeDefined();
        },
      );

      it('probes the tracking hop of each live Involve programme the port lists, and writes the hop by its id', async () => {
        delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        feed = [];
        const LIVE = idOf(0xc1);
        await store.seedOffers([
          {
            id: LIVE,
            source: 'involve',
            offer_id: 700,
            offer_name: 'Live',
            tracking_link: 'https://invol.co/live700',
          },
          {
            id: idOf(0xc2),
            source: 'involve',
            offer_id: 701,
            disabled: true,
            tracking_link: 'https://invol.co/off701',
          },
          {
            id: idOf(0xc3),
            source: 'involve',
            offer_id: 702,
            status: 'pending_review',
            tracking_link: 'https://invol.co/draft702',
          },
          {
            id: idOf(0xc4),
            source: 'optimise',
            offer_id: 703,
            tracking_link: 'https://invol.co/other703',
          },
        ]);
        const { service, hopWrites } = await build();

        await service.findAll();

        expect(
          http.filter((call) => call.url.startsWith('https://invol.co/')),
        ).toStrictEqual([{ url: 'https://invol.co/live700', open: 0 }]);
        expect(hopWrites.map((write) => hex(write.filter._id))).toStrictEqual([
          LIVE,
        ]);
      });

      // #6465 Part 11: the hop writes go through InvolveTrackingLivenessPort.
      it('hides a programme whose tracking hop is the paused page through InvolveTrackingLivenessPort, and alerts once', async () => {
        delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        feed = [];
        const PAUSED = idOf(0xc5);
        await store.seedOffers([
          {
            id: PAUSED,
            source: 'involve',
            offer_id: 705,
            offer_name: 'Paused',
            tracking_link: 'https://invol.co/paused705',
          },
        ]);
        hopPages['https://invol.co/paused705'] = PAUSED_PAGE;
        const { service, hopWrites, opsAlerts } = await build();

        await service.findAll();

        expect(hopWrites).toHaveLength(1);
        expect(hex(hopWrites[0].filter._id)).toBe(PAUSED);
        expect(
          hopWrites[0].filter.tracking_liveness_skip_auto_hide,
        ).toStrictEqual({ $ne: true });
        expect(hopWrites[0].update.$set).toMatchObject({
          partner_availability: 'unavailable',
          tracking_liveness_applied_by_id: 'cron:offer-sync',
          tracking_liveness_applied_by_label: 'monthly-findAll',
        });
        expect(hopAlerts(opsAlerts)).toStrictEqual([
          expect.objectContaining({
            vars: expect.objectContaining({ count: '1', items: 'Paused' }),
          }),
        ]);
      });

      it('rejects findAll with the very error the store refuses a tracking-hop write with', async () => {
        delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
        feed = [];
        const LIVE = idOf(0xc6);
        await store.seedOffers([
          {
            id: LIVE,
            source: 'involve',
            offer_id: 706,
            offer_name: 'Refused',
            tracking_link: 'https://invol.co/live706',
          },
        ]);
        const refusal = new Error('the tracking-hop write was refused');
        const { service, hopWrites, opsAlerts } = await build(undefined, {
          hopRefusal: refusal,
        });

        await expect(service.findAll()).rejects.toBe(refusal);
        expect(hopWrites.map((write) => hex(write.filter._id))).toStrictEqual([
          LIVE,
        ]);
        expect(hopAlerts(opsAlerts)).toStrictEqual([]);
      });
    });

    describe('syncRecentlyUpdatedOffers (the delta sync)', () => {
      it.each(PATHS)(
        'on %s refreshes and inserts through the port, and hides nothing',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          await seedCatalogue();
          const { service, catalogue, activity } = await build();

          await expect(service.syncRecentlyUpdatedOffers()).resolves.toBe(feed);

          expect(integrity.runSessions).toHaveLength(enforced ? 1 : 0);
          expect(
            pick(await storedById(REFRESHED), ['max_cap', ...SYNCED]),
          ).toStrictEqual({ max_cap: 500, ...MANAGED });
          expect(
            pick(await storedById(CLAIMED), ['max_cap', ...SYNCED]),
          ).toStrictEqual({ max_cap: 600, ...MANAGED });
          expect((await storedByOfferId(503))?.status).toBe('pending_review');
          expect(auditedIds(activity)).toStrictEqual([CLAIMED, REFRESHED]);
          expect(
            catalogue.hideProgrammesMissingFromFeed,
          ).not.toHaveBeenCalled();
        },
      );

      it('on the enforced path rolls every programme write back when the run fails after its writes', async () => {
        integrity.enforced = true;
        await seedCatalogue();
        const before = await stored();
        const failure = new Error('the run fails after its writes');
        integrity.afterWrites = failure;
        const { service } = await build();

        await expect(service.syncRecentlyUpdatedOffers()).rejects.toBe(failure);

        expect(integrity.runSessions).toHaveLength(1);
        expect(await stored()).toStrictEqual(before);
      });
    });

    describe('importOfferFromFeed (one programme)', () => {
      const IMPORTED = 5116;
      beforeEach(() => {
        feed = [
          { offer_id: IMPORTED, merchant_id: 77, offer_name: 'Imported' },
        ];
      });

      it('answers a programme already stored under the provider offer id, with no Involve call', async () => {
        const HELD = idOf(0xd1);
        await store.seedOffers([
          {
            id: HELD,
            source: 'involve',
            offer_id: 42,
            provider_offer_id: IMPORTED,
            offer_name_display: '  Shown  ',
            offer_name: 'Raw',
            status: 'active',
          },
        ]);
        const { service } = await build();

        await expect(
          service.importOfferFromFeed(IMPORTED),
        ).resolves.toStrictEqual({
          outcome: 'already_in_admin',
          offer: { _id: HELD, offer_id: 42, status: 'active', name: 'Shown' },
        });
        expect(http).toStrictEqual([]);
      });

      it.each(PATHS)(
        'on %s inserts the review draft through the port and answers imported',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          const { service } = await build();

          const answer = await service.importOfferFromFeed(IMPORTED);

          expect(integrity.runSessions).toHaveLength(enforced ? 1 : 0);
          const row = await storedByOfferId(IMPORTED);
          expect(answer).toStrictEqual({
            outcome: 'imported',
            offer: {
              _id: row?._id,
              offer_id: IMPORTED,
              status: 'pending_review',
              name: 'Imported',
            },
          });
          expect(
            pick(row, [
              'source',
              'merchant_id',
              'status',
              'disabled',
              'cashback_allowed',
              'provider_external_id',
              'partner_display_name',
            ]),
          ).toStrictEqual({
            source: 'involve',
            merchant_id: 77,
            status: 'pending_review',
            disabled: true,
            cashback_allowed: null,
            provider_external_id: String(IMPORTED),
            partner_display_name: 'Imported',
          });
          expect(await stored()).toHaveLength(1);
        },
      );

      it('on the enforced path rolls the insert back when the run fails after it', async () => {
        integrity.enforced = true;
        const failure = new Error('the run fails after its writes');
        integrity.afterWrites = failure;
        const { service } = await build();

        await expect(service.importOfferFromFeed(IMPORTED)).rejects.toBe(
          failure,
        );

        expect(integrity.runSessions).toHaveLength(1);
        expect(await stored()).toStrictEqual([]);
      });

      it.each(PATHS)(
        'on %s two imports of one offer sent at once store one programme: one imported, one already in admin',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          for (let round = 0; round < 3; round += 1) {
            await store.reset();
            const { service } = await build();
            const answers = await Promise.all([
              service.importOfferFromFeed(IMPORTED),
              service.importOfferFromFeed(IMPORTED),
            ]);
            expect(answers.map((a) => a.outcome).sort()).toStrictEqual([
              'already_in_admin',
              'imported',
            ]);
            expect(answers[0].offer._id).toBe(answers[1].offer._id);
            expect(await stored()).toHaveLength(1);
          }
        },
      );

      it.each(PATHS)(
        "on %s answers the winner's programme when a unique key refuses the insert",
        async (_path, enforced) => {
          integrity.enforced = enforced;
          const WINNER = idOf(0xd2);
          // The winner lands between the service's lookup and its insert, and
          // holds the provider identity the insert would take.
          const port = portWith({
            insertImportedOffer: async (
              ...args: Parameters<
                InvolveCatalogueSyncPort['insertImportedOffer']
              >
            ) => {
              await store.seedOffers([
                {
                  id: WINNER,
                  source: 'involve',
                  offer_id: 900,
                  provider_offer_id: IMPORTED,
                  provider_external_id: String(IMPORTED),
                  offer_name: 'Winner',
                  status: 'pending_review',
                },
              ]);
              return store.port().insertImportedOffer(...args);
            },
          });
          const { service } = await build(port);

          await expect(
            service.importOfferFromFeed(IMPORTED),
          ).resolves.toStrictEqual({
            outcome: 'already_in_admin',
            offer: {
              _id: WINNER,
              offer_id: 900,
              status: 'pending_review',
              name: 'Winner',
            },
          });
          expect(await stored()).toHaveLength(1);
        },
      );

      it.each(PATHS)(
        "on %s lets the store's own duplicate error leave when no winner is stored",
        async (_path, enforced) => {
          integrity.enforced = enforced;
          // Holds the provider identity of the import under another offer id.
          await store.seedOffers([
            {
              id: idOf(0xd3),
              source: 'involve',
              offer_id: 900,
              provider_external_id: String(IMPORTED),
              offer_name: 'Holder',
            },
          ]);
          const before = await stored();
          const { service } = await build();

          const error = await service.importOfferFromFeed(IMPORTED).then(
            () => 'no refusal',
            (refusal: unknown) => refusal,
          );

          expect(error).toBeInstanceOf(Error);
          expect(error).not.toBeInstanceOf(DuplicateKeyError);
          expect(store.isStoreDuplicate(error)).toBe(true);
          expect(await stored()).toStrictEqual(before);
        },
      );

      it.each(PATHS)(
        'on %s rethrows the very object the store refused with',
        async (_path, enforced) => {
          integrity.enforced = enforced;
          const refusal = Object.assign(new Error('E11000 sentinel'), {
            code: 11000,
          });
          const port = portWith({
            insertImportedOffer: async (
              _offerId: number,
              _fields: unknown,
              tx: TransactionToken | null,
            ) => {
              if (tx)
                throw new DuplicateKeyError(undefined, { cause: refusal });
              return { outcome: 'duplicate', cause: refusal };
            },
          });
          const { service } = await build(port);

          await expect(service.importOfferFromFeed(IMPORTED)).rejects.toBe(
            refusal,
          );
        },
      );
    });

    it('sends no Involve call while a run is open', async () => {
      integrity.enforced = true;
      delete process.env.TRACKING_LIVENESS_PROBES_ENABLED;
      await seedCatalogue();
      const { service } = await build();

      await service.findAll();
      await service.syncRecentlyUpdatedOffers();
      feed = [{ offer_id: 5117, merchant_id: 78, offer_name: 'One more' }];
      await service.importOfferFromFeed(5117);

      expect(integrity.runSessions).toHaveLength(3);
      const kinds = new Set(
        http.map((call) =>
          call.url.startsWith('https://invol.co/')
            ? 'hop'
            : call.url.slice(call.url.lastIndexOf('/')),
        ),
      );
      expect([...kinds].sort()).toStrictEqual([
        '/all',
        '/authenticate',
        '/last-updated-range',
        'hop',
      ]);
      expect(http.filter((call) => call.open !== 0)).toStrictEqual([]);
    });
  });
}
