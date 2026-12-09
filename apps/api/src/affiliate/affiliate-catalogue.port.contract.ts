import { Logger } from '@nestjs/common';
import { Types, type ClientSession } from 'mongoose';

import { unavailableAffiliateSyncPatch } from './affiliate-commercial-sync';
import type { AffiliateCataloguePort } from './affiliate-catalogue.port';
import {
  capCurrencyMismatchFor,
  planCapCurrencyWrite,
  settleCapCurrency,
  type HeldCapCurrency,
} from './cap-currency-guard';
import type { CatalogueActor, FeedVerdict } from './catalogue-visibility';

/**
 * #6398 Part 7a: what every store behind `AffiliateCataloguePort` must do,
 * run on the in-memory stand-in (the leg PR CI runs) and on MongoDB.
 *
 * Every method gets, as #6896's review asks (H1, H2): a decoy stored before
 * its target for each predicate, so a dropped predicate meets the decoy
 * first; rows stored without each optional field (the MongoDB leg stores
 * them with `collection.insertOne`, so no schema default fills them); every
 * write read back, with its miss case; a rollback case for each write that
 * takes a session; and answers checked as plain rows with ObjectId `_id` and
 * Date fields.
 */
export interface AffiliateCatalogueContractHarness {
  /** The port on the store as it is now. */
  port(): AffiliateCataloguePort;
  /**
   * A port whose every store call fails, the Fee Structure read included. A
   * read fails only on a stored row.
   */
  broken(): AffiliateCataloguePort;
  reset(): Promise<void>;
  /** Stores a row exactly as given: no schema default, no cast. */
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedBaseline(doc: Record<string, unknown>): Promise<void>;
  /** #6398 Part 7c: stores a brand exactly as given. */
  seedBrand(doc: Record<string, unknown>): Promise<void>;
  /** #6398 Part 8: stores a Fee Structure row exactly as given. */
  seedFee(doc: Record<string, unknown>): Promise<void>;
  /**
   * #6398 Part 8: the port on a store wired without the Fee Structure, as
   * Nest leaves the adapter when a module does not register FeeRate.
   */
  noFeeStructure(): AffiliateCataloguePort;
  /** Changes an offer on the caller's transaction before a port call. */
  patchOffer(
    id: Types.ObjectId,
    patch: Record<string, unknown>,
    session: ClientSession,
  ): Promise<void>;
  /** Every stored row visible to the caller, as the store keeps it. */
  offers(session?: ClientSession): Promise<Record<string, unknown>[]>;
  baselines(): Promise<Record<string, unknown>[]>;
  /** False when the store cannot run transactions; the rollback cases skip. */
  transactions(): boolean;
  /** Runs `work` on a session inside a transaction, then aborts it. */
  abortedTransaction(
    work: (session: ClientSession) => Promise<void>,
  ): Promise<void>;
  /** True when the store allows duplicate `(source, offer_id)` rows (Mongo without autoIndex / fake). */
  supportsDuplicateSourceOfferId?: () => boolean;
  /** True when `source: null` is distinguishable from an absent `source` field. */
  supportsNullSourceDistinction?: () => boolean;
  /** True when `offers.brand_id` accepts non-24-hex strings. */
  supportsNonHexBrandId?: () => boolean;
  /** True when the store allows duplicate `brand_slug` values on `brands`. */
  supportsDuplicateBrandSlug?: () => boolean;
  /** True when SQL NULL collapses explicit `null` and omitted fields on `offers`. */
  omitSqlNullOfferKeys?: () => boolean;
}

const OLD = new Date('2026-10-01T00:00:00.000Z');
const NOW = new Date('2026-11-22T05:00:00.000Z');
const LATER = new Date('2026-11-23T05:00:00.000Z');

const ACTOR: CatalogueActor = {
  type: 'system',
  id: 'catalogue-sync:optimise',
  label: 'Optimise catalogue sync',
};
const PATCH = unavailableAffiliateSyncPatch(NOW);

const GOOD: FeedVerdict = { hide: true, feedCount: 3, baselineCount: null };
const SHORT_LIST: FeedVerdict = {
  hide: false,
  why: 'short_list',
  feedCount: 3,
  baselineCount: 9,
  minimumCount: 8,
};
const FEED_INCOMPLETE: FeedVerdict = {
  hide: false,
  why: 'feed_incomplete',
  feedCount: 2,
  baselineCount: null,
  minimumCount: null,
};
const BASELINE_DOWN: FeedVerdict = {
  hide: false,
  why: 'baseline_unavailable',
  feedCount: 5,
  baselineCount: null,
  minimumCount: null,
};

const HELD = 'partner_currency_held';

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

/**
 * The fields the port keeps. MongoDB's schema adds its own `createdAt` and
 * `updatedAt` (and `__v`) to the rows it writes; they are the schema's, not
 * the port's, so the contract reads every field but those.
 */
function portFields(row: Record<string, unknown>): Record<string, unknown> {
  const { createdAt: _c, updatedAt: _u, __v: _v, ...rest } = row;
  return rest;
}

function expectedOffer(
  h: AffiliateCatalogueContractHarness,
  row: Record<string, unknown>,
): Record<string, unknown> {
  if (!h.omitSqlNullOfferKeys?.()) return row;
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  );
}

async function storedOffer(
  h: AffiliateCatalogueContractHarness,
  id: Types.ObjectId,
  session?: ClientSession,
): Promise<Record<string, unknown>> {
  const row = (await h.offers(session)).find(
    (each) => String(each._id) === String(id),
  );
  if (!row) throw new Error(`no stored offer ${String(id)}`);
  return expectedOffer(h, portFields(row));
}

async function storedBaseline(
  h: AffiliateCatalogueContractHarness,
  id: string,
): Promise<Record<string, unknown> | undefined> {
  const row = (await h.baselines()).find((each) => each._id === id);
  return row ? portFields(row) : undefined;
}

function byId<T extends { _id?: unknown }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));
}

function hiddenFields(wasLive: boolean): Record<string, unknown> {
  return {
    partner_hidden_reason: 'partner_dropped',
    partner_hidden_at: NOW,
    partner_hidden_by_type: 'system',
    partner_hidden_by_id: 'catalogue-sync:optimise',
    partner_hidden_by_label: 'Optimise catalogue sync',
    partner_hidden_was_live: wasLive,
  };
}

/** The nine fields the hide sweep reads, as a row stores them. */
const SWEEP_FIELDS = [
  '_id',
  'offer_id',
  'source',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'status',
  'disabled',
  'cashback_allowed',
] as const;

function sweepRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    SWEEP_FIELDS.filter((field) => field in row).map((field) => [
      field,
      row[field],
    ]),
  );
}

function capRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    ['_id', 'currency', 'cap_currency', 'max_cap', 'upsize_max_cap']
      .filter((field) => field in row)
      .map((field) => [field, row[field]]),
  );
}

/** #6398 Part 7b: the seven fields the mint reads, as a row stores them. */
const MINT_FIELDS = [
  '_id',
  'source',
  'offer_id',
  'merchant_id',
  'preview_url',
  'tracking_link',
  'merchant_domains',
  'shop_now_url',
] as const;

/** The fields the auto-return reads from each candidate. */
const CANDIDATE_FIELDS = [
  '_id',
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'tracking_link',
  'cashback_allowed',
  'commission_store',
  'product_type',
  'partner_hidden_reason',
  'partner_hidden_was_live',
  'consecutive_mint_failures',
  'mint_circuit_last_failure_at',
] as const;

function only(
  row: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter((field) => field in row).map((field) => [field, row[field]]),
  );
}

/** #6398 Part 7c: the brand the backup partner cases read. */
const BACKUP_BRAND = oid(0x7cb0);

/** The eight fields the backup partner reads from the primary row. */
const PRIMARY_FIELDS = [
  '_id',
  'brand_id',
  'source',
  'countries',
  'countries_iso',
  'is_global',
  'tracking_link',
  'provider_offer_id',
] as const;

/** The fields the backup partner reads from each candidate. */
const CANDIDATE_LINK_FIELDS = [
  '_id',
  'source',
  'offer_id',
  'merchant_id',
  'offer_name',
  'countries',
  'countries_iso',
  'is_global',
] as const;

/** The fields the auto-live reads from each waiting programme. */
const AUTO_LIVE_FIELDS = [
  '_id',
  'source',
  'offer_id',
  'brand_id',
  'cashback_allowed',
  'partner_availability',
  'tracking_link',
  'commission_store',
  'product_type',
] as const;

/** #6398 Part 8: the brand the rate refresh cases read. */
const REFRESH_BRAND = oid(0x8b00);

/** The fields the Manual fee flag's before read takes from the row. */
const FEE_BEFORE_FIELDS = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'fee_mode',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
  'countries_iso',
  'countries',
] as const;

const FEE_SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';

/** The brand fields the auto-live reads. */
const BRAND_LOGO_FIELDS = [
  '_id',
  'disabled',
  'logo',
  'logo_asset',
  'logo_circle',
  'logo_circle_asset',
  'banner',
  'banner_asset',
] as const;

const MERCHANT_HOP = {
  class: 'merchant' as const,
  status: 302,
  host: 'www.shop.example',
  error: null,
  remap_previous_offer_id: null,
  remap_next_offer_id: null,
};

const RETURN_ACTOR: CatalogueActor = {
  type: 'system',
  id: 'catalogue-auto-return:involve',
  label: 'Catalogue auto-return',
};

/** What a link check saves, at `at`. */
function hopFields(at: Date): Record<string, unknown> {
  return {
    tracking_hop_class: 'merchant',
    tracking_hop_probed_at: at,
    tracking_hop_status: 302,
    tracking_hop_host: 'www.shop.example',
    tracking_hop_error: null,
    tracking_hop_remap_previous_offer_id: null,
    tracking_hop_remap_next_offer_id: null,
  };
}

type SeededRow = Record<string, unknown> & {
  _id: Types.ObjectId;
  offer_id: number;
};

/** A hidden programme the Involve auto-return can bring back. */
function hiddenRow(n: number, extra: Record<string, unknown> = {}): SeededRow {
  return {
    _id: oid(n),
    source: 'involve',
    offer_id: 7000 + n,
    merchant_id: 1,
    offer_name: `Shop ${n}`,
    tracking_link: `https://track.example/${n}`,
    disabled: false,
    status: 'approved',
    cashback_allowed: true,
    partner_availability: 'unavailable',
    partner_hidden_reason: 'partner_dropped',
    partner_hidden_at: OLD,
    partner_hidden_by_type: 'system',
    partner_hidden_by_id: 'catalogue-sync:involve',
    partner_hidden_by_label: 'Involve catalogue sync',
    partner_hidden_was_live: true,
    ...extra,
  };
}

/** A mint-circuit failure count at the threshold: the circuit is open. */
const OPEN_CIRCUIT = {
  consecutive_mint_failures: 10,
  mint_circuit_last_failure_at: new Date(NOW.getTime() - 60_000),
};

