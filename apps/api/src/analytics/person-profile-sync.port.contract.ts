import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AggregatedProfileRow,
  PersonProfileSyncPort,
} from './person-profile-sync.port';

/**
 * The contract every adapter of `PersonProfileSyncPort` keeps (#6466 Part
 * 12). The fake store runs it in CI
 * (`person-profile-sync.port.contract.fake.spec.ts`); a real replica set runs
 * it with `npm run test:mongo`
 * (`person-profile-sync.port.contract.mongo.spec.ts`), which also pins the
 * collection names and the command. Data is synthetic.
 *
 * Every clause of the read has a row that differs from a kept one in that
 * clause alone, and each answer is compared whole, by its exact keys (the
 * list promises no order, so it is sorted by member id first).
 */
export interface PersonProfileSyncContractHarness {
  /** The port over the stores the suite empties before each test. */
  port(): PersonProfileSyncPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: PersonProfileStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): PersonProfileSyncPort;
}

/** The collections the read joins. */
export type PersonProfileStoreKind =
  'conversions' | 'points' | 'users' | 'consents';

type Row = Record<string, unknown>;

/** A 24-hex id: `6466c` (Part 12), the record's kind, then the row number. */
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(
    `6466c${kind.toString(16)}${n.toString(16).padStart(18, '0')}`,
  );
const memberOf = (n: number) => idOf(1, n);

/** The time asked about, and offsets from it. */
export const SINCE = new Date('2026-09-01T05:00:00.000Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(SINCE.getTime() + ms);

/** A row without the fields given as undefined: missing on every store. */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

let nextConversion = 0;
let nextPoint = 0;
let nextConsent = 0;

/** An approved conversion of member `n`, 10 days into the window, payout 10. */
const conversion = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(2, ++nextConversion),
    user_id: memberOf(n),
    conversion_status: 'approved',
    datetime_conversion: at(10 * DAY),
    payout: 10,
    ...fields,
  });

const point = (n: number, value: unknown, fields: Row = {}): Row =>
  defined({
    _id: idOf(4, ++nextPoint),
    user_id: memberOf(n),
    type: 'add',
    point: value,
    ...fields,
  });

const user = (n: number, fields: Row = {}): Row =>
  defined({ _id: memberOf(n), country: 'TH', locale: 'th', ...fields });

/** A consent of member `n` that grants product analytics, on day `day`. */
const consent = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(3, ++nextConsent),
    userId: memberOf(n),
    method: 'BANNER',
    createdAt: at(DAY),
    purposes: [{ purposeCode: 'product_analytics', granted: true }],
    ...fields,
  });

/** The answer for member `n` with one default conversion and no points. */
const answer = (n: number, fields: Partial<Row> = {}): Row =>
  defined({
    _id: memberOf(n),
    approved_conversion_count_90d: 1,
    approved_cashback_90d: 10,
    last_approved_conversion_at: at(10 * DAY),
    lifetime_points: 0,
    region: 'TH',
    locale: 'th',
    ...fields,
  });

const byMember = (rows: AggregatedProfileRow[]): AggregatedProfileRow[] =>
  [...rows].sort((a, b) => {
    const left = String(a._id);
    const right = String(b._id);
    return left < right ? -1 : left > right ? 1 : 0;
  });

