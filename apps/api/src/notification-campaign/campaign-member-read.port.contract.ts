import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CampaignMemberReadPort } from './campaign-member-read.port';

/**
 * The contract every `CampaignMemberReadPort` adapter keeps (#6400
 * Part 24b). The MongoDB adapter runs it on a real replica set
 * (`campaign-member-read.port.contract.mongo.spec.ts`) and, in CI, over the
 * in-memory collections (`campaign-member-read.port.contract.fake.spec.ts`).
 */
export interface CampaignMemberReadContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): CampaignMemberReadPort;
  /** Empties the members and the notification preferences. */
  reset(): Promise<void>;
  /** Stores members exactly as given, outside the port, with no schema default. */
  storeMembers(
    ...rows: Array<Record<string, unknown> & { _id: Types.ObjectId }>
  ): Promise<void>;
  /** Stores notification preference rows exactly as given. */
  storePreferences(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): CampaignMemberReadPort;
  /** True for the error the broken port's store raises. */
  isStoreDownError(error: unknown): boolean;
}

const id = (suffix: string) =>
  new Types.ObjectId(`6400024b00000000000000${suffix}`);

const M1 = id('01');
const M2 = id('02');
const M3 = id('03');
const M4 = id('04');
const M5 = id('05');
const OTHER = id('a0');
const ABSENT = id('ff');

const AT = new Date('2026-11-20T03:04:05.000Z');

/** A live, deliverable TH member, with fields no campaign read may answer. */
function member(
  memberId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> & { _id: Types.ObjectId } {
  const tail = memberId.toHexString().slice(-2);
  const row: Record<string, unknown> = {
    _id: memberId,
    market: 'TH',
    email: `member-${tail}@example.test`,
    email_verified: true,
    locale: 'th',
    country: 'TH',
    membership_tier: 'gogopass',
    // Not read by any campaign path: must never cross the port.
    username: `user-${tail}`,
    mobile: '+66000000000',
    password: 'not-a-real-hash',
    ...overrides,
  };
  // An override of `undefined` means "the member never had the field": the
  // driver would store it as null, so it is left out instead.
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row as Record<string, unknown> & { _id: Types.ObjectId };
}

/** An email opt-in preference row for a member. */
function emailOptIn(
  memberId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    user_id: memberId,
    email_enabled: true,
    push_enabled: true,
    ...overrides,
  };
}

/** The row an admin list page holds for a fixture member. */
function listRow(
  memberId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
) {
  const tail = memberId.toHexString().slice(-2);
  return {
    _id: memberId,
    email: `member-${tail}@example.test`,
    market: 'TH',
    country: 'TH',
    membership_tier: 'gogopass',
    ...overrides,
  };
}

const byId = <T extends { _id: Types.ObjectId }>(rows: T[]): T[] =>
  [...rows].sort((a, b) =>
    a._id.toHexString().localeCompare(b._id.toHexString()),
  );

async function expectStoreDown(
  h: CampaignMemberReadContractHarness,
  read: (port: CampaignMemberReadPort) => Promise<unknown>,
): Promise<void> {
  // The healthy port answers the same call, so the throw below is the store's.
  await expect(read(h.port())).resolves.not.toBeUndefined();
  let caught: unknown = undefined;
  let answered = false;
  try {
    await read(h.brokenPort());
    answered = true;
  } catch (error) {
    caught = error;
  }
  expect(answered).toBe(false);
  expect(h.isStoreDownError(caught)).toBe(true);
}

