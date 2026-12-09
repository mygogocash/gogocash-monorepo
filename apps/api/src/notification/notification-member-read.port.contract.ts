import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationMemberReadPort } from './notification-member-read.port';

/**
 * The contract every `NotificationMemberReadPort` adapter keeps (#6400
 * Part 24a). The MongoDB adapter runs it on a real replica set
 * (`notification-member-read.port.contract.mongo.spec.ts`) and, in CI, over
 * the in-memory users fake (`notification-member-read.port.contract.fake.spec.ts`).
 */
export interface NotificationMemberReadContractCapabilities {
  /** PG `users.merged_into_user_id` is nullable text, so NULL omits the key rather than storing explicit null. */
  supportsExplicitNullMergeLink?: boolean;
  /** PG `0005` enforces `^[0-9a-f]{24}$` via CHECK constraint. */
  supportsNonObjectIdMergePointers?: boolean;
  /** PG `0005` types `email_verified` as boolean. */
  supportsNonBooleanEmailVerified?: boolean;
}

export interface NotificationMemberReadContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): NotificationMemberReadPort;
  /** Empties the members. */
  reset(): Promise<void>;
  /** Stores one member exactly as given, outside the port and with no schema default. */
  store(row: Record<string, unknown> & { _id: Types.ObjectId }): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): NotificationMemberReadPort;
  /** True for the error the broken port's store raises. */
  isStoreDownError(error: unknown): boolean;
  capabilities?: NotificationMemberReadContractCapabilities;
}

const MEMBER = new Types.ObjectId('6400240a0000000000000001');
const BELOW = new Types.ObjectId('6400240a0000000000000000');
const ABOVE = new Types.ObjectId('6400240a0000000000000002');
const ABSENT = new Types.ObjectId('6400240a00000000000000ff');
const KEPT = new Types.ObjectId('6400240a00000000000000aa');

const AT = new Date('2026-11-20T03:04:05.000Z');

