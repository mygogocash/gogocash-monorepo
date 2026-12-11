import { inspect } from 'node:util';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type { DailyReportPort } from './daily-report.port';

/**
 * The contract every `DailyReportPort` adapter keeps (#6401 Part 8). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Every filter predicate has a decoy: a row that meets every other condition
 * and differs in that one alone. Every value of a list a read takes (a status
 * list, a source list, the conversion ids) and every branch of an `or` has a
 * row of its own that only it can match. Every sort key is shown with groups
 * that tie on the key before it, stored in an order that is neither the
 * sorted one nor its reverse. The three claim reads share one grouping, so one
 * set of tests runs for each of them: the group key is the claim's own offer
 * id, so a claim whose offer is gone stays in its own group (rule 1), and the
 * snapshot name and source come off one claim of the group. A store failure
 * rejects with an error whose message is not the unfinished-port sentinel, so
 * the red run, which points the port at a stub that throws it, fails on the
 * assertion. Data is synthetic: the member fields stored on the claims and
 * conversions must never come back.
 */
const UNBUILT_PORT_SENTINEL = 'daily-report port is not built';

type Row = Record<string, unknown>;

export interface DailyReportContractHarness {
  port(): DailyReportPort;
  reset(): Promise<void>;
  /**
   * Offers, written outside the port. `_id` and `brand_id` are 24-digit hex
   * text here, and the harness stores each in the store's own id kind. A key a
   * row lacks is absent, never null.
   */
  storeOffers(rows: Row[]): Promise<void>;
  /**
   * Missing-order claims, written outside the port. `_id`, `offer_id` and
   * `user_id` are 24-digit hex text here, stored in the store's own id kind;
   * an `offer_id` of null stays null.
   */
  storeClaims(rows: Row[]): Promise<void>;
  /** Conversions, written outside the port. `_id` and `user_id` are hex text. */
  storeConversions(rows: Row[]): Promise<void>;
  /** Every offer as stored, read outside the port, with its ids as hex text. */
  storedOffers(): Promise<Row[]>;
  /** Every claim as stored, read outside the port, with its ids as hex text. */
  storedClaims(): Promise<Row[]>;
  /** Every conversion as stored, read outside the port, with its ids as hex text. */
  storedConversions(): Promise<Row[]>;
  /** A port over a store whose every read fails. */
  brokenPort(): DailyReportPort;
  /**
   * False when `conversions.conversion_id` enforces a unique index (Postgres `0006` `conversion_id_1`).
   */
  supportsDuplicateConversionId?: boolean;
}

/** A 24-digit hex id, the text of an offer, brand, claim, conversion or member id. */
const hex = (n: number): string => `6551e${String(n).padStart(19, '0')}`;

/** 06:00 on Tuesday 17 Nov 2026 in Bangkok: the instant the report runs. */
const NOW = new Date('2026-11-16T23:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** `days` before `NOW`, and `ms` further back. */
const ago = (days: number, ms = 0): Date =>
  new Date(NOW.getTime() - days * DAY_MS - ms);

/** The purchase dates the near-deadline read asks for: 90 days back up to 83. */
const DUE_FROM = ago(90);
const DUE_BEFORE = ago(83);

/** The send time a claim must be at or before to count as unanswered: 30 days back. */
const ANSWER_CUTOFF = ago(30);

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** A person's details, stored on claims and conversions and never returned. */
const MEMBER_DETAILS = {
  name: 'Synthetic Member',
  email: 'member@example.test',
  phone: '+66000000000',
};

/** An offer with every field the refresh reads, and a few it does not. */
const offer = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(n),
      offer_id: 1000 + n,
      merchant_id: 500 + n,
      offer_name: `Offer ${n}`,
      offer_name_display: `Offer ${n} Display`,
      source: 'involve',
      brand_id: hex(50 + n),
      countries: 'Thailand',
      countries_iso: ['TH'],
      is_global: false,
      disabled: false,
      status: 'approved',
      partner_availability: 'available',
      cashback_allowed: true,
      partner_last_synced_at: ago(0, 5 * 60 * 1000),
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
      updatedAt: ago(0, 5 * 60 * 1000),
      createdAt: ago(100),
      logo_url: `https://logo.test/${n}.png`,
    },
    over,
    omit,
  );

/** The fields the refresh read selects, and no others. */
const REFRESH_KEYS = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'countries',
  'countries_iso',
  'is_global',
  'disabled',
  'status',
  'partner_availability',
  'cashback_allowed',
  'partner_last_synced_at',
  'partner_last_sync_state',
  'partner_last_sync_error',
  'updatedAt',
];

/**
 * A claim still at New that the unsent and near-deadline reads both group: on
 * offer 1, purchased 60 days ago, no partner record. Its snapshot is shared
 * by every claim unless a test gives it another.
 */
const pendingClaim = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(200 + n),
      offer_id: hex(1),
      status: 'pending',
      createdAt: ago(5),
      purchase_date: ago(60),
      partner_record_status: null,
      offer_snapshot: { name: 'Snapshot shop', source: 'involve' },
      user_id: hex(900),
      customer: MEMBER_DETAILS,
    },
    over,
    omit,
  );

/** A claim the team sent to the partner 40 days ago that no partner record answered. */
const sentClaim = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(200 + n),
      offer_id: hex(1),
      status: 'under_review',
      createdAt: ago(50),
      purchase_date: ago(60),
      partner_submitted_at: ago(40),
      partner_record_status: null,
      offer_snapshot: { name: 'Snapshot shop', source: 'involve' },
      user_id: hex(900),
      customer: MEMBER_DETAILS,
    },
    over,
    omit,
  );

