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
  /** Empties the members, the notification preferences and the push devices. */
  reset(): Promise<void>;
  /** Stores members exactly as given, outside the port, with no schema default. */
  storeMembers(
    ...rows: Array<Record<string, unknown> & { _id: Types.ObjectId }>
  ): Promise<void>;
  /** Stores notification preference rows exactly as given. */
  storePreferences(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores push device rows exactly as given (#6400 Part 24c). */
  storePushDevices(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): CampaignMemberReadPort;
  /** True for the error the broken port's store raises. */
  isStoreDownError(error: unknown): boolean;
  /** False when the store column forces string emails (`users.email text`). */
  supportsNonStringEmail?: boolean;
  /** False when `notification_preferences` enforces booleans and unique `(user_id)`. */
  supportsNonBooleanPreferences?: boolean;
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

/** A preference row of a member with exactly the given switches. */
function preference(
  memberId: Types.ObjectId,
  switches: Record<string, unknown>,
): Record<string, unknown> {
  return { _id: new Types.ObjectId(), user_id: memberId, ...switches };
}

/** A registered push device of a member. */
function device(memberId: Types.ObjectId): Record<string, unknown> {
  return { _id: new Types.ObjectId(), user_id: memberId, platform: 'ios' };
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
          ...(h.supportsNonStringEmail === false
            ? []
            : [member(M5, { email: 42 })]),
          member(OTHER, { email: undefined }),
        );
        const rows = await h
          .port()
          .findEmailRows(
            h.supportsNonStringEmail === false
              ? [M1, M2, M3, M4, OTHER]
              : [M1, M2, M3, M4, M5, OTHER],
          );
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
        const allowNonStringEmail = h.supportsNonStringEmail !== false;
        const allowNonBoolPref = h.supportsNonBooleanPreferences !== false;
        const membersToSeed: Array<
          Record<string, unknown> & { _id: Types.ObjectId }
        > = [
          member(M1),
          member(M2, { email_verified: false }),
          member(M3, { email: '' }),
          member(M5, { email: undefined }),
          member(OTHER, { disabled: true }),
          member(ABSENT, { anonymized_at: AT }),
          member(id('b0'), { market: 'VN' }),
          member(id('b1')),
          member(id('b2')),
        ];
        const prefUserIds = [M2, M3, M5, OTHER, ABSENT, id('b0')];
        if (allowNonStringEmail) {
          membersToSeed.push(member(M4, { email: 42 }));
          prefUserIds.push(M4);
        }
        if (allowNonBoolPref) {
          membersToSeed.push(member(id('b3')));
        }
        await h.storeMembers(...membersToSeed);
        await h.storePreferences(
          emailOptIn(M1),
          ...prefUserIds.map((each) => emailOptIn(each)),
          emailOptIn(id('b2'), { email_enabled: false }),
          ...(allowNonBoolPref
            ? [emailOptIn(id('b3'), { email_enabled: 'true' })]
            : []),
          // A preference row of nobody stored counts for no one.
          emailOptIn(id('c0')),
        );
        await expect(list()).resolves.toEqual({
          total: 1,
          page: [listRow(M1)],
        });
      });

      it('listEmailMembersPage lists a member with several preference rows once, when one opts in', async () => {
        if (h.supportsNonBooleanPreferences === false) return;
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

    describe('countAudience (#6400 Part 24c)', () => {
      it("countAudience counts the market's live members, and no one else", async () => {
        await h.storeMembers(
          member(M3),
          member(M1, { disabled: false }),
          member(M2, { disabled: null }),
          member(M4, { disabled: true }),
          member(M5, { anonymized_at: AT }),
          member(OTHER, { market: 'VN' }),
        );
        await expect(
          h.port().countAudience({ market: 'TH', audience: undefined }),
        ).resolves.toBe(3);
      });

      it("countAudience keeps only the audience's countries and tiers when it names them", async () => {
        await h.storeMembers(
          member(M1, { country: 'LA', membership_tier: 'gogopass' }),
          member(M2, { country: 'LA', membership_tier: 'basic' }),
          member(M3, { country: 'TH', membership_tier: 'gogopass' }),
          member(M4, { membership_tier: 'gogopass', country: undefined }),
          member(M5, { country: 'LA', membership_tier: 'gogopass' }),
        );
        await expect(
          h.port().countAudience({
            market: 'TH',
            audience: { countries: ['la'], membership_tiers: ['gogopass'] },
          }),
        ).resolves.toBe(2);
        await expect(
          h.port().countAudience({
            market: 'TH',
            audience: { countries: [], membership_tiers: ['basic'] },
          }),
        ).resolves.toBe(1);
      });

      it('countAudience answers 0 for an audience no member is in', async () => {
        await h.storeMembers(member(M1, { market: 'VN' }));
        await expect(
          h.port().countAudience({ market: 'TH', audience: undefined }),
        ).resolves.toBe(0);
      });

      it('countAudience throws the store failure, and never answers 0 for it', async () => {
        await h.storeMembers(member(M1));
        await expectStoreDown(h, (port) =>
          port.countAudience({ market: 'TH', audience: undefined }),
        );
      });
    });

    describe('countReachable (#6400 Part 24c)', () => {
      const reach = (
        overrides: Partial<{
          market: string;
          audience: { countries?: string[]; membership_tiers?: string[] };
          promotional: boolean;
          optOut: boolean;
        }> = {},
      ) =>
        h.port().countReachable({
          market: 'TH',
          audience: undefined,
          promotional: false,
          optOut: false,
          ...overrides,
        });

      it('countReachable counts push reach only for a member with a push opt-in and a device, once however many devices', async () => {
        const allowNonBoolPref = h.supportsNonBooleanPreferences !== false;
        await h.storeMembers(
          member(M1),
          member(M2),
          member(M3),
          member(M4),
          ...(allowNonBoolPref ? [member(M5)] : []),
        );
        await h.storePreferences(
          preference(M1, { push_enabled: true }),
          // Opted in, no device.
          preference(M2, { push_enabled: true }),
          // A device, opted out.
          preference(M3, { push_enabled: false }),
          ...(allowNonBoolPref
            ? [
                // A device and an opt-in that is not the boolean true.
                preference(M5, { push_enabled: 'true' }),
              ]
            : []),
        );
        await h.storePushDevices(
          device(M1),
          device(M1),
          device(M3),
          // A device and no preference row at all.
          device(M4),
          ...(allowNonBoolPref ? [device(M5)] : []),
          // A device of nobody stored reaches no one.
          device(ABSENT),
        );
        await expect(reach()).resolves.toEqual({
          push: 1,
          email: 0,
          inboxPromo: 0,
        });
      });

      it('countReachable counts email reach only for a deliverable member with an email opt-in', async () => {
        const allowNonStringEmail = h.supportsNonStringEmail !== false;
        await h.storeMembers(
          member(M1),
          member(M2, { email_verified: false }),
          member(M3, { email: '' }),
          member(M4),
          member(M5),
          ...(allowNonStringEmail ? [member(OTHER, { email: 42 })] : []),
        );
        await h.storePreferences(
          preference(M1, { email_enabled: true }),
          preference(M2, { email_enabled: true }),
          preference(M3, { email_enabled: true }),
          preference(M4, { email_enabled: false }),
          // No preference row for M5.
          ...(allowNonStringEmail
            ? [preference(OTHER, { email_enabled: true })]
            : []),
        );
        await h.storePushDevices(device(M1));
        await expect(reach()).resolves.toEqual({
          push: 0,
          email: 1,
          inboxPromo: 0,
        });
      });

      it('countReachable counts a member with several matching preference rows once', async () => {
        if (h.supportsNonBooleanPreferences === false) return;
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(
          preference(M1, { push_enabled: true, email_enabled: true }),
          preference(M1, { push_enabled: true, email_enabled: true }),
          preference(M2, { push_enabled: false, email_enabled: false }),
          preference(M2, { push_enabled: true, email_enabled: true }),
        );
        await h.storePushDevices(device(M1), device(M2));
        await expect(reach()).resolves.toEqual({
          push: 2,
          email: 2,
          inboxPromo: 0,
        });
      });

      it('countReachable reaches only the audience: another market, a disabled or erased member and one outside its countries and tiers are not counted', async () => {
        const allOn = {
          push_enabled: true,
          email_enabled: true,
          marketing_in_app_enabled: true,
        };
        await h.storeMembers(
          member(M1, { country: 'LA' }),
          member(M2, { country: 'LA', market: 'VN' }),
          member(M3, { country: 'LA', disabled: true }),
          member(M4, { country: 'LA', anonymized_at: AT }),
          member(M5, { country: 'TH' }),
          member(OTHER, { country: 'LA', membership_tier: 'basic' }),
        );
        const everyone = [M1, M2, M3, M4, M5, OTHER];
        await h.storePreferences(
          ...everyone.map((each) => preference(each, allOn)),
        );
        await h.storePushDevices(...everyone.map((each) => device(each)));
        await expect(
          reach({
            audience: { countries: ['la'], membership_tiers: ['gogopass'] },
            promotional: true,
          }),
        ).resolves.toEqual({ push: 1, email: 1, inboxPromo: 1 });
      });

      it('countReachable counts, for a promotional campaign in opt_in mode, the members whose inbox consent said yes', async () => {
        const allowNonBoolPref = h.supportsNonBooleanPreferences !== false;
        await h.storeMembers(
          member(M1),
          member(M2),
          member(M3),
          ...(allowNonBoolPref ? [member(M4)] : []),
        );
        await h.storePreferences(
          preference(M1, { marketing_in_app_enabled: true }),
          preference(M2, { marketing_in_app_enabled: false }),
          ...(allowNonBoolPref
            ? [preference(M4, { marketing_in_app_enabled: 'true' })]
            : []),
        );
        await expect(
          reach({ promotional: true, optOut: false }),
        ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 1 });
      });

      it('countReachable counts, for a promotional campaign in opt_out mode, the members whose inbox consent said no', async () => {
        const allowNonBoolPref = h.supportsNonBooleanPreferences !== false;
        await h.storeMembers(
          member(M1),
          member(M2),
          member(M3),
          member(M4),
          member(M5),
        );
        await h.storePreferences(
          preference(M1, { marketing_in_app_enabled: true }),
          preference(M2, { marketing_in_app_enabled: false }),
          preference(M4, { marketing_in_app_enabled: null }),
          preference(M5, { marketing_in_app_enabled: false }),
          ...(allowNonBoolPref
            ? [preference(M5, { marketing_in_app_enabled: false })]
            : []),
        );
        await expect(
          reach({ promotional: true, optOut: true }),
        ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 2 });
      });

      it('countReachable answers inboxPromo 0 for a campaign that is not promotional, whatever the consents', async () => {
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(
          preference(M1, { marketing_in_app_enabled: true }),
          preference(M2, { marketing_in_app_enabled: false }),
        );
        await expect(
          reach({ promotional: false, optOut: false }),
        ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 0 });
        await expect(
          reach({ promotional: false, optOut: true }),
        ).resolves.toEqual({ push: 0, email: 0, inboxPromo: 0 });
      });

      it('countReachable answers zeros for an audience no member is in', async () => {
        await h.storeMembers(member(M1, { market: 'VN' }));
        await h.storePreferences(
          preference(M1, {
            push_enabled: true,
            email_enabled: true,
            marketing_in_app_enabled: true,
          }),
        );
        await h.storePushDevices(device(M1));
        await expect(reach({ promotional: true })).resolves.toEqual({
          push: 0,
          email: 0,
          inboxPromo: 0,
        });
      });

      it('countReachable throws the store failure, and never answers zeros for it', async () => {
        await h.storeMembers(member(M1));
        await expectStoreDown(h, (port) =>
          port.countReachable({
            market: 'TH',
            audience: undefined,
            promotional: true,
            optOut: false,
          }),
        );
      });
    });

    describe('listDeliverableEmailPage (#6400 Part 24c)', () => {
      const emails = (
        overrides: Partial<{
          audience: { countries?: string[]; membership_tiers?: string[] };
          cursorAfter: string;
          limit: number;
        }> = {},
      ) =>
        h.port().listDeliverableEmailPage({
          market: 'TH',
          audience: undefined,
          limit: 51,
          ...overrides,
        });

      it("listDeliverableEmailPage answers the audience's reachable members by ascending id, each row its id, email, market, country and tier, and no other field", async () => {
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
        const rows = await emails();
        expectPlainRow(rows);
        expect(rows).toEqual([
          listRow(M1),
          { _id: M2, email: 'member-02@example.test', market: 'TH' },
          listRow(M3),
        ]);
      });

      it('listDeliverableEmailPage leaves out a member who is not deliverable, not opted in to email or not in the audience', async () => {
        const allowNonStringEmail = h.supportsNonStringEmail !== false;
        const allowNonBoolPref = h.supportsNonBooleanPreferences !== false;
        const membersToSeed: Array<
          Record<string, unknown> & { _id: Types.ObjectId }
        > = [
          member(M1),
          member(M2, { email_verified: false }),
          member(M3, { email: '' }),
          member(M5, { email: undefined }),
          member(OTHER, { disabled: true }),
          member(ABSENT, { anonymized_at: AT }),
          member(id('b0'), { market: 'VN' }),
          member(id('b1')),
          member(id('b2')),
        ];
        const prefUserIds = [M2, M3, M5, OTHER, ABSENT, id('b0')];
        if (allowNonStringEmail) {
          membersToSeed.push(member(M4, { email: 42 }));
          prefUserIds.push(M4);
        }
        if (allowNonBoolPref) {
          membersToSeed.push(member(id('b3')));
        }
        await h.storeMembers(...membersToSeed);
        await h.storePreferences(
          emailOptIn(M1),
          ...prefUserIds.map((each) => emailOptIn(each)),
          emailOptIn(id('b2'), { email_enabled: false }),
          ...(allowNonBoolPref
            ? [emailOptIn(id('b3'), { email_enabled: 'true' })]
            : []),
        );
        await expect(emails()).resolves.toEqual([listRow(M1)]);
      });

      it('listDeliverableEmailPage lists a member with several preference rows once, when one opts in', async () => {
        if (h.supportsNonBooleanPreferences === false) return;
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(
          emailOptIn(M1),
          emailOptIn(M1),
          emailOptIn(M2, { email_enabled: false }),
          emailOptIn(M2),
        );
        await expect(emails()).resolves.toEqual([listRow(M1), listRow(M2)]);
      });

      it('listDeliverableEmailPage answers at most limit rows, the lowest ids first', async () => {
        const all = [M5, M4, M3, M2, M1];
        await h.storeMembers(...all.map((each) => member(each)));
        await h.storePreferences(...all.map((each) => emailOptIn(each)));
        await expect(emails({ limit: 2 })).resolves.toEqual([
          listRow(M1),
          listRow(M2),
        ]);
      });

      it('listDeliverableEmailPage reads only the rows after the cursor', async () => {
        const all = [M1, M2, M3, M4];
        await h.storeMembers(...all.map((each) => member(each)));
        await h.storePreferences(...all.map((each) => emailOptIn(each)));
        await expect(
          emails({ cursorAfter: M2.toHexString(), limit: 51 }),
        ).resolves.toEqual([listRow(M3), listRow(M4)]);
      });

      it('listDeliverableEmailPage reads from the start for a cursor that is not an ObjectId', async () => {
        await h.storeMembers(member(M1), member(M2));
        await h.storePreferences(emailOptIn(M1), emailOptIn(M2));
        await expect(emails({ cursorAfter: 'not-an-id' })).resolves.toEqual([
          listRow(M1),
          listRow(M2),
        ]);
        await expect(emails({ cursorAfter: '' })).resolves.toEqual([
          listRow(M1),
          listRow(M2),
        ]);
      });

      it("listDeliverableEmailPage keeps only the audience's countries and tiers when it names them", async () => {
        await h.storeMembers(
          member(M1, { country: 'LA' }),
          member(M2, { country: 'LA', membership_tier: 'basic' }),
          member(M3),
        );
        await h.storePreferences(
          emailOptIn(M1),
          emailOptIn(M2),
          emailOptIn(M3),
        );
        await expect(
          emails({
            audience: { countries: ['la'], membership_tiers: ['gogopass'] },
          }),
        ).resolves.toEqual([listRow(M1, { country: 'LA' })]);
      });

      it('listDeliverableEmailPage throws the store failure, where the healthy port answers the same call', async () => {
        await h.storeMembers(member(M1));
        await h.storePreferences(emailOptIn(M1));
        await expectStoreDown(h, (port) =>
          port.listDeliverableEmailPage({
            market: 'TH',
            audience: undefined,
            limit: 51,
          }),
        );
      });
    });
  });
}
