import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS } from '../../scope/admin-geo-scope';
import { AdminMoneyOperationsService } from '../admin-money-operations.service';
import type { AdminMoneyOperationsPort } from '../admin-money-operations.port';
import type { AdminMoneyOperationsReadsHarness } from '../admin-money-operations-reads.port.contract';
import { idOf, type SeedRow } from '../admin-money-operations.port.contract';

/**
 * #6405 Part 4b: `AdminMoneyOperationsService` sends its conversion and
 * missing-order claim reads (all but the cohort aggregation) through
 * `AdminMoneyOperationsPort`. This suite drives the service's own public
 * methods over rows stored outside the service. It runs on two stores, from
 * the port's two contract specs:
 *
 * - `admin-money-operations.port.contract.fake.spec.ts` (CI): the MongoDB
 *   adapter over in-memory models;
 * - `admin-money-operations.port.contract.mongo.spec.ts`: the MongoDB
 *   adapter on a real replica set (`npm run test:mongo`).
 *
 * The service gets the port behind a guard that throws on anything but a
 * port method, and the Conversion model as a stand-in whose every member
 * throws, so a service that still reads a conversion or a claim itself
 * fails here. Every other collaborator these routes must not reach throws
 * the same way.
 */

type Row = Record<string, unknown>;

const ADMIN = { id: 'admin-1', label: 'ops@gogocash.co' };
const MINUTE = 60_000;
const T0 = new Date('2026-10-05T03:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);
const MEMBER_A = idOf(0xa1);
const MEMBER_B = idOf(0xb2);

const PORT_METHODS = new Set<string>([
  'ensureIndexes',
  'insertPreview',
  'findPreview',
  'findRun',
  'findRunningRun',
  'startRun',
  'pushRunProgress',
  'finishRun',
  'recordLateOutcome',
  'abandonStaleRun',
  'findHeldConversions',
  'findHeldConversionPage',
  'findOpenClaims',
  'findInvolveConversionOrderKeys',
  'findInvolveConversionStatus',
  'countConversionsMadeBetween',
  'findConversion',
  'aggregateCohortStats',
  'listStrandedMyCashbackAccounts',
  'findMemberUsernamesByIds',
  'findContestUsersByIds',
  'quarantineEvidenceLookups',
  'observeMyCashbackAccount',
  'runInTransaction',
  'adjudicateMyCashbackLink',
]);

/** The port, with every other member refused: a model call is not a port call. */
function guarded(port: AdminMoneyOperationsPort): AdminMoneyOperationsPort {
  return new Proxy(port, {
    get(target, key) {
      if (typeof key === 'symbol') return undefined;
      if (!PORT_METHODS.has(key)) {
        throw new Error(
          `AdminMoneyOperationsService reached a model (${key}) itself, not through AdminMoneyOperationsPort`,
        );
      }
      const value = Reflect.get(target, key) as (...args: unknown[]) => unknown;
      return value.bind(target);
    },
  });
}

/** A collaborator these routes must not reach: every member throws. */
function unreachable(name: string): unknown {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === 'symbol') return undefined;
        throw new Error(
          `AdminMoneyOperationsService reached ${name} (${key}) on a route that does not use it`,
        );
      },
    },
  );
}

/** A click and brand lookup that holds nothing (the held evidence). */
const emptyEvidenceLookups = {
  linkedOffers: async () => [],
  offerBrands: async () => [],
};

function conversion(n: number, fields: Row = {}): SeedRow {
  return {
    id: idOf(n),
    conversion_id: n,
    offer_id: 900,
    offer_name: 'Shop One',
    payout: 12.5,
    sale_amount: 250,
    currency: 'THB',
    market: 'TH',
    conversion_status: 'quarantined',
    flag_reason: 'unmatched_attribution',
    ingest_fx_pending: false,
    createdAt: at(n),
    datetime_conversion: at(n),
    raw: { original_conversion_status: 'approved' },
    source: 'involve',
    ...fields,
  };
}

function claim(n: number, member: string, order: string, fields: Row = {}) {
  return {
    id: idOf(n),
    user_id: new Types.ObjectId(member),
    order_id: order,
    orderId: order,
    status: 'pending',
    offer_snapshot: { name: 'Shop One' },
    createdAt: at(n),
    ...fields,
  };
}

