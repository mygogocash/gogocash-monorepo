import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  TrackingLinkCriteria,
  TrackingLinksPort,
} from './tracking-links.port';

/**
 * The contract every `TrackingLinksPort` adapter keeps (#6402 Part 31). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins
 * for its models (CI); a later store runs the same suite.
 *
 * One world of ten links answers every criterion. They are stored in an
 * order that is not their update order, so a page pins the sort, the skip
 * and the limit by the rows it answers (ten links, pages of three). Each
 * criterion has a link that it alone leaves out, and the list and the count
 * meet each one on their own, so neither can drop a criterion the other
 * keeps. Each branch of the search, and each id of a list, has a link that
 * matches through it alone. The member row is the member's id and email only;
 * the offer row its id, number and name only. A store failure is a rejection
 * from every method, never an empty list or a zero.
 *
 * Ids are the store's own (`idOf`); an answer gives each as its 24 hex
 * characters.
 */
type Row = Record<string, unknown>;

export interface TrackingLinksContractHarness {
  port(): TrackingLinksPort;
  /** Empties the links, members and offers. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: {
    links?: Row[];
    members?: Row[];
    offers?: Row[];
  }): Promise<void>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** A port whose database fails every read. */
  brokenPort(): TrackingLinksPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

/** A 24-hex id, zero-padded, so numeric order and byte order agree. */
const hexAt = (kind: number, n: number) =>
  `${kind.toString(16)}${n.toString(16).padStart(23, '0')}`;
const memberHex = (n: number) => hexAt(0xa, n);
const linkHex = (n: number) => hexAt(0xb, n);
const offerHex = (n: number) => hexAt(0xc, n);
const on = (day: string) => new Date(`2026-11-${day}T03:00:00.000Z`);
const CREATED = new Date('2026-11-01T00:00:00.000Z');

const ALL: TrackingLinkCriteria = {
  memberId: null,
  search: null,
  scopeMemberIds: null,
};

export function describeTrackingLinksPortContract(
  name: string,
  makeHarness: () => TrackingLinksContractHarness,
): void {
  describe(`TrackingLinksPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();
    const id = (hex: string) => h.idOf(hex);

    /** A member with fields the list never answers (username, mobile, market). */
    const member = (n: number, extra: Row = {}): Row => ({
      _id: id(memberHex(n)),
      email: `synthetic-${n}@example.invalid`,
      username: `synthetic-${n}`,
      mobile: `08000000${String(n).padStart(2, '0')}`,
      market: 'TH',
      ...extra,
    });
    const memberNoEmail = (n: number): Row => {
      const row = member(n);
      delete row.email;
      return row;
    };
    const MEMBERS = new Map<number, Row>([
      [1, member(1)],
      [2, member(2, { market: 'VN' })],
      [3, member(3)],
      [4, memberNoEmail(4)],
    ]);

    /** The member each link names (null: no member field at all). */
    const linkMember = new Map<number, number | null>();

    /** One stored link of member `m` (null: no member field at all). */
    const link = (n: number, m: number | null, extra: Row): Row => {
      linkMember.set(n, m);
      return {
        _id: id(linkHex(n)),
        ...(m === null ? {} : { user_id: id(memberHex(m)) }),
        merchant_id: 900 + n,
        deeplink: `https://example.invalid/t/${n}`,
        createdAt: CREATED,
        ...extra,
      };
    };

    // Stored in this order; their update order is L2 L4 L1 L6 L3 L7 L5 L8
    // L10, then L9, which has no update time.
    const LINKS: Row[] = [
      link(1, 2, { offer_id: 5001, source: 'involve', updatedAt: on('13') }),
      link(2, 1, { offer_id: 5002, source: 'optimise', updatedAt: on('15') }),
      // Its member has no row.
      link(3, 9, { offer_id: 5002, source: 'involve', updatedAt: on('11') }),
      // Its member has no email.
      link(4, 4, { offer_id: 5099, source: 'involve', updatedAt: on('14') }),
      link(5, 3, {
        offer_id: 5001,
        source: 'accesstrade',
        updatedAt: on('09'),
      }),
      // No member field at all.
      link(6, null, { offer_id: 5001, source: 'involve', updatedAt: on('12') }),
      link(7, 1, {
        offer_id: 5001,
        source: 'involve_xtra_click',
        click_date: [on('10'), on('08')],
        updatedAt: on('10'),
      }),
      // A source that differs from `optimise` in case only.
      link(8, 2, { offer_id: 5002, source: 'Optimise', updatedAt: on('08') }),
      // No update time, no link text.
      (() => {
        const row = link(9, 3, { offer_id: 5001, source: 'involve' });
        delete row.deeplink;
        return row;
      })(),
      link(10, 2, {
        offer_id: 5001,
        source: 'involve_xtra_click',
        updatedAt: on('07'),
      }),
    ];
    const byNumber = (n: number) => LINKS[n - 1];

