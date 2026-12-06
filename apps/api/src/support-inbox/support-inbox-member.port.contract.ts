import { Types } from 'mongoose';

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

import type { SupportInboxMemberPort } from './support-inbox-member.port';

/**
 * The contract every `SupportInboxMemberPort` adapter keeps (#6468 Part 10a).
 * The MongoDB adapter runs it now, on a fake store in CI and on a real
 * replica set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes members outside the port, with chosen ids, exactly as
 * given: a field left `undefined` is never stored, and an id given as a
 * `{ id }` is stored as an id. Each member also stores a username and an
 * opt-in that no method may answer, so a read that widened shows.
 *
 * What it pins, clause by clause. A decoy differs from the wanted member in
 * that clause alone and is stored first with the smaller id, so a read that
 * lost the clause lands on it:
 * - `readMergeLink`: the id, the two fields, the pointer as stored (an id,
 *   text that is no id, a number, null, none);
 * - `isLiveMemberInMarkets` and `findLiveMemberInMarkets`: the id, erasure
 *   (`anonymized_at` set, against unset and null), the markets (a member
 *   outside them), each arm of the home-market fold (no market, null), the
 *   empty list and `'all'`; the notes read answers the merged list only;
 * - `readClosedAccounts`: the ids (an account not asked for), the five
 *   fields as stored, no row for an id with no member;
 * - `findMemberCountry`, `findMemberLocale`, `findMemberMarket`: the id, the
 *   one field as stored (text, another type, none), no member against a
 *   member that stores none (the market read alone tells them apart), and
 *   the link forms the country read takes;
 * - `findMemberIdByLineId`: the LINE id, and no member for an unknown one;
 * - a store failure: every method rejects.
 */
export interface SupportInboxMemberContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportInboxMemberPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes one member exactly as given, outside the port. */
  storeMember(row: StoredMemberFixture): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): SupportInboxMemberPort;
}

/** A member as stored; `undefined` leaves a field out of the stored row. */
export type StoredMemberFixture = {
  _id: string;
  username?: string;
  marketing_opt_in?: boolean;
  market?: unknown;
  country?: unknown;
  locale?: unknown;
  id_line?: unknown;
  anonymized_at?: Date | null;
  deletion_requested_at?: Date | null;
  merged_into_user_id?: unknown;
  merged_account_ids?: unknown;
};

const MEMBER = (n: number): string =>
  `65a0000000000000000000${String(n).padStart(2, '0')}`;
const oid = (hex: string) => new Types.ObjectId(hex);
const AT = new Date('2026-11-20T03:00:00.000Z');

/** A member with the two fields no method answers. */
function member(
  n: number,
  fields: Omit<StoredMemberFixture, '_id'> = {},
): StoredMemberFixture {
  return {
    _id: MEMBER(n),
    username: `contract-member-${n}`,
    marketing_opt_in: true,
    ...fields,
  };
}

/** An ObjectId answered by the port, as hex, or the value as it is. */
function hexOf(value: unknown): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return (value as Types.ObjectId).toHexString();
  }
  if (Array.isArray(value)) return value.map(hexOf);
  return value;
}

/** A raw row with its ids as hex, for comparing whole rows. */
function asHex(row: Record<string, unknown> | null): unknown {
  if (row === null) return null;
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, hexOf(value)]),
  );
}