/** A member's approved purchase that is still owed its points, approved 20 days ago. */
const owed = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(300 + n),
      conversion_id: 9000 + n,
      source: 'involve',
      offer_id: 1001,
      offer_name: 'Synthetic Shop',
      conversion_status: 'approved',
      payout: 12,
      user_id: hex(900),
      aff_sub1: 'guest',
      lifecycle_occurred_at: ago(20),
      datetime_conversion: ago(21),
    },
    over,
    omit,
  );

/** An Involve order a waiting postback names, with every field the check reads and more. */
const order = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(400 + n),
      conversion_id: 9000 + n,
      source: 'involve',
      conversion_status: 'approved',
      partner_status: 'approved',
      partner_paid_at: ago(3),
      partner_approved_at: ago(2),
      offer_id: 1001,
      offer_name: 'Synthetic Shop',
      payout: 12,
      user_id: hex(900),
      aff_sub1: `user_id:${hex(900)}`,
      datetime_conversion: ago(10),
    },
    over,
    omit,
  );

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

type Group = Record<string, unknown> & { count: number };

/** One of the three claim reads, and what the shared grouping tests need of it. */
interface ClaimRead {
  name: string;
  /** The key of the group's date: the earliest of the claims' `dateField`. */
  dateKey: 'oldest' | 'firstPurchase' | 'oldestSent';
  dateField: 'createdAt' | 'purchase_date' | 'partner_submitted_at';
  run(port: DailyReportPort): Promise<Group[]>;
  /** A date this read accepts, later for a higher `n`. */
  dateOf(n: number): Date;
  /** A claim this read groups, dated `dateOf(n)`. */
  claim(n: number, over?: Row, omit?: string[]): Row;
}

const UNSENT: ClaimRead = {
  name: 'unsentClaimGroups',
  dateKey: 'oldest',
  dateField: 'createdAt',
  run: (port) => port.unsentClaimGroups() as Promise<Group[]>,
  dateOf: (n) => new Date(Date.UTC(2026, 9, 1 + n, 5)),
  claim: (n, over = {}, omit = []) =>
    pendingClaim(n, { createdAt: UNSENT.dateOf(n), ...over }, omit),
};

const DUE: ClaimRead = {
  name: 'dueClaimGroups',
  dateKey: 'firstPurchase',
  dateField: 'purchase_date',
  run: (port) => port.dueClaimGroups(DUE_FROM, DUE_BEFORE) as Promise<Group[]>,
  dateOf: (n) => new Date(DUE_FROM.getTime() + n * HOUR_MS),
  claim: (n, over = {}, omit = []) =>
    pendingClaim(n, { purchase_date: DUE.dateOf(n), ...over }, omit),
};

const UNANSWERED: ClaimRead = {
  name: 'unansweredClaimGroups',
  dateKey: 'oldestSent',
  dateField: 'partner_submitted_at',
  run: (port) => port.unansweredClaimGroups(NOW) as Promise<Group[]>,
  dateOf: (n) => new Date(ANSWER_CUTOFF.getTime() - 20 * DAY_MS + n * HOUR_MS),
  claim: (n, over = {}, omit = []) =>
    sentClaim(n, { partner_submitted_at: UNANSWERED.dateOf(n), ...over }, omit),
};

const CLAIM_READS: ClaimRead[] = [UNSENT, DUE, UNANSWERED];

/** The snapshot names of the groups, in the order the read answered. */
const labels = (groups: Group[]): unknown[] =>
  groups.map((group) => group.snapshotName);

/** A claim of the read, with its own snapshot name, on its own offer. */
const labelled = (
  read: ClaimRead,
  n: number,
  label: string,
  date: Date,
  over: Row = {},
): Row =>
  read.claim(n, {
    offer_id: hex(n),
    offer_snapshot: { name: label, source: 'involve' },
    [read.dateField]: date,
    ...over,
  });

/**
 * The claims of several groups for a sort test: one offer a group, `count`
 * claims each, the first dated `read.dateOf(start)` and the rest on later
 * dates, so `start` is the group's earliest. The claims come back scrambled by
 * a fixed rule, in an order that is neither the sorted one nor its reverse, so
 * a read that dropped its sort has no order to lean on. A group's own claims
 * never share a date.
 */
function sortScenario(
  read: ClaimRead,
  groups: Array<[label: string, count: number, start: number]>,
): Row[] {
  const claims: Row[] = [];
  groups.forEach(([label, count, start], index) => {
    for (let i = 0; i < count; i += 1) {
      claims.push(
        labelled(read, claims.length + 1, label, read.dateOf(start + i), {
          offer_id: hex(100 + index),
        }),
      );
    }
  });
  return claims
    .map((claim, index) => ({ claim, place: ((index + 1) * 7) % 53 }))
    .sort((a, b) => a.place - b.place)
    .map(({ claim }) => claim);
}

/**
 * The groups of the two reads that sort by date first, as (label, claims,
 * earliest hour): one group on its own at the start, a tie of four on the
 * same earliest date, a tie of three on another, and the biggest group last.
 * The sort answers C; B, E, H, A; F, I, G; D.
 */
