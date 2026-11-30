import { MANUAL_OFFER_ACTIVATION_SOURCE } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { PdpaGatherPort, PdpaGatherRow } from './pdpa-gather.port';

/**
 * The contract every `PdpaGatherPort` adapter keeps (#6399 Part 4). The rows
 * are the export's own data, so the contract compares each answer with the
 * row as it was stored: every key, every value, ids as text. Every filter
 * clause has a decoy that differs from a wanted row in that clause alone:
 * another member, and for the manual activations another source and no
 * source. A store failure must reach the caller as the store's own error.
 *
 * `describePdpaGatherMongoIdContract` below holds what only a store that keeps
 * an id apart from its text can show; the MongoDB spec and the fake run it.
 */

const UNBUILT_PORT_SENTINEL = 'pdpa gather port is not built';

const hex = (n: number): string => `665f0c0ffee0${String(n).padStart(12, '0')}`;
const MEMBER = hex(64001);
const OTHER = hex(64002);
const AT = new Date('2026-11-15T05:00:00.000Z');

/** An id as the store keeps ids. The harness stores it as its own id type. */
export class StoredId {
  constructor(readonly text: string) {}
}

const storedId = (text: string): StoredId => new StoredId(text);

export type PdpaGatherSection =
  | 'members'
  | 'myCashbacks'
  | 'withdrawMethods'
  | 'withdrawals'
  | 'favoriteOffers'
  | 'missingOrderClaims'
  | 'points'
  | 'socialRewards'
  | 'deeplinks'
  | 'affiliateMintReservations'
  | 'offerActivations'
  | 'gototrackSettings'
  | 'termsAcceptances'
  | 'termsDecisions'
  | 'goGoPassMemberships'
  | 'goGoPassEnrollmentPermits'
  | 'spendWallets'
  | 'spendCategories'
  | 'spendTransactions'
  | 'commerceOrders';

type SeedRow = Record<string, unknown>;

export interface PdpaGatherContractHarness {
  port(): PdpaGatherPort;
  reset(): Promise<void>;
  /**
   * Stores the rows outside the port, in this order. A `StoredId` value is
   * stored as the store's own id; every other value as given, a key named
   * `__proto__` included.
   */
  store(section: PdpaGatherSection, rows: readonly SeedRow[]): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): PdpaGatherPort;
  /**
   * Whether `error` is the broken store's own failure as the store raised
   * it, and not an error made around it.
   */
  isStoreFailure(error: unknown): boolean;
}

/** The running harness's failure test (see `isStoreFailure`). */
let isStoreFailure: (error: unknown) => boolean = () => false;

/** Sets a key as an own property, so a key named `__proto__` stays a key. */
function define(out: SeedRow, key: string, value: unknown): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** The row the port must answer for a stored seed: each `StoredId` as its text. */
function answerOf(seed: unknown): unknown {
  if (seed instanceof StoredId) return seed.text;
  if (Array.isArray(seed)) return seed.map(answerOf);
  if (seed === null || typeof seed !== 'object' || seed instanceof Date) {
    return seed;
  }
  const out: SeedRow = {};
  for (const [key, value] of Object.entries(seed)) {
    define(out, key, answerOf(value));
  }
  return out;
}

/**
 * The port's answer. A rejection fails the test as an assertion that names
 * the error, so the red run against a throwing stub fails on assertions.
 */
async function answered<T>(pending: Promise<T>): Promise<T> {
  let failure: unknown;
  const value = await pending.catch((caught: unknown) => {
    failure = caught;
    return undefined;
  });
  expect({
    rejected:
      failure === undefined
        ? null
        : `${(failure as Error).name}: ${(failure as Error).message}`,
  }).toEqual({ rejected: null });
  return value as T;
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  let caught: unknown;
  await run().then(
    () => undefined,
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(Error);
  const text = `${(caught as Error)?.name}: ${(caught as Error)?.message}`;
  expect(text).not.toContain(UNBUILT_PORT_SENTINEL);
  expect({ storeFailure: isStoreFailure(caught), error: text }).toEqual({
    storeFailure: true,
    error: text,
  });
}

/** Rows ordered by their id text, since no method promises an order. */
const byId = (rows: readonly PdpaGatherRow[]): PdpaGatherRow[] =>
  [...rows].sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1));

