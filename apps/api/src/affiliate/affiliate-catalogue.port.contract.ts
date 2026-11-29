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
  /** A port whose every store call fails. A read fails only on a stored row. */
  broken(): AffiliateCataloguePort;
  reset(): Promise<void>;
  /** Stores a row exactly as given: no schema default, no cast. */
  seedOffer(doc: Record<string, unknown>): Promise<void>;
  seedBaseline(doc: Record<string, unknown>): Promise<void>;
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

async function storedOffer(
  h: AffiliateCatalogueContractHarness,
  id: Types.ObjectId,
  session?: ClientSession,
): Promise<Record<string, unknown>> {
  const row = (await h.offers(session)).find(
    (each) => String(each._id) === String(id),
  );
  if (!row) throw new Error(`no stored offer ${String(id)}`);
  return portFields(row);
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
      const ROWS = {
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
          brand_id: 'brand-21',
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
      };

      async function seedWorld(): Promise<void> {
        for (const row of Object.values(ROWS)) await h.seedOffer(row);
      }

      it('answers the rows it could hide as stored, the nine fields only, past decoys stored first', async () => {
        await seedWorld();
        const hidden = await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        expect(byId(hidden)).toStrictEqual(
          byId(
            [
              ROWS.live,
              ROWS.pending,
              ROWS.rejected,
              ROWS.disabled,
              ROWS.noCashback,
              ROWS.bare,
              ROWS.pendingBare,
            ].map(sweepRow),
          ),
        );
        for (const row of hidden) {
          expect(row._id).toBeInstanceOf(Types.ObjectId);
        }
      });

      it('marks the live rows was-live true and the others false, keeps an older hide, and stamps every row the filter matches', async () => {
        await seedWorld();
        await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        for (const row of [ROWS.live, ROWS.bare]) {
          expect(await storedOffer(h, row._id)).toStrictEqual({
            ...row,
            ...PATCH,
            ...hiddenFields(true),
          });
        }
        for (const row of [
          ROWS.pending,
          ROWS.rejected,
          ROWS.disabled,
          ROWS.noCashback,
          ROWS.pendingBare,
        ]) {
          expect(await storedOffer(h, row._id)).toStrictEqual({
            ...row,
            ...PATCH,
            ...hiddenFields(false),
          });
        }
        expect(await storedOffer(h, ROWS.alreadyHidden._id)).toStrictEqual({
          ...ROWS.alreadyHidden,
          ...PATCH,
        });
        expect(await storedOffer(h, ROWS.inFeed._id)).toStrictEqual(
          ROWS.inFeed,
        );
        expect(await storedOffer(h, ROWS.otherPartner._id)).toStrictEqual(
          ROWS.otherPartner,
        );
        const live = await storedOffer(h, ROWS.live._id);
        expect(live.partner_hidden_at).toBeInstanceOf(Date);
      });

      it('answers nothing and hides nothing when every row is listed or already hidden, and still stamps the hidden one', async () => {
        await h.seedOffer(ROWS.inFeed);
        await h.seedOffer(ROWS.alreadyHidden);
        const hidden = await h.port().hideProgrammesMissingFromFeed({
          filter: FILTER,
          patch: PATCH,
          actor: ACTOR,
          now: NOW,
        });
        expect(hidden).toStrictEqual([]);
        expect(await storedOffer(h, ROWS.alreadyHidden._id)).toStrictEqual({
          ...ROWS.alreadyHidden,
          ...PATCH,
        });
        expect(await storedOffer(h, ROWS.inFeed._id)).toStrictEqual(
          ROWS.inFeed,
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
        const madeAvailable = {
          ...ROWS.live,
          partner_availability: 'unavailable',
        };
        const madeUnavailable = ROWS.pending;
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
          ).toStrictEqual({
            ...madeAvailable,
            ...PATCH,
            ...hiddenFields(true),
          });
          expect(
            await storedOffer(h, madeUnavailable._id, session),
          ).toStrictEqual({
            ...madeUnavailable,
            ...PATCH,
          });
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
        expect(await storedOffer(h, nulls._id)).toStrictEqual({
          ...nulls,
          currency: 'VND',
        });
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
      const involveRow = {
        _id: oid(0x113),
        offer_id: 71,
        source: 'involve',
        currency: 'THB',
        cap_currency: 'USD',
        max_cap: 300,
        upsize_max_cap: 0,
        offer_name: 'Involve row',
        brand_id: 'brand-71',
      };
      const nullSource = {
        _id: oid(0x114),
        offer_id: 71,
        source: null,
        currency: 'USD',
        upsize_max_cap: 40,
      };
      const noSource = { _id: oid(0x115), offer_id: 71, max_cap: 5 };

      async function seedPrograms(): Promise<void> {
        for (const row of [
          optimiseRow,
          otherOffer,
          involveRow,
          nullSource,
          noSource,
        ]) {
          await h.seedOffer(row);
        }
      }

      it('reads the rows of the offer id whose source is listed, a null entry taking rows with a null or no source, past decoys stored first', async () => {
        await seedPrograms();
        const rows = await h
          .port()
          .findCapPrograms({ offerId: 71, sources: ['involve', null] });
        expect(byId(rows)).toStrictEqual(
          byId([involveRow, nullSource, noSource].map(capRow)),
        );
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
