import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { UserReadContractHarness } from './user-read.port.contract';
import type {
  UserClaimAttachMemberRow,
  UserLivenessRow,
  UserMarketRow,
  UserMergeLinkRow,
} from './user-read.port';

/**
 * The member reads of conversion ingest (#6466 Part 8). They run inside the
 * shared User port contract, on the fake store and on MongoDB. Each read
 * answers only its own fields, as stored, for the member asked about and no
 * other, and a store failure throws: it is never "no such member".
 */

const WANTED = '6466000000000000000008a1';
const OTHER = '6466000000000000000008a2';
const ABSENT = '6466000000000000000008ff';
const KEPT = '6466000000000000000008b1';
const NOT_AN_ID = 'not-an-object-id';

const SCHEDULED = new Date('2026-12-30T00:00:00.000Z');
const REQUESTED = new Date('2026-11-30T00:00:00.000Z');
const ANONYMIZED = new Date('2026-10-01T00:00:00.000Z');

/**
 * Fields a member row can hold that none of these reads may answer. Each
 * member gets its own values: `id_firebase`, `email` and `username` carry
 * unique indexes on MongoDB.
 */
function notAsked(id: string): Record<string, unknown> {
  const tag = id.slice(-3);
  return {
    id_firebase: `firebase-uid-${tag}`,
    email: `member-${tag}@example.com`,
    username: `member-${tag}`,
    name: `Member ${tag}`,
    mobile: `0800000${tag}`,
    country: 'TH',
    wallet_frozen: true,
    membership_tier: 'gogopass',
  };
}

function member(
  id: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  return { _id: new Types.ObjectId(id), ...notAsked(id), ...fields };
}

/** The wanted member, holding every field any of the four reads answers. */
function wanted(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return member(WANTED, {
    market: 'VN',
    disabled: false,
    anonymized_at: null,
    deletion_scheduled_for: SCHEDULED,
    deletion_requested_at: REQUESTED,
    merged_into_user_id: new Types.ObjectId(KEPT),
    ...fields,
  });
}

/** Another member who differs from the wanted one in every field read. */
function other(): Record<string, unknown> {
  return member(OTHER, {
    market: 'TH',
    disabled: true,
    anonymized_at: ANONYMIZED,
    deletion_scheduled_for: null,
    deletion_requested_at: null,
    merged_into_user_id: null,
  });
}

function keysOf(row: object): string[] {
  return Object.keys(row).sort();
}

function hex(value: unknown): string {
  return value instanceof Types.ObjectId ? value.toHexString() : String(value);
}

