import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  InvolveTrackingLivenessPort,
  OfferUpdateResult,
} from './involve-tracking-liveness.port';

/**
 * The contract every `InvolveTrackingLivenessPort` adapter keeps (#6398 Part 4
 * PR B). The MongoDB adapter runs it now; a later store runs the same suite.
 */

export type TrackingLivenessStoreFault =
  | 'offer-read'
  | 'offer-write'
  | 'offer-aggregate-sync'
  | 'run-read'
  | 'run-write'
  | 'run-findOne-sync'
  | 'run-index';

export interface InvolveTrackingLivenessContractHarness {
  port(): InvolveTrackingLivenessPort;
  reset(): Promise<void>;
  seedOffer(row: Record<string, unknown>): Promise<void>;
  seedRun(row: Record<string, unknown>): Promise<void>;
  offers(): Promise<Record<string, unknown>[]>;
  runs(): Promise<Record<string, unknown>[]>;
  broken(fault: TrackingLivenessStoreFault): InvolveTrackingLivenessPort;
  recordListHealthCommands(run: () => Promise<unknown>): Promise<string[]>;
}

const OFFER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const RUN = 'bbbbbbbbbbbbbbbbbbbbbbb1';

const NOW = new Date('2026-11-17T05:00:00.000Z');

export function describeInvolveTrackingLivenessPortContract(
  name: string,
  harness: () => InvolveTrackingLivenessContractHarness,
): void {
  describe(`InvolveTrackingLivenessPort contract: ${name}`, () => {
    let h: InvolveTrackingLivenessContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findOfferById answers null when the row is missing', async () => {
      await expect(
        h.port().findOfferById(new Types.ObjectId(OFFER)),
      ).resolves.toBeNull();
    });

    it('findOfferById answers the row when it exists', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        source: 'involve',
        offer_id: 42,
        offer_name: 'Shop',
      });
      const row = await h.port().findOfferById(new Types.ObjectId(OFFER));
      expectPlainRow(row);
      expect(row).toMatchObject({ offer_id: 42, offer_name: 'Shop' });
    });

    it('countCatalogOffers answers zero on an empty store', async () => {
      await expect(
        h.port().countCatalogOffers({ source: 'involve' }),
      ).resolves.toBe(0);
    });

    it('patchOfferById changes only the named row', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        partner_availability: 'unknown',
      });
      await h.seedOffer({
        _id: new Types.ObjectId(OTHER),
        partner_availability: 'unknown',
      });
      await h.port().patchOfferById(new Types.ObjectId(OFFER), {
        partner_availability: 'available',
      });
      const rows = await h.offers();
      const touched = rows.find((r) => String(r._id) === OFFER);
      const other = rows.find((r) => String(r._id) === OTHER);
      expect(touched?.partner_availability).toBe('available');
      expect(other?.partner_availability).toBe('unknown');
    });

    it('createQueuedRun stores a queued job', async () => {
      const created = await h.port().createQueuedRun({
        kind: 'catalog_probe',
        status: 'queued',
        total: 0,
        completed: 0,
        counts: {},
        error_code: null,
        started_at: null,
        finished_at: null,
        progressed_at: NOW,
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops',
        country_set: 'all',
      });
      expectPlainRow(created);
      const runs = await h.runs();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        kind: 'catalog_probe',
        status: 'queued',
      });
    });

    it('claimNextQueuedRun takes the oldest queued job', async () => {
      await h.seedRun({
        _id: new Types.ObjectId(RUN),
        kind: 'catalog_probe',
        status: 'queued',
        createdAt: new Date('2026-11-16T00:00:00.000Z'),
        actor_type: 'admin',
        actor_id: 'a',
        actor_label: 'A',
        country_set: 'all',
      });
      const claimed = await h.port().claimNextQueuedRun(NOW);
      expect(claimed).not.toBeNull();
      expect(claimed?.status).toBe('running');
    });

    it('persistHopFieldsOnly writes hop fields without hiding', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        partner_availability: 'available',
        tracking_hop_class: 'merchant',
      });
      await h.port().persistHopFieldsOnly(new Types.ObjectId(OFFER), {
        tracking_hop_class: 'unknown',
        tracking_hop_status: 200,
      });
      const row = await h.port().findOfferById(new Types.ObjectId(OFFER));
      expect(row).toMatchObject({
        tracking_hop_class: 'unknown',
        tracking_hop_status: 200,
        partner_availability: 'available',
      });
    });

    it('tryHideLiveOnPausedHop hides only a customer-live row', async () => {
      await h.seedOffer({
        _id: new Types.ObjectId(OFFER),
        source: 'involve',
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: null,
      });
      const result: OfferUpdateResult = await h.port().tryHideLiveOnPausedHop(
        new Types.ObjectId(OFFER),
        { tracking_hop_class: 'paused_interstitial' },
        {
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
        },
      );
      expect((result.matchedCount ?? result.n ?? 0) > 0).toBe(true);
      const row = await h.port().findOfferById(new Types.ObjectId(OFFER));
      expect(row?.partner_availability).toBe('unavailable');
    });

    describe('store failures throw', () => {
      it('offer read', async () => {
        await expect(
          h.broken('offer-read').findOfferById(new Types.ObjectId(OFFER)),
        ).rejects.toThrow();
      });
      it('offer write', async () => {
        await expect(
          h.broken('offer-write').patchOfferById(new Types.ObjectId(OFFER), {
            partner_availability: 'available',
          }),
        ).rejects.toThrow();
      });
      it('run read', async () => {
        await h.seedRun({
          _id: new Types.ObjectId(RUN),
          kind: 'catalog_sync',
          status: 'queued',
          actor_type: 'admin',
          actor_id: 'a',
          actor_label: 'A',
          country_set: 'all',
        });
        await expect(
          h.broken('run-read').findRunById(new Types.ObjectId(RUN)),
        ).rejects.toThrow();
      });
      it('run write', async () => {
        await expect(
          h
            .broken('run-write')
            .createQueuedRun({ kind: 'catalog_sync', status: 'queued' }),
        ).rejects.toThrow();
      });
    });

    it('startRunIndexSetup logs index setup failures at error level', async () => {
      const capture = captureEveryLog();
      try {
        await h.broken('run-index').startRunIndexSetup();
      } finally {
        capture.restore();
      }
      expect(capture.calls).toEqual([
        expect.objectContaining({
          via: 'Logger.prototype.error',
          args: [
            expect.stringMatching(
              /^Tracking liveness run index setup failed: .+/,
            ),
          ],
        }),
      ]);
    });

    it('listHealthPage propagates synchronous aggregate throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('offer-aggregate-sync')
            .listHealthPage({ source: 'involve' }, 1, 10);
        }).toThrow('offer aggregate sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('findLastSucceededCatalogProbe propagates synchronous findOne throws without deferring to a rejected promise', async () => {
      let returned: unknown;
      try {
        expect(() => {
          returned = h
            .broken('run-findOne-sync')
            .findLastSucceededCatalogProbe();
        }).toThrow('run findOne sync down');
      } finally {
        await Promise.resolve(returned).catch(() => undefined);
      }
    });

    it('listHealth + summaryCounts Promise.all sends commands in main’s order', async () => {
      const filter = { source: 'involve', _id: { $in: [] } };
      const port = h.port();
      const summaryCounts = async () =>
        Promise.all([
          port.groupHopClassCounts(filter),
          port.countCatalogOffers({
            ...filter,
            partner_availability: 'unavailable',
          }),
          port.findLastSucceededCatalogProbe(),
        ]);
      const commands = await h.recordListHealthCommands(() =>
        Promise.all([
          port.countCatalogOffers(filter),
          port.listHealthPage(filter, 1, 10),
          summaryCounts(),
        ]),
      );
      expect(commands).toEqual([
        'groupHopClassCounts',
        'countCatalogOffers:unavailable',
        'findLastSucceededCatalogProbe',
        'countCatalogOffers:total',
        'listHealthPage',
      ]);
    });
  });
}