/** A stored value that holds a key named `__proto__`, as JSON can. */
const withProtoKey = (): SeedRow =>
  JSON.parse('{"__proto__":{"kept":true},"plain":1}') as SeedRow;

type MemberKey = 'id' | 'text';

type Section = {
  section: PdpaGatherSection;
  method: string;
  read: (
    port: PdpaGatherPort,
    member: string,
  ) => Promise<PdpaGatherRow[] | PdpaGatherRow | null>;
  /** How the store keeps the member on the row: as an id or as text. */
  member: MemberKey;
  one: boolean;
  /** Fields every wanted row of the section carries. */
  wanted?: SeedRow;
  /** The row id: an id, or text where the store keys the rows by text. */
  rowId?: (n: number) => unknown;
};

const SECTIONS: readonly Section[] = [
  {
    section: 'withdrawMethods',
    method: 'listWithdrawMethods',
    read: (p, m) => p.listWithdrawMethods(m),
    member: 'id',
    one: false,
  },
  {
    section: 'withdrawals',
    method: 'listWithdrawals',
    read: (p, m) => p.listWithdrawals(m),
    member: 'id',
    one: false,
  },
  {
    section: 'favoriteOffers',
    method: 'listFavoriteOffers',
    read: (p, m) => p.listFavoriteOffers(m),
    member: 'id',
    one: false,
  },
  {
    section: 'missingOrderClaims',
    method: 'listMissingOrderClaims',
    read: (p, m) => p.listMissingOrderClaims(m),
    member: 'id',
    one: false,
  },
  {
    section: 'points',
    method: 'listPoints',
    read: (p, m) => p.listPoints(m),
    member: 'id',
    one: false,
  },
  {
    section: 'socialRewards',
    method: 'listSocialRewards',
    read: (p, m) => p.listSocialRewards(m),
    member: 'id',
    one: false,
  },
  {
    section: 'deeplinks',
    method: 'listDeeplinks',
    read: (p, m) => p.listDeeplinks(m),
    member: 'id',
    one: false,
  },
  {
    section: 'affiliateMintReservations',
    method: 'listAffiliateMintReservations',
    read: (p, m) => p.listAffiliateMintReservations(m),
    member: 'id',
    one: false,
    rowId: (n) => `mint-${n}`,
  },
  {
    section: 'offerActivations',
    method: 'listManualOfferActivations',
    read: (p, m) => p.listManualOfferActivations(m),
    member: 'text',
    one: false,
    wanted: { source: MANUAL_OFFER_ACTIVATION_SOURCE },
  },
  {
    section: 'gototrackSettings',
    method: 'findGototrackSettings',
    read: (p, m) => p.findGototrackSettings(m),
    member: 'text',
    one: true,
  },
  {
    section: 'termsAcceptances',
    method: 'listTermsAcceptances',
    read: (p, m) => p.listTermsAcceptances(m),
    member: 'id',
    one: false,
  },
  {
    section: 'termsDecisions',
    method: 'listTermsDecisions',
    read: (p, m) => p.listTermsDecisions(m),
    member: 'id',
    one: false,
  },
  {
    section: 'goGoPassMemberships',
    method: 'findGoGoPassMembership',
    read: (p, m) => p.findGoGoPassMembership(m),
    member: 'id',
    one: true,
  },
  {
    section: 'goGoPassEnrollmentPermits',
    method: 'findGoGoPassEnrollmentPermit',
    read: (p, m) => p.findGoGoPassEnrollmentPermit(m),
    member: 'id',
    one: true,
  },
  {
    section: 'spendWallets',
    method: 'listSpendWallets',
    read: (p, m) => p.listSpendWallets(m),
    member: 'id',
    one: false,
  },
  {
    section: 'spendCategories',
    method: 'listSpendCategories',
    read: (p, m) => p.listSpendCategories(m),
    member: 'id',
    one: false,
  },
  {
    section: 'spendTransactions',
    method: 'listSpendTransactions',
    read: (p, m) => p.listSpendTransactions(m),
    member: 'id',
    one: false,
  },
  {
    section: 'commerceOrders',
    method: 'listCommerceOrders',
    read: (p, m) => p.listCommerceOrders(m),
    member: 'text',
    one: false,
  },
];