    /**
     * A link as the list answers it: its id as text, and its member joined
     * as its id and email (no email key when the member has none), or null
     * when the member has no row.
     */
    const answered = (n: number): Row => {
      const out: Row = { ...byNumber(n), _id: linkHex(n) };
      const m = linkMember.get(n) ?? null;
      if (m !== null) {
        const row = MEMBERS.get(m);
        out.user_id = row
          ? 'email' in row
            ? { _id: memberHex(m), email: row.email }
            : { _id: memberHex(m) }
          : null;
      }
      return out;
    };

    const OFFERS: Row[] = [
      // Another number, stored first: never answered.
      {
        _id: id(offerHex(1)),
        offer_id: 5003,
        offer_name: 'Synthetic Offer 5003',
        source: 'involve',
      },
      {
        _id: id(offerHex(2)),
        offer_id: 5001,
        offer_name: 'Synthetic Offer 5001',
        source: 'involve',
        countries_iso: ['TH'],
        disabled: false,
      },
      // No name stored.
      { _id: id(offerHex(3)), offer_id: 5002, source: 'optimise' },
      // The same number from another network: answered too.
      {
        _id: id(offerHex(4)),
        offer_id: 5001,
        offer_name: 'Synthetic Optimise 5001',
        source: 'optimise',
      },
    ];

    beforeEach(async () => {
      await h.reset();
      await h.insert({
        members: [...MEMBERS.values()],
        links: LINKS,
        offers: OFFERS,
      });
    });

    /** Asks with `criteria` for one page of 50 and the count. */
    const ask = async (criteria: TrackingLinkCriteria) => ({
      rows: await port().listLinks(criteria, 1, 50),
      count: await port().countLinks(criteria),
    });
    const expectLinks = async (
      criteria: TrackingLinkCriteria,
      numbers: number[],
    ) => {
      const { rows, count } = await ask(criteria);
      expect(rows).toEqual(numbers.map(answered));
      expect(count).toBe(numbers.length);
    };