export function describeCampaignMemberReadPortContract(
  name: string,
  harness: () => CampaignMemberReadContractHarness,
): void {
  describe(`CampaignMemberReadPort contract: ${name}`, () => {
    let h: CampaignMemberReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('listAudiencePage', () => {
      const page = (overrides: { cursorAfter?: string; limit?: number } = {}) =>
        h.port().listAudiencePage({
          market: 'TH',
          audience: undefined,
          limit: 200,
          ...overrides,
        });

      it("listAudiencePage answers the ids of the market's live members in ascending id order, and no one else", async () => {
        await h.storeMembers(
          member(M3),
          member(M1, { disabled: false }),
          member(M2, { disabled: null }),
          member(M4, { disabled: true }),
          member(M5, { anonymized_at: AT }),
          member(OTHER, { market: 'VN' }),
        );
        const ids = await page();
        expect(ids.every((each) => each instanceof Types.ObjectId)).toBe(true);
        expect(ids.map(String)).toEqual([M1, M2, M3].map(String));
      });

      it('listAudiencePage answers at most limit ids, the lowest first', async () => {
        await h.storeMembers(member(M3), member(M2), member(M1));
        expect((await page({ limit: 2 })).map(String)).toEqual(
          [M1, M2].map(String),
        );
      });

      it('listAudiencePage reads only the ids after the cursor', async () => {
        await h.storeMembers(member(M1), member(M2), member(M3));
        expect(
          (await page({ cursorAfter: M1.toHexString() })).map(String),
        ).toEqual([M2, M3].map(String));
      });

      it('listAudiencePage reads from the start for a cursor that is not an ObjectId', async () => {
        await h.storeMembers(member(M1), member(M2), member(M3));
        expect((await page({ cursorAfter: 'not-an-id' })).map(String)).toEqual(
          [M1, M2, M3].map(String),
        );
        expect((await page({ cursorAfter: '' })).map(String)).toEqual(
          [M1, M2, M3].map(String),
        );
      });

      it("listAudiencePage keeps only the audience's countries and tiers when it names them", async () => {
        await h.storeMembers(
          member(M1, { country: 'LA', membership_tier: 'gogopass' }),
          member(M2, { country: 'LA', membership_tier: 'basic' }),
          member(M3, { country: 'TH', membership_tier: 'gogopass' }),
          member(M4, { membership_tier: 'gogopass', country: undefined }),
        );
        const ids = await h.port().listAudiencePage({
          market: 'TH',
          audience: { countries: ['la'], membership_tiers: ['gogopass'] },
          limit: 200,
        });
        expect(ids.map(String)).toEqual([M1].map(String));
      });

      it('listAudiencePage answers an empty page for an audience no member is in', async () => {
        await h.storeMembers(member(M1, { market: 'VN' }));
        await expect(page()).resolves.toEqual([]);
      });

      it('listAudiencePage throws the store failure, where the healthy port answers the same call', async () => {
        await h.storeMembers(member(M1));
        await expectStoreDown(h, (port) =>
          port.listAudiencePage({
            market: 'TH',
            audience: undefined,
            limit: 200,
          }),
        );
      });
    });

    describe('findEmailRows', () => {
      it('findEmailRows answers the address and stored language of each deliverable member asked for, as plain rows, and no other field', async () => {
        await h.storeMembers(member(M2, { locale: 'vi' }), member(M1));
        const rows = await h.port().findEmailRows([M1, M2]);
        expectPlainRow(rows);
        expect(byId(rows)).toEqual([
          { _id: M1, email: 'member-01@example.test', locale: 'th' },
          { _id: M2, email: 'member-02@example.test', locale: 'vi' },
        ]);
      });

      it('findEmailRows leaves out a member who cannot take an email', async () => {
        await h.storeMembers(
          member(M1),
          member(M2, { email_verified: false }),
          member(M3, { email_verified: undefined }),
          member(M4, { email: '' }),
          member(M5, { email: 42 }),
          member(OTHER, { email: undefined }),
        );
        const rows = await h.port().findEmailRows([M1, M2, M3, M4, M5, OTHER]);
        expect(rows.map((row) => String(row._id))).toEqual([String(M1)]);
      });

      it('findEmailRows never answers a member not asked for', async () => {
        await h.storeMembers(member(M1), member(M2), member(M3));
        const rows = await h.port().findEmailRows([M2]);
        expect(rows.map((row) => String(row._id))).toEqual([String(M2)]);
      });

      it('findEmailRows answers an unknown stored language as stored, and leaves an absent one out', async () => {
        await h.storeMembers(
          member(M1, { locale: 'xx' }),
          member(M2, { locale: undefined }),
        );
        expect(byId(await h.port().findEmailRows([M1, M2]))).toEqual([
          { _id: M1, email: 'member-01@example.test', locale: 'xx' },
          { _id: M2, email: 'member-02@example.test' },
        ]);
      });

      it('findEmailRows answers no rows for no ids', async () => {
        await h.storeMembers(member(M1));
        await expect(h.port().findEmailRows([])).resolves.toEqual([]);
      });

      it('findEmailRows throws the store failure, where the healthy port answers the same call', async () => {
        await h.storeMembers(member(M1));
        await expectStoreDown(h, (port) => port.findEmailRows([M1]));
      });
    });

    describe('findLocale', () => {
      it('findLocale answers the member asked for, as a plain row of its id and locale, and no other field', async () => {
        await h.storeMembers(
          member(M1, { locale: 'en' }),
          member(M2, { locale: 'vi' }),
          member(M3, { locale: 'en' }),
        );
        const row = await h.port().findLocale(M2);
        expectPlainRow(row);
        expect(row).toEqual({ _id: M2, locale: 'vi' });
      });

      it('findLocale answers an unknown stored language as stored', async () => {
        await h.storeMembers(member(M1, { locale: 'xx' }));
        await expect(h.port().findLocale(M1)).resolves.toEqual({
          _id: M1,
          locale: 'xx',
        });
      });

      it('findLocale answers a row of the id alone for a member with no stored language', async () => {
        await h.storeMembers(member(M1, { locale: undefined }), member(M2));
        await expect(h.port().findLocale(M1)).resolves.toEqual({ _id: M1 });
      });

      it('findLocale answers null for an id no member has', async () => {
        await h.storeMembers(member(M1), member(M2));
        await expect(h.port().findLocale(ABSENT)).resolves.toBeNull();
      });

      it('findLocale throws the store failure, and never answers null for it', async () => {
        await h.storeMembers(member(M1));
        await expectStoreDown(h, (port) => port.findLocale(M1));
      });
    });

    describe('listEmailMembersPage', () => {
      const list = (
        overrides: { market?: string; skip?: number; limit?: number } = {},
      ) =>
        h.port().listEmailMembersPage({
          market: 'TH',
          skip: 0,
          limit: 50,
          ...overrides,
        });

      it("listEmailMembersPage answers the market's reachable members by ascending id, each row its id, email, market, country and tier, and no other field", async () => {
        await h.storeMembers(
          member(M3),
          member(M1),
          member(M2, { country: undefined, membership_tier: undefined }),
        );
        await h.storePreferences(
          emailOptIn(M1),
          emailOptIn(M2),
          emailOptIn(M3),
        );
        const answer = await list();
        expectPlainRow(answer.page);
        expect(answer).toEqual({
          total: 3,
          page: [
            listRow(M1),
            { _id: M2, email: 'member-02@example.test', market: 'TH' },
            listRow(M3),
          ],
        });
      });

      it('listEmailMembersPage leaves out a member who is not reachable', async () => {
        const OUT = [M2, M3, M4, M5, OTHER, ABSENT].concat(
          ['b0', 'b1', 'b2', 'b3'].map(id),
        );
        await h.storeMembers(
          member(M1),
          member(OUT[0], { email_verified: false }),
          member(OUT[1], { email: '' }),
          member(OUT[2], { email: 42 }),
          member(OUT[3], { email: undefined }),
          member(OUT[4], { disabled: true }),
          member(OUT[5], { anonymized_at: AT }),
          member(OUT[6], { market: 'VN' }),
          // No preference row for OUT[7].
          member(OUT[7]),
          member(OUT[8]),
          member(OUT[9]),
        );
        await h.storePreferences(
          emailOptIn(M1),
          ...OUT.slice(0, 7).map((each) => emailOptIn(each)),
          emailOptIn(OUT[8], { email_enabled: false }),
          emailOptIn(OUT[9], { email_enabled: 'true' }),
          // A preference row of nobody stored counts for no one.
          emailOptIn(id('c0')),
        );
        await expect(list()).resolves.toEqual({
          total: 1,
          page: [listRow(M1)],
        });
      });

      it('listEmailMembersPage lists a member with several preference rows once, when one opts in', async () => {
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(
          emailOptIn(M1),
          emailOptIn(M1),
          emailOptIn(M2, { email_enabled: false }),
          emailOptIn(M2),
        );
        await expect(list()).resolves.toEqual({
          total: 2,
          page: [listRow(M1), listRow(M2)],
        });
      });

      it('listEmailMembersPage skips and limits the page, and the total counts every reachable member', async () => {
        await h.storeMembers(
          member(M5),
          member(M4),
          member(M3),
          member(M2),
          member(M1),
        );
        await h.storePreferences(
          ...[M1, M2, M3, M4, M5].map((each) => emailOptIn(each)),
        );
        await expect(list({ skip: 2, limit: 2 })).resolves.toEqual({
          total: 5,
          page: [listRow(M3), listRow(M4)],
        });
      });

      it('listEmailMembersPage answers the total and an empty page past the end', async () => {
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(emailOptIn(M1), emailOptIn(M2));
        await expect(list({ skip: 10 })).resolves.toEqual({
          total: 2,
          page: [],
        });
      });

      it('listEmailMembersPage answers a zero total for a market with no reachable member', async () => {
        await h.storeMembers(member(M1));
        await h.storePreferences(emailOptIn(M1));
        await expect(list({ market: 'VN' })).resolves.toEqual({
          total: 0,
          page: [],
        });
      });

      it('listEmailMembersPage throws the store failure, where the healthy port answers the same call', async () => {
        await h.storeMembers(member(M1));
        await h.storePreferences(emailOptIn(M1));
        await expectStoreDown(h, (port) =>
          port.listEmailMembersPage({ market: 'TH', skip: 0, limit: 50 }),
        );
      });
    });
  });
}