/** The member key as the store keeps it on this section's rows. */
const memberValue = (key: MemberKey, member: string): unknown =>
  key === 'id' ? storedId(member) : member;

/**
 * A row of `member` in the section: an id, a date, ids inside a list and a
 * nested object, and a stored `__proto__` key, so every rule of a row shows.
 */
function sectionRow(
  s: Section,
  n: number,
  member: string,
  over: SeedRow = {},
): SeedRow {
  const row: SeedRow = {
    _id: s.rowId ? s.rowId(n) : storedId(hex(n)),
    user_id: memberValue(s.member, member),
    label: `row ${n}`,
    at: AT,
    refs: [storedId(hex(n + 500)), `text-${n}`],
    nested: { ref: storedId(hex(n + 600)), when: AT, note: null },
    meta: withProtoKey(),
    ...(s.section === 'goGoPassEnrollmentPermits'
      ? { slot: member === MEMBER ? 2 : 1 }
      : {}),
    ...(s.wanted ?? {}),
  };
  for (const [key, value] of Object.entries(over)) define(row, key, value);
  return row;
}

/** The answer for `rows` stored as `seeds`: one row, or the list by id. */
function answerFor(s: Section, seeds: readonly SeedRow[]): unknown {
  const rows = seeds.map((seed) => answerOf(seed) as PdpaGatherRow);
  return s.one ? (rows[0] ?? null) : byId(rows);
}