/** Every dispatch field, and fields no notification read may answer. */
function fullMember(
  id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> & { _id: Types.ObjectId } {
  return {
    _id: id,
    anonymized_at: AT,
    email: `member-${id.toHexString().slice(-2)}@example.test`,
    email_verified: true,
    locale: 'th',
    email_undeliverable_at: AT,
    email_undeliverable_reason: 'bounced',
    email_undeliverable_fingerprint: `fp-${id.toHexString().slice(-2)}`,
    market: 'TH',
    id_line: `U-${id.toHexString().slice(-2)}`,
    // Not read by any notification path: must never cross the port.
    username: `user-${id.toHexString().slice(-2)}`,
    mobile: '+66000000000',
    password: 'not-a-real-hash',
    merged_into_user_id: KEPT,
    ...overrides,
  };
}

/** Stores the neighbours of MEMBER first, so a dropped id filter answers one of them. */
async function storeNeighbours(
  h: NotificationMemberReadContractHarness,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await h.store(
    fullMember(BELOW, {
      email: 'below@example.test',
      locale: 'en',
      id_line: 'U-below',
      market: 'VN',
      merged_into_user_id: ABOVE,
      ...overrides,
    }),
  );
  await h.store(
    fullMember(ABOVE, {
      email: 'above@example.test',
      locale: 'vi',
      id_line: 'U-above',
      market: 'MY',
      merged_into_user_id: BELOW,
      ...overrides,
    }),
  );
}

async function expectStoreDown(
  h: NotificationMemberReadContractHarness,
  read: (port: NotificationMemberReadPort) => Promise<unknown>,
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

export function describeNotificationMemberReadPortContract(
  name: string,
  harness: () => NotificationMemberReadContractHarness,
): void {
  describe(`NotificationMemberReadPort contract: ${name}`, () => {
    let h: NotificationMemberReadContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findDispatchMember', () => {
      it('findDispatchMember answers null for an id no member has', async () => {
        await storeNeighbours(h);
        await expect(h.port().findDispatchMember(ABSENT)).resolves.toBeNull();
      });

      it('findDispatchMember answers the member asked for, as a plain row of its id and the dispatch fields, and no other field', async () => {
        await storeNeighbours(h);
        await h.store(fullMember(MEMBER));
        const row = await h.port().findDispatchMember(MEMBER);
        expectPlainRow(row);
        expect(row).toEqual({
          _id: MEMBER,
          anonymized_at: AT,
          email: 'member-01@example.test',
          email_verified: true,
          locale: 'th',
          email_undeliverable_at: AT,
          email_undeliverable_reason: 'bounced',
          email_undeliverable_fingerprint: 'fp-01',
          market: 'TH',
          id_line: 'U-01',
        });
      });

      it('findDispatchMember leaves a field the member never had absent, as a legacy member', async () => {
        await storeNeighbours(h);
        await h.store({ _id: MEMBER, email: 'legacy@example.test' });
        const row = await h.port().findDispatchMember(MEMBER);
        expect(row).toEqual({ _id: MEMBER, email: 'legacy@example.test' });
      });

      it('findDispatchMember throws the store failure, where the healthy port answers the same call', async () => {
        await h.store(fullMember(MEMBER));
        await expectStoreDown(h, (port) => port.findDispatchMember(MEMBER));
      });
    });

    describe('findLocale', () => {
      it('findLocale answers null for an id no member has', async () => {
        await storeNeighbours(h);
        await expect(h.port().findLocale(ABSENT)).resolves.toBeNull();
      });

      it('findLocale answers the member asked for, as a plain row of its id and locale, and no other field', async () => {
        await storeNeighbours(h);
        await h.store(fullMember(MEMBER, { locale: 'th' }));
        const row = await h.port().findLocale(MEMBER);
        expectPlainRow(row);
        expect(row).toEqual({ _id: MEMBER, locale: 'th' });
      });

      it('findLocale answers a member with no stored language as a row of its id alone', async () => {
        await storeNeighbours(h);
        await h.store({ _id: MEMBER, email: 'no-locale@example.test' });
        await expect(h.port().findLocale(MEMBER)).resolves.toEqual({
          _id: MEMBER,
        });
      });

      it('findLocale answers a stored language that is not a shipped one as stored', async () => {
        await h.store({ _id: MEMBER, locale: 'xx-unshipped' });
        await expect(h.port().findLocale(MEMBER)).resolves.toEqual({
          _id: MEMBER,
          locale: 'xx-unshipped',
        });
      });

      it('findLocale throws the store failure, where the healthy port answers the same call', async () => {
        await h.store(fullMember(MEMBER));
        await expectStoreDown(h, (port) => port.findLocale(MEMBER));
      });
    });

    describe('existsById', () => {
      it('existsById answers true for a stored member and false for an id no member has', async () => {
        await storeNeighbours(h);
        await h.store({ _id: MEMBER });
        await expect(h.port().existsById(MEMBER)).resolves.toBe(true);
        await expect(h.port().existsById(ABSENT)).resolves.toBe(false);
      });

      it('existsById answers false on an empty store', async () => {
        await expect(h.port().existsById(MEMBER)).resolves.toBe(false);
      });

      it('existsById throws the store failure, and never answers false for it', async () => {
        await h.store({ _id: MEMBER });
        await expectStoreDown(h, (port) => port.existsById(MEMBER));
      });
    });

    describe('findMergeLink', () => {
      it('findMergeLink answers null for an id no member has', async () => {
        await storeNeighbours(h);
        await expect(h.port().findMergeLink(ABSENT)).resolves.toBeNull();
      });

      it('findMergeLink answers the member asked for, as a plain row of its id and merge pointer, and no other field', async () => {
        await storeNeighbours(h);
        await h.store(fullMember(MEMBER, { merged_into_user_id: KEPT }));
        const row = await h.port().findMergeLink(MEMBER);
        expectPlainRow(row);
        expect(row).toEqual({ _id: MEMBER, merged_into_user_id: KEPT });
      });

      it('findMergeLink answers a member with no pointer as a row of its id alone, and a stored null pointer as null', async () => {
        await storeNeighbours(h);
        await h.store({ _id: MEMBER, email: 'open@example.test' });
        await expect(h.port().findMergeLink(MEMBER)).resolves.toEqual({
          _id: MEMBER,
        });
        if (h.capabilities?.supportsExplicitNullMergeLink === false) return;
        await h.reset();
        await h.store({ _id: MEMBER, merged_into_user_id: null });
        await expect(h.port().findMergeLink(MEMBER)).resolves.toEqual({
          _id: MEMBER,
          merged_into_user_id: null,
        });
      });

      it('findMergeLink answers a malformed stored pointer as stored, so the caller fails closed', async () => {
        if (h.capabilities?.supportsNonObjectIdMergePointers === false) return;
        await h.store({ _id: MEMBER, merged_into_user_id: 'not-an-id' });
        await expect(h.port().findMergeLink(MEMBER)).resolves.toEqual({
          _id: MEMBER,
          merged_into_user_id: 'not-an-id',
        });
      });

      it('findMergeLink throws the store failure, and never answers null for it', async () => {
        await h.store(fullMember(MEMBER));
        await expectStoreDown(h, (port) => port.findMergeLink(MEMBER));
      });
    });

    describe('findChannels', () => {
      it('findChannels answers null for an id no member has', async () => {
        await storeNeighbours(h);
        await expect(h.port().findChannels(ABSENT)).resolves.toBeNull();
      });

      it('findChannels answers the member asked for, as a plain row of its id, email, email_verified and id_line, and no other field', async () => {
        await storeNeighbours(h);
        await h.store(fullMember(MEMBER));
        const row = await h.port().findChannels(MEMBER);
        expectPlainRow(row);
        expect(row).toEqual({
          _id: MEMBER,
          email: 'member-01@example.test',
          email_verified: true,
          id_line: 'U-01',
        });
      });

      it('findChannels leaves a field the member never had absent, and answers stored values as stored', async () => {
        await storeNeighbours(h);
        if (h.capabilities?.supportsNonBooleanEmailVerified === false) {
          await h.store({ _id: MEMBER, email_verified: true, locale: 'th' });
          await expect(h.port().findChannels(MEMBER)).resolves.toEqual({
            _id: MEMBER,
            email_verified: true,
          });
          return;
        }
        await h.store({ _id: MEMBER, email_verified: 'yes', locale: 'th' });
        await expect(h.port().findChannels(MEMBER)).resolves.toEqual({
          _id: MEMBER,
          email_verified: 'yes',
        });
      });

      it('findChannels throws the store failure, and never answers null for it', async () => {
        await h.store(fullMember(MEMBER));
        await expectStoreDown(h, (port) => port.findChannels(MEMBER));
      });
    });
  });
}
