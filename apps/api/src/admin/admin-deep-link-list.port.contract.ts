import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type { AdminDeepLinkListPort } from './admin-deep-link-list.port';

/**
 * The contract every `AdminDeepLinkListPort` adapter keeps (#6402 Part 31).
 * The MongoDB adapter runs it on a real replica set and on an in-memory
 * stand-in for its model (CI); a later store runs the same suite.
 *
 * One world answers every step. Offers that share a link's number are stored
 * BEFORE the offer the link must join: one of another network, and a second
 * offer of the same network that the first one stored wins over. Each default
 * of the source join has a link that joins only through it (a link with no
 * source, an offer with no source, a null source on both sides), and a link
 * with no offer number joins the one offer with none. Members cover a
 * market in and out of each scope, no market and a null market; each market
 * of a scope has a member that is in it through that market alone. A link
 * with no offer, with an offer of its number only in another network, with
 * no member row, or whose member id is text is left out. The answer keeps
 * the links' stored order. A store failure is a rejection, never an empty
 * list.
 *
 * Ids are the store's own (`idOf`); an answer gives each as its 24 hex
 * characters, nested ones included.
 */
type Row = Record<string, unknown>;

export interface AdminDeepLinkListContractHarness {
  port(): AdminDeepLinkListPort;
  /** Empties the links, offers and members. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  insert(rows: {
    links?: Row[];
    offers?: Row[];
    members?: Row[];
  }): Promise<void>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** A port whose database fails every read. */
  brokenPort(): AdminDeepLinkListPort;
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

const hexAt = (kind: number, n: number) =>
  `${kind.toString(16)}${n.toString(16).padStart(23, '0')}`;
const memberHex = (n: number) => hexAt(0xa, n);
const linkHex = (n: number) => hexAt(0xb, n);
const offerHex = (n: number) => hexAt(0xc, n);
const brandHex = (n: number) => hexAt(0xd, n);
const termsHex = (n: number) => hexAt(0xe, n);
const on = (day: string) => new Date(`2026-10-${day}T03:00:00.000Z`);

export function describeAdminDeepLinkListPortContract(
  name: string,
  makeHarness: () => AdminDeepLinkListContractHarness,
): void {
  describe(`AdminDeepLinkListPort contract (${name})`, () => {
    const h = makeHarness();
    const port = () => h.port();
    const id = (hex: string) => h.idOf(hex);

    /** Members, with fields the list never answers. */
    const member = (n: number, market: unknown, extra: Row = {}): Row => ({
      _id: id(memberHex(n)),
      email: `synthetic-${n}@example.invalid`,
      username: `synthetic-${n}`,
      mobile: `08000000${String(n).padStart(2, '0')}`,
      ...(market === undefined ? {} : { market }),
      ...extra,
    });
    const MEMBERS: Row[] = [
      member(1, 'TH'),
      member(2, 'VN'),
      // No market stored: read as Thailand's.
      member(3, undefined),
      // A null market: read as Thailand's too.
      member(4, null),
      member(5, 'SG'),
      (() => {
        const row = member(6, 'TH');
        delete row.email;
        return row;
      })(),
    ];

    const offer = (n: number, row: Row): Row => ({
      _id: id(offerHex(n)),
      offer_name: `Synthetic Offer ${n}`,
      ...row,
    });
    // Stored in this order: for 5001 the other network's offer comes first,
    // then two Involve offers, of which the first stored is the one joined.
    const OFFERS: Row[] = [
      offer(1, { offer_id: 5001, source: 'optimise' }),
      offer(2, { offer_id: 5001, source: 'involve' }),
      offer(3, { offer_id: 5001, source: 'involve' }),
      // No source stored: read as Involve.
      offer(4, { offer_id: 5002 }),
      offer(5, { offer_id: 5003, source: 'involve' }),
      offer(6, { offer_id: 5004, source: null }),
      // Only an Involve 5005 is stored.
      offer(7, { offer_id: 5005, source: 'involve' }),
      // No offer number at all.
      offer(8, { source: 'involve' }),
      // Ids nested in the offer: a brand and a list of terms with their own.
      offer(9, {
        offer_id: 5006,
        source: 'involve',
        brand_id: id(brandHex(1)),
        terms: [
          { _id: id(termsHex(1)), text: 'Synthetic term 1' },
          { _id: id(termsHex(2)), text: 'Synthetic term 2' },
        ],
        extra: { note: 'kept as stored', at: on('02') },
      }),
    ];

    const link = (n: number, row: Row): Row => ({
      _id: id(linkHex(n)),
      ...row,
      merchant_id: 9000 + n,
      deeplink: `https://example.invalid/d/${n}`,
      createdAt: on('01'),
      updatedAt: on(String(10 + n)),
      __v: 0,
    });
    // Stored in this order, which no id, member, offer or date order follows.
    const LINKS: Row[] = [
      link(7, { user_id: id(memberHex(9)), offer_id: 5001, source: 'involve' }),
      link(3, { user_id: id(memberHex(2)), offer_id: 5003 }),
      link(1, { user_id: id(memberHex(1)), offer_id: 5001, source: 'involve' }),
      link(5, {
        user_id: id(memberHex(1)),
        offer_id: 5005,
        source: 'optimise',
      }),
      link(2, { user_id: id(memberHex(1)), offer_id: 5002, source: 'involve' }),
      link(4, { user_id: id(memberHex(3)), offer_id: 5004, source: null }),
      link(9, { user_id: id(memberHex(5)), offer_id: 5001, source: 'involve' }),
      link(6, { user_id: id(memberHex(1)), source: 'involve' }),
      link(11, {
        user_id: id(memberHex(1)),
        offer_id: 5999,
        source: 'involve',
      }),
      link(8, { user_id: id(memberHex(4)), offer_id: 5006, source: 'involve' }),
      link(12, { user_id: memberHex(1), offer_id: 5001, source: 'involve' }),
      link(10, {
        user_id: id(memberHex(6)),
        offer_id: 5001,
        source: 'involve',
      }),
      link(13, { offer_id: 5001, source: 'involve' }),
    ];

    /** Each joined link: its offer and its member. */
    const JOINS: Record<number, { offer: number; member: number }> = {
      3: { offer: 5, member: 2 },
      1: { offer: 2, member: 1 },
      2: { offer: 4, member: 1 },
      4: { offer: 6, member: 3 },
      9: { offer: 2, member: 5 },
      6: { offer: 8, member: 1 },
      8: { offer: 9, member: 4 },
      10: { offer: 2, member: 6 },
    };

    /** A stored value with every id as its text, as the list answers it. */
    const asText = (value: unknown): unknown => {
      if (value === null || typeof value !== 'object') return value;
      if (value instanceof Date) return value;
      const hex = (value as { toHexString?: () => string }).toHexString;
      if (typeof hex === 'function') return hex.call(value);
      if (Array.isArray(value)) return value.map(asText);
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [key, asText(inner)]),
      );
    };
    const byLink = (n: number) =>
      LINKS.find((row) => asText(row._id) === linkHex(n)) as Row;
    const byOffer = (n: number) =>
      OFFERS.find((row) => asText(row._id) === offerHex(n)) as Row;
    const byMember = (n: number) =>
      MEMBERS.find((row) => asText(row._id) === memberHex(n)) as Row;

    /** A link as the list answers it, with its offer and member. */
    const answered = (n: number): Row => {
      const join = JOINS[n];
      const stored = byMember(join.member);
      return asText({
        ...byLink(n),
        offer: byOffer(join.offer),
        user:
          'email' in stored
            ? { _id: stored._id, email: stored.email }
            : { _id: stored._id },
      }) as Row;
    };

    beforeEach(async () => {
      await h.reset();
      await h.insert({ members: MEMBERS, offers: OFFERS, links: LINKS });
    });

    it('answers, for head office, every link that joins an offer and a member, in stored order', async () => {
      const rows = await port().listDeepLinks('all');
      expectPlainRow(rows);
      expect(rows).toEqual([3, 1, 2, 4, 9, 6, 8, 10].map(answered));
    });

    it('gives every id as text, nested ones included, and the member as its id and email only', async () => {
      const rows = await port().listDeepLinks('all');
      for (const row of rows) expectExactPortRow(row, Object.keys(row));
      const of = (n: number) =>
        rows.find((row) => row._id === linkHex(n)) as Row;
      expectExactPortRow(of(1).user, ['_id', 'email']);
      expectExactPortRow(of(10).user, ['_id']);
      expect((of(8).offer as Row).brand_id).toBe(brandHex(1));
      expect((of(8).offer as Row).terms).toEqual([
        { _id: termsHex(1), text: 'Synthetic term 1' },
        { _id: termsHex(2), text: 'Synthetic term 2' },
      ]);
    });

    it("joins the offer of the link's own network, the first one stored, never another network's offer stored before it", async () => {
      const rows = await port().listDeepLinks('all');
      const of = (n: number) =>
        rows.find((row) => row._id === linkHex(n)) as Row;
      expect((of(1).offer as Row)._id).toBe(offerHex(2));
      expect(rows.filter((row) => row._id === linkHex(1))).toHaveLength(1);
      // An Optimise link to an offer number stored only for Involve.
      expect(of(5)).toBeUndefined();
    });

    it('reads a missing or null source as Involve on each side, and joins a link with no offer number to the offer with none', async () => {
      const rows = await port().listDeepLinks('all');
      const offerOf = (n: number) =>
        (rows.find((row) => row._id === linkHex(n))?.offer as Row | undefined)
          ?._id;
      expect(offerOf(3)).toBe(offerHex(5)); // the link has no source
      expect(offerOf(2)).toBe(offerHex(4)); // the offer has no source
      expect(offerOf(4)).toBe(offerHex(6)); // both sources are null
      expect(offerOf(6)).toBe(offerHex(8)); // neither has an offer number
    });

    it('leaves out a link with no offer, with no member row, with no member, or whose member id is text', async () => {
      const ids = (await port().listDeepLinks('all')).map((row) => row._id);
      for (const n of [11, 7, 13, 12]) expect(ids).not.toContain(linkHex(n));
    });

    it("keeps, for Thailand's team, the members in Thailand, with no market or a null one", async () => {
      expect(await port().listDeepLinks(['TH'])).toEqual(
        [1, 2, 4, 6, 8, 10].map(answered),
      );
    });

    it("keeps a scope's members through each of its markets alone", async () => {
      expect(await port().listDeepLinks(['VN'])).toEqual([3].map(answered));
      expect(await port().listDeepLinks(['VN', 'SG'])).toEqual(
        [3, 9].map(answered),
      );
    });

    it('answers no link for a scope with no market', async () => {
      expect(await port().listDeepLinks([])).toEqual([]);
    });

    it('rejects when the store fails', async () => {
      expect(
        h.isStoreDownError(
          await failureOf(() => h.brokenPort().listDeepLinks('all')),
        ),
      ).toBe(true);
    });
  });
}
