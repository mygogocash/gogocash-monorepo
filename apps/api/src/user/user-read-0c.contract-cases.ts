import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';
import type { UserReadContractHarness } from './user-read.port.contract';

/**
 * List-read cases for #6399 Part 0c. They run inside the shared User port
 * contract, on the fake store and on MongoDB. Patterns that are anchored
 * today stay anchored. Patterns that are a contains stay a contains.
 */

const HQ: AdminCountrySet = 'all';
const TH: AdminCountrySet = ['TH'];
const VN: AdminCountrySet = ['VN'];
const NONE: AdminCountrySet = [];

const ADA = '6399000000000000000000b1';
const ADA_INFIX = '6399000000000000000000b2';
const ADA_UPPER = '6399000000000000000000b3';
const DOT = '6399000000000000000000b4';
const WILD = '6399000000000000000000b5';
const NAME = '6399000000000000000000b6';
const NAME_INFIX = '6399000000000000000000b7';
const NAME_CASE = '6399000000000000000000b8';
const PHONE = '6399000000000000000000b9';
const PHONE_INFIX = '6399000000000000000000ba';
const PHONE_WILD = '6399000000000000000000bb';
const ANON = '6399000000000000000000bc';
const NULL_MARKET = '6399000000000000000000bd';
const VN_USER = '6399000000000000000000be';
const PLUS_EMAIL = '6399000000000000000000bf';
const PLUS_MOBILE = '6399000000000000000000c0';
const EXACT_MAIL = '6399000000000000000000c1';
const EXACT_PHONE = '6399000000000000000000c2';
const LINKED = '6399000000000000000000c3';
const ACCOUNT = '6399000000000000000000a2';

function member(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(id),
    id_firebase: id,
    email: `${id}@example.com`,
    username: `user-${id}`,
    name: 'Secret Name',
    ...fields,
  };
}

function keysOf(row: object): string[] {
  return Object.keys(row).sort();
}

function idsOf(rows: readonly { _id: Types.ObjectId }[]): string[] {
  return rows.map((row) => String(row._id));
}

/** Twelve ids, low to high, so a newest-first cap of 11 drops the first. */
function limitId(index: number): string {
  return `6399000000000000000001${index.toString(16).padStart(2, '0')}`;
}

function emailCapId(index: number): string {
  return `639900000000000000${index.toString(16).padStart(6, '0')}`;
}