export function describePersonProfileSyncPortContract(
  name: string,
  harness: () => PersonProfileSyncContractHarness,
): void {
  describe(`PersonProfileSyncPort contract (${name})`, () => {
    const h = harness();

    beforeEach(async () => {
      nextConversion = 0;
      nextPoint = 0;
      nextConsent = 0;
      await h.reset();
    });

    /** Stores a member who is profiled unless the test changes something. */
    const profiled = async (
      n: number,
      rows: { conversions?: Row[]; user?: Row | null; consents?: Row[] } = {},
    ) => {
      await h.store('conversions', ...(rows.conversions ?? [conversion(n)]));
      if (rows.user !== null) await h.store('users', rows.user ?? user(n));
      const consents = rows.consents ?? [consent(n)];
      if (consents.length > 0) await h.store('consents', ...consents);
    };

    const read = async () => {
      const rows = await h.port().activeProfiles(SINCE);
      for (const row of rows) expectPlainRow(row);
      return byMember(rows);
    };

    it('answers one row per member with the count, payout sum and latest time of their approved conversions, their added points, region and locale, and no other field', async () => {
      await profiled(1, {
        conversions: [
          conversion(1, { payout: 120.5, datetime_conversion: at(10 * DAY) }),
          conversion(1, { payout: 30, datetime_conversion: at(80 * DAY) }),
          conversion(1, { payout: 1.25, datetime_conversion: at(20 * DAY) }),
        ],
        user: user(1, { country: 'VN', locale: 'en', full_name: 'Synthetic' }),
      });
      await h.store('points', point(1, 300), point(1, 200));
      await profiled(2);

      expect(await read()).toEqual([
        answer(1, {
          approved_conversion_count_90d: 3,
          approved_cashback_90d: 151.75,
          last_approved_conversion_at: at(80 * DAY),
          lifetime_points: 500,
          region: 'VN',
          locale: 'en',
        }),
        answer(2),
      ]);
    });

    it('answers nothing when no member has an approved conversion in the window', async () => {
      await h.store('users', user(1));
      await h.store('consents', consent(1));
      expect(await read()).toEqual([]);
    });

    it('counts a conversion stored exactly at the time asked about, and leaves out one a millisecond before it', async () => {
      await profiled(1, {
        conversions: [
          conversion(1, { datetime_conversion: SINCE, payout: 2 }),
          conversion(1, { datetime_conversion: at(-1), payout: 1000 }),
        ],
      });
      await profiled(2, {
        conversions: [conversion(2, { datetime_conversion: at(-1) })],
      });

      expect(await read()).toEqual([
        answer(1, {
          approved_cashback_90d: 2,
          last_approved_conversion_at: SINCE,
        }),
      ]);
    });

    it('leaves out a conversion whose time is text, or that has no time', async () => {
      await profiled(1, {
        conversions: [
          conversion(1),
          conversion(1, {
            datetime_conversion: at(20 * DAY).toISOString(),
            payout: 1000,
          }),
          conversion(1, { datetime_conversion: undefined, payout: 1000 }),
        ],
      });
      await profiled(2, {
        conversions: [
          conversion(2, { datetime_conversion: at(20 * DAY).toISOString() }),
        ],
      });

      expect(await read()).toEqual([answer(1)]);
    });

    it('counts the legacy spelling paid as approved, and leaves out pending, rejected, another case, padded text and no status', async () => {
      await profiled(1, {
        conversions: [
          conversion(1, { conversion_status: 'paid', payout: 7 }),
          conversion(1, { conversion_status: 'pending', payout: 1000 }),
          conversion(1, { conversion_status: 'rejected', payout: 1000 }),
          conversion(1, { conversion_status: 'Approved', payout: 1000 }),
          conversion(1, { conversion_status: ' approved ', payout: 1000 }),
          conversion(1, { conversion_status: undefined, payout: 1000 }),
          conversion(1, { conversion_status: null, payout: 1000 }),
        ],
      });
      await profiled(2, {
        conversions: [conversion(2, { conversion_status: 'pending' })],
      });

      expect(await read()).toEqual([answer(1, { approved_cashback_90d: 7 })]);
    });

    it('leaves out a conversion whose member is text, null or missing, even with a granting consent stored under that text or null', async () => {
      await profiled(1, {
        conversions: [
          conversion(1),
          conversion(1, { user_id: String(memberOf(1)), payout: 1000 }),
        ],
      });
      await h.store(
        'conversions',
        conversion(2, { user_id: null }),
        conversion(2, { user_id: undefined }),
        conversion(3, { user_id: String(memberOf(3)) }),
      );
      // Grants the consent join would match if the member were not required
      // to be an ObjectId: one under the text member, one under no member.
      await h.store(
        'consents',
        consent(3, { userId: String(memberOf(3)) }),
        consent(2, { userId: null }),
      );

      expect(await read()).toEqual([answer(1)]);
    });

    it('counts a conversion with no payout or a null payout and adds nothing for it, and adds nothing for a payout stored as text', async () => {
      await profiled(1, {
        conversions: [
          conversion(1, { payout: 4 }),
          conversion(1, { payout: undefined }),
          conversion(1, { payout: null }),
          conversion(1, { payout: '1000' }),
        ],
      });

      expect(await read()).toEqual([
        answer(1, {
          approved_conversion_count_90d: 4,
          approved_cashback_90d: 4,
        }),
      ]);
    });

    it('answers the latest time of the counted conversions, not of one left out', async () => {
      await profiled(1, {
        conversions: [
          conversion(1, { datetime_conversion: at(30 * DAY) }),
          conversion(1, { datetime_conversion: at(5 * DAY) }),
          conversion(1, {
            datetime_conversion: at(60 * DAY),
            conversion_status: 'pending',
          }),
        ],
      });

      expect(await read()).toEqual([
        answer(1, {
          approved_conversion_count_90d: 2,
          approved_cashback_90d: 20,
          last_approved_conversion_at: at(30 * DAY),
        }),
      ]);
    });

    it("sums only the member's added points: leaves out other kinds, another member's, a member stored as text and a value stored as text", async () => {
      await profiled(1);
      await profiled(2);
      await h.store(
        'points',
        point(1, 40),
        point(1, 2.5),
        point(1, 900, { type: 'deduct' }),
        point(1, 900, { type: 'ADD' }),
        point(1, 900, { type: undefined }),
        point(1, 900, { user_id: String(memberOf(1)) }),
        point(1, '900'),
        point(3, 900),
      );

      expect(await read()).toEqual([
        answer(1, { lifetime_points: 42.5 }),
        answer(2),
      ]);
    });

    it('answers 0 points for a member whose only points are of another kind', async () => {
      await profiled(1);
      await h.store('points', point(1, 900, { type: 'deduct' }));

      expect(await read()).toEqual([answer(1, { lifetime_points: 0 })]);
    });

    it('leaves out a disabled member, and keeps one whose disabled flag is false, text or missing', async () => {
      await profiled(1, { user: user(1, { disabled: true }) });
      await profiled(2, { user: user(2, { disabled: false }) });
      await profiled(3, { user: user(3, { disabled: 'true' }) });
      await profiled(4, { user: user(4) });

      expect(await read()).toEqual([answer(2), answer(3), answer(4)]);
    });

    it('leaves out an anonymized member, and keeps one whose anonymized time is null or missing', async () => {
      await profiled(1, { user: user(1, { anonymized_at: at(DAY) }) });
      await profiled(2, { user: user(2, { anonymized_at: null }) });
      await profiled(3, { user: user(3) });
      await profiled(4, { user: user(4, { anonymized_at: 'yes' }) });

      expect(await read()).toEqual([answer(2), answer(3)]);
    });

    it('keeps a member with no member row when their consent grants, with no region or locale', async () => {
      await profiled(1, { user: null });
      await profiled(2, {
        user: user(2, { country: undefined, locale: undefined }),
      });
      await profiled(3, { user: user(3, { locale: 'de' }) });

      expect(await read()).toEqual([
        answer(1, { region: undefined, locale: undefined }),
        answer(2, { region: undefined, locale: undefined }),
        answer(3, { locale: 'de' }),
      ]);
    });

    it("reads only the member's latest consent: a later revoke leaves the member out, a later grant brings them back", async () => {
      await profiled(1, {
        consents: [
          consent(1, { createdAt: at(DAY) }),
          consent(1, {
            createdAt: at(2 * DAY),
            purposes: [{ purposeCode: 'product_analytics', granted: false }],
          }),
        ],
      });
      await profiled(2, {
        consents: [
          consent(2, {
            createdAt: at(2 * DAY),
            purposes: [{ purposeCode: 'product_analytics', granted: false }],
          }),
          consent(2, { createdAt: at(3 * DAY) }),
        ],
      });

      expect(await read()).toEqual([answer(2)]);
    });

    it('breaks a tie on consent time by the larger consent id', async () => {
      const revoke = [{ purposeCode: 'product_analytics', granted: false }];
      await profiled(1, {
        consents: [consent(1, { purposes: revoke }), consent(1)],
      });
      await profiled(2, {
        consents: [consent(2), consent(2, { purposes: revoke })],
      });

      expect(await read()).toEqual([answer(1)]);
    });

    it('does not read account-link consents: an account-link grant alone does not profile, an account-link revoke after a grant does not stop it', async () => {
      const revoke = [{ purposeCode: 'product_analytics', granted: false }];
      await profiled(1, {
        consents: [consent(1, { method: 'ACCOUNT_LINK' })],
      });
      await profiled(2, {
        consents: [
          consent(2, { createdAt: at(DAY) }),
          consent(2, {
            createdAt: at(2 * DAY),
            method: 'ACCOUNT_LINK',
            purposes: revoke,
          }),
        ],
      });
      await profiled(3, {
        consents: [consent(3, { method: undefined })],
      });

      expect(await read()).toEqual([answer(2), answer(3)]);
    });

    it("leaves out a member with no consent, and reads no other member's consent or one whose member is text", async () => {
      await profiled(1, { consents: [] });
      await profiled(2, {
        consents: [consent(2, { userId: String(memberOf(2)) })],
      });
      await h.store('consents', consent(5));

      expect(await read()).toEqual([]);
    });

    it('accepts the legacy code ANALYTICS_TRACKING, and leaves out a grant of another purpose, a grant that is not true, and a code and a grant split over two entries', async () => {
      await profiled(1, {
        consents: [
          consent(1, {
            purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
          }),
        ],
      });
      await profiled(2, {
        consents: [
          consent(2, {
            purposes: [{ purposeCode: 'marketing_analytics', granted: true }],
          }),
        ],
      });
      await profiled(3, {
        consents: [
          consent(3, {
            purposes: [{ purposeCode: 'product_analytics', granted: 'true' }],
          }),
        ],
      });
      await profiled(4, {
        consents: [
          consent(4, {
            purposes: [
              { purposeCode: 'product_analytics', granted: false },
              { purposeCode: 'marketing_analytics', granted: true },
            ],
          }),
        ],
      });
      await profiled(5, {
        consents: [
          consent(5, {
            purposes: [
              { purposeCode: 'essential', granted: true },
              { purposeCode: 'product_analytics', granted: true },
            ],
          }),
        ],
      });
      await profiled(6, {
        consents: [
          consent(6, { purposes: [{ purposeCode: 'product_analytics' }] }),
        ],
      });

      expect(await read()).toEqual([answer(1), answer(5)]);
    });

    it('a store failure rejects from activeProfiles and never answers an empty list', async () => {
      await profiled(1);
      await expect(h.brokenPort().activeProfiles(SINCE)).rejects.toThrow();
    });
  });
}