const DATE_FIRST_GROUPS: Array<[label: string, count: number, start: number]> =
  [
    ['C', 1, 1],
    ['A', 1, 5],
    ['H', 2, 5],
    ['E', 3, 5],
    ['B', 4, 5],
    ['G', 1, 7],
    ['I', 2, 7],
    ['F', 3, 7],
    ['D', 5, 9],
  ];
const DATE_FIRST_ORDER = ['C', 'B', 'E', 'H', 'A', 'F', 'I', 'G', 'D'];
const DATE_FIRST_COUNTS = [1, 4, 3, 2, 1, 3, 2, 1, 5];

const sortedById = <T extends { _id: string }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => a._id.localeCompare(b._id));

export function describeDailyReportPortContract(
  name: string,
  harness: () => DailyReportContractHarness,
): void {
  describe(`DailyReportPort contract: ${name}`, () => {
    let h: DailyReportContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe.each(CLAIM_READS)('$name: the shared grouping', (read) => {
      const groupKeys = [
        'count',
        read.dateKey,
        'snapshotName',
        'snapshotSource',
        'offerName',
        'offerSource',
      ];

      it('groups the claims of one offer: the count, the earliest date, the snapshot pair and the offer names, nothing else', async () => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          read.claim(1, { [read.dateField]: read.dateOf(3) }),
          read.claim(2, { [read.dateField]: read.dateOf(1) }),
          read.claim(3, { [read.dateField]: read.dateOf(2) }),
        ]);

        const found = await read.run(h.port());

        expectPlainRow(found);
        expect(found).toHaveLength(1);
        expectExactPortRow(found[0], groupKeys);
        expect(found[0]).toEqual({
          count: 3,
          [read.dateKey]: read.dateOf(1),
          snapshotName: 'Snapshot shop',
          snapshotSource: 'involve',
          offerName: 'Offer 1 Display',
          offerSource: 'involve',
        });
        expect(found[0][read.dateKey]).toBeInstanceOf(Date);
      });

      it('makes one group per offer id, and the count is that offer id only', async () => {
        await h.storeOffers([offer(1), offer(2)]);
        await h.storeClaims([
          labelled(read, 1, 'Shop one', read.dateOf(1)),
          labelled(read, 2, 'Shop one again', read.dateOf(2), {
            offer_id: hex(1),
          }),
          labelled(read, 3, 'Shop two', read.dateOf(3), { offer_id: hex(2) }),
        ]);

        const found = await read.run(h.port());

        expect(found.map((group) => group.count).sort()).toEqual([1, 2]);
        expect(found.reduce((sum, group) => sum + group.count, 0)).toBe(3);
      });

      it("keeps a claim whose offer is gone in its own group, with the offer's names null", async () => {
        // Offer 2 was never stored. The claim on it is not dropped and is
        // not folded into offer 1's group.
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          labelled(read, 1, 'Present shop', read.dateOf(1)),
          labelled(read, 2, 'Gone shop', read.dateOf(2)),
          labelled(read, 3, 'Gone shop', read.dateOf(3), { offer_id: hex(2) }),
        ]);

        const found = await read.run(h.port());

        expect(found).toHaveLength(2);
        const gone = found.find((group) => group.snapshotName === 'Gone shop');
        expect(gone).toMatchObject({
          count: 2,
          snapshotSource: 'involve',
          offerName: null,
          offerSource: null,
        });
        const present = found.find(
          (group) => group.snapshotName === 'Present shop',
        );
        expect(present).toMatchObject({
          count: 1,
          offerName: 'Offer 1 Display',
          offerSource: 'involve',
        });
      });

      it('puts claims that carry no offer id into one group of their own', async () => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          read.claim(1, {}, ['offer_id']),
          read.claim(2, { offer_id: null }),
          read.claim(3),
        ]);

        const found = await read.run(h.port());

        expect(found.map((group) => group.count).sort()).toEqual([1, 2]);
        const loose = found.find((group) => group.count === 2);
        expect(loose).toMatchObject({ offerName: null, offerSource: null });
      });

      it('names the offer by its display name, else its name, and its source when it has one', async () => {
        await h.storeOffers([
          offer(1),
          offer(2, {}, ['offer_name_display', 'source']),
          offer(3, { offer_name_display: null, source: 'optimise' }),
          offer(4, {}, ['offer_name', 'offer_name_display']),
        ]);
        // One, two, three and four claims, so each group is known by its count.
        const claims: Row[] = [];
        let n = 0;
        for (const [offerN, howMany] of [
          [1, 1],
          [2, 2],
          [3, 3],
          [4, 4],
        ]) {
          for (let i = 0; i < howMany; i += 1) {
            n += 1;
            claims.push(
              read.claim(
                n,
                { offer_id: hex(offerN), [read.dateField]: read.dateOf(n) },
                ['offer_snapshot'],
              ),
            );
          }
        }
        await h.storeClaims(claims);

        const found = await read.run(h.port());

        const byCount = (count: number) =>
          found.find((group) => group.count === count);
        expect(byCount(1)).toMatchObject({
          snapshotName: null,
          snapshotSource: null,
          offerName: 'Offer 1 Display',
          offerSource: 'involve',
        });
        expect(byCount(2)).toMatchObject({
          offerName: 'Offer 2',
          offerSource: null,
        });
        expect(byCount(3)).toMatchObject({
          offerName: 'Offer 3',
          offerSource: 'optimise',
        });
        expect(byCount(4)).toMatchObject({
          offerName: null,
          offerSource: 'involve',
        });
      });

      it('reads the snapshot name and source off one claim of the group, never a name from one claim and a source from another', async () => {
        await h.storeOffers([offer(1), offer(2)]);
        await h.storeClaims([
          // Offer 1: two claims whose snapshots differ in both fields.
          read.claim(1, {
            offer_id: hex(1),
            offer_snapshot: { name: 'Name X', source: 'involve' },
          }),
          read.claim(2, {
            offer_id: hex(1),
            offer_snapshot: { name: 'Name Y', source: 'optimise' },
          }),
          // Offer 2: one claim with a name and no source, one with both.
          read.claim(3, {
            offer_id: hex(2),
            offer_snapshot: { name: 'Name P' },
          }),
          read.claim(4, {
            offer_id: hex(2),
            offer_snapshot: { name: 'Name Q', source: 'accesstrade' },
          }),
        ]);

        const found = await read.run(h.port());

        const pairOf = (group: Group) => [
          group.snapshotName,
          group.snapshotSource,
        ];
        const offerOne = found.find(
          (group) => group.offerName === 'Offer 1 Display',
        );
        const offerTwo = found.find(
          (group) => group.offerName === 'Offer 2 Display',
        );
        expect([
          ['Name X', 'involve'],
          ['Name Y', 'optimise'],
        ]).toContainEqual(pairOf(offerOne!));
        expect([
          ['Name P', null],
          ['Name Q', 'accesstrade'],
        ]).toContainEqual(pairOf(offerTwo!));
      });

      it('returns nothing of the member: no member field, no id and no claim id', async () => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([read.claim(1), read.claim(2)]);

        const found = await read.run(h.port());

        const dump = inspect(found, { depth: 10, maxStringLength: null });
        for (const secret of [
          MEMBER_DETAILS.name,
          MEMBER_DETAILS.email,
          MEMBER_DETAILS.phone,
          hex(900),
          hex(201),
          hex(202),
        ]) {
          expect(dump).not.toContain(secret);
        }
      });

      it('answers an empty list when no claim qualifies', async () => {
        await expect(read.run(h.port())).resolves.toEqual([]);
        await h.storeOffers([offer(1)]);
        await h.storeClaims([read.claim(1, { status: 'approved' })]);
        await expect(read.run(h.port())).resolves.toEqual([]);
      });
    });

    describe('unsentClaimGroups', () => {
      it.each([
        ['under review', 'under_review'],
        ['investigating', 'investigating'],
        ['approved', 'approved'],
        ['rejected', 'rejected'],
      ])('leaves out a claim that is %s', async (_label, status) => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          pendingClaim(1),
          pendingClaim(2, { status }),
          pendingClaim(3, { status }),
        ]);

        const found = await h.port().unsentClaimGroups();

        expect(found.map((group) => group.count)).toEqual([1]);
      });

      it('counts a claim whatever its purchase date, partner record and send time', async () => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          pendingClaim(1, { partner_record_status: 'approved' }),
          pendingClaim(2, { purchase_date: ago(400) }),
          pendingClaim(3, {}, ['purchase_date']),
          pendingClaim(4, { partner_submitted_at: ago(40) }),
        ]);

        const found = await h.port().unsentClaimGroups();

        expect(found.map((group) => group.count)).toEqual([4]);
      });

      it('sorts the groups by claim count, most first, and a tie by the earliest claim, oldest first', async () => {
        // Three groups tie on 3 claims, four on 2 and two on 1, each tie
        // set with its earliest claims on different days. A read that dropped
        // the tie key, or the sort, would have to guess the order of all of
        // them at once.
        await h.storeClaims(
          sortScenario(UNSENT, [
            ['P', 3, 9],
            ['Q', 3, 5],
            ['R', 3, 7],
            ['S', 2, 8],
            ['T', 2, 2],
            ['U', 2, 4],
            ['V', 2, 6],
            ['W', 1, 12],
            ['X', 1, 3],
          ]),
        );

        const found = await h.port().unsentClaimGroups();

        expect(labels(found)).toEqual([
          'Q',
          'R',
          'P',
          'T',
          'U',
          'V',
          'S',
          'X',
          'W',
        ]);
        expect(found.map((group) => group.count)).toEqual([
          3, 3, 3, 2, 2, 2, 2, 1, 1,
        ]);
      });

      it('reports the earliest creation time among the claims that have one, and none for a group whose claims have none', async () => {
        // "Dated" has two claims, one with a creation time and one without.
        // "Undated" has two claims and neither has one.
        await h.storeClaims([
          labelled(UNSENT, 1, 'Dated', UNSENT.dateOf(8)),
          row(
            labelled(UNSENT, 2, 'Dated', UNSENT.dateOf(1), {
              offer_id: hex(1),
            }),
            {},
            ['createdAt'],
          ),
          row(labelled(UNSENT, 3, 'Undated', UNSENT.dateOf(1)), {}, [
            'createdAt',
          ]),
          row(
            labelled(UNSENT, 4, 'Undated', UNSENT.dateOf(1), {
              offer_id: hex(3),
            }),
            {},
            ['createdAt'],
          ),
        ]);

        const found = await h.port().unsentClaimGroups();

        // Equal counts: the group with no date comes first.
        expect(labels(found)).toEqual(['Undated', 'Dated']);
        expect(found[0]?.oldest).toBeNull();
        expect(found[1]?.oldest).toEqual(UNSENT.dateOf(8));
      });
    });

    describe('dueClaimGroups', () => {
      it.each([
        ['under review', { status: 'under_review' }],
        ['approved', { status: 'approved' }],
      ])('leaves out a claim that is %s', async (_label, over) => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          DUE.claim(1),
          DUE.claim(2, over),
          DUE.claim(3, over),
        ]);

        const found = await h.port().dueClaimGroups(DUE_FROM, DUE_BEFORE);

        expect(found.map((group) => group.count)).toEqual([1]);
      });

      it('takes a purchase at the start of the range and not one a millisecond before it, one a millisecond before the end and not one at the end, and none without a purchase date', async () => {
        await h.storeClaims([
          labelled(DUE, 1, 'At the start', DUE_FROM),
          labelled(DUE, 2, 'Before the start', ago(90, 1)),
          labelled(DUE, 3, 'Just before the end', ago(83, 1)),
          labelled(DUE, 4, 'At the end', DUE_BEFORE),
          row(labelled(DUE, 5, 'No date', DUE_FROM), {}, ['purchase_date']),
          labelled(DUE, 6, 'Long after', ago(10)),
        ]);

        const found = await h.port().dueClaimGroups(DUE_FROM, DUE_BEFORE);

        expect(labels(found)).toEqual(['At the start', 'Just before the end']);
      });

      it.each([
        ['has a pending partner record', { partner_record_status: 'pending' }],
        [
          'has an approved partner record',
          { partner_record_status: 'approved' },
        ],
        [
          'has a rejected partner record',
          { partner_record_status: 'rejected' },
        ],
      ])('leaves out a claim that %s', async (_label, over) => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([DUE.claim(1), DUE.claim(2, over)]);

        const found = await h.port().dueClaimGroups(DUE_FROM, DUE_BEFORE);

        expect(found.map((group) => group.count)).toEqual([1]);
      });

      it('takes a claim whose partner record is null and one that has no such field', async () => {
        await h.storeClaims([
          labelled(DUE, 1, 'Null record', DUE.dateOf(1), {
            partner_record_status: null,
          }),
          row(labelled(DUE, 2, 'No record field', DUE.dateOf(2)), {}, [
            'partner_record_status',
          ]),
        ]);

        const found = await h.port().dueClaimGroups(DUE_FROM, DUE_BEFORE);

        expect(labels(found)).toEqual(['Null record', 'No record field']);
      });

      it('sorts the groups by their earliest purchase, oldest first, and a tie by claim count, most first', async () => {
        await h.storeClaims(sortScenario(DUE, DATE_FIRST_GROUPS));

        const found = await h.port().dueClaimGroups(DUE_FROM, DUE_BEFORE);

        expect(labels(found)).toEqual(DATE_FIRST_ORDER);
        expect(found.map((group) => group.count)).toEqual(DATE_FIRST_COUNTS);
        expect(found[0]?.firstPurchase).toEqual(DUE.dateOf(1));
      });
    });

    describe('unansweredClaimGroups', () => {
      it('takes a claim under review and a claim in the legacy investigating status, each found only through its own status', async () => {
        await h.storeClaims([
          labelled(UNANSWERED, 1, 'Under review', UNANSWERED.dateOf(1), {
            status: 'under_review',
          }),
          labelled(UNANSWERED, 2, 'Investigating', UNANSWERED.dateOf(2), {
            status: 'investigating',
          }),
        ]);

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(labels(found)).toEqual(['Under review', 'Investigating']);
      });

      it.each([
        ['pending', 'pending'],
        ['approved', 'approved'],
        ['rejected', 'rejected'],
      ])('leaves out a claim that is %s', async (_label, status) => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([
          UNANSWERED.claim(1),
          UNANSWERED.claim(2, { status }),
        ]);

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(found.map((group) => group.count)).toEqual([1]);
      });

      it('takes a send exactly 30 days before now and not one a millisecond later, and leaves out a claim never sent', async () => {
        await h.storeClaims([
          labelled(UNANSWERED, 1, 'Exactly 30 days', ANSWER_CUTOFF),
          labelled(
            UNANSWERED,
            2,
            'A millisecond too recent',
            new Date(ANSWER_CUTOFF.getTime() + 1),
          ),
          labelled(UNANSWERED, 3, 'Long ago', ago(200)),
          labelled(UNANSWERED, 4, 'Never sent', ago(200), {
            partner_submitted_at: null,
          }),
          row(labelled(UNANSWERED, 5, 'No send field', ago(200)), {}, [
            'partner_submitted_at',
          ]),
          labelled(UNANSWERED, 6, 'Sent as text', ago(200), {
            partner_submitted_at: '2026-01-01T00:00:00.000Z',
          }),
        ]);

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(labels(found)).toEqual(['Long ago', 'Exactly 30 days']);
      });

      it('measures the 30 days from the instant it is given', async () => {
        await h.storeClaims([
          labelled(UNANSWERED, 1, 'Sent 40 days before now', ago(40)),
        ]);

        await expect(
          h.port().unansweredClaimGroups(new Date(NOW.getTime() - 20 * DAY_MS)),
        ).resolves.toEqual([]);
        expect(labels(await h.port().unansweredClaimGroups(NOW))).toEqual([
          'Sent 40 days before now',
        ]);
      });

      it.each([
        ['has a pending partner record', { partner_record_status: 'pending' }],
        [
          'has an approved partner record',
          { partner_record_status: 'approved' },
        ],
        [
          'has a rejected partner record',
          { partner_record_status: 'rejected' },
        ],
      ])('leaves out a claim that %s', async (_label, over) => {
        await h.storeOffers([offer(1)]);
        await h.storeClaims([UNANSWERED.claim(1), UNANSWERED.claim(2, over)]);

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(found.map((group) => group.count)).toEqual([1]);
      });

      it('takes a claim whose partner record is null and one that has no such field', async () => {
        await h.storeClaims([
          labelled(UNANSWERED, 1, 'Null record', UNANSWERED.dateOf(1), {
            partner_record_status: null,
          }),
          row(
            labelled(UNANSWERED, 2, 'No record field', UNANSWERED.dateOf(2)),
            {},
            ['partner_record_status'],
          ),
        ]);

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(labels(found)).toEqual(['Null record', 'No record field']);
      });

      it('sorts the groups by their earliest send, oldest first, and a tie by claim count, most first', async () => {
        await h.storeClaims(sortScenario(UNANSWERED, DATE_FIRST_GROUPS));

        const found = await h.port().unansweredClaimGroups(NOW);

        expect(labels(found)).toEqual(DATE_FIRST_ORDER);
        expect(found.map((group) => group.count)).toEqual(DATE_FIRST_COUNTS);
        expect(found[0]?.oldestSent).toEqual(UNANSWERED.dateOf(1));
      });
    });

    describe('partnerRefreshOffers', () => {
      it('returns a live partner offer with exactly the fields the refresh reads, its ids as text', async () => {
        await h.storeOffers([offer(1)]);

        const found = await h.port().partnerRefreshOffers();

        expectPlainRow(found);
        expect(found).toHaveLength(1);
        expectExactPortRow(found[0], REFRESH_KEYS);
        expect(found[0]).toEqual({
          _id: hex(1),
          brand_id: hex(51),
          source: 'involve',
          offer_id: 1001,
          offer_name: 'Offer 1',
          offer_name_display: 'Offer 1 Display',
          countries: 'Thailand',
          countries_iso: ['TH'],
          is_global: false,
          disabled: false,
          status: 'approved',
          partner_availability: 'available',
          cashback_allowed: true,
          partner_last_synced_at: ago(0, 5 * 60 * 1000),
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          updatedAt: ago(0, 5 * 60 * 1000),
        });
        expect(found[0].partner_last_synced_at).toBeInstanceOf(Date);
      });

      it('leaves a field the offer lacks absent, never null', async () => {
        await h.storeOffers([
          offer(1, {}, [
            'offer_id',
            'offer_name',
            'offer_name_display',
            'countries',
            'countries_iso',
            'is_global',
            'disabled',
            'status',
            'partner_availability',
            'cashback_allowed',
            'partner_last_synced_at',
            'partner_last_sync_state',
            'partner_last_sync_error',
            'updatedAt',
          ]),
        ]);

        const found = await h.port().partnerRefreshOffers();

        expect(found).toHaveLength(1);
        expectExactPortRow(found[0], ['_id', 'brand_id', 'source']);
      });

      it.each([
        ['is switched off', { disabled: true }],
        ['is waiting for review', { status: 'pending_review' }],
        ['was rejected', { status: 'rejected' }],
        [
          'is unavailable at the partner',
          { partner_availability: 'unavailable' },
        ],
        ['is marked as no cashback', { cashback_allowed: false }],
      ])('leaves out an offer that %s', async (_label, over) => {
        await h.storeOffers([offer(1), offer(2, over)]);

        const found = await h.port().partnerRefreshOffers();

        expect(found.map((each) => each._id)).toEqual([hex(1)]);
      });

      it('takes an offer that is live without saying so: the liveness fields absent, null or at their open values', async () => {
        await h.storeOffers([
          offer(1, {}, [
            'disabled',
            'status',
            'partner_availability',
            'cashback_allowed',
          ]),
          offer(2, {
            disabled: false,
            status: 'draft',
            partner_availability: 'available',
            cashback_allowed: null,
          }),
          offer(3, { cashback_allowed: true, status: 'approved' }),
        ]);

        const found = await h.port().partnerRefreshOffers();

        expect(sortedById(found).map((each) => each._id)).toEqual([
          hex(1),
          hex(2),
          hex(3),
        ]);
      });

      it('takes each of the three partner sources, each found only through its own, and no other source', async () => {
        await h.storeOffers([
          offer(1, { source: 'involve' }),
          offer(2, { source: 'optimise' }),
          offer(3, { source: 'accesstrade' }),
          offer(4, { source: 'manual' }),
          offer(5, {}, ['source']),
        ]);

        const found = await h.port().partnerRefreshOffers();

        expect(sortedById(found).map((each) => each.source)).toEqual([
          'involve',
          'optimise',
          'accesstrade',
        ]);
      });

      it('leaves out an offer with no brand, whether its brand is null or absent', async () => {
        await h.storeOffers([
          offer(1),
          offer(2, { brand_id: null }),
          offer(3, {}, ['brand_id']),
        ]);

        const found = await h.port().partnerRefreshOffers();

        expect(found.map((each) => each._id)).toEqual([hex(1)]);
      });

      it('answers an empty list when no offer qualifies', async () => {
        await expect(h.port().partnerRefreshOffers()).resolves.toEqual([]);
        await h.storeOffers([offer(1, { disabled: true })]);
        await expect(h.port().partnerRefreshOffers()).resolves.toEqual([]);
      });
    });

    describe('countOwedPurchasesOutsideWindow', () => {
      const count = (windowDays = 2) =>
        h.port().countOwedPurchasesOutsideWindow(NOW, windowDays);

      it('counts a member purchase that is approved and owed its points, and approved before the window', async () => {
        await h.storeConversions([owed(1)]);

        await expect(count()).resolves.toBe(1);
      });

      it.each<[string, Row, string[]]>([
        ['is still pending', { conversion_status: 'pending' }, []],
        ['was rejected', { conversion_status: 'rejected' }, []],
        [
          'spells its status with a capital',
          { conversion_status: 'Approved' },
          [],
        ],
        ['has no status', {}, ['conversion_status']],
        ['was already credited its points', { add_point: true }, []],
        ['pays nothing', { payout: 0 }, []],
        ['pays a negative amount', { payout: -3 }, []],
        ['has no payout', {}, ['payout']],
        [
          'is marked as a quest reward row',
          { quest_synthetic_reward: true },
          [],
        ],
        [
          'is the quest reward payout',
          { offer_name: 'reward_conversion_quest' },
          [],
        ],
        [
          'is the referral bonus payout',
          { offer_name: 'referral_bonus_conversion' },
          [],
        ],
        [
          'was quarantined',
          { legacy_point_reconciliation_status: 'quarantined' },
          [],
        ],
        ['names no member', {}, ['user_id']],
        [
          'has a null member and a guest tag',
          { user_id: null, aff_sub1: 'user_id:guest' },
          [],
        ],
        [
          'has a member tag with something in front',
          { aff_sub1: `x user_id:${hex(900)}` },
          ['user_id'],
        ],
        [
          'has a member tag with something after it',
          { aff_sub1: `user_id:${hex(900)}x` },
          ['user_id'],
        ],
        [
          'has a member tag of 23 digits',
          { aff_sub1: `user_id:${hex(900).slice(1)}` },
          ['user_id'],
        ],
        [
          'has a member tag that is not hex',
          { aff_sub1: `user_id:${'g'.repeat(24)}` },
          ['user_id'],
        ],
        ['was approved a day ago', { lifecycle_occurred_at: ago(1) }, []],
        [
          'was approved exactly at the start of the window',
          { lifecycle_occurred_at: ago(2) },
          [],
        ],
        [
          'has no approval time and was bought a day ago',
          { datetime_conversion: ago(1) },
          ['lifecycle_occurred_at'],
        ],
        [
          'has no approval time and was bought exactly at the start of the window',
          { datetime_conversion: ago(2) },
          ['lifecycle_occurred_at'],
        ],
      ])('does not count a purchase that %s', async (_label, over, omit) => {
        await h.storeConversions([owed(1), owed(2, over, omit)]);

        await expect(count()).resolves.toBe(1);
      });

      it.each<[string, Row, string[]]>([
        ['is approved', { conversion_status: 'approved' }, []],
        [
          'is stored with the legacy status paid',
          { conversion_status: 'paid' },
          [],
        ],
        ['has add_point false', { add_point: false }, []],
        ['has add_point null', { add_point: null }, []],
        ['pays a cent', { payout: 0.01 }, []],
        [
          'is marked as not a quest reward row',
          { quest_synthetic_reward: false },
          [],
        ],
        ['has no offer name', {}, ['offer_name']],
        [
          'has another reconciliation status',
          { legacy_point_reconciliation_status: 'ready' },
          [],
        ],
        [
          'names its member only by a stored member id',
          { aff_sub1: 'guest' },
          [],
        ],
        [
          'names its member only by a member tag',
          { aff_sub1: `user_id:${hex(900)}` },
          ['user_id'],
        ],
        [
          'names its member by a member tag with capital hex digits',
          { aff_sub1: `user_id:${hex(900).toUpperCase()}` },
          ['user_id'],
        ],
        [
          'names its member twice, by an id and by a tag',
          { aff_sub1: `user_id:${hex(900)}` },
          [],
        ],
        [
          'was approved a millisecond before the window',
          { lifecycle_occurred_at: ago(2, 1) },
          [],
        ],
        ['was approved exactly now', { lifecycle_occurred_at: NOW }, []],
        [
          'was approved in the future',
          { lifecycle_occurred_at: new Date(NOW.getTime() + DAY_MS) },
          [],
        ],
        [
          'was approved long ago though bought inside the window',
          { datetime_conversion: ago(1) },
          [],
        ],
        [
          'has no approval time and was bought before the window',
          { datetime_conversion: ago(20) },
          ['lifecycle_occurred_at'],
        ],
        [
          'has no approval time and was bought exactly now',
          { datetime_conversion: NOW },
          ['lifecycle_occurred_at'],
        ],
        [
          'has neither an approval time nor a purchase time',
          {},
          ['lifecycle_occurred_at', 'datetime_conversion'],
        ],
      ])('counts a purchase that %s', async (_label, over, omit) => {
        await h.storeConversions([owed(1, over, omit)]);

        await expect(count()).resolves.toBe(1);
      });

      it('counts the purchases outside the window it is given: a wider window leaves out the newer ones', async () => {
        await h.storeConversions([
          owed(1, { lifecycle_occurred_at: ago(20) }),
          owed(2, { lifecycle_occurred_at: ago(120) }),
          owed(3, { lifecycle_occurred_at: ago(1) }),
        ]);

        await expect(count(2)).resolves.toBe(2);
        await expect(count(90)).resolves.toBe(1);
        await expect(count(200)).resolves.toBe(0);
      });

      it('counts every owed purchase, each once', async () => {
        await h.storeConversions([owed(1), owed(2), owed(3), owed(4)]);

        await expect(count()).resolves.toBe(4);
      });

      it('answers zero when nothing is owed', async () => {
        await expect(count()).resolves.toBe(0);
        await h.storeConversions([owed(1, { add_point: true })]);
        await expect(count()).resolves.toBe(0);
      });
    });

    describe('orderConfirmationRows', () => {
      it('returns an order with exactly the status and partner fields the check reads, and no store id', async () => {
        await h.storeConversions([order(1)]);

        const found = await h.port().orderConfirmationRows([9001]);

        expectPlainRow(found);
        expect(found).toHaveLength(1);
        expectExactPortRow(found[0], [
          'conversion_id',
          'source',
          'conversion_status',
          'partner_status',
          'partner_paid_at',
          'partner_approved_at',
        ]);
        expect(found[0]).toEqual({
          conversion_id: 9001,
          source: 'involve',
          conversion_status: 'approved',
          partner_status: 'approved',
          partner_paid_at: ago(3),
          partner_approved_at: ago(2),
        });
        expect(found[0].partner_paid_at).toBeInstanceOf(Date);
      });

      it('leaves a field the order lacks absent, never null', async () => {
        await h.storeConversions([
          order(1, {}, [
            'source',
            'conversion_status',
            'partner_status',
            'partner_paid_at',
            'partner_approved_at',
          ]),
        ]);

        const found = await h.port().orderConfirmationRows([9001]);

        expect(found).toHaveLength(1);
        expectExactPortRow(found[0], ['conversion_id']);
      });

      it('returns the orders under the listed ids, each id through its own row, and no other', async () => {
        await h.storeConversions([
          order(1),
          order(2),
          order(3),
          order(4),
          order(5),
        ]);

        const found = await h.port().orderConfirmationRows([9001, 9003, 9005]);

        expect(found.map((each) => each.conversion_id).sort()).toEqual([
          9001, 9003, 9005,
        ]);
      });

      it('takes an Involve order and an order with no source, whether the source is null or absent, and no other source', async () => {
        await h.storeConversions([
          order(1, { source: 'involve' }),
          order(2, { source: null }),
          order(3, {}, ['source']),
          order(4, { source: 'accesstrade' }),
          order(5, { source: 'optimise' }),
          order(6, { source: '' }),
        ]);

        const found = await h
          .port()
          .orderConfirmationRows([9001, 9002, 9003, 9004, 9005, 9006]);

        expect(found.map((each) => each.conversion_id).sort()).toEqual([
          9001, 9002, 9003,
        ]);
      });

      it('returns one row for each order stored under the same id', async () => {
        if (h.supportsDuplicateConversionId === false) return;
        await h.storeConversions([
          order(1),
          order(7, { conversion_id: 9001, conversion_status: 'pending' }),
        ]);

        const found = await h.port().orderConfirmationRows([9001]);

        expect(found.map((each) => each.conversion_status).sort()).toEqual([
          'approved',
          'pending',
        ]);
      });

      it('answers an empty list for an empty list of ids, whatever is stored', async () => {
        await h.storeConversions([order(1)]);

        await expect(h.port().orderConfirmationRows([])).resolves.toEqual([]);
      });

      it('answers an empty list when no listed id has an order', async () => {
        await h.storeConversions([order(1)]);

        await expect(h.port().orderConfirmationRows([777])).resolves.toEqual(
          [],
        );
      });
    });

    describe('every read', () => {
      it('writes nothing: every stored row is as it was after all six reads', async () => {
        await h.storeOffers([offer(1), offer(2, { disabled: true })]);
        await h.storeClaims([
          pendingClaim(1),
          DUE.claim(2),
          UNANSWERED.claim(3),
        ]);
        await h.storeConversions([owed(1), order(2)]);
        const before = {
          offers: await h.storedOffers(),
          claims: await h.storedClaims(),
          conversions: await h.storedConversions(),
        };

        const port = h.port();
        await port.unsentClaimGroups();
        await port.dueClaimGroups(DUE_FROM, DUE_BEFORE);
        await port.unansweredClaimGroups(NOW);
        await port.partnerRefreshOffers();
        await port.countOwedPurchasesOutsideWindow(NOW, 2);
        await port.orderConfirmationRows([9002]);

        expect({
          offers: await h.storedOffers(),
          claims: await h.storedClaims(),
          conversions: await h.storedConversions(),
        }).toEqual(before);
        expect(before.offers).toHaveLength(2);
        expect(before.claims).toHaveLength(3);
        expect(before.conversions).toHaveLength(2);
      });

      it.each<[string, (port: DailyReportPort) => Promise<unknown>]>([
        ['unsentClaimGroups', (p) => p.unsentClaimGroups()],
        ['dueClaimGroups', (p) => p.dueClaimGroups(DUE_FROM, DUE_BEFORE)],
        ['unansweredClaimGroups', (p) => p.unansweredClaimGroups(NOW)],
        ['partnerRefreshOffers', (p) => p.partnerRefreshOffers()],
        [
          'countOwedPurchasesOutsideWindow',
          (p) => p.countOwedPurchasesOutsideWindow(NOW, 2),
        ],
        ['orderConfirmationRows', (p) => p.orderConfirmationRows([9001])],
      ])(
        '%s rejects when the database fails, and never answers empty',
        async (_name, run) => {
          await expectStoreFailure(() => run(h.brokenPort()));
        },
      );
    });
  });
}