    describe('listLinks and countLinks', () => {
      it('answer every link, the most recently updated first and one with no update time last, each with its member joined', async () => {
        const { rows, count } = await ask(ALL);
        expectPlainRow(rows);
        expect(rows).toEqual([2, 4, 1, 6, 3, 7, 5, 8, 10, 9].map(answered));
        expect(count).toBe(10);
      });

      it('give each id as text, and the member as its id and email only (none for a member with no email, null for one with no row)', async () => {
        const { rows } = await ask(ALL);
        const of = (n: number) =>
          rows.find((row) => row._id === linkHex(n)) as Row;
        expectExactPortRow(of(2).user_id, ['_id', 'email']);
        expectExactPortRow(of(4).user_id, ['_id']);
        expect(of(3).user_id).toBeNull();
        expect('user_id' in of(6)).toBe(false);
        for (const row of rows) {
          expectExactPortRow(row, Object.keys(row));
        }
      });

      it.each([
        [1, 3, [2, 4, 1]],
        [2, 3, [6, 3, 7]],
        [3, 3, [5, 8, 10]],
        [4, 3, [9]],
        [5, 3, []],
        [2, 4, [3, 7, 5, 8]],
      ])(
        'answer page %i of %i: the links it holds in update order',
        async (page, limit, numbers) => {
          const rows = await port().listLinks(ALL, page, limit);
          expect(rows).toEqual(numbers.map(answered));
          expect(await port().countLinks(ALL)).toBe(10);
        },
      );

      it("keep to one member's links", async () => {
        await expectLinks({ ...ALL, memberId: memberHex(1) }, [2, 7]);
      });

      it('match a search by its source exactly (another case is another source)', async () => {
        await expectLinks(
          {
            ...ALL,
            search: { source: 'optimise', memberId: null, emailMemberIds: [] },
          },
          [2],
        );
      });

      it("match a search that is a member id by that member's links", async () => {
        await expectLinks(
          {
            ...ALL,
            search: {
              source: 'no-such-source',
              memberId: memberHex(2),
              emailMemberIds: [],
            },
          },
          [1, 8, 10],
        );
      });

      it("match a search by the email search's members, each through its own id", async () => {
        await expectLinks(
          {
            ...ALL,
            search: {
              source: 'no-such-source',
              memberId: null,
              emailMemberIds: [memberHex(4)],
            },
          },
          [4],
        );
        await expectLinks(
          {
            ...ALL,
            search: {
              source: 'no-such-source',
              memberId: null,
              emailMemberIds: [memberHex(4), memberHex(3)],
            },
          },
          [4, 5, 9],
        );
      });

      it('match a search through each of its branches at once, each link through its own branch alone', async () => {
        await expectLinks(
          {
            ...ALL,
            search: {
              source: 'accesstrade',
              memberId: memberHex(4),
              emailMemberIds: [memberHex(2)],
            },
          },
          [4, 1, 5, 8, 10],
        );
      });

      it('match nothing for a search with no member branch, not even a link with no member', async () => {
        await expectLinks(
          {
            ...ALL,
            search: {
              source: 'no-such-source',
              memberId: null,
              emailMemberIds: [],
            },
          },
          [],
        );
      });

      it("keep to the scope's members, each through its own id", async () => {
        await expectLinks({ ...ALL, scopeMemberIds: [memberHex(1)] }, [2, 7]);
        await expectLinks(
          { ...ALL, scopeMemberIds: [memberHex(1), memberHex(3)] },
          [2, 7, 5, 9],
        );
      });

      it('match no link for a scope with no member', async () => {
        await expectLinks({ ...ALL, scopeMemberIds: [] }, []);
      });

      it('meet every part of the criteria at once, each part leaving out a link the others let through', async () => {
        // L10 meets the search and the scope but is another member's; L2 is
        // the member's and in scope but another source.
        await expectLinks(
          {
            memberId: memberHex(1),
            search: {
              source: 'involve_xtra_click',
              memberId: null,
              emailMemberIds: [],
            },
            scopeMemberIds: [memberHex(1), memberHex(2)],
          },
          [7],
        );
        // The member's links meet the search, but the member is out of scope.
        await expectLinks(
          {
            memberId: memberHex(1),
            search: {
              source: 'involve_xtra_click',
              memberId: null,
              emailMemberIds: [],
            },
            scopeMemberIds: [memberHex(2)],
          },
          [],
        );
      });

      it('reject when the store fails', async () => {
        expect(
          h.isStoreDownError(
            await failureOf(() => h.brokenPort().listLinks(ALL, 1, 20)),
          ),
        ).toBe(true);
        expect(
          h.isStoreDownError(
            await failureOf(() => h.brokenPort().countLinks(ALL)),
          ),
        ).toBe(true);
      });
    });

    describe('offerNames', () => {
      const sorted = (rows: Row[]) =>
        [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

      it('answers each offer of the named numbers once, any source, as its id, number and name only', async () => {
        const rows = await port().offerNames([5001, 5002, 5001]);
        expect(sorted(rows)).toEqual([
          {
            _id: offerHex(2),
            offer_id: 5001,
            offer_name: 'Synthetic Offer 5001',
          },
          { _id: offerHex(3), offer_id: 5002 },
          {
            _id: offerHex(4),
            offer_id: 5001,
            offer_name: 'Synthetic Optimise 5001',
          },
        ]);
        for (const row of rows) expectExactPortRow(row, Object.keys(row));
      });

      it('finds each named number through itself alone', async () => {
        expect(sorted(await port().offerNames([5002]))).toEqual([
          { _id: offerHex(3), offer_id: 5002 },
        ]);
        expect(
          sorted(await port().offerNames([5001])).map((row) => row._id),
        ).toEqual([offerHex(2), offerHex(4)]);
      });

      it('answers an empty list for no number, and for a number no offer has', async () => {
        expect(await port().offerNames([])).toEqual([]);
        expect(await port().offerNames([5098])).toEqual([]);
      });

      it('rejects when the store fails', async () => {
        expect(
          h.isStoreDownError(
            await failureOf(() => h.brokenPort().offerNames([5001])),
          ),
        ).toBe(true);
      });
    });
  });
}