export function describeSupportInboxMemberPortContract(
  label: string,
  makeHarness: () => SupportInboxMemberContractHarness,
): void {
  describe(`SupportInboxMemberPort contract (${label})`, () => {
    let h: SupportInboxMemberContractHarness;

    beforeAll(() => {
      h = makeHarness();
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('readMergeLink', () => {
      it('answers the id and the merge pointer of that member only, and null for a member who is not there', async () => {
        await h.storeMember(
          member(1, { merged_into_user_id: { id: MEMBER(8) } }),
        );
        await h.storeMember(member(2, { country: 'TH', locale: 'th' }));
        await h.storeMember(
          member(3, { merged_into_user_id: { id: MEMBER(9) } }),
        );

        const port = h.port();
        expect(asHex(await port.readMergeLink(oid(MEMBER(3))))).toEqual({
          _id: MEMBER(3),
          merged_into_user_id: MEMBER(9),
        });
        expect(asHex(await port.readMergeLink(oid(MEMBER(2))))).toEqual({
          _id: MEMBER(2),
        });
        await expect(port.readMergeLink(oid(MEMBER(7)))).resolves.toBeNull();
      });

      it('answers a pointer that is no id as stored, never cast or dropped', async () => {
        await h.storeMember(member(1, { merged_into_user_id: 'not-an-id' }));
        await h.storeMember(member(2, { merged_into_user_id: 42 }));
        await h.storeMember(member(3, { merged_into_user_id: null }));

        const port = h.port();
        expect(
          (await port.readMergeLink(oid(MEMBER(1))))?.merged_into_user_id,
        ).toBe('not-an-id');
        expect(
          (await port.readMergeLink(oid(MEMBER(2))))?.merged_into_user_id,
        ).toBe(42);
        expect(asHex(await port.readMergeLink(oid(MEMBER(3))))).toEqual({
          _id: MEMBER(3),
          merged_into_user_id: null,
        });
      });
    });

    describe.each([
      ['isLiveMemberInMarkets', true],
      ['findLiveMemberInMarkets', false],
    ] as const)('%s', (method, boolean) => {
      /** The answer as a yes or no, whichever form the method answers in. */
      const found = async (memberId: string, countrySet: AdminCountrySet) => {
        const answer = await h.port()[method]({
          memberId: oid(memberId),
          countrySet,
        });
        if (boolean) {
          expect(typeof answer).toBe('boolean');
          return answer as boolean;
        }
        return answer !== null;
      };

      beforeEach(async () => {
        await h.storeMember(member(1, { market: 'TH' }));
        await h.storeMember(member(2, { market: 'VN' }));
        await h.storeMember(member(3));
        await h.storeMember(member(4, { market: null }));
        await h.storeMember(member(5, { market: 'MY' }));
        await h.storeMember(member(6, { market: 'TH', anonymized_at: AT }));
        await h.storeMember(member(7, { market: 'TH', anonymized_at: null }));
      });

      it('finds the member in the markets, and never takes another member in them for it', async () => {
        await expect(found(MEMBER(1), ['TH'])).resolves.toBe(true);
        await expect(found(MEMBER(2), ['VN', 'MY'])).resolves.toBe(true);
        await expect(found(MEMBER(5), ['TH'])).resolves.toBe(false);
        await expect(found(MEMBER(9), ['TH'])).resolves.toBe(false);
      });

      it('refuses a member outside the markets, and every member for an empty list', async () => {
        await expect(found(MEMBER(1), ['VN'])).resolves.toBe(false);
        await expect(found(MEMBER(2), ['TH'])).resolves.toBe(false);
        await expect(found(MEMBER(1), [])).resolves.toBe(false);
        await expect(found(MEMBER(3), [])).resolves.toBe(false);
      });

      it('takes a member with no market, and one stored null, for the home market', async () => {
        for (const id of [MEMBER(3), MEMBER(4)]) {
          await expect(found(id, ['TH'])).resolves.toBe(true);
          await expect(found(id, ['VN', 'TH'])).resolves.toBe(true);
          await expect(found(id, ['VN'])).resolves.toBe(false);
        }
      });

      it('refuses an erased member in every market, and takes one whose erasure is null', async () => {
        await expect(found(MEMBER(6), ['TH'])).resolves.toBe(false);
        await expect(found(MEMBER(6), 'all')).resolves.toBe(false);
        await expect(found(MEMBER(7), ['TH'])).resolves.toBe(true);
        await expect(found(MEMBER(7), 'all')).resolves.toBe(true);
      });

      it('asks only that a live member is there for every market', async () => {
        await expect(found(MEMBER(5), 'all')).resolves.toBe(true);
        await expect(found(MEMBER(4), 'all')).resolves.toBe(true);
        await expect(found(MEMBER(9), 'all')).resolves.toBe(false);
      });
    });

    describe('findLiveMemberInMarkets', () => {
      it('answers the merged list as stored and no other field', async () => {
        await h.storeMember(
          member(1, {
            market: 'TH',
            country: 'TH',
            merged_account_ids: [{ id: MEMBER(8) }],
          }),
        );
        await h.storeMember(
          member(2, {
            market: 'TH',
            country: 'TH',
            locale: 'th',
            merged_account_ids: [{ id: MEMBER(8) }, 'not-an-id'],
          }),
        );
        await h.storeMember(member(3, { market: 'TH' }));

        const port = h.port();
        const answer = await port.findLiveMemberInMarkets({
          memberId: oid(MEMBER(2)),
          countrySet: ['TH'],
        });
        expect(
          Object.keys(answer ?? {}).filter(
            (key) => key !== 'merged_account_ids',
          ),
        ).toEqual([]);
        expect(hexOf(answer?.merged_account_ids)).toEqual([
          MEMBER(8),
          'not-an-id',
        ]);
        const none = await port.findLiveMemberInMarkets({
          memberId: oid(MEMBER(3)),
          countrySet: ['TH'],
        });
        expect(none).not.toBeNull();
        expect(none?.merged_account_ids).toBeUndefined();
        expect(
          Object.keys(none ?? {}).filter((key) => key !== 'merged_account_ids'),
        ).toEqual([]);
      });
    });

    describe('readClosedAccounts', () => {
      it('answers the accounts asked for, with their five fields as stored, and no other account or field', async () => {
        await h.storeMember(
          member(1, {
            merged_into_user_id: { id: MEMBER(9) },
            market: 'TH',
          }),
        );
        await h.storeMember(
          member(2, {
            merged_into_user_id: { id: MEMBER(9) },
            merged_account_ids: [{ id: MEMBER(4) }],
            deletion_requested_at: AT,
            anonymized_at: null,
            market: 'TH',
            country: 'TH',
            locale: 'th',
            id_line: 'Ucontract-line-2',
          }),
        );
        await h.storeMember(member(3, { merged_into_user_id: 'not-an-id' }));
        await h.storeMember(
          member(4, {
            merged_into_user_id: { id: MEMBER(2) },
            anonymized_at: AT,
          }),
        );

        const rows = await h
          .port()
          .readClosedAccounts([
            oid(MEMBER(2)),
            oid(MEMBER(3)),
            oid(MEMBER(4)),
            oid(MEMBER(7)),
          ]);
        const byId = rows
          .map((row) => asHex(row) as Record<string, unknown>)
          .sort((a, b) => String(a._id).localeCompare(String(b._id)));
        expect(byId).toEqual([
          {
            _id: MEMBER(2),
            merged_into_user_id: MEMBER(9),
            merged_account_ids: [MEMBER(4)],
            deletion_requested_at: AT,
            anonymized_at: null,
          },
          { _id: MEMBER(3), merged_into_user_id: 'not-an-id' },
          {
            _id: MEMBER(4),
            merged_into_user_id: MEMBER(2),
            anonymized_at: AT,
          },
        ]);
      });

      it('answers nothing for ids with no member, and for no ids', async () => {
        await h.storeMember(member(1));

        await expect(
          h.port().readClosedAccounts([oid(MEMBER(7))]),
        ).resolves.toEqual([]);
        await expect(h.port().readClosedAccounts([])).resolves.toEqual([]);
      });
    });

    describe('findMemberCountry', () => {
      it('answers that member country as stored, and never another member country', async () => {
        await h.storeMember(member(1, { country: 'VN' }));
        await h.storeMember(member(2, { country: ' th ' }));
        await h.storeMember(member(3, { country: 66 }));
        await h.storeMember(member(4, { locale: 'th' }));

        const port = h.port();
        await expect(port.findMemberCountry(MEMBER(2))).resolves.toBe(' th ');
        await expect(port.findMemberCountry(MEMBER(3))).resolves.toBe(66);
        await expect(
          port.findMemberCountry(MEMBER(4)),
        ).resolves.toBeUndefined();
        await expect(
          port.findMemberCountry(MEMBER(9)),
        ).resolves.toBeUndefined();
      });

      it('reads a link stored as the id in text, in capitals too, as the id, and refuses text that is no id', async () => {
        await h.storeMember(member(1, { country: 'VN' }));
        await h.storeMember(member(2, { country: 'TH' }));

        const port = h.port();
        await expect(
          port.findMemberCountry(MEMBER(2).toUpperCase()),
        ).resolves.toBe('TH');
        await expect(
          port.findMemberCountry('contract-legacy-link'),
        ).rejects.toThrow();
      });
    });

    describe('findMemberIdByLineId', () => {
      it('answers the id, as text, of the member with that LINE id, and null for a LINE id nobody has', async () => {
        await h.storeMember(member(1, { id_line: 'Ucontract-line-1' }));
        await h.storeMember(member(2, { id_line: 'Ucontract-line-2' }));
        await h.storeMember(member(3));

        const port = h.port();
        await expect(
          port.findMemberIdByLineId('Ucontract-line-2'),
        ).resolves.toBe(MEMBER(2));
        await expect(
          port.findMemberIdByLineId('Ucontract-line-9'),
        ).resolves.toBeNull();
      });
    });

    describe('findMemberLocale', () => {
      it('answers that member language as stored, and nothing for a member who stores none or is not there', async () => {
        await h.storeMember(member(1, { locale: 'vi' }));
        await h.storeMember(member(2, { locale: 'th', country: 'TH' }));
        await h.storeMember(member(3, { locale: 7 }));
        await h.storeMember(member(4, { country: 'TH' }));

        const port = h.port();
        await expect(port.findMemberLocale(MEMBER(2))).resolves.toBe('th');
        await expect(port.findMemberLocale(MEMBER(3))).resolves.toBe(7);
        await expect(port.findMemberLocale(MEMBER(4))).resolves.toBeUndefined();
        await expect(port.findMemberLocale(MEMBER(9))).resolves.toBeUndefined();
      });
    });

    describe('findMemberMarket', () => {
      it('answers that member market as stored, and only the market', async () => {
        await h.storeMember(member(1, { market: 'VN' }));
        await h.storeMember(member(2, { market: 'TH', country: 'TH' }));
        await h.storeMember(member(3, { market: null }));

        const port = h.port();
        await expect(port.findMemberMarket(MEMBER(2))).resolves.toEqual({
          market: 'TH',
        });
        expect(
          Object.keys((await port.findMemberMarket(MEMBER(2))) ?? {}),
        ).toEqual(['market']);
        await expect(port.findMemberMarket(MEMBER(3))).resolves.toEqual({
          market: null,
        });
      });

      it('answers null for a member who is not there, and a market of nothing for one who stores none', async () => {
        await h.storeMember(member(1, { market: 'VN' }));
        await h.storeMember(member(2));

        const port = h.port();
        await expect(port.findMemberMarket(MEMBER(9))).resolves.toBeNull();
        const none = await port.findMemberMarket(MEMBER(2));
        expect(none).not.toBeNull();
        expect(none?.market).toBeUndefined();
      });
    });

    describe('a store failure', () => {
      it('rejects every method, and none answers false, null or nothing in its place', async () => {
        const port = h.brokenPort();
        const id = oid(MEMBER(1));

        await expect(port.readMergeLink(id)).rejects.toBeDefined();
        await expect(
          port.isLiveMemberInMarkets({ memberId: id, countrySet: ['TH'] }),
        ).rejects.toBeDefined();
        await expect(
          port.findLiveMemberInMarkets({ memberId: id, countrySet: 'all' }),
        ).rejects.toBeDefined();
        await expect(port.readClosedAccounts([id])).rejects.toBeDefined();
        await expect(port.findMemberCountry(MEMBER(1))).rejects.toBeDefined();
        await expect(
          port.findMemberIdByLineId('Ucontract-line-1'),
        ).rejects.toBeDefined();
        await expect(port.findMemberLocale(MEMBER(1))).rejects.toBeDefined();
        await expect(port.findMemberMarket(MEMBER(1))).rejects.toBeDefined();
      });
    });
  });
}