function asList(
  value: PdpaGatherRow[] | PdpaGatherRow | null,
): PdpaGatherRow[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** The answer in the shape `answerFor` builds, so the two compare whole. */
function shaped(s: Section, value: PdpaGatherRow[] | PdpaGatherRow | null) {
  return s.one ? value : byId(asList(value));
}

/** Every row is a plain object with exactly the stored keys and no BSON value. */
function expectWholeRows(
  value: PdpaGatherRow[] | PdpaGatherRow | null,
  seeds: readonly SeedRow[],
): void {
  const keys = Object.keys(seeds[0] ?? {});
  for (const row of asList(value)) expectExactPortRow(row, keys);
}

const MEMBER_ROW: SeedRow = {
  _id: storedId(MEMBER),
  email: 'seeker@example.test',
  username: 'seeker',
  mobile: '+66000000001',
  // Fields no schema lists any more still come back: the export keeps them.
  id_card: 'legacy-card',
  passport: 'legacy-passport',
  locale: 'th',
  referred_by: storedId(OTHER),
  mycashback_linked_ids: [storedId(hex(64101)), hex(64102)],
  consent: { marketing_communications: true },
  wallet_frozen_at: AT,
  withdraw_lock_seq: 3,
};

export function describePdpaGatherPortContract(
  name: string,
  harness: () => PdpaGatherContractHarness,
): void {
  describe(`PdpaGatherPort contract (${name})`, () => {
    let h: PdpaGatherContractHarness;

    beforeAll(() => {
      h = harness();
      isStoreFailure = (error) => h.isStoreFailure(error);
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('findMember', () => {
      it("answers the member's whole row, ids as text, and no other member's", async () => {
        const member = { ...MEMBER_ROW };
        define(member, '__proto__', { kept: true });
        // The decoy differs in the one clause, the id.
        await h.store('members', [{ ...member, _id: storedId(OTHER) }, member]);

        const row = await answered(h.port().findMember(MEMBER));

        expect(row).toEqual(answerOf(member));
        expectExactPortRow(row, Object.keys(member));
        expect(Object.prototype.hasOwnProperty.call(row, '__proto__')).toBe(
          true,
        );
        // The export writes the row as JSON: the stored key survives that too.
        expect(JSON.parse(JSON.stringify(row))).toEqual(
          JSON.parse(JSON.stringify(answerOf(member))),
        );
      });

      it('answers null when no member has the id', async () => {
        await h.store('members', [{ ...MEMBER_ROW, _id: storedId(OTHER) }]);

        expect(await answered(h.port().findMember(MEMBER))).toBeNull();
      });

      it('throws for an id that cannot be a member id', async () => {
        await h.store('members', [MEMBER_ROW]);
        let caught: unknown;
        await h
          .port()
          .findMember('not-a-member-id')
          .then(
            () => undefined,
            (error: unknown) => {
              caught = error;
            },
          );

        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
      });

      it("throws the store's own failure", async () => {
        await h.store('members', [MEMBER_ROW]);
        await expectStoreFailure(() => h.brokenPort().findMember(MEMBER));
      });
    });

    describe('listMyCashbacks', () => {
      const account = (n: number, over: SeedRow = {}): SeedRow => ({
        _id: storedId(hex(n)),
        buyerId: `buyer-${n}`,
        buyerToken: `token-${n}`,
        balance: [{ amount: n, currency: 'THB' }],
        linked_user: storedId(MEMBER),
        ...over,
      });

      it('answers each account whose id is asked for, and no other', async () => {
        const a = account(64101);
        const b = account(64102);
        await h.store('myCashbacks', [account(64103), a, b]);

        const rows = await answered(
          h.port().listMyCashbacks([hex(64101), hex(64102)]),
        );

        expect(byId(rows)).toEqual(byId([a, b].map(answerOf) as never));
        for (const row of rows) expectExactPortRow(row, Object.keys(a));
      });

      it.each([
        ['the first', 64101],
        ['the second', 64102],
      ])('finds an account asked for as %s id alone', async (_which, n) => {
        await h.store('myCashbacks', [account(64101), account(64102)]);

        const rows = await answered(h.port().listMyCashbacks([hex(n)]));

        expect(rows.map((row) => row._id)).toEqual([hex(n)]);
      });

      it('answers no rows for no ids', async () => {
        await h.store('myCashbacks', [account(64101)]);

        expect(await answered(h.port().listMyCashbacks([]))).toEqual([]);
      });

      it('skips an id with no account and answers an account once', async () => {
        await h.store('myCashbacks', [account(64101)]);

        const rows = await answered(
          h.port().listMyCashbacks([hex(64101), hex(64199), hex(64101)]),
        );

        expect(rows.map((row) => row._id)).toEqual([hex(64101)]);
      });

      it("throws the store's own failure", async () => {
        await h.store('myCashbacks', [account(64101)]);
        await expectStoreFailure(() =>
          h.brokenPort().listMyCashbacks([hex(64101)]),
        );
      });
    });

    describe.each(SECTIONS.map((s) => [s.method, s] as const))(
      '%s',
      (_method, s) => {
        it("answers the member's rows whole, ids as text, and no other member's", async () => {
          const wanted = sectionRow(s, 64201, MEMBER);
          // The decoy belongs to another member. Permits also occupy distinct slots.
          await h.store(s.section, [sectionRow(s, 64200, OTHER), wanted]);

          const value = await answered(s.read(h.port(), MEMBER));

          expect(shaped(s, value)).toEqual(answerFor(s, [wanted]));
          expectWholeRows(value, [wanted]);
          // The export writes each row as JSON: a stored `__proto__` key is
          // still a key there.
          expect(
            asList(value).map((row) => JSON.parse(JSON.stringify(row))),
          ).toEqual([JSON.parse(JSON.stringify(answerOf(wanted)))]);
        });

        it(`answers ${s.one ? 'null' : 'no rows'} for a member with none`, async () => {
          await h.store(s.section, [sectionRow(s, 64200, OTHER)]);

          const value = await answered(s.read(h.port(), MEMBER));

          expect(value).toEqual(s.one ? null : []);
        });

        if (!s.one) {
          it('answers every row of the member', async () => {
            const first = sectionRow(s, 64201, MEMBER);
            const second = sectionRow(s, 64203, MEMBER, { label: 'second' });
            await h.store(s.section, [
              first,
              sectionRow(s, 64202, OTHER),
              second,
            ]);

            const value = await answered(s.read(h.port(), MEMBER));

            expect(shaped(s, value)).toEqual(answerFor(s, [first, second]));
          });
        }

        it("throws the store's own failure", async () => {
          await h.store(s.section, [sectionRow(s, 64201, MEMBER)]);
          await expectStoreFailure(() => s.read(h.brokenPort(), MEMBER));
        });
      },
    );

    describe('listManualOfferActivations, the source clause', () => {
      const activations = SECTIONS.find(
        (s) => s.section === 'offerActivations',
      )!;

      it("leaves out the member's activations of another source or of none", async () => {
        const manual = sectionRow(activations, 64302, MEMBER);
        const noSource = sectionRow(activations, 64301, MEMBER);
        delete noSource.source;
        await h.store('offerActivations', [
          sectionRow(activations, 64300, MEMBER, { source: 'shop_detail' }),
          noSource,
          manual,
        ]);

        const rows = await answered(
          h.port().listManualOfferActivations(MEMBER),
        );

        expect(rows).toEqual([answerOf(manual)]);
      });
    });

    describe('listWithdrawals, the hidden fields', () => {
      const withdrawals = SECTIONS.find((s) => s.section === 'withdrawals')!;

      it('never brings back the return reason or the return evidence', async () => {
        const stored = sectionRow(withdrawals, 64401, MEMBER, {
          status: 'returned',
          return_reason: 'Account closed',
          return_evidence_file: 'return-evidence.png',
        });
        await h.store('withdrawals', [stored]);

        const rows = await answered(h.port().listWithdrawals(MEMBER));

        const expected = answerOf(stored) as SeedRow;
        delete expected.return_reason;
        delete expected.return_evidence_file;
        expect(rows).toEqual([expected]);
        expectExactPortRow(rows[0], Object.keys(expected));
      });
    });
  });
}

/**
 * What only a store that keeps an id apart from its text can show (MongoDB,
 * and the fake that stands in for it): each read matches the member by the
 * type the store keeps on that section, so a row that holds the member id as
 * the other type stays out. On MongoDB an ObjectId matches only an ObjectId
 * and a text only a text.
 */
export function describePdpaGatherMongoIdContract(
  name: string,
  harness: () => PdpaGatherContractHarness,
): void {
  describe(`PdpaGatherPort ids apart from text (${name})`, () => {
    let h: PdpaGatherContractHarness;

    beforeAll(() => {
      h = harness();
    });

    beforeEach(async () => {
      await h.reset();
    });

    it('findMember leaves out a row whose id is the member id as text', async () => {
      await h.store('members', [{ ...MEMBER_ROW, _id: MEMBER }]);

      expect(await answered(h.port().findMember(MEMBER))).toBeNull();
    });

    it('listMyCashbacks leaves out an account whose id is the id as text', async () => {
      await h.store('myCashbacks', [{ _id: hex(64101), buyerId: 'text id' }]);

      expect(await answered(h.port().listMyCashbacks([hex(64101)]))).toEqual(
        [],
      );
    });

    it.each(SECTIONS.map((s) => [s.method, s] as const))(
      '%s leaves out a row that holds the member id as the other type',
      async (_method, s) => {
        const otherType: MemberKey = s.member === 'id' ? 'text' : 'id';
        await h.store(s.section, [
          sectionRow(s, 64501, MEMBER, {
            user_id: memberValue(otherType, MEMBER),
          }),
        ]);

        const value = await answered(s.read(h.port(), MEMBER));

        expect(value).toEqual(s.one ? null : []);
      },
    );
  });
}