async function failure(run: () => Promise<unknown>): Promise<unknown> {
  return run().then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

export function describeUserReadIngestCases(
  harness: () => UserReadContractHarness,
): void {
  const port = () => harness().port();
  const oid = (id: string) => new Types.ObjectId(id);

  describe('the conversion ingest member reads (#6466 Part 8)', () => {
    describe('findLivenessById', () => {
      it('answers the six liveness fields of the member asked about, as stored, and no other field', async () => {
        await harness().store(other());
        await harness().store(wanted());

        const row = await port().findLivenessById(oid(WANTED));

        expectPlainRow(row);
        const expectedKeys =
          harness().supportsExplicitNullKeys === false
            ? [
                '_id',
                'deletion_requested_at',
                'deletion_scheduled_for',
                'disabled',
                'merged_into_user_id',
              ]
            : [
                '_id',
                'anonymized_at',
                'deletion_requested_at',
                'deletion_scheduled_for',
                'disabled',
                'merged_into_user_id',
              ];
        expect(keysOf(row as UserLivenessRow)).toEqual(expectedKeys);
        const live = row as UserLivenessRow;
        expect(hex(live._id)).toBe(WANTED);
        expect(live.disabled).toBe(false);
        if (harness().supportsExplicitNullKeys !== false) {
          expect(live.anonymized_at).toBeNull();
        } else {
          expect(live.anonymized_at).toBeUndefined();
        }
        expect(live.deletion_scheduled_for).toEqual(SCHEDULED);
        expect(live.deletion_requested_at).toEqual(REQUESTED);
        expect(live.merged_into_user_id).toBeInstanceOf(Types.ObjectId);
        expect(hex(live.merged_into_user_id)).toBe(KEPT);
      });

      it('answers a member who has none of the liveness fields as _id only', async () => {
        await harness().store(member(WANTED, { market: 'TH' }));

        const row = await port().findLivenessById(oid(WANTED));

        expectPlainRow(row);
        expect(keysOf(row as UserLivenessRow)).toEqual(['_id']);
      });

      it('answers a merge pointer that is not an id raw, as the text it is', async () => {
        if (harness().supportsNonObjectIdMergePointers === false) return;
        await harness().store(
          wanted({ merged_into_user_id: 'closed-account' }),
        );

        const row = await port().findLivenessById(oid(WANTED));

        expectPlainRow(row);
        expect((row as UserLivenessRow).merged_into_user_id).toBe(
          'closed-account',
        );
      });

      it('answers null for a member who is not stored', async () => {
        await harness().store(other());

        await expect(port().findLivenessById(oid(ABSENT))).resolves.toBeNull();
      });
    });

    describe('findMergeLinkById', () => {
      it('answers the id and the merge pointer of the member asked about, and no other field', async () => {
        await harness().store(other());
        await harness().store(wanted());

        const row = await port().findMergeLinkById(oid(WANTED));

        expectPlainRow(row);
        expect(keysOf(row as UserMergeLinkRow)).toEqual([
          '_id',
          'merged_into_user_id',
        ]);
        expect(hex((row as UserMergeLinkRow)._id)).toBe(WANTED);
        expect((row as UserMergeLinkRow).merged_into_user_id).toBeInstanceOf(
          Types.ObjectId,
        );
        expect(hex((row as UserMergeLinkRow).merged_into_user_id)).toBe(KEPT);
      });

      it('answers a merge pointer that is not an id raw: a name, a blank and a number', async () => {
        const answersRaw =
          harness().supportsNonObjectIdMergeLinks ??
          harness().supportsNonObjectIdMergePointers;
        if (answersRaw === false) return;
        for (const pointer of ['closed-account', '', 42]) {
          await harness().reset();
          await harness().store(wanted({ merged_into_user_id: pointer }));

          const row = await port().findMergeLinkById(oid(WANTED));

          expectPlainRow(row);
          expect(keysOf(row as UserMergeLinkRow)).toEqual([
            '_id',
            'merged_into_user_id',
          ]);
          expect((row as UserMergeLinkRow).merged_into_user_id).toBe(pointer);
        }
      });

      it('answers a member who was never merged as _id only', async () => {
        await harness().store(member(WANTED, { market: 'TH' }));

        const row = await port().findMergeLinkById(oid(WANTED));

        expectPlainRow(row);
        expect(keysOf(row as UserMergeLinkRow)).toEqual(['_id']);
      });

      it('answers null for a member who is not stored', async () => {
        await harness().store(other());

        await expect(port().findMergeLinkById(oid(ABSENT))).resolves.toBeNull();
      });
    });

    describe('findConversionOwnerMarketById', () => {
      it('answers the market of the member asked about, and no other field', async () => {
        await harness().store(other());
        await harness().store(wanted());

        const row = await port().findConversionOwnerMarketById(oid(WANTED));

        expectPlainRow(row);
        expect(keysOf(row as UserMarketRow)).toEqual(['_id', 'market']);
        expect(hex((row as UserMarketRow)._id)).toBe(WANTED);
        expect((row as UserMarketRow).market).toBe('VN');
      });

      it('answers a member with no market as _id only, and a null market as null', async () => {
        await harness().store(member(WANTED, {}));
        await harness().store(member(OTHER, { market: null }));

        const none = await port().findConversionOwnerMarketById(oid(WANTED));
        expectPlainRow(none);
        expect(keysOf(none as UserMarketRow)).toEqual(['_id']);

        const nulled = await port().findConversionOwnerMarketById(oid(OTHER));
        expectPlainRow(nulled);
        if (harness().supportsExplicitNullKeys === false) {
          expect(keysOf(nulled as UserMarketRow)).toEqual(['_id']);
          expect((nulled as UserMarketRow).market).toBeUndefined();
        } else {
          expect(keysOf(nulled as UserMarketRow)).toEqual(['_id', 'market']);
          expect((nulled as UserMarketRow).market).toBeNull();
        }
      });

      it('answers null for a member who is not stored', async () => {
        await harness().store(other());

        await expect(
          port().findConversionOwnerMarketById(oid(ABSENT)),
        ).resolves.toBeNull();
      });

      it('answers the same row for the id given as a hex string (#6464 Part K6)', async () => {
        await harness().store(other());
        await harness().store(wanted());

        const fromHex = await port().findConversionOwnerMarketById(WANTED);

        expectPlainRow(fromHex);
        expect(fromHex).toEqual(
          await port().findConversionOwnerMarketById(oid(WANTED)),
        );
        expect(hex((fromHex as UserMarketRow)._id)).toBe(WANTED);
      });

      it('throws for an id that is not an ObjectId, it is not a miss (#6464 Part K6)', async () => {
        await harness().store(wanted());

        await expect(
          port().findConversionOwnerMarketById(NOT_AN_ID),
        ).rejects.toThrow();
      });
    });

    describe('findClaimAttachMemberById', () => {
      it('answers the market, disabled and deletion request of the member asked about, and no other field', async () => {
        await harness().store(other());
        await harness().store(wanted({ disabled: true }));

        const row = await port().findClaimAttachMemberById(WANTED);

        expectPlainRow(row);
        expect(keysOf(row as UserClaimAttachMemberRow)).toEqual([
          '_id',
          'deletion_requested_at',
          'disabled',
          'market',
        ]);
        const subject = row as UserClaimAttachMemberRow;
        expect(hex(subject._id)).toBe(WANTED);
        expect(subject.market).toBe('VN');
        expect(subject.disabled).toBe(true);
        expect(subject.deletion_requested_at).toEqual(REQUESTED);
      });

      it('answers a member with none of those fields as _id only', async () => {
        await harness().store(member(WANTED, {}));

        const row = await port().findClaimAttachMemberById(WANTED);

        expectPlainRow(row);
        expect(keysOf(row as UserClaimAttachMemberRow)).toEqual(['_id']);
      });

      it('answers null for a member who is not stored', async () => {
        await harness().store(other());

        await expect(
          port().findClaimAttachMemberById(ABSENT),
        ).resolves.toBeNull();
      });

      it('throws for an id that is not an ObjectId, it is not a miss', async () => {
        await harness().store(wanted());

        await expect(
          port().findClaimAttachMemberById(NOT_AN_ID),
        ).rejects.toThrow();
      });
    });

    it('none of the four reads writes', async () => {
      const h = harness();
      await h.store(wanted());
      await h.store(other());
      const before = await h.stored();

      await port().findLivenessById(oid(WANTED));
      await port().findMergeLinkById(oid(WANTED));
      await port().findConversionOwnerMarketById(oid(WANTED));
      await port().findClaimAttachMemberById(WANTED);

      expect(await h.stored()).toEqual(before);
    });

    it.each([
      [
        'findLivenessById',
        (p: ReturnType<typeof port>) => p.findLivenessById(oid(WANTED)),
      ],
      [
        'findMergeLinkById',
        (p: ReturnType<typeof port>) => p.findMergeLinkById(oid(WANTED)),
      ],
      [
        'findConversionOwnerMarketById',
        (p: ReturnType<typeof port>) =>
          p.findConversionOwnerMarketById(oid(WANTED)),
      ],
      [
        'findClaimAttachMemberById',
        (p: ReturnType<typeof port>) => p.findClaimAttachMemberById(WANTED),
      ],
    ])(
      'a store failure rejects from %s and never answers null',
      async (_name, read) => {
        const h = harness();
        const caught = await failure(() => read(h.brokenPort()));
        expect(h.isStoreDownError(caught)).toBe(true);
      },
    );
  });
}