export function describeUserReadListCases(
  harness: () => UserReadContractHarness,
): void {
  const port = () => harness().port();

  it('admin lookup email prefix is anchored, escaped, and case-sensitive', async () => {
    const h = harness();
    await h.store(
      member(ADA, { email: 'ada.prefix@example.com', market: 'TH' }),
    );
    await h.store(
      member(ADA_INFIX, { email: 'xxada.prefix@example.com', market: 'TH' }),
    );
    await h.store(
      member(ADA_UPPER, { email: 'ADA.PREFIX@example.com', market: 'TH' }),
    );
    await h.store(member(DOT, { email: 'a.b@example.com', market: 'TH' }));
    await h.store(member(WILD, { email: 'axb@example.com', market: 'TH' }));

    const prefixed = await port().findAdminLookupMembers(
      { kind: 'emailPrefix', values: ['ada.prefix@'] },
      HQ,
    );
    expect(idsOf(prefixed)).toEqual([ADA]);

    const cased = await port().findAdminLookupMembers(
      { kind: 'emailPrefix', values: ['ADA.PREFIX@'] },
      HQ,
    );
    expect(idsOf(cased)).toEqual([ADA_UPPER]);

    const dotted = await port().findAdminLookupMembers(
      { kind: 'emailPrefix', values: ['a.b@'] },
      HQ,
    );
    expect(idsOf(dotted)).toEqual([DOT]);
  });

  it('admin lookup email prefix is not read as a phone', async () => {
    const h = harness();
    await h.store(member(PLUS_EMAIL, { email: '+6681234@example.com' }));
    await h.store(
      member(PLUS_MOBILE, {
        email: 'other@example.com',
        mobile: '+6681234999',
      }),
    );

    const rows = await port().findAdminLookupMembers(
      { kind: 'emailPrefix', values: ['+6681234'] },
      HQ,
    );

    expect(idsOf(rows)).toEqual([PLUS_EMAIL]);
  });

  it('admin lookup phone prefix is anchored and escaped', async () => {
    const h = harness();
    await h.store(member(PHONE, { mobile: '0899990001', market: 'TH' }));
    await h.store(
      member(PHONE_INFIX, { mobile: '110899990001', market: 'TH' }),
    );
    await h.store(member(PHONE_WILD, { mobile: '089x990001', market: 'TH' }));

    const prefixed = await port().findAdminLookupMembers(
      { kind: 'phonePrefix', forms: ['089999'] },
      HQ,
    );
    expect(idsOf(prefixed)).toEqual([PHONE]);

    const dotted = await port().findAdminLookupMembers(
      { kind: 'phonePrefix', forms: ['089.99'] },
      HQ,
    );
    expect(idsOf(dotted)).toEqual([]);
  });

  it('admin lookup username is an unanchored escaped case-insensitive contains', async () => {
    const h = harness();
    await h.store(
      member(NAME, { username: 'Mi.xed', email: 'nope@example.com' }),
    );
    await h.store(
      member(NAME_INFIX, { username: 'xxMi.xed', email: 'nope2@example.com' }),
    );
    await h.store(
      member(NAME_CASE, { username: 'mi.xed', email: 'nope3@example.com' }),
    );
    await h.store(
      member(WILD, { username: 'Mixxed', email: 'nope4@example.com' }),
    );
    await h.store(
      member(ADA_INFIX, {
        username: 'other',
        email: 'xxmi.xed@example.com',
      }),
    );

    const rows = await port().findAdminLookupMembers(
      {
        kind: 'usernameOrEmailPrefix',
        username: 'Mi.xed',
        emailPrefixes: ['Mi.xed', 'mi.xed'],
      },
      HQ,
    );

    expect(idsOf(rows).sort()).toEqual([NAME, NAME_CASE, NAME_INFIX].sort());
  });

  it('admin lookup drops anonymized members and keeps the member market scope', async () => {
    const h = harness();
    await h.store(
      member(ADA, { email: 'ada.prefix@1.example.com', market: 'TH' }),
    );
    await h.store(
      member(ANON, {
        email: 'ada.prefix@2.example.com',
        market: 'TH',
        anonymized_at: new Date('2026-01-02T00:00:00.000Z'),
      }),
    );
    await h.store(member(NULL_MARKET, { email: 'ada.prefix@3.example.com' }));
    await h.store(
      member(VN_USER, { email: 'ada.prefix@4.example.com', market: 'VN' }),
    );

    const query = {
      kind: 'emailPrefix' as const,
      values: ['ada.prefix@'],
    };
    expect(idsOf(await port().findAdminLookupMembers(query, TH))).toEqual([
      ADA,
    ]);
    expect(idsOf(await port().findAdminLookupMembers(query, VN))).toEqual([
      VN_USER,
    ]);
    expect(idsOf(await port().findAdminLookupMembers(query, NONE))).toEqual([]);
    expect(
      idsOf(await port().findAdminLookupMembers(query, HQ)).sort(),
    ).toEqual([ADA, NULL_MARKET, VN_USER].sort());
  });

  it('admin lookup returns the eleven newest ids and only the member columns', async () => {
    const h = harness();
    const stored: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      const id = limitId(index);
      stored.push(id);
      await h.store(
        member(id, {
          email: `limituser${index}@ex.com`,
          username: `limit-${index}`,
          mobile: `080000${String(index).padStart(4, '0')}`,
          verified_phone_e164: `+6680000${String(index).padStart(4, '0')}`,
          market: 'TH',
          disabled: false,
        }),
      );
    }
    await h.store(
      member(ADA_INFIX, { email: 'xxlimituser@ex.com', market: 'TH' }),
    );

    const rows = await port().findAdminLookupMembers(
      { kind: 'emailPrefix', values: ['limituser'] },
      HQ,
    );

    expect(rows).toHaveLength(11);
    expectPlainRow(rows);
    expect(idsOf(rows)).toEqual([...stored].reverse().slice(0, 11));
    expect(keysOf(rows[0])).toEqual([
      '_id',
      'disabled',
      'email',
      'market',
      'mobile',
      'username',
      'verified_phone_e164',
    ]);
    expect(rows[0]).not.toHaveProperty('name');
    expect(rows[0]).not.toHaveProperty('id_firebase');
  });

  it('member markets stay inside the member scope', async () => {
    const h = harness();
    await h.store(member(ADA, { market: 'TH', email: 'secret@example.com' }));
    await h.store(member(NULL_MARKET, { email: 'secret2@example.com' }));
    await h.store(member(VN_USER, { market: 'VN' }));
    const ids = [ADA, NULL_MARKET, VN_USER];

    const thailand = await port().findMemberMarketsByIdsInScope(ids, TH);
    expect(idsOf(thailand)).toEqual([ADA]);
    expectPlainRow(thailand);
    expect(keysOf(thailand[0])).toEqual(['_id', 'market']);
    expect(thailand[0]).not.toHaveProperty('email');

    const office = await port().findMemberMarketsByIdsInScope(ids, HQ);
    expect(idsOf(office).sort()).toEqual(ids.sort());
    expect(
      idsOf(await port().findMemberMarketsByIdsInScope(ids, NONE)),
    ).toEqual([]);
    await expect(port().findMemberMarketsByIdsInScope([], TH)).resolves.toEqual(
      [],
    );
  });

  it('exact member lookup matches the whole email or phone and hides contact fields', async () => {
    const h = harness();
    await h.store(
      member(EXACT_MAIL, {
        email: 'Exact.Mail@Example.com',
        username: 'exact',
        market: 'TH',
        disabled: false,
        wallet_frozen: true,
        wallet_frozen_at: new Date('2026-03-01T00:00:00.000Z'),
      }),
    );
    await h.store(
      member(ADA_INFIX, {
        email: 'xxexact.mail@example.com',
        market: 'TH',
        username: 'infix',
        disabled: false,
      }),
    );
    await h.store(
      member(ANON, {
        email: 'Exact.Mail+anon@Example.com',
        market: 'TH',
        anonymized_at: new Date('2026-01-02T00:00:00.000Z'),
        username: 'gone',
        disabled: false,
      }),
    );
    await h.store(
      member(EXACT_PHONE, {
        mobile: '0812345000',
        verified_phone_e164: '+66812345000',
        market: 'TH',
        username: 'phone',
        disabled: true,
      }),
    );
    await h.store(
      member(NULL_MARKET, {
        email: 'Exact.Mail+null@Example.com',
        username: 'null-market',
        disabled: false,
      }),
    );

    const mail = await port().findMembersForExactLookup(
      {
        kind: 'email',
        values: [
          'Exact.Mail@Example.com',
          'Exact.Mail+anon@Example.com',
          'Exact.Mail+null@Example.com',
        ],
      },
      TH,
    );
    expect(idsOf(mail)).toEqual([EXACT_MAIL]);
    expectPlainRow(mail);
    expect(keysOf(mail[0])).toEqual([
      '_id',
      'disabled',
      'username',
      'wallet_frozen',
      'wallet_frozen_at',
    ]);
    expect(mail[0]).not.toHaveProperty('email');
    expect(mail[0]).not.toHaveProperty('market');

    const phone = await port().findMembersForExactLookup(
      { kind: 'phone', forms: ['0812345000', '+66812345000'] },
      TH,
    );
    expect(idsOf(phone)).toEqual([EXACT_PHONE]);
    expect(
      idsOf(
        await port().findMembersForExactLookup(
          { kind: 'email', values: ['Exact.Mail@Example.com'] },
          NONE,
        ),
      ),
    ).toEqual([]);
  });

  it('universal search folds a missing market into the home market and keeps the caller limit', async () => {
    const h = harness();
    await h.store(
      member(ADA, {
        email: 'ada.prefix+th@example.com',
        username: 'ada',
        mobile: '0800000001',
        verified_phone_e164: '+66800000001',
        market: 'TH',
      }),
    );
    await h.store(
      member(NULL_MARKET, {
        email: 'ada.prefix+null@example.com',
        username: 'null-market',
        mobile: '0800000002',
      }),
    );
    await h.store(
      member(VN_USER, {
        email: 'ada.prefix+vn@example.com',
        username: 'vn',
        market: 'VN',
      }),
    );

    const universalEmails = [
      'ada.prefix+th@example.com',
      'ada.prefix+null@example.com',
      'ada.prefix+vn@example.com',
    ];

    const thailand = await port().listMembersForUniversalSearch(
      [{ kind: 'email', values: universalEmails }],
      5,
      TH,
    );
    expect(idsOf(thailand).sort()).toEqual([ADA, NULL_MARKET].sort());
    expectPlainRow(thailand);
    expect(keysOf(thailand[0]).sort()).toEqual(
      ['_id', 'email', 'market', 'mobile', 'username', 'verified_phone_e164']
        .filter((key) => key in thailand[0])
        .sort(),
    );
    expect(thailand[0]).not.toHaveProperty('name');
    expect(thailand[0]).not.toHaveProperty('disabled');

    const vietnam = await port().listMembersForUniversalSearch(
      [{ kind: 'email', values: universalEmails }],
      5,
      VN,
    );
    expect(idsOf(vietnam)).toEqual([VN_USER]);

    const capped = await port().listMembersForUniversalSearch(
      [{ kind: 'email', values: universalEmails }],
      1,
      HQ,
    );
    expect(capped).toHaveLength(1);
    await expect(
      port().listMembersForUniversalSearch([], 5, TH),
    ).resolves.toEqual([]);

    const byIds = await port().findUniversalSearchMembersByIds(
      [ADA, NULL_MARKET, VN_USER],
      2,
      TH,
    );
    expect(byIds.length).toBeLessThanOrEqual(2);
    expect(idsOf(byIds).every((id) => id === ADA || id === NULL_MARKET)).toBe(
      true,
    );
  });

  it('membership search is an unanchored escaped case-insensitive contains', async () => {
    const h = harness();
    await h.store(member(DOT, { email: 'xxa.bxx@example.com', market: 'TH' }));
    await h.store(member(WILD, { email: 'axb@example.com', market: 'TH' }));
    await h.store(member(NAME, { username: 'Mi.xed', market: 'TH' }));
    await h.store(member(NAME_CASE, { username: 'mi.xed', market: 'VN' }));
    await h.store(member(NULL_MARKET, { email: 'xxa.bxx+null@example.com' }));
    await h.store(
      member(VN_USER, { email: 'xxa.bxx+vn@example.com', market: 'VN' }),
    );

    const dotted = await port().listMemberIdsBySearchAndMarket(
      { kind: 'emailOrUsername', text: '  a.b  ' },
      TH,
    );
    expect(dotted.map(String).sort()).toEqual([DOT, NULL_MARKET].sort());

    const named = await port().listMemberIdsBySearchAndMarket(
      { kind: 'emailOrUsername', text: 'MI.XED' },
      HQ,
    );
    expect(named.map(String).sort()).toEqual([NAME, NAME_CASE].sort());

    const home = await port().listMemberIdsBySearchAndMarket(
      { kind: 'none' },
      TH,
    );
    expect(home.map(String)).toContain(NULL_MARKET);
    expect(home.map(String)).not.toContain(VN_USER);
    expect(home.map(String)).not.toContain(NAME_CASE);
  });

  it('subscription ids stay inside the market scope', async () => {
    const h = harness();
    await h.store(member(DOT, { email: 'xxa.bxx@example.com', market: 'TH' }));
    await h.store(member(WILD, { email: 'axb@example.com', market: 'TH' }));
    await h.store(member(NULL_MARKET, { email: 'xxa.bxx+null@example.com' }));
    await h.store(
      member(VN_USER, { email: 'xxa.bxx+vn@example.com', market: 'VN' }),
    );
    const holders = [DOT, WILD, NULL_MARKET, VN_USER];

    const searched = await port().filterMemberIdsInScope(
      holders,
      { kind: 'emailOrUsername', text: 'a.b' },
      HQ,
    );
    expect(searched.map(String).sort()).toEqual(
      [DOT, NULL_MARKET, VN_USER].sort(),
    );

    const thailand = await port().filterMemberIdsInScope(
      holders,
      { kind: 'none' },
      TH,
    );
    expect(thailand.map(String).sort()).toEqual(
      [DOT, NULL_MARKET, WILD].sort(),
    );
    await expect(
      port().filterMemberIdsInScope([], { kind: 'none' }, TH),
    ).resolves.toEqual([]);
  });

  it('tracking email search returns at most five hundred ids', async () => {
    const h = harness();
    for (let index = 0; index < 501; index += 1) {
      await h.store(
        member(emailCapId(index), {
          email: `person${index}cap@ex.com`,
          market: 'TH',
        }),
      );
    }
    // Past the 501 cap ids (000000 through 0001f4). Those ids already
    // include WILD, so this row needs its own id or the market check
    // sees the Thailand copy.
    const outside = '6399000000000000000001f5';
    await h.store(
      member(outside, { email: 'personxcap@ex.com', market: 'VN' }),
    );

    const capped = await port().listMemberIdsByEmailSearch('cap@', 500);
    expect(capped).toHaveLength(500);

    const thailand = await port().listMemberIdsInMarketScope(TH);
    const thailandIds = thailand.map(String);
    expect(thailandIds).toContain(emailCapId(0));
    expect(thailandIds).not.toContain(outside);
  });

  it('linked MyCashback rows keep only the link field', async () => {
    const h = harness();
    const accountId = new Types.ObjectId(ACCOUNT);
    await h.store(
      member(LINKED, {
        mycashback_linked_ids: [accountId],
        email: 'secret@example.com',
        market: 'TH',
      }),
    );
    await h.store(
      member(ADA, {
        mycashback_linked_ids: [],
        email: 'empty@example.com',
      }),
    );
    await h.store(member(WILD, { email: 'none@example.com' }));

    const rows = await port().findMembersByLinkedMyCashbackIds([ACCOUNT]);

    expect(idsOf(rows)).toEqual([LINKED]);
    expectPlainRow(rows);
    expect(keysOf(rows[0])).toEqual(['_id', 'mycashback_linked_ids']);
    expect(rows[0]).not.toHaveProperty('email');
    expect(rows[0]).not.toHaveProperty('market');
    await expect(port().findMembersByLinkedMyCashbackIds([])).resolves.toEqual(
      [],
    );
  });

  it('an id that is not an ObjectId throws on each list read', async () => {
    const h = harness();
    await h.store(member(ADA, { market: 'TH' }));
    const bad = 'not-an-object-id';

    await expect(
      port().findAdminLookupMembers({ kind: 'id', id: bad }, HQ),
    ).rejects.toThrow();
    await expect(
      port().findMemberMarketsByIdsInScope([bad], HQ),
    ).rejects.toThrow();
    await expect(
      port().findMembersForExactLookup({ kind: 'id', id: bad }, HQ),
    ).rejects.toThrow();
    await expect(
      port().listMembersForUniversalSearch([{ kind: 'id', id: bad }], 5, HQ),
    ).rejects.toThrow();
    await expect(
      port().findUniversalSearchMembersByIds([bad], 5, HQ),
    ).rejects.toThrow();
    await expect(
      port().filterMemberIdsInScope([bad], { kind: 'none' }, HQ),
    ).rejects.toThrow();
    await expect(
      port().findMembersByLinkedMyCashbackIds([bad]),
    ).rejects.toThrow();
    await expect(
      port().findAdminLookupMembers({ kind: 'id', id: ADA }, HQ),
    ).resolves.toEqual([
      expect.objectContaining({ _id: new Types.ObjectId(ADA) }),
    ]);
  });

  it('a database failure on each list read throws, it is not an empty list', async () => {
    const h = harness();
    const broken = h.brokenPort();
    const down = async (run: () => Promise<unknown>) =>
      run().then(
        () => undefined,
        (caught: unknown) => caught,
      );

    expect(
      h.isStoreDownError(
        await down(() =>
          broken.findAdminLookupMembers(
            { kind: 'emailPrefix', values: ['ada@'] },
            HQ,
          ),
        ),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() => broken.findMemberMarketsByIdsInScope([ADA], TH)),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() =>
          broken.findMembersForExactLookup(
            { kind: 'email', values: ['ada@example.com'] },
            TH,
          ),
        ),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() =>
          broken.listMembersForUniversalSearch(
            [{ kind: 'email', values: ['ada@example.com'] }],
            5,
            TH,
          ),
        ),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() => broken.findUniversalSearchMembersByIds([ADA], 5, TH)),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() =>
          broken.listMemberIdsBySearchAndMarket({ kind: 'none' }, TH),
        ),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() =>
          broken.filterMemberIdsInScope([ADA], { kind: 'none' }, TH),
        ),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() => broken.listMemberIdsByEmailSearch('ada', 500)),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() => broken.listMemberIdsInMarketScope(TH)),
      ),
    ).toBe(true);
    expect(
      h.isStoreDownError(
        await down(() => broken.findMembersByLinkedMyCashbackIds([ACCOUNT])),
      ),
    ).toBe(true);
  });
}