export function describeAffiliateCataloguePortContract(
  label: string,
  harness: () => AffiliateCatalogueContractHarness,
): void {
  describe(label, () => {
    let h: AffiliateCatalogueContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('readFeedBaseline', () => {
      it('reads the count stored for the source it names, past rows of other sources stored first', async () => {
        await h.seedBaseline({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD,
        });
        await h.seedBaseline({
          _id: 'accesstrade',
          last_good_count: 2,
          last_good_at: OLD,
        });
        await h.seedBaseline({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
        });
        await expect(h.port().readFeedBaseline('involve')).resolves.toBe(9);
        await expect(h.port().readFeedBaseline('optimise')).resolves.toBe(4);
      });

      it('reads a missing baseline as undefined', async () => {
        await h.seedBaseline({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD,
        });
        await expect(
          h.port().readFeedBaseline('involve'),
        ).resolves.toBeUndefined();
      });

      it('reads a row stored without a good count as undefined, and a stored count exactly as stored', async () => {
        await h.seedBaseline({
          _id: 'involve',
          last_refused_count: 3,
          last_refused_at: OLD,
          last_refused_why: 'short_list',
        });
        await h.seedBaseline({ _id: 'optimise', last_good_count: 0 });
        await expect(
          h.port().readFeedBaseline('involve'),
        ).resolves.toBeUndefined();
        await expect(h.port().readFeedBaseline('optimise')).resolves.toBe(0);
      });

      it('rethrows a broken read', async () => {
        await h.seedBaseline({ _id: 'involve', last_good_count: 9 });
        await expect(h.broken().readFeedBaseline('involve')).rejects.toThrow();
      });
    });

    describe('recordFeedVerdict', () => {
      it('records a good verdict on a missing baseline, creating its row and touching no other', async () => {
        await h.seedBaseline({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD,
        });
        await h.port().recordFeedVerdict('involve', GOOD, NOW);
        const row = await storedBaseline(h, 'involve');
        expect(row).toStrictEqual({
          _id: 'involve',
          last_good_count: 3,
          last_good_at: NOW,
        });
        expect(row?.last_good_at).toBeInstanceOf(Date);
        expect(await storedBaseline(h, 'optimise')).toStrictEqual({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD,
        });
      });

      it('replaces the good run of the source it names only, and keeps a refused run stored beside it', async () => {
        await h.seedBaseline({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
          last_refused_count: 2,
          last_refused_at: OLD,
          last_refused_why: 'short_list',
        });
        await h.seedBaseline({
          _id: 'optimise',
          last_good_count: 4,
          last_good_at: OLD,
        });
        await h
          .port()
          .recordFeedVerdict(
            'optimise',
            { hide: true, feedCount: 5, baselineCount: 4 },
            NOW,
          );
        expect(await storedBaseline(h, 'optimise')).toStrictEqual({
          _id: 'optimise',
          last_good_count: 5,
          last_good_at: NOW,
        });
        expect(await storedBaseline(h, 'involve')).toStrictEqual({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
          last_refused_count: 2,
          last_refused_at: OLD,
          last_refused_why: 'short_list',
        });
        await h
          .port()
          .recordFeedVerdict(
            'involve',
            { hide: true, feedCount: 11, baselineCount: 9 },
            LATER,
          );
        expect(await storedBaseline(h, 'involve')).toStrictEqual({
          _id: 'involve',
          last_good_count: 11,
          last_good_at: LATER,
          last_refused_count: 2,
          last_refused_at: OLD,
          last_refused_why: 'short_list',
        });
      });

      it('records a refused verdict beside the good run and never replaces it', async () => {
        await h.seedBaseline({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
        });
        await h.port().recordFeedVerdict('involve', SHORT_LIST, NOW);
        const row = await storedBaseline(h, 'involve');
        expect(row).toStrictEqual({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
          last_refused_count: 3,
          last_refused_at: NOW,
          last_refused_why: 'short_list',
        });
        expect(row?.last_refused_at).toBeInstanceOf(Date);
      });

      it('records a refused verdict on a missing baseline with no good run', async () => {
        await h.port().recordFeedVerdict('optimise', FEED_INCOMPLETE, NOW);
        expect(await storedBaseline(h, 'optimise')).toStrictEqual({
          _id: 'optimise',
          last_refused_count: 2,
          last_refused_at: NOW,
          last_refused_why: 'feed_incomplete',
        });
      });

      it('records nothing for a baseline_unavailable refusal', async () => {
        await h.seedBaseline({
          _id: 'involve',
          last_good_count: 9,
          last_good_at: OLD,
        });
        await h.port().recordFeedVerdict('involve', BASELINE_DOWN, NOW);
        await h.port().recordFeedVerdict('optimise', BASELINE_DOWN, NOW);
        expect((await h.baselines()).map(portFields)).toStrictEqual([
          { _id: 'involve', last_good_count: 9, last_good_at: OLD },
        ]);
      });

      it('rethrows a broken write', async () => {
        await expect(
          h.broken().recordFeedVerdict('involve', GOOD, NOW),
        ).rejects.toThrow();
      });
    });

    describe('hideProgrammesMissingFromFeed', () => {
      const FILTER = { source: 'optimise', offer_id: { $nin: [11] } };
      const LIVE_FIELDS = {
        status: 'approved',
        disabled: false,
        partner_availability: 'available',
        cashback_allowed: true,
      };
      const getRows = () => ({
        // Decoys first: one the feed lists, one of another partner.
        inFeed: {
          _id: oid(0xd1),
          source: 'optimise',
          offer_id: 11,
          offer_name: 'In the feed',
          ...LIVE_FIELDS,
        },
        otherPartner: {
          _id: oid(0xd2),
          source: 'involve',
          offer_id: 12,
          offer_name: 'Another partner',
          ...LIVE_FIELDS,
        },
        live: {
          _id: oid(0xa1),
          source: 'optimise',
          offer_id: 21,
          brand_id:
            h.supportsNonHexBrandId?.() === false ? oid(0x21b) : 'brand-21',
          offer_name: 'Live',
          offer_name_display: 'Live shop',
          merchant_id: 2100,
          ...LIVE_FIELDS,
        },
        pending: {
          _id: oid(0xa2),
          source: 'optimise',
          offer_id: 22,
          offer_name: 'Pending review',
          ...LIVE_FIELDS,
          status: 'pending_review',
        },
        rejected: {
          _id: oid(0xa3),
          source: 'optimise',
          offer_id: 23,
          offer_name: 'Rejected',
          ...LIVE_FIELDS,
          status: 'rejected',
        },
        disabled: {
          _id: oid(0xa4),
          source: 'optimise',
          offer_id: 24,
          offer_name: 'Disabled',
          ...LIVE_FIELDS,
          disabled: true,
        },
        noCashback: {
          _id: oid(0xa5),
          source: 'optimise',
          offer_id: 25,
          offer_name: 'Cashback not allowed',
          ...LIVE_FIELDS,
          cashback_allowed: false,
        },
        alreadyHidden: {
          _id: oid(0xa6),
          source: 'optimise',
          offer_id: 26,
          offer_name: 'Already hidden',
          ...LIVE_FIELDS,
          partner_availability: 'unavailable',
          partner_hidden_reason: 'link_paused',
          partner_hidden_at: OLD,
          partner_hidden_was_live: true,
          partner_last_synced_at: OLD,
        },
        // Stored without any liveness field: live by every clause.
        bare: {
          _id: oid(0xa7),
          source: 'optimise',
          offer_id: 27,
          offer_name: 'No liveness fields',
        },
        // Not live, and stored without partner_availability.
        pendingBare: {
          _id: oid(0xa8),
          source: 'optimise',
          offer_id: 28,
          offer_name: 'Pending, no availability',
          status: 'pending_review',
        },
      });

      async function seedWorld(): Promise<ReturnType<typeof getRows>> {
        const rows = getRows();
        for (const row of Object.values(rows)) await h.seedOffer(row);
        return rows;
      }

      it('answers the rows it could hide as stored, the nine fields only, past decoys stored first', async () => {
        const rows = await seedWorld();
        const hidden = await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        expect(byId(hidden)).toStrictEqual(
          byId(
            [
              rows.live,
              rows.pending,
              rows.rejected,
              rows.disabled,
              rows.noCashback,
              rows.bare,
              rows.pendingBare,
            ].map(sweepRow),
          ),
        );
        for (const row of hidden) {
          expect(row._id).toBeInstanceOf(Types.ObjectId);
        }
      });

      it('marks the live rows was-live true and the others false, keeps an older hide, and stamps every row the filter matches', async () => {
        const rows = await seedWorld();
        await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        for (const row of [rows.live, rows.bare]) {
          expect(await storedOffer(h, row._id)).toStrictEqual(
            expectedOffer(h, {
              ...row,
              ...PATCH,
              ...hiddenFields(true),
            }),
          );
        }
        for (const row of [
          rows.pending,
          rows.rejected,
          rows.disabled,
          rows.noCashback,
          rows.pendingBare,
        ]) {
          expect(await storedOffer(h, row._id)).toStrictEqual(
            expectedOffer(h, {
              ...row,
              ...PATCH,
              ...hiddenFields(false),
            }),
          );
        }
        expect(await storedOffer(h, rows.alreadyHidden._id)).toStrictEqual(
          expectedOffer(h, {
            ...rows.alreadyHidden,
            ...PATCH,
          }),
        );
        expect(await storedOffer(h, rows.inFeed._id)).toStrictEqual(
          rows.inFeed,
        );
        expect(await storedOffer(h, rows.otherPartner._id)).toStrictEqual(
          rows.otherPartner,
        );
        const live = await storedOffer(h, rows.live._id);
        expect(live.partner_hidden_at).toBeInstanceOf(Date);
      });

      it('answers nothing and hides nothing when every row is listed or already hidden, and still stamps the hidden one', async () => {
        const rows = getRows();
        await h.seedOffer(rows.inFeed);
        await h.seedOffer(rows.alreadyHidden);
        const hidden = await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        expect(hidden).toStrictEqual([]);
        expect(await storedOffer(h, rows.alreadyHidden._id)).toStrictEqual(
          expectedOffer(h, {
            ...rows.alreadyHidden,
            ...PATCH,
          }),
        );
        expect(await storedOffer(h, rows.inFeed._id)).toStrictEqual(
          rows.inFeed,
        );
      });

      it('writes nothing outside an aborted session', async () => {
        if (!h.transactions()) return;
        await seedWorld();
        const before = await h.offers();
        let hidden: unknown[] = [];
        await h.abortedTransaction(async (session) => {
          hidden = await h.port().hideProgrammesMissingFromFeed({
            filter: FILTER,
            patch: PATCH,
            actor: ACTOR,
            now: NOW,
            session,
          });
        });
        expect(hidden).toHaveLength(7);
        expect(byId(await h.offers())).toStrictEqual(byId(before));
      });

      it('sweeps the offers made available in the caller session and excludes the offers made unavailable there', async () => {
        if (!h.transactions()) return;
        const rows = getRows();
        const madeAvailable = {
          ...rows.live,
          partner_availability: 'unavailable',
        };
        const madeUnavailable = rows.pending;
        await h.seedOffer(madeAvailable);
        await h.seedOffer(madeUnavailable);
        const before = await h.offers();

        await h.abortedTransaction(async (session) => {
          await h.patchOffer(
            madeAvailable._id,
            { partner_availability: 'available' },
            session,
          );
          await h.patchOffer(
            madeUnavailable._id,
            { partner_availability: 'unavailable' },
            session,
          );
          const hidden = await h.port().hideProgrammesMissingFromFeed({
            filter: FILTER,
            patch: PATCH,
            actor: ACTOR,
            now: NOW,
            session,
          });

          expect(hidden).toStrictEqual([sweepRow(madeAvailable)]);
          expect(
            await storedOffer(h, madeAvailable._id, session),
          ).toStrictEqual(
            expectedOffer(h, {
              ...madeAvailable,
              ...PATCH,
              ...hiddenFields(true),
            }),
          );
          expect(
            await storedOffer(h, madeUnavailable._id, session),
          ).toStrictEqual(
            expectedOffer(h, {
              ...madeUnavailable,
              ...PATCH,
            }),
          );
        });

        expect(byId(await h.offers())).toStrictEqual(byId(before));
      });

      it('rethrows a broken store', async () => {
        await seedWorld();
        await expect(
          h.broken().hideProgrammesMissingFromFeed({
            filter: FILTER,
            patch: PATCH,
            actor: ACTOR,
            now: NOW,
          }),
        ).rejects.toThrow();
      });
    });

    describe('clearPartnerCurrencyHeld', () => {
      const record = { currency: 'USD', kept: 'THB', since: OLD };
      const decoy = {
        _id: oid(0xc1),
        offer_id: 31,
        currency: 'THB',
        [HELD]: record,
      };
      const target = {
        _id: oid(0xc2),
        offer_id: 32,
        currency: 'THB',
        [HELD]: { ...record, entry_at: OLD },
      };

      it('removes the whole record of the program it names and no other', async () => {
        await h.seedOffer(decoy);
        await h.seedOffer(target);
        await h.port().clearPartnerCurrencyHeld(target._id);
        expect(await storedOffer(h, target._id)).toStrictEqual({
          _id: target._id,
          offer_id: 32,
          currency: 'THB',
        });
        expect(await storedOffer(h, decoy._id)).toStrictEqual(decoy);
      });

      it('leaves a program stored without a record as it is', async () => {
        const bare = { _id: oid(0xc3), offer_id: 33, currency: 'THB' };
        await h.seedOffer(decoy);
        await h.seedOffer(bare);
        await h.port().clearPartnerCurrencyHeld(bare._id);
        expect(await storedOffer(h, bare._id)).toStrictEqual(bare);
        expect(await storedOffer(h, decoy._id)).toStrictEqual(decoy);
      });

      it('writes nothing outside an aborted session', async () => {
        if (!h.transactions()) return;
        await h.seedOffer(target);
        await h.abortedTransaction(async (session) => {
          await h.port().clearPartnerCurrencyHeld(target._id, session);
        });
        expect(await storedOffer(h, target._id)).toStrictEqual(target);
      });

      it('rethrows a broken write', async () => {
        await h.seedOffer(target);
        await expect(
          h.broken().clearPartnerCurrencyHeld(target._id),
        ).rejects.toThrow();
      });
    });

    describe('writeGuardedCurrency', () => {
      const held = { currency: 'SGD', kept: 'THB', since: OLD };
      const uncapped = {
        _id: oid(0xe1),
        offer_id: 41,
        currency: 'THB',
        max_cap: 0,
        upsize_max_cap: 0,
        cap_currency: 'THB',
        [HELD]: held,
      };

      it('writes the currency on a program with no cap and drops its cap currency and held record', async () => {
        await h.seedOffer(uncapped);
        await expect(
          h.port().writeGuardedCurrency(uncapped._id, 'SGD'),
        ).resolves.toBe(true);
        expect(await storedOffer(h, uncapped._id)).toStrictEqual({
          _id: uncapped._id,
          offer_id: 41,
          currency: 'SGD',
          max_cap: 0,
          upsize_max_cap: 0,
        });
      });

      it('writes on a program stored without either cap, or with null caps', async () => {
        const bare = { _id: oid(0xe2), offer_id: 42, currency: 'THB' };
        const nulls = {
          _id: oid(0xe3),
          offer_id: 43,
          currency: 'THB',
          max_cap: null,
          upsize_max_cap: null,
        };
        await h.seedOffer(bare);
        await h.seedOffer(nulls);
        await expect(
          h.port().writeGuardedCurrency(bare._id, 'VND'),
        ).resolves.toBe(true);
        await expect(
          h.port().writeGuardedCurrency(nulls._id, 'VND'),
        ).resolves.toBe(true);
        expect(await storedOffer(h, bare._id)).toStrictEqual({
          ...bare,
          currency: 'VND',
        });
        expect(await storedOffer(h, nulls._id)).toStrictEqual(
          expectedOffer(h, {
            ...nulls,
            currency: 'VND',
          }),
        );
      });

      it('keeps a capped program as it is, past an uncapped decoy stored first', async () => {
        const capped = {
          _id: oid(0xe4),
          offer_id: 44,
          currency: 'THB',
          max_cap: 100,
          upsize_max_cap: 0,
          cap_currency: 'THB',
          [HELD]: held,
        };
        const upsizeCapped = {
          _id: oid(0xe5),
          offer_id: 45,
          currency: 'THB',
          upsize_max_cap: 50,
        };
        await h.seedOffer(uncapped);
        await h.seedOffer(capped);
        await h.seedOffer(upsizeCapped);
        await expect(
          h.port().writeGuardedCurrency(capped._id, 'SGD'),
        ).resolves.toBe(false);
        await expect(
          h.port().writeGuardedCurrency(upsizeCapped._id, 'SGD'),
        ).resolves.toBe(false);
        expect(await storedOffer(h, capped._id)).toStrictEqual(capped);
        expect(await storedOffer(h, upsizeCapped._id)).toStrictEqual(
          upsizeCapped,
        );
        expect(await storedOffer(h, uncapped._id)).toStrictEqual(uncapped);
      });

      it('writes nothing outside an aborted session', async () => {
        if (!h.transactions()) return;
        await h.seedOffer(uncapped);
        let written: boolean | undefined;
        await h.abortedTransaction(async (session) => {
          written = await h
            .port()
            .writeGuardedCurrency(uncapped._id, 'SGD', session);
        });
        expect(written).toBe(true);
        expect(await storedOffer(h, uncapped._id)).toStrictEqual(uncapped);
      });

      it('rethrows a broken write', async () => {
        await h.seedOffer(uncapped);
        await expect(
          h.broken().writeGuardedCurrency(uncapped._id, 'SGD'),
        ).rejects.toThrow();
      });
    });

    describe('recordCapCurrency', () => {
      it('records the currency it is given on a program stored without one, or with null, past a decoy stored first', async () => {
        const decoy = { _id: oid(0xf1), offer_id: 51, currency: 'SGD' };
        const bare = { _id: oid(0xf2), offer_id: 52, currency: 'SGD' };
        const nulled = {
          _id: oid(0xf3),
          offer_id: 53,
          currency: 'THB',
          cap_currency: null,
        };
        await h.seedOffer(decoy);
        await h.seedOffer(bare);
        await h.seedOffer(nulled);
        await expect(h.port().recordCapCurrency(bare._id, 'USD')).resolves.toBe(
          true,
        );
        await expect(
          h.port().recordCapCurrency(nulled._id, 'THB'),
        ).resolves.toBe(true);
        expect(await storedOffer(h, bare._id)).toStrictEqual({
          ...bare,
          cap_currency: 'USD',
        });
        expect(await storedOffer(h, nulled._id)).toStrictEqual({
          ...nulled,
          cap_currency: 'THB',
        });
        expect(await storedOffer(h, decoy._id)).toStrictEqual(decoy);
      });

      it('never replaces a recorded cap currency', async () => {
        const recorded = {
          _id: oid(0xf4),
          offer_id: 54,
          currency: 'THB',
          cap_currency: 'USD',
        };
        await h.seedOffer(recorded);
        await expect(
          h.port().recordCapCurrency(recorded._id, 'THB'),
        ).resolves.toBe(false);
        expect(await storedOffer(h, recorded._id)).toStrictEqual(recorded);
      });

      it('writes nothing outside an aborted session', async () => {
        if (!h.transactions()) return;
        const bare = { _id: oid(0xf5), offer_id: 55, currency: 'SGD' };
        await h.seedOffer(bare);
        let written: boolean | undefined;
        await h.abortedTransaction(async (session) => {
          written = await h.port().recordCapCurrency(bare._id, 'USD', session);
        });
        expect(written).toBe(true);
        expect(await storedOffer(h, bare._id)).toStrictEqual(bare);
      });

      it('rethrows a broken write', async () => {
        const bare = { _id: oid(0xf6), offer_id: 56 };
        await h.seedOffer(bare);
        await expect(
          h.broken().recordCapCurrency(bare._id, 'USD'),
        ).rejects.toThrow();
      });
    });

    describe('recordPartnerCurrencyHeld', () => {
      const change = { currency: 'USD', kept: 'THB' };

      it('records the change with its time on a program that still has the currency it was read with, past a decoy stored first', async () => {
        const decoy = { _id: oid(0x101), offer_id: 61, currency: 'THB' };
        const target = { _id: oid(0x102), offer_id: 62, currency: 'THB' };
        await h.seedOffer(decoy);
        await h.seedOffer(target);
        const start = Date.now();
        await expect(
          h.port().recordPartnerCurrencyHeld({
            programId: target._id,
            storedCurrency: 'THB',
            ...change,
          }),
        ).resolves.toBe(true);
        const row = await storedOffer(h, target._id);
        const record = row[HELD] as Record<string, unknown>;
        expect(record).toStrictEqual({
          currency: 'USD',
          kept: 'THB',
          since: expect.any(Date),
        });
        const since = (record.since as Date).getTime();
        expect(since).toBeGreaterThanOrEqual(start - 1000);
        expect(since).toBeLessThanOrEqual(Date.now() + 1000);
        expect(await storedOffer(h, decoy._id)).toStrictEqual(decoy);
      });

      it('keeps the same change already recorded, its time and its marks', async () => {
        const target = {
          _id: oid(0x103),
          offer_id: 63,
          currency: 'THB',
          [HELD]: { currency: 'USD', kept: 'THB', since: OLD, entry_at: OLD },
        };
        await h.seedOffer(target);
        await expect(
          h.port().recordPartnerCurrencyHeld({
            programId: target._id,
            storedCurrency: 'THB',
            ...change,
          }),
        ).resolves.toBe(false);
        expect(await storedOffer(h, target._id)).toStrictEqual(target);
      });

      it('replaces a record of another change, including one that shares only its currency or only its kept code', async () => {
        const otherCurrency = {
          _id: oid(0x104),
          offer_id: 64,
          currency: 'THB',
          [HELD]: { currency: 'SGD', kept: 'THB', since: OLD },
        };
        const otherKept = {
          _id: oid(0x105),
          offer_id: 65,
          currency: 'THB',
          [HELD]: { currency: 'USD', kept: 'VND', since: OLD },
        };
        await h.seedOffer(otherCurrency);
        await h.seedOffer(otherKept);
        for (const row of [otherCurrency, otherKept]) {
          await expect(
            h.port().recordPartnerCurrencyHeld({
              programId: row._id,
              storedCurrency: 'THB',
              ...change,
            }),
          ).resolves.toBe(true);
          const record = (await storedOffer(h, row._id))[HELD] as Record<
            string,
            unknown
          >;
          expect(record).toStrictEqual({
            currency: 'USD',
            kept: 'THB',
            since: expect.any(Date),
          });
          expect(record.since).not.toEqual(OLD);
        }
      });

      it('records nothing when the stored currency changed since the read', async () => {
        const moved = { _id: oid(0x106), offer_id: 66, currency: 'VND' };
        await h.seedOffer(moved);
        await expect(
          h.port().recordPartnerCurrencyHeld({
            programId: moved._id,
            storedCurrency: 'THB',
            ...change,
          }),
        ).resolves.toBe(false);
        expect(await storedOffer(h, moved._id)).toStrictEqual(moved);
      });

      it('matches a program stored without a currency to a read that found none, and only that one', async () => {
        const bare = { _id: oid(0x107), offer_id: 67 };
        const withCurrency = { _id: oid(0x108), offer_id: 68, currency: 'THB' };
        await h.seedOffer(bare);
        await h.seedOffer(withCurrency);
        await expect(
          h.port().recordPartnerCurrencyHeld({
            programId: bare._id,
            storedCurrency: undefined,
            currency: 'USD',
            kept: '',
          }),
        ).resolves.toBe(true);
        await expect(
          h.port().recordPartnerCurrencyHeld({
            programId: withCurrency._id,
            storedCurrency: undefined,
            currency: 'USD',
            kept: '',
          }),
        ).resolves.toBe(false);
        expect((await storedOffer(h, bare._id))[HELD]).toStrictEqual({
          currency: 'USD',
          kept: '',
          since: expect.any(Date),
        });
        expect(await storedOffer(h, withCurrency._id)).toStrictEqual(
          withCurrency,
        );
      });

      it('writes nothing outside an aborted session', async () => {
        if (!h.transactions()) return;
        const target = { _id: oid(0x109), offer_id: 69, currency: 'THB' };
        await h.seedOffer(target);
        let written: boolean | undefined;
        await h.abortedTransaction(async (session) => {
          written = await h
            .port()
            .recordPartnerCurrencyHeld(
              { programId: target._id, storedCurrency: 'THB', ...change },
              session,
            );
        });
        expect(written).toBe(true);
        expect(await storedOffer(h, target._id)).toStrictEqual(target);
      });

      it('rethrows a broken write', async () => {
        const target = { _id: oid(0x10a), offer_id: 70, currency: 'THB' };
        await h.seedOffer(target);
        await expect(
          h.broken().recordPartnerCurrencyHeld({
            programId: target._id,
            storedCurrency: 'THB',
            ...change,
          }),
        ).rejects.toThrow();
      });
    });

    describe('findCapPrograms', () => {
      const optimiseRow = {
        _id: oid(0x111),
        offer_id: 71,
        source: 'optimise',
        currency: 'SGD',
        max_cap: 10,
        offer_name: 'Optimise row',
      };
      const otherOffer = {
        _id: oid(0x112),
        offer_id: 72,
        source: 'involve',
        currency: 'THB',
        max_cap: 20,
      };
      const getInvolveRow = () => ({
        _id: oid(0x113),
        offer_id: 71,
        source: 'involve',
        currency: 'THB',
        cap_currency: 'USD',
        max_cap: 300,
        upsize_max_cap: 0,
        offer_name: 'Involve row',
        brand_id:
          h.supportsNonHexBrandId?.() === false ? oid(0x71b) : 'brand-71',
      });
      const nullSource = {
        _id: oid(0x114),
        offer_id: 71,
        source: null,
        currency: 'USD',
        upsize_max_cap: 40,
      };
      const noSource = { _id: oid(0x115), offer_id: 71, max_cap: 5 };

      async function seedPrograms(): Promise<ReturnType<typeof getInvolveRow>> {
        const involveRow = getInvolveRow();
        const list =
          h.supportsDuplicateSourceOfferId?.() === false
            ? [optimiseRow, otherOffer, involveRow, noSource]
            : [optimiseRow, otherOffer, involveRow, nullSource, noSource];
        for (const row of list) {
          await h.seedOffer(row);
        }
        return involveRow;
      }

      it('reads the rows of the offer id whose source is listed, a null entry taking rows with a null or no source, past decoys stored first', async () => {
        const involveRow = await seedPrograms();
        const rows = await h
          .port()
          .findCapPrograms({ offerId: 71, sources: ['involve', null] });
        const expected =
          h.supportsDuplicateSourceOfferId?.() === false
            ? [involveRow, noSource]
            : [involveRow, nullSource, noSource];
        expect(byId(rows)).toStrictEqual(byId(expected.map(capRow)));
        for (const row of rows) {
          expect(row._id).toBeInstanceOf(Types.ObjectId);
        }
      });

      it('reads only the listed source when no null entry is given', async () => {
        await seedPrograms();
        await expect(
          h.port().findCapPrograms({ offerId: 71, sources: ['optimise'] }),
        ).resolves.toStrictEqual([capRow(optimiseRow)]);
        await expect(
          h.port().findCapPrograms({ offerId: 99, sources: ['involve', null] }),
        ).resolves.toStrictEqual([]);
      });

      it('rethrows a broken read', async () => {
        await seedPrograms();
        await expect(
          h.broken().findCapPrograms({ offerId: 71, sources: ['involve'] }),
        ).rejects.toThrow();
      });
    });

    describe('claimHeldMark and releaseHeldMark', () => {
      const record = { currency: 'USD', kept: 'THB' };
      const key = (programId: Types.ObjectId) => ({ programId, ...record });
      const decoy = {
        _id: oid(0x121),
        offer_id: 81,
        [HELD]: { ...record, since: OLD },
      };
      const target = {
        _id: oid(0x122),
        offer_id: 82,
        [HELD]: { ...record, since: OLD },
      };

      it('claims an unset mark on the record it names, past a decoy stored first, and leaves the other mark', async () => {
        await h.seedOffer(decoy);
        await h.seedOffer(target);
        await expect(
          h.port().claimHeldMark(key(target._id), 'entry_at', NOW),
        ).resolves.toBe(true);
        const row = await storedOffer(h, target._id);
        expect(row).toStrictEqual({
          ...target,
          [HELD]: { ...record, since: OLD, entry_at: NOW },
        });
        expect((row[HELD] as Record<string, unknown>).entry_at).toBeInstanceOf(
          Date,
        );
        expect(await storedOffer(h, decoy._id)).toStrictEqual(decoy);
      });

      it('claims a mark stored as null, and never one already set', async () => {
        const nulled = {
          _id: oid(0x123),
          offer_id: 83,
          [HELD]: { ...record, since: OLD, reported_at: null },
        };
        const taken = {
          _id: oid(0x124),
          offer_id: 84,
          [HELD]: { ...record, since: OLD, reported_at: OLD },
        };
        await h.seedOffer(nulled);
        await h.seedOffer(taken);
        await expect(
          h.port().claimHeldMark(key(nulled._id), 'reported_at', NOW),
        ).resolves.toBe(true);
        await expect(
          h.port().claimHeldMark(key(taken._id), 'reported_at', NOW),
        ).resolves.toBe(false);
        expect(await storedOffer(h, nulled._id)).toStrictEqual({
          ...nulled,
          [HELD]: { ...record, since: OLD, reported_at: NOW },
        });
        expect(await storedOffer(h, taken._id)).toStrictEqual(taken);
      });

      it('never claims on a record of another change', async () => {
        await h.seedOffer(target);
        await expect(
          h
            .port()
            .claimHeldMark(
              { programId: target._id, currency: 'SGD', kept: 'THB' },
              'entry_at',
              NOW,
            ),
        ).resolves.toBe(false);
        await expect(
          h
            .port()
            .claimHeldMark(
              { programId: target._id, currency: 'USD', kept: 'VND' },
              'entry_at',
              NOW,
            ),
        ).resolves.toBe(false);
        expect(await storedOffer(h, target._id)).toStrictEqual(target);
      });

      it('releases only the mark this call set, at its own time, and keeps the record and the other mark', async () => {
        const sameRun = {
          ...decoy,
          [HELD]: { ...record, since: OLD, entry_at: NOW, reported_at: OLD },
        };
        const marked = {
          _id: oid(0x125),
          offer_id: 85,
          [HELD]: { ...record, since: OLD, entry_at: NOW, reported_at: OLD },
        };
        const otherRun = {
          _id: oid(0x126),
          offer_id: 86,
          [HELD]: { ...record, since: OLD, entry_at: LATER },
        };
        await h.seedOffer(sameRun);
        await h.seedOffer(marked);
        await h.seedOffer(otherRun);
        await h.port().releaseHeldMark(key(marked._id), 'entry_at', NOW);
        await h.port().releaseHeldMark(key(otherRun._id), 'entry_at', NOW);
        expect(await storedOffer(h, marked._id)).toStrictEqual({
          ...marked,
          [HELD]: { ...record, since: OLD, reported_at: OLD },
        });
        expect(await storedOffer(h, otherRun._id)).toStrictEqual(otherRun);
        expect(await storedOffer(h, sameRun._id)).toStrictEqual(sameRun);
      });

      it.each([
        ['currency', { ...record, currency: 'SGD' }],
        ['kept', { ...record, kept: 'VND' }],
      ])(
        'keeps a same-time mark when its held %s differs',
        async (_field, otherChange) => {
          const marked = {
            ...target,
            [HELD]: { ...otherChange, since: OLD, entry_at: NOW },
          };
          await h.seedOffer(marked);
          await h.port().releaseHeldMark(key(marked._id), 'entry_at', NOW);
          expect(await storedOffer(h, marked._id)).toStrictEqual(marked);
        },
      );

      it('leaves a program stored without a held record unchanged on claim and release', async () => {
        const bare = { _id: target._id, offer_id: target.offer_id };
        await h.seedOffer(bare);
        await expect(
          h.port().claimHeldMark(key(bare._id), 'entry_at', NOW),
        ).resolves.toBe(false);
        expect(await storedOffer(h, bare._id)).toStrictEqual(bare);
        await h.port().releaseHeldMark(key(bare._id), 'entry_at', NOW);
        expect(await storedOffer(h, bare._id)).toStrictEqual(bare);
      });

      it('rethrows a broken claim and a broken release', async () => {
        await h.seedOffer(target);
        await expect(
          h.broken().claimHeldMark(key(target._id), 'entry_at', NOW),
        ).rejects.toThrow();
        await expect(
          h.broken().releaseHeldMark(key(target._id), 'entry_at', NOW),
        ).rejects.toThrow();
      });
    });

    describe('findLiveMintTarget (#6398 Part 7b)', () => {
      const target = {
        _id: oid(0x7b01),
        source: 'optimise',
        offer_id: 501,
        merchant_id: 9,
        offer_name: 'Target',
        preview_url: 'https://shop.example',
        tracking_link: 'https://track.example/501',
        merchant_domains: ['shop.example'],
        shop_now_url: 'https://shop.example/now',
        status: 'approved',
        disabled: false,
      };

      it('reads the live row of the source it names with the seven mint fields, past a decoy for each predicate stored first', async () => {
        if (h.supportsDuplicateSourceOfferId?.() === false) return;
        await h.seedOffer({ ...target, _id: oid(0x7b02), source: 'involve' });
        await h.seedOffer({ ...target, _id: oid(0x7b03), merchant_id: 8 });
        await h.seedOffer({ ...target, _id: oid(0x7b04), offer_id: 502 });
        await h.seedOffer({ ...target, _id: oid(0x7b05), disabled: true });
        await h.seedOffer({
          ...target,
          _id: oid(0x7b06),
          status: 'pending_review',
        });
        await h.seedOffer({ ...target, _id: oid(0x7b07), status: 'rejected' });
        await h.seedOffer({
          ...target,
          _id: oid(0x7b08),
          partner_availability: 'unavailable',
        });
        await h.seedOffer({
          ...target,
          _id: oid(0x7b09),
          cashback_allowed: false,
        });
        await h.seedOffer(target);
        const row = await h.port().findLiveMintTarget({
          source: 'optimise',
          offerId: 501,
          merchantId: 9,
        });
        expect(row).toStrictEqual(only(target, MINT_FIELDS));
        expect(row?._id).toBeInstanceOf(Types.ObjectId);
      });

      it("for involve, takes a row stored without a source and leaves another network's row", async () => {
        const { source: _s, ...legacy } = target;
        await h.seedOffer({ ...target, _id: oid(0x7b0a), source: 'optimise' });
        await h.seedOffer(legacy);
        await expect(
          h.port().findLiveMintTarget({
            source: 'involve',
            offerId: 501,
            merchantId: 9,
          }),
        ).resolves.toStrictEqual(only(legacy, MINT_FIELDS));
        await expect(
          h.port().findLiveMintTarget({
            source: 'accesstrade',
            offerId: 501,
            merchantId: 9,
          }),
        ).resolves.toBeNull();
      });

      it('answers null when the only matching row is hidden, off or unapproved', async () => {
        await h.seedOffer({ ...target, partner_availability: 'unavailable' });
        await expect(
          h.port().findLiveMintTarget({
            source: 'optimise',
            offerId: 501,
            merchantId: 9,
          }),
        ).resolves.toBeNull();
      });

      it('mint-target-read: rethrows a broken read', async () => {
        await h.seedOffer(target);
        await expect(
          h.broken().findLiveMintTarget({
            source: 'optimise',
            offerId: 501,
            merchantId: 9,
          }),
        ).rejects.toThrow();
      });
    });

    describe('findMintTargetSource (#6398 Part 7b)', () => {
      it('reads only the source of a row with both ids, whatever its state, past decoys stored first', async () => {
        await h.seedOffer({
          _id: oid(0x7b11),
          source: 'impact',
          offer_id: 601,
          merchant_id: 8,
        });
        await h.seedOffer({
          _id: oid(0x7b12),
          source: 'impact',
          offer_id: 602,
          merchant_id: 9,
        });
        await h.seedOffer({
          _id: oid(0x7b13),
          source: 'manual',
          offer_id: 601,
          merchant_id: 9,
          offer_name: 'Manual',
          disabled: true,
          partner_availability: 'unavailable',
        });
        await expect(
          h.port().findMintTargetSource({ offerId: 601, merchantId: 9 }),
        ).resolves.toStrictEqual({ _id: oid(0x7b13), source: 'manual' });
      });

      it('answers a row stored without a source as its id alone, and null when no row has both ids', async () => {
        await h.seedOffer({ _id: oid(0x7b14), offer_id: 603, merchant_id: 9 });
        await expect(
          h.port().findMintTargetSource({ offerId: 603, merchantId: 9 }),
        ).resolves.toStrictEqual({ _id: oid(0x7b14) });
        await expect(
          h.port().findMintTargetSource({ offerId: 603, merchantId: 8 }),
        ).resolves.toBeNull();
      });

      it('mint-target-source-read: rethrows a broken read', async () => {
        await h.seedOffer({ _id: oid(0x7b15), offer_id: 603, merchant_id: 9 });
        await expect(
          h.broken().findMintTargetSource({ offerId: 603, merchantId: 9 }),
        ).rejects.toThrow();
      });
    });

    describe('findAutoReturnCandidates (#6398 Part 7b)', () => {
      const INVOLVE_REASONS = [
        'partner_dropped',
        'link_paused',
        'mint_failures',
      ] as const;

      it('involve: reads the returnable hidden rows with the candidate fields, past a decoy for each predicate', async () => {
        const decoys = [
          hiddenRow(0x10, { source: 'optimise' }),
          hiddenRow(0x11, { disabled: true }),
          hiddenRow(0x12, { status: 'pending_review' }),
          hiddenRow(0x13, { status: 'rejected' }),
          hiddenRow(0x14, { cashback_allowed: false }),
          hiddenRow(0x15, { partner_availability: 'available' }),
          hiddenRow(0x16, { tracking_link: null }),
          hiddenRow(0x17, { offer_id: 9999 }),
          hiddenRow(0x18, { partner_hidden_reason: 'link_paused' }),
          hiddenRow(0x19, OPEN_CIRCUIT),
        ];
        for (const decoy of decoys) await h.seedOffer(decoy);
        const { source: _s, ...legacy } = hiddenRow(0x20);
        const relinked = hiddenRow(0x21, {
          offer_id: 8888,
          provider_offer_id: 7000 + 0x21,
        });
        const cooled = hiddenRow(0x22, {
          partner_hidden_reason: 'mint_failures',
          consecutive_mint_failures: 12,
          mint_circuit_last_failure_at: new Date(
            NOW.getTime() - 6 * 60 * 60 * 1000,
          ),
        });
        const belowThreshold = hiddenRow(0x23, {
          consecutive_mint_failures: 9,
          mint_circuit_last_failure_at: NOW,
          commission_store: 4,
          product_type: 'percent',
        });
        for (const row of [legacy, relinked, cooled, belowThreshold]) {
          await h.seedOffer(row);
        }
        // Every row is listed but the offer-id decoy; the relinked row only
        // by its live id.
        const ids = [
          ...[...decoys, legacy, cooled, belowThreshold]
            .filter((row) => row.offer_id !== 9999)
            .map((row) => row.offer_id),
          7000 + 0x21,
        ];
        const rows = await h.port().findAutoReturnCandidates({
          network: 'involve',
          offerIds: ids,
          reasons: ['partner_dropped', 'mint_failures'],
          now: NOW,
          limit: 200,
        });
        expect(byId(rows)).toStrictEqual(
          [legacy, relinked, cooled, belowThreshold].map((row) =>
            only(row, CANDIDATE_FIELDS),
          ),
        );
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
      });

      it('optimise: reads only optimise rows, and an open mint circuit does not keep one out', async () => {
        const involve = hiddenRow(0x30);
        const optimise = hiddenRow(0x31, {
          source: 'optimise',
          ...OPEN_CIRCUIT,
        });
        await h.seedOffer(involve);
        await h.seedOffer(optimise);
        const rows = await h.port().findAutoReturnCandidates({
          network: 'optimise',
          offerIds: [involve.offer_id, optimise.offer_id],
          reasons: [...INVOLVE_REASONS],
          now: NOW,
          limit: 200,
        });
        expect(rows).toStrictEqual([only(optimise, CANDIDATE_FIELDS)]);
      });

      it('orders a never-checked row first, then the oldest link check, then by _id, and stops at 200', async () => {
        const distinctIds = h.supportsDuplicateSourceOfferId?.() === false;
        const rows = Array.from({ length: 201 }, (_, i) =>
          hiddenRow(0x1000 + i, {
            offer_id: distinctIds ? 10 + i : 1,
            tracking_hop_probed_at: new Date(LATER.getTime() - i * 1000),
          }),
        );
        // Two rows share the oldest check: `_id` decides between them.
        rows[199].tracking_hop_probed_at = rows[200].tracking_hop_probed_at;
        const neverChecked = hiddenRow(0x0fff, { offer_id: 1 });
        for (const row of [...rows, neverChecked]) await h.seedOffer(row);
        const found = await h.port().findAutoReturnCandidates({
          network: 'involve',
          offerIds: distinctIds
            ? [1, ...Array.from({ length: 201 }, (_, i) => 10 + i)]
            : [1],
          reasons: ['partner_dropped'],
          now: NOW,
          limit: 200,
        });
        expect(found).toHaveLength(200);
        expect(found.map((row) => String(row._id))).toStrictEqual(
          [
            neverChecked._id,
            rows[199]._id,
            rows[200]._id,
            ...rows
              .slice(0, 199)
              .reverse()
              .map((row) => row._id),
          ]
            .slice(0, 200)
            .map(String),
        );
      });

      it('auto-return-candidates-read: rethrows a broken read', async () => {
        await h.seedOffer(hiddenRow(0x40));
        await expect(
          h.broken().findAutoReturnCandidates({
            network: 'involve',
            offerIds: [7000 + 0x40],
            reasons: ['partner_dropped'],
            now: NOW,
            limit: 200,
          }),
        ).rejects.toThrow();
      });
    });

    describe('returnHiddenProgramme (#6398 Part 7b)', () => {
      const returned = (row: Record<string, unknown>) => ({
        ...row,
        partner_availability: 'available',
        partner_hidden_reason: null,
        partner_hidden_at: null,
        partner_hidden_by_type: null,
        partner_hidden_by_id: null,
        partner_hidden_by_label: null,
        partner_hidden_was_live: null,
        ...hopFields(NOW),
        tracking_liveness_applied_by_type: 'system',
        tracking_liveness_applied_by_id: RETURN_ACTOR.id,
        tracking_liveness_applied_by_label: RETURN_ACTOR.label,
        tracking_liveness_applied_at: NOW,
      });

      it.each([['involve'], ['optimise']] as const)(
        '%s: brings a still-hidden row back with the reason cleared, the link check and the stamp, and touches no other row',
        async (network) => {
          const other = hiddenRow(0x50, { source: network });
          const target = hiddenRow(0x51, { source: network });
          await h.seedOffer(other);
          await h.seedOffer(target);
          await expect(
            h.port().returnHiddenProgramme({
              network,
              id: target._id,
              reason: 'partner_dropped',
              observation: MERCHANT_HOP,
              actor: RETURN_ACTOR,
              now: NOW,
            }),
          ).resolves.toBe(true);
          expect(await storedOffer(h, target._id)).toStrictEqual(
            expectedOffer(h, returned(target)),
          );
          expect(await storedOffer(h, other._id)).toStrictEqual(other);
        },
      );

      it('brings back a legacy Involve row stored without a source, and an Optimise row whose mint circuit is open', async () => {
        const { source: _s, ...legacy } = hiddenRow(0x52);
        const optimise = hiddenRow(0x53, {
          source: 'optimise',
          ...OPEN_CIRCUIT,
        });
        await h.seedOffer(legacy);
        await h.seedOffer(optimise);
        for (const [network, row] of [
          ['involve', legacy],
          ['optimise', optimise],
        ] as const) {
          await expect(
            h.port().returnHiddenProgramme({
              network,
              id: row._id,
              reason: 'partner_dropped',
              observation: MERCHANT_HOP,
              actor: RETURN_ACTOR,
              now: NOW,
            }),
          ).resolves.toBe(true);
          expect(await storedOffer(h, row._id)).toStrictEqual(
            expectedOffer(h, returned(row)),
          );
        }
      });

      it.each([
        ['already shown', { partner_availability: 'available' }],
        ['hidden for another reason', { partner_hidden_reason: 'link_paused' }],
        ['switched off', { disabled: true }],
        ['back in review', { status: 'pending_review' }],
        ['rejected', { status: 'rejected' }],
        ['cashback refused', { cashback_allowed: false }],
        ['on another network', { source: 'optimise' }],
        ['with its mint circuit open', OPEN_CIRCUIT],
      ])(
        'auto-return-write: answers false and writes nothing when the row is %s',
        async (_why, change) => {
          const row = hiddenRow(0x54, change);
          await h.seedOffer(row);
          await expect(
            h.port().returnHiddenProgramme({
              network: 'involve',
              id: row._id,
              reason: 'partner_dropped',
              observation: MERCHANT_HOP,
              actor: RETURN_ACTOR,
              now: NOW,
            }),
          ).resolves.toBe(false);
          expect(await storedOffer(h, row._id)).toStrictEqual(row);
        },
      );

      it('auto-return-write: rethrows a broken write', async () => {
        const row = hiddenRow(0x55);
        await h.seedOffer(row);
        await expect(
          h.broken().returnHiddenProgramme({
            network: 'involve',
            id: row._id,
            reason: 'partner_dropped',
            observation: MERCHANT_HOP,
            actor: RETURN_ACTOR,
            now: NOW,
          }),
        ).rejects.toThrow();
        expect(await storedOffer(h, row._id)).toStrictEqual(row);
      });
    });

    describe('saveTrackingHopCheck (#6398 Part 7b)', () => {
      it('saves the seven link-check fields on that row only, whatever its state, over an earlier check', async () => {
        const other = hiddenRow(0x60);
        const target = hiddenRow(0x61, {
          disabled: true,
          ...hopFields(OLD),
          tracking_hop_class: 'unknown',
          tracking_hop_error: 'timeout',
        });
        await h.seedOffer(other);
        await h.seedOffer(target);
        await h.port().saveTrackingHopCheck(target._id, MERCHANT_HOP, NOW);
        expect(await storedOffer(h, target._id)).toStrictEqual(
          expectedOffer(h, {
            ...target,
            ...hopFields(NOW),
          }),
        );
        expect(await storedOffer(h, other._id)).toStrictEqual(other);
      });

      it('link-check-write: rethrows a broken write', async () => {
        const row = hiddenRow(0x62);
        await h.seedOffer(row);
        await expect(
          h.broken().saveTrackingHopCheck(row._id, MERCHANT_HOP, NOW),
        ).rejects.toThrow();
        expect(await storedOffer(h, row._id)).toStrictEqual(row);
      });
    });

    describe('readAutoReturnStamp (#6398 Part 7b)', () => {
      it('reads the three stamp fields of that row only, past another row stored first', async () => {
        await h.seedOffer(
          hiddenRow(0x70, {
            partner_availability: 'available',
            tracking_liveness_applied_by_id: 'someone-else',
            tracking_liveness_applied_at: OLD,
          }),
        );
        const target = hiddenRow(0x71, {
          partner_availability: 'available',
          tracking_liveness_applied_by_type: 'system',
          tracking_liveness_applied_by_id: RETURN_ACTOR.id,
          tracking_liveness_applied_at: NOW,
        });
        await h.seedOffer(target);
        const row = await h.port().readAutoReturnStamp(target._id);
        expect(row).toStrictEqual({
          _id: target._id,
          partner_availability: 'available',
          tracking_liveness_applied_by_id: RETURN_ACTOR.id,
          tracking_liveness_applied_at: NOW,
        });
        expect(row?.tracking_liveness_applied_at).toBeInstanceOf(Date);
      });

      it('answers a row stored without a stamp as its id alone, and a missing row as null', async () => {
        const { partner_availability: _p, ...bare } = hiddenRow(0x72);
        await h.seedOffer(bare);
        await expect(
          h.port().readAutoReturnStamp(bare._id),
        ).resolves.toStrictEqual({ _id: bare._id });
        await expect(
          h.port().readAutoReturnStamp(oid(0x73)),
        ).resolves.toBeNull();
      });

      it('return-landed-read: rethrows a broken read', async () => {
        const row = hiddenRow(0x74);
        await h.seedOffer(row);
        await expect(h.broken().readAutoReturnStamp(row._id)).rejects.toThrow();
      });
    });

    describe('findBackupPrimary (#6398 Part 7c)', () => {
      const target = {
        _id: oid(0x7c01),
        source: 'optimise',
        offer_id: 701,
        merchant_id: 9,
        offer_name: 'Primary',
        brand_id: BACKUP_BRAND,
        countries: 'TH',
        countries_iso: ['TH'],
        is_global: false,
        tracking_link: 'https://track.example/701',
        provider_offer_id: 7001,
        // Whatever its state: the backup reads the primary even when it is off.
        status: 'pending_review',
        disabled: true,
        partner_availability: 'unavailable',
      };

      it('reads the row of the source it names with the eight backup fields, whatever its state, past a decoy for each predicate stored first', async () => {
        if (h.supportsDuplicateSourceOfferId?.() === false) return;
        await h.seedOffer({ ...target, _id: oid(0x7c02), source: 'involve' });
        await h.seedOffer({ ...target, _id: oid(0x7c03), merchant_id: 8 });
        await h.seedOffer({ ...target, _id: oid(0x7c04), offer_id: 702 });
        await h.seedOffer(target);
        const row = await h.port().findBackupPrimary({
          source: 'optimise',
          offerId: 701,
          merchantId: 9,
          maxTimeMs: 800,
        });
        expect(row).toStrictEqual(only(target, PRIMARY_FIELDS));
        expect(row?._id).toBeInstanceOf(Types.ObjectId);
        expect(row?.brand_id).toBeInstanceOf(Types.ObjectId);
      });

      it("for involve, takes a row stored without a source, not one stored with a null source, and leaves another network's row", async () => {
        if (h.supportsNullSourceDistinction?.() === false) return;
        const { source: _s, ...legacy } = target;
        await h.seedOffer({ ...target, _id: oid(0x7c05), source: null });
        await h.seedOffer({ ...target, _id: oid(0x7c06), source: 'impact' });
        await h.seedOffer(legacy);
        await expect(
          h.port().findBackupPrimary({
            source: 'involve',
            offerId: 701,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).resolves.toStrictEqual(only(legacy, PRIMARY_FIELDS));
        await expect(
          h.port().findBackupPrimary({
            source: 'accesstrade',
            offerId: 701,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).resolves.toBeNull();
      });

      it('answers a row stored with only its ids as its id alone, and null when no row matches', async () => {
        await h.seedOffer({
          _id: oid(0x7c07),
          source: 'involve',
          offer_id: 703,
          merchant_id: 9,
        });
        await expect(
          h.port().findBackupPrimary({
            source: 'involve',
            offerId: 703,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).resolves.toStrictEqual({ _id: oid(0x7c07), source: 'involve' });
        await expect(
          h.port().findBackupPrimary({
            source: 'involve',
            offerId: 704,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).resolves.toBeNull();
      });

      it('backup-primary-read: rethrows a broken read', async () => {
        await h.seedOffer(target);
        await expect(
          h.broken().findBackupPrimary({
            source: 'optimise',
            offerId: 701,
            merchantId: 9,
            maxTimeMs: 800,
          }),
        ).rejects.toThrow();
      });
    });

    describe('anyRowRefusesCashback (#6398 Part 7c)', () => {
      const flagged = {
        _id: oid(0x7c11),
        source: 'optimise',
        offer_id: 801,
        cashback_allowed: false,
      };

      it('answers true for a row of the source that records cashback No under the programme id', async () => {
        await h.seedOffer(flagged);
        await expect(
          h.port().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801],
            maxTimeMs: 800,
          }),
        ).resolves.toBe(true);
      });

      it('answers true for a row that wraps the programme as its provider_offer_id', async () => {
        await h.seedOffer({
          ...flagged,
          offer_id: 899,
          provider_offer_id: 801,
        });
        await expect(
          h.port().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801],
            maxTimeMs: 800,
          }),
        ).resolves.toBe(true);
      });

      it('reads every programme id it is given, not only the first', async () => {
        await h.seedOffer({ ...flagged, offer_id: 802 });
        await expect(
          h.port().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801, 802],
            maxTimeMs: 800,
          }),
        ).resolves.toBe(true);
      });

      it('answers false past a decoy for each predicate: another network, cashback allowed, null or missing, another programme', async () => {
        if (h.supportsDuplicateSourceOfferId?.() === false) return;
        await h.seedOffer({ ...flagged, _id: oid(0x7c12), source: 'involve' });
        await h.seedOffer({
          ...flagged,
          _id: oid(0x7c13),
          cashback_allowed: true,
        });
        await h.seedOffer({
          ...flagged,
          _id: oid(0x7c14),
          cashback_allowed: null,
        });
        const { cashback_allowed: _c, ...unset } = flagged;
        await h.seedOffer({ ...unset, _id: oid(0x7c15) });
        await h.seedOffer({ ...flagged, _id: oid(0x7c16), offer_id: 803 });
        await expect(
          h.port().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801],
            maxTimeMs: 800,
          }),
        ).resolves.toBe(false);
      });

      it('for involve, a row stored without a source or with a null source counts; for another network neither does', async () => {
        const { source: _s, ...legacy } = flagged;
        await h.seedOffer(legacy);
        await h.seedOffer({
          ...flagged,
          _id: oid(0x7c17),
          source: null,
          offer_id: 804,
        });
        for (const id of [801, 804]) {
          await expect(
            h.port().anyRowRefusesCashback({
              source: 'involve',
              programmeIds: [id],
              maxTimeMs: 800,
            }),
          ).resolves.toBe(true);
          await expect(
            h.port().anyRowRefusesCashback({
              source: 'optimise',
              programmeIds: [id],
              maxTimeMs: 800,
            }),
          ).resolves.toBe(false);
        }
      });

      it('cashback-refusal-read: rethrows a broken read', async () => {
        await h.seedOffer(flagged);
        await expect(
          h.broken().anyRowRefusesCashback({
            source: 'optimise',
            programmeIds: [801],
            maxTimeMs: 800,
          }),
        ).rejects.toThrow();
      });
    });

    describe('findBackupCandidates (#6398 Part 7c)', () => {
      const PRIMARY_ID = oid(0x7c20);
      const live = (n: number, extra: Record<string, unknown> = {}) => ({
        _id: oid(n),
        brand_id: BACKUP_BRAND,
        source: 'accesstrade',
        offer_id: n,
        merchant_id: 22,
        offer_name: `Candidate ${n}`,
        countries: 'TH',
        countries_iso: ['TH'],
        is_global: false,
        tracking_link: `https://track.example/${n}`,
        provider_offer_id: 5,
        status: 'approved',
        disabled: false,
        ...extra,
      });
      const input = (extra: Record<string, unknown> = {}) => ({
        brandId: BACKUP_BRAND,
        excludeId: PRIMARY_ID,
        sources: ['accesstrade', 'impact'],
        limit: 20,
        maxTimeMs: 800,
        ...extra,
      });

      it('reads the live rows of the brand on the named sources with the candidate fields, past a decoy for each predicate', async () => {
        await h.seedOffer(live(0x7c21, { brand_id: oid(0x7cb1) }));
        await h.seedOffer(live(0x7c22, { _id: PRIMARY_ID }));
        await h.seedOffer(live(0x7c23, { source: 'optimise' }));
        const { source: _s, ...legacy } = live(0x7c24);
        await h.seedOffer(legacy);
        await h.seedOffer(live(0x7c25, { disabled: true }));
        await h.seedOffer(live(0x7c26, { status: 'pending_review' }));
        await h.seedOffer(live(0x7c27, { status: 'rejected' }));
        await h.seedOffer(
          live(0x7c28, { partner_availability: 'unavailable' }),
        );
        await h.seedOffer(live(0x7c29, { cashback_allowed: false }));
        const accesstrade = live(0x7c2a);
        const impact = live(0x7c2b, { source: 'impact', is_global: true });
        await h.seedOffer(accesstrade);
        await h.seedOffer(impact);
        const rows = await h.port().findBackupCandidates(input());
        expect(byId(rows)).toStrictEqual([
          only(accesstrade, CANDIDATE_LINK_FIELDS),
          only(impact, CANDIDATE_LINK_FIELDS),
        ]);
      });

      it('when the sources hold involve, takes a row stored without a source, and leaves a network not named', async () => {
        const { source: _s, ...legacy } = live(0x7c31);
        await h.seedOffer(legacy);
        await h.seedOffer(live(0x7c32, { source: 'optimise' }));
        const named = live(0x7c33, { source: 'involve' });
        await h.seedOffer(named);
        const rows = await h
          .port()
          .findBackupCandidates(input({ sources: ['involve', 'accesstrade'] }));
        expect(byId(rows)).toStrictEqual([
          only(legacy, CANDIDATE_LINK_FIELDS),
          only(named, CANDIDATE_LINK_FIELDS),
        ]);
      });

      it('takes a live row stored without the optional state fields, and stops at the limit', async () => {
        const bare = {
          _id: oid(0x7c41),
          brand_id: BACKUP_BRAND,
          source: 'impact',
        };
        await h.seedOffer(bare);
        await h.seedOffer(live(0x7c42));
        await h.seedOffer(live(0x7c43));
        const all = await h.port().findBackupCandidates(input());
        expect(byId(all)).toStrictEqual([
          { _id: oid(0x7c41), source: 'impact' },
          only(live(0x7c42), CANDIDATE_LINK_FIELDS),
          only(live(0x7c43), CANDIDATE_LINK_FIELDS),
        ]);
        await expect(
          h.port().findBackupCandidates(input({ limit: 2 })),
        ).resolves.toHaveLength(2);
      });

      it('answers no rows when the brand has no other live link', async () => {
        await h.seedOffer(live(0x7c44, { _id: PRIMARY_ID }));
        await expect(
          h.port().findBackupCandidates(input()),
        ).resolves.toStrictEqual([]);
      });

      it('backup-candidates-read: rethrows a broken read', async () => {
        await h.seedOffer(live(0x7c45));
        await expect(
          h.broken().findBackupCandidates(input()),
        ).rejects.toThrow();
      });
    });

    describe('findBrandMainLinks (#6398 Part 7c)', () => {
      const mainLinks = [
        { country: 'TH', offer_id: oid(0x7c51), set_by: 'admin', set_at: OLD },
        { country: 'ALL', offer_id: oid(0x7c52), set_at: NOW },
      ];
      const brand = {
        _id: BACKUP_BRAND,
        brand_name: 'Backup brand',
        brand_slug: 'backup-brand',
        logo: 'https://cdn.example/logo.png',
        disabled: true,
        main_links: mainLinks,
      };

      it("reads only the brand's main links, whatever its state, past another brand stored first", async () => {
        await h.seedBrand({
          ...brand,
          _id: oid(0x7cb1),
          ...(h.supportsDuplicateBrandSlug?.() === false
            ? { brand_slug: 'backup-brand-decoy' }
            : {}),
          main_links: [{ country: 'VN', offer_id: oid(0x7c53) }],
        });
        await h.seedBrand(brand);
        const row = await h.port().findBrandMainLinks(BACKUP_BRAND, 800);
        expect(row).toStrictEqual({ _id: BACKUP_BRAND, main_links: mainLinks });
        expect(row?.main_links?.[0].offer_id).toBeInstanceOf(Types.ObjectId);
        expect(row?.main_links?.[0].set_at).toBeInstanceOf(Date);
      });

      it('answers a brand stored without main links as its id alone, and null for an unknown brand', async () => {
        const { main_links: _m, ...bare } = brand;
        await h.seedBrand(bare);
        await expect(
          h.port().findBrandMainLinks(BACKUP_BRAND, 800),
        ).resolves.toStrictEqual({ _id: BACKUP_BRAND });
        await expect(
          h.port().findBrandMainLinks(oid(0x7cb2), 800),
        ).resolves.toBeNull();
      });

      it('brand-main-links-read: rethrows a broken read', async () => {
        await h.seedBrand(brand);
        await expect(
          h.broken().findBrandMainLinks(BACKUP_BRAND, 800),
        ).rejects.toThrow();
      });
    });

    describe('findWaitingInvolveProgrammes (#6398 Part 7c)', () => {
      const waiting = (n: number, extra: Record<string, unknown> = {}) => ({
        _id: oid(n),
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        offer_id: 900,
        offer_name: `Waiting ${n}`,
        brand_id: BACKUP_BRAND,
        cashback_allowed: true,
        partner_availability: 'available',
        tracking_link: `https://track.example/${n}`,
        commission_store: 5,
        product_type: 'percent',
        ...extra,
      });

      it('reads the waiting Involve rows it lists with the candidate fields, by _id, past a decoy for each predicate', async () => {
        if (h.supportsDuplicateSourceOfferId?.() === false) return;
        await h.seedOffer(waiting(0x7c61, { source: 'optimise' }));
        const { source: _s, ...legacy } = waiting(0x7c62);
        await h.seedOffer(legacy);
        await h.seedOffer(waiting(0x7c63, { sync_mode: 'manual' }));
        await h.seedOffer(waiting(0x7c64, { status: 'approved' }));
        await h.seedOffer(waiting(0x7c65, { disabled: false }));
        await h.seedOffer(waiting(0x7c66, { reviewed_at: OLD }));
        await h.seedOffer(waiting(0x7c67, { offer_id: 999 }));
        // Stored out of _id order, one with reviewed_at null, one without it.
        const second = waiting(0x7c69, { offer_id: 901, reviewed_at: null });
        const first = waiting(0x7c68);
        await h.seedOffer(second);
        await h.seedOffer(first);
        await expect(
          h.port().findWaitingInvolveProgrammes([900, 901]),
        ).resolves.toStrictEqual([
          only(first, AUTO_LIVE_FIELDS),
          only(second, AUTO_LIVE_FIELDS),
        ]);
      });

      it('answers a waiting row stored without the optional fields as its id, source and offer id, and no rows when none is listed', async () => {
        const bare = {
          _id: oid(0x7c6a),
          source: 'involve',
          sync_mode: 'managed',
          status: 'pending_review',
          disabled: true,
          offer_id: 902,
        };
        await h.seedOffer(bare);
        await expect(
          h.port().findWaitingInvolveProgrammes([902]),
        ).resolves.toStrictEqual([
          { _id: oid(0x7c6a), source: 'involve', offer_id: 902 },
        ]);
        await expect(
          h.port().findWaitingInvolveProgrammes([903]),
        ).resolves.toStrictEqual([]);
      });

      it('waiting-programmes-read: rethrows a broken read', async () => {
        await h.seedOffer(waiting(0x7c6b));
        await expect(
          h.broken().findWaitingInvolveProgrammes([900]),
        ).rejects.toThrow();
      });
    });

    describe('takeWaitingProgrammeLive (#6398 Part 7c)', () => {
      const row = {
        _id: oid(0x7c71),
        source: 'involve',
        sync_mode: 'managed',
        status: 'pending_review',
        disabled: true,
        offer_id: 910,
        brand_id: BACKUP_BRAND,
      };

      it('takes a waiting row live, approved and on, and changes nothing else', async () => {
        await h.seedOffer({ ...row, _id: oid(0x7c70), offer_id: 911 });
        await h.seedOffer(row);
        await expect(h.port().takeWaitingProgrammeLive(row._id)).resolves.toBe(
          true,
        );
        expect(await storedOffer(h, row._id)).toStrictEqual({
          ...row,
          status: 'approved',
          disabled: false,
        });
        expect(await storedOffer(h, oid(0x7c70))).toStrictEqual({
          ...row,
          _id: oid(0x7c70),
          offer_id: 911,
        });
      });

      it('takes a row stored with reviewed_at null live', async () => {
        await h.seedOffer({ ...row, reviewed_at: null });
        await expect(h.port().takeWaitingProgrammeLive(row._id)).resolves.toBe(
          true,
        );
        expect(await storedOffer(h, row._id)).toStrictEqual(
          expectedOffer(h, {
            ...row,
            reviewed_at: null,
            status: 'approved',
            disabled: false,
          }),
        );
      });

      it.each([
        ['a person reviewed it', { reviewed_at: OLD }],
        ['it is approved already', { status: 'approved' }],
        ['it is on already', { disabled: false }],
        ['an admin manages it', { sync_mode: 'manual' }],
        ['it is another network', { source: 'optimise' }],
      ])(
        'go-live-write: answers false and writes nothing when %s',
        async (_why, change) => {
          const changed = { ...row, ...change };
          await h.seedOffer(changed);
          await expect(
            h.port().takeWaitingProgrammeLive(row._id),
          ).resolves.toBe(false);
          expect(await storedOffer(h, row._id)).toStrictEqual(changed);
        },
      );

      it('go-live-write: answers false for an unknown id', async () => {
        await expect(
          h.port().takeWaitingProgrammeLive(oid(0x7c7f)),
        ).resolves.toBe(false);
      });

      it('go-live-write: rethrows a broken write', async () => {
        await h.seedOffer(row);
        await expect(
          h.broken().takeWaitingProgrammeLive(row._id),
        ).rejects.toThrow();
      });
    });

    describe('findBrandLogos (#6398 Part 7c)', () => {
      const logoAsset = { key: 'brands/logo.png', size: 10 };
      const on = {
        _id: oid(0x7c81),
        brand_name: 'On',
        brand_slug: 'on',
        disabled: false,
        logo: 'https://cdn.example/on.png',
        logo_asset: logoAsset,
        logo_circle: 'https://cdn.example/on-circle.png',
        logo_circle_asset: logoAsset,
        banner: 'https://cdn.example/on-banner.png',
        banner_asset: logoAsset,
        main_links: [{ country: 'TH', offer_id: oid(0x7c51) }],
      };
      const off = {
        _id: oid(0x7c82),
        brand_name: 'Off',
        disabled: true,
        logo: 'https://cdn.example/off.png',
      };

      it('reads the brands it names with the on switch and the logo fields, whatever their state, past another brand stored first', async () => {
        await h.seedBrand({
          ...on,
          _id: oid(0x7c80),
          ...(h.supportsDuplicateBrandSlug?.() === false
            ? { brand_slug: 'on-decoy' }
            : {}),
        });
        await h.seedBrand(off);
        await h.seedBrand(on);
        const rows = await h
          .port()
          .findBrandLogos([String(on._id), String(off._id)]);
        expect(byId(rows)).toStrictEqual([
          only(on, BRAND_LOGO_FIELDS),
          only(off, BRAND_LOGO_FIELDS),
        ]);
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
      });

      it('answers a brand stored without the logo fields as its id alone, and no rows when no brand has those ids', async () => {
        await h.seedBrand({ _id: oid(0x7c83), brand_name: 'Bare' });
        await expect(
          h.port().findBrandLogos([String(oid(0x7c83))]),
        ).resolves.toStrictEqual([{ _id: oid(0x7c83) }]);
        await expect(
          h.port().findBrandLogos([String(oid(0x7c84))]),
        ).resolves.toStrictEqual([]);
      });

      it('brand-logos-read: rethrows a broken read', async () => {
        await h.seedBrand(on);
        await expect(
          h.broken().findBrandLogos([String(on._id)]),
        ).rejects.toThrow();
      });
    });

    describe('findRateRefreshCandidates (#6398 Part 8)', () => {
      const live = (n: number, extra: Record<string, unknown> = {}) => ({
        _id: oid(n),
        source: 'optimise',
        offer_id: 8000 + n,
        merchant_id: 3,
        brand_id: REFRESH_BRAND,
        offer_name: `Link ${n}`,
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        commissions: [{ Commission: '5%' }],
        partner_last_synced_at: OLD,
        ...extra,
      });

      it('reads every live row of the named sources that has a brand, whole as stored, past a decoy for each predicate stored first', async () => {
        const { source: _s, ...noSource } = live(0x8b0a);
        const { brand_id: _b, ...noBrand } = live(0x8b0b);
        await h.seedOffer(live(0x8b01, { disabled: true }));
        await h.seedOffer(live(0x8b02, { status: 'pending_review' }));
        await h.seedOffer(live(0x8b03, { status: 'rejected' }));
        await h.seedOffer(
          live(0x8b04, { partner_availability: 'unavailable' }),
        );
        await h.seedOffer(live(0x8b05, { cashback_allowed: false }));
        await h.seedOffer(live(0x8b06, { source: 'impact' }));
        await h.seedOffer(live(0x8b07, { source: 'involve' }));
        await h.seedOffer(live(0x8b08, { source: null }));
        await h.seedOffer(live(0x8b09, { brand_id: null }));
        await h.seedOffer(noSource);
        await h.seedOffer(noBrand);
        const first = live(0x8b11);
        const second = live(0x8b12, { source: 'accesstrade', countries: 'SG' });
        await h.seedOffer(second);
        await h.seedOffer(first);

        const rows = await h
          .port()
          .findRateRefreshCandidates(['optimise', 'accesstrade']);

        expect(
          byId(rows as unknown as Record<string, unknown>[]),
        ).toStrictEqual([first, second]);
        expect(rows[0]._id).toBeInstanceOf(Types.ObjectId);
      });

      it('takes a row stored without the live fields, and answers no rows when no source is named', async () => {
        const legacy = {
          _id: oid(0x8b21),
          source: 'involve',
          offer_id: 8021,
          brand_id: REFRESH_BRAND,
        };
        await h.seedOffer(legacy);
        await expect(
          h.port().findRateRefreshCandidates(['involve']),
        ).resolves.toStrictEqual([legacy]);
        await expect(
          h.port().findRateRefreshCandidates([]),
        ).resolves.toStrictEqual([]);
      });

      it('rate-refresh-candidates-read: rethrows a broken read', async () => {
        await h.seedOffer(live(0x8b31));
        await expect(
          h.broken().findRateRefreshCandidates(['optimise']),
        ).rejects.toThrow();
      });
    });

    describe('saveRateRefresh (#6398 Part 8)', () => {
      const row = {
        _id: oid(0x8b41),
        source: 'optimise',
        offer_id: 8041,
        brand_id: REFRESH_BRAND,
        commissions: [{ Commission: '5%' }],
        commission_store: 3.5,
        partner_last_sync_state: 'failed',
        partner_last_sync_error: 'provider_request_failed',
        partner_last_synced_at: OLD,
      };
      const patch = {
        commissions: [{ Commission: '4%' }],
        commission_store: 2.8,
        partner_last_sync_state: 'ok',
        partner_last_sync_error: null,
        partner_last_synced_at: NOW,
      };

      it("sets each field of the patch on that row only, keeping the row's other fields, past another row stored first", async () => {
        const other = { ...row, _id: oid(0x8b40), offer_id: 8040 };
        await h.seedOffer(other);
        await h.seedOffer({ ...row, offer_name: 'Kept' });

        await expect(
          h.port().saveRateRefresh(row._id, patch),
        ).resolves.toBeUndefined();

        expect(await storedOffer(h, row._id)).toStrictEqual(
          expectedOffer(h, {
            ...row,
            offer_name: 'Kept',
            ...patch,
          }),
        );
        expect(await storedOffer(h, other._id)).toStrictEqual(other);
      });

      it('rate-refresh-save: writes nothing for an unknown id, and creates no row', async () => {
        await h.seedOffer(row);
        await expect(
          h.port().saveRateRefresh(oid(0x8b4f), patch),
        ).resolves.toBeUndefined();
        expect((await h.offers()).map(portFields)).toStrictEqual([row]);
      });

      it('rate-refresh-save: rethrows a broken write', async () => {
        await h.seedOffer(row);
        await expect(
          h.broken().saveRateRefresh(row._id, patch),
        ).rejects.toThrow();
      });
    });

    describe('the Manual fee flag reads (#6398 Part 8)', () => {
      const feeEnv = process.env[FEE_SWITCH];
      let errorSpy: jest.SpyInstance;
      const logged = (): string[] =>
        errorSpy.mock.calls.map((call) => String(call[0]));

      const link = {
        _id: oid(0x8b61),
        brand_id: REFRESH_BRAND,
        source: 'involve',
        offer_id: 8061,
        fee_mode: 'manual',
        commission_store: 3,
        commissions: [{ Commission: '5%' }],
        product_type: 'percent',
        upsize_special_commission: 1.5,
        upsize_product_types: ['app'],
        countries_iso: ['TH'],
        countries: 'TH',
        // Not read by the flag.
        offer_name: 'Shopee',
        tracking_link: 'https://track.example/8061',
        status: 'approved',
        partner_last_synced_at: OLD,
      };

      beforeEach(() => {
        delete process.env[FEE_SWITCH];
        errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
      });

      afterEach(() => {
        errorSpy.mockRestore();
        if (feeEnv === undefined) delete process.env[FEE_SWITCH];
        else process.env[FEE_SWITCH] = feeEnv;
      });

      it('rateRefreshFeePercent: answers undefined while the switch is not exactly 1, and reads nothing', async () => {
        await h.seedFee({ _id: oid(0x8b51), system: 12 });
        await expect(h.port().rateRefreshFeePercent()).resolves.toBeUndefined();
        await expect(
          h.broken().rateRefreshFeePercent(),
        ).resolves.toBeUndefined();
        process.env[FEE_SWITCH] = 'true';
        await expect(h.port().rateRefreshFeePercent()).resolves.toBeUndefined();
        expect(logged()).toEqual([]);
      });

      it("rateRefreshFeePercent: answers the stored system percent while the switch is on, and the rule's 30 when no row is stored", async () => {
        process.env[FEE_SWITCH] = '1';
        await h.seedFee({ _id: oid(0x8b51), system: 12 });
        await expect(h.port().rateRefreshFeePercent()).resolves.toBe(12);
        await h.reset();
        await expect(h.port().rateRefreshFeePercent()).resolves.toBe(30);
        expect(logged()).toEqual([]);
      });

      it('fee-percent-read: answers undefined and logs when the read fails', async () => {
        process.env[FEE_SWITCH] = '1';
        await h.seedFee({ _id: oid(0x8b51), system: 12 });
        await expect(
          h.broken().rateRefreshFeePercent(),
        ).resolves.toBeUndefined();
        expect(logged()).toEqual([
          expect.stringContaining(
            'manual_fee_flag_skipped reason=fee_read_failed',
          ),
        ]);
      });

      it('fee-percent-read: answers undefined and logs when the store has no Fee Structure', async () => {
        process.env[FEE_SWITCH] = '1';
        await h.seedFee({ _id: oid(0x8b51), system: 12 });
        await expect(
          h.noFeeStructure().rateRefreshFeePercent(),
        ).resolves.toBeUndefined();
        expect(logged()).toEqual([
          'manual_fee_flag_skipped reason=no_fee_structure_model',
        ]);
      });

      it("readRateRefreshFeeBefore: reads the row's id, brand, source, offer id and the flag fields only, past another row stored first", async () => {
        await h.seedOffer({ ...link, _id: oid(0x8b60), offer_id: 8060 });
        await h.seedOffer(link);
        const before = await h.port().readRateRefreshFeeBefore(link._id, 30);
        expect(before).toStrictEqual(only(link, FEE_BEFORE_FIELDS));
        expect(before?._id).toBeInstanceOf(Types.ObjectId);
        expect(logged()).toEqual([]);
      });

      it('readRateRefreshFeeBefore: answers null with no fee percent, reading nothing, and null for an unknown id', async () => {
        await h.seedOffer(link);
        await expect(
          h.port().readRateRefreshFeeBefore(link._id, undefined),
        ).resolves.toBeNull();
        await expect(
          h.broken().readRateRefreshFeeBefore(link._id, undefined),
        ).resolves.toBeNull();
        await expect(
          h.port().readRateRefreshFeeBefore(oid(0x8b6f), 30),
        ).resolves.toBeNull();
        expect(logged()).toEqual([]);
      });

      it('fee-before-read: answers null and logs when the read fails', async () => {
        await h.seedOffer(link);
        await expect(
          h.broken().readRateRefreshFeeBefore(link._id, 30),
        ).resolves.toBeNull();
        expect(logged()).toEqual([
          expect.stringContaining(
            'manual_fee_flag_skipped reason=before_read_failed',
          ),
        ]);
      });
    });

    describe('the cap currency the guard records (#6896 review H2)', () => {
      const OFFER_ID = 6896;

      it('dry-run: a program in SGD with caps typed in USD, moved to THB by the partner, records USD, so a THB purchase is held', async () => {
        // The program as the sync read it, and the row after the sync's own
        // write saved the partner's THB (dry-run saves it). An Involve row
        // stored without a source.
        const id = oid(0x131);
        const before = {
          _id: id,
          offer_id: OFFER_ID,
          currency: 'SGD',
          max_cap: 500,
        };
        await h.seedOffer({ ...before, currency: 'THB' });
        const plan = planCapCurrencyWrite('dry-run', before, {
          currency: 'THB',
        });
        const held: HeldCapCurrency[] = [];
        await expect(
          settleCapCurrency(h.port(), plan, before, held),
        ).resolves.toStrictEqual({});
        expect(await storedOffer(h, id)).toStrictEqual({
          _id: id,
          offer_id: OFFER_ID,
          currency: 'THB',
          max_cap: 500,
          cap_currency: 'USD',
        });
        expect(held.map((entry) => entry.change.capCurrency)).toStrictEqual([
          'USD',
        ]);
        await expect(
          capCurrencyMismatchFor(h.port(), 'involve', {
            offer_id: OFFER_ID,
            currency: 'THB',
          }),
        ).resolves.toStrictEqual({
          capCurrency: 'USD',
          purchaseCapCurrency: 'THB',
        });
      });

      it('on: the guard keeps a capped SGD program the partner moves to THB, records USD, and holds no USD purchase', async () => {
        const id = oid(0x132);
        const before = {
          _id: id,
          offer_id: OFFER_ID + 1,
          source: 'involve',
          currency: 'SGD',
          max_cap: 500,
        };
        await h.seedOffer(before);
        const plan = planCapCurrencyWrite('on', before, { currency: 'THB' });
        const held: HeldCapCurrency[] = [];
        await expect(
          settleCapCurrency(h.port(), plan, before, held),
        ).resolves.toStrictEqual({});
        const row = await storedOffer(h, id);
        expect(row).toStrictEqual({
          ...before,
          cap_currency: 'USD',
          [HELD]: { currency: 'THB', kept: 'SGD', since: expect.any(Date) },
        });
        await expect(
          capCurrencyMismatchFor(h.port(), 'involve', {
            offer_id: OFFER_ID + 1,
            currency: 'USD',
          }),
        ).resolves.toBeNull();
        await expect(
          capCurrencyMismatchFor(h.port(), 'involve', {
            offer_id: OFFER_ID + 1,
            currency: 'THB',
          }),
        ).resolves.toStrictEqual({
          capCurrency: 'USD',
          purchaseCapCurrency: 'THB',
        });
      });
    });
  });
}