export function describeAdminMoneyOperationsConversionReadsSwitch(
  label: string,
  harness: () => AdminMoneyOperationsReadsHarness,
): void {
  describe(`AdminMoneyOperationsService sends its conversion and claim reads through the port (${label}, #6405 Part 4b)`, () => {
    let h: AdminMoneyOperationsReadsHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** One API process over the store under test. */
    function build(
      extra: {
        conversionIngest?: unknown;
        jobService?: unknown;
        adminActivity?: unknown;
        evidence?: boolean;
      } = {},
    ) {
      const port = guarded(h.port());
      const effectivePort = extra.evidence
        ? new Proxy(port, {
            get(target, key) {
              if (key === 'quarantineEvidenceLookups') {
                return () => emptyEvidenceLookups;
              }
              const value = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          })
        : port;
      return new AdminMoneyOperationsService(
        effectivePort as never,
        unreachable('AdminService') as never,
        (extra.conversionIngest ??
          unreachable('ConversionIngestService')) as never,
        (extra.jobService ?? unreachable('JobService')) as never,
        (extra.adminActivity ?? unreachable('AdminActivityService')) as never,
      );
    }

    describe('the Unclaimed list (findHeldConversionPage, findOpenClaims)', () => {
      beforeEach(async () => {
        await h.seedConversions([
          conversion(3, {
            flag_reason: 'unattributed_manual_link',
            adv_sub1: 'ORD-3',
            createdAt: at(2),
          }),
          conversion(2, {
            flag_reason: 'unattributed_manual_link',
            adv_sub1: 'ORD-2',
            createdAt: at(1),
          }),
          conversion(4, {
            flag_reason: 'unattributed_manual_link',
            createdAt: at(3),
          }),
          conversion(5, { createdAt: at(0) }),
        ]);
        await h.seedClaims([
          claim(1, MEMBER_A, 'ORD-2'),
          claim(2, MEMBER_B, 'ORD-3', { status: 'rejected' }),
        ]);
      });

      it('lists the stored page, its total and the open claims on each order', async () => {
        const answer = await build().listUnclaimedConversions(
          { page: 1, limit: 2 },
          HQ_ACCESS,
        );
        expect(answer.rows.map((row) => row.conversion_id)).toEqual(['2', '3']);
        expect(answer.total).toBe(3);
        expect(answer.claims_complete).toBe(true);
        expect(answer.rows.map((row) => row.claimant_ids)).toEqual([
          [MEMBER_A],
          [],
        ]);
        expect(answer.rows[0].partner_status).toBe('approved');
      });

      it('reads the second page from the store', async () => {
        const answer = await build().listUnclaimedConversions(
          { page: 2, limit: 2 },
          HQ_ACCESS,
        );
        expect(answer.rows.map((row) => row.conversion_id)).toEqual(['4']);
        expect(answer.total).toBe(3);
      });
    });

    describe('the Held list (findHeldConversions)', () => {
      it('lists the stored held rows with a releasable reason, oldest first', async () => {
        await h.seedConversions([
          conversion(11, { createdAt: at(30) }),
          conversion(12, { flag_reason: 'predates_mint', createdAt: at(10) }),
          conversion(13, { flag_reason: 'out_of_range_amount' }),
          conversion(14, { conversion_status: 'approved' }),
        ]);
        const answer = await build({ evidence: true }).listHeldConversions(
          HQ_ACCESS,
        );
        expect(answer.rows.map((row) => row.conversion_id)).toEqual([12, 11]);
        expect(answer.total).toBe(2);
        expect(answer.truncated).toBe(false);
        expect(answer.by_reason).toEqual({
          unmatched_attribution: 1,
          predates_mint: 1,
          unconfirmed_first_approval: 0,
        });
      });
    });

    describe('one held row (findConversion)', () => {
      it('refuses a conversion the store does not hold', async () => {
        await expect(
          build({ evidence: true }).previewHeldConversion(
            '77',
            ADMIN,
            HQ_ACCESS,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
      });

      it('previews the stored row', async () => {
        await h.seedConversions([conversion(21)]);
        const answer = (await build({ evidence: true }).previewHeldConversion(
          '21',
          ADMIN,
          HQ_ACCESS,
        )) as { summary: Row };
        expect(answer.summary.conversion_id).toBe(21);
        expect(answer.summary.payout).toBe('12.5');
      });
    });

    describe('the claim fence (findInvolveConversionOrderKeys, findOpenClaims)', () => {
      const attachable = {
        previewClaimAttach: async () => ({
          attachable: true,
          state_hash: 'h-1',
          user_id: null,
        }),
      };

      it('refuses an attach to a member while another member claims the order', async () => {
        await h.seedConversions([
          conversion(31, {
            flag_reason: 'unattributed_manual_link',
            adv_sub1: 'ORD-31',
          }),
        ]);
        await h.seedClaims([claim(5, MEMBER_B, 'ORD-31')]);
        const answer = (await build({
          conversionIngest: attachable,
        }).previewClaimAttach(
          { conversion_id: '31', user_id: MEMBER_A, order_id: 'ORD-31' },
          ADMIN,
          HQ_ACCESS,
        )) as { summary: Row };
        expect(answer.summary.refusal).toBe('claimed_by_other_member');
        expect(answer.summary.order_numbers).toEqual(['ORD-31']);
      });

      it('refuses a conversion of another source as missing', async () => {
        await h.seedConversions([
          conversion(32, { source: 'optimise', adv_sub1: 'ORD-32' }),
        ]);
        await expect(
          build({ conversionIngest: attachable }).previewClaimAttach(
            { conversion_id: '32', user_id: MEMBER_A, order_id: 'ORD-32' },
            ADMIN,
            HQ_ACCESS,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe('the partner month count (countConversionsMadeBetween)', () => {
      it("counts the stored rows of the partner's month, and of the offer asked for", async () => {
        await h.seedConversions([
          conversion(41, {
            source: 'optimise',
            datetime_conversion: new Date('2026-10-01T00:00:00.000Z'),
          }),
          conversion(42, {
            source: 'optimise',
            offer_id: 901,
            datetime_conversion: new Date('2026-10-31T23:59:59.999Z'),
          }),
          conversion(43, {
            source: 'optimise',
            datetime_conversion: new Date('2026-11-01T00:00:00.000Z'),
          }),
          conversion(44, {
            source: 'involve',
            datetime_conversion: new Date('2026-10-15T00:00:00.000Z'),
          }),
        ]);
        const service = build();
        const whole = (await service.previewPartnerRefresh(
          { partner: 'optimise', cohort: '2026-10' },
          ADMIN,
          HQ_ACCESS,
        )) as { summary: Row };
        expect(whole.summary.cohort_before).toEqual({ count: 2 });
        const offer = (await service.previewPartnerRefresh(
          { partner: 'optimise', cohort: '2026-10', offer_id: 901 },
          ADMIN,
          HQ_ACCESS,
        )) as { summary: Row };
        expect(offer.summary.cohort_before).toEqual({ count: 1 });
      });
    });

    describe('the per-ID re-read (findInvolveConversionStatus)', () => {
      it('reads each Involve status before and after its sync from the store', async () => {
        await h.seedConversions([
          conversion(51, { conversion_status: 'pending' }),
          conversion(52, { conversion_status: 'pending', source: 'optimise' }),
        ]);
        const synced: string[] = [];
        const service = build({
          jobService: {
            syncConversionByConversionId: async (id: string) => {
              synced.push(id);
            },
          },
          adminActivity: { append: async () => undefined },
        });
        const shown = (await service.previewInvolveRereadIds(
          { conversion_ids: ['51', '52'] },
          ADMIN,
          HQ_ACCESS,
        )) as { preview_token: string };
        const answer = (await service.applyInvolveRereadIds(
          {
            conversion_ids: ['51', '52'],
            reason: 'Involve fixed these approvals (ticket IA-88213)',
            confirm: true,
            preview_token: shown.preview_token,
            idempotency_key: 'idem-p4b-000001',
          },
          ADMIN,
          HQ_ACCESS,
        )) as { results: Row[] };
        expect(synced).toEqual(['51', '52']);
        expect(
          answer.results.map((row) => [row.conversion_id, row.before]),
        ).toEqual([
          ['51', 'pending'],
          ['52', null],
        ]);
      });
    });
  });
}
