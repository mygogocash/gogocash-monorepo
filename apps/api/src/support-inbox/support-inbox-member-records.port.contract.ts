import { Types } from 'mongoose';

import type { SupportInboxMemberRecordsPort } from './support-inbox-member-records.port';

/**
 * The contract every `SupportInboxMemberRecordsPort` adapter keeps (#6468
 * Part 10b). The MongoDB adapter runs it now, on a fake store in CI and on a
 * real replica set; a later adapter runs the same suite. Data is synthetic.
 *
 * The harness writes records outside the port, with chosen ids, exactly as
 * given: a field left `undefined` is never stored, and an id given as a
 * `{ id }` is stored as an id. Each record also stores a note that no method
 * may answer, so a read that widened shows.
 *
 * What it pins, clause by clause. A decoy differs from the wanted record in
 * that clause alone and is stored first with the smaller id, so a read that
 * lost the clause lands on it:
 * - the two card reads: the record's id and its owner (a record of another
 *   member is `null`, as one that is not there), the card fields as stored
 *   and nothing else;
 * - `findLatestConversion`: the member, the conversion time first and the
 *   creation time on a tie, a time stored as a date above one stored as
 *   text and a missing time last, the two fields only, and the link forms
 *   (an id; text, sent as the text, even when it spells an id);
 * - `countOpenClaims`: the member and the two open statuses (not the legacy
 *   `investigating`, not a settled claim), and the link forms;
 * - `listMembersWithOpenDisputes`: the members asked, the three open
 *   statuses, one entry per open claim;
 * - a store failure: every method rejects.
 */
export interface SupportInboxMemberRecordsContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportInboxMemberRecordsPort;
  /** Empties the three collections. */
  reset(): Promise<void>;
  /** Writes one missing-order claim exactly as given, outside the port. */
  storeClaim(row: StoredMemberRecordFixture): Promise<void>;
  /** Writes one withdrawal exactly as given, outside the port. */
  storeWithdrawal(row: StoredMemberRecordFixture): Promise<void>;
  /** Writes one conversion exactly as given, outside the port. */
  storeConversion(row: StoredMemberRecordFixture): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): SupportInboxMemberRecordsPort;
}

/**
 * A claim, withdrawal or conversion as stored; `undefined` leaves a field
 * out of the stored row, and `{ id }` stores an ObjectId.
 */
export type StoredMemberRecordFixture = {
  _id: string;
  user_id?: unknown;
  note?: string;
  status?: unknown;
  currency?: unknown;
  purchase_date?: unknown;
  createdAt?: unknown;
  offer_snapshot?: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
};

const MEMBER = (n: number): string =>
  `65b0000000000000000000${String(n).padStart(2, '0')}`;
const RECORD = (n: number): string =>
  `65c0000000000000000000${String(n).padStart(2, '0')}`;
const oid = (hex: string) => new Types.ObjectId(hex);
const T = (iso: string) => new Date(iso);

/**
 * A record of member `owner`, with the note no method answers. A `user_id`
 * in `fields` stores that value instead of the owner's id.
 */
function record(
  n: number,
  owner: number,
  fields: Omit<StoredMemberRecordFixture, '_id'> = {},
): StoredMemberRecordFixture {
  return {
    _id: RECORD(n),
    user_id: { id: MEMBER(owner) },
    note: `contract-record-${n}`,
    ...fields,
  };
}

const own = (recordN: number, memberN: number) => ({
  recordId: oid(RECORD(recordN)),
  memberId: oid(MEMBER(memberN)),
});

export function describeSupportInboxMemberRecordsPortContract(
  label: string,
  makeHarness: () => SupportInboxMemberRecordsContractHarness,
): void {
  describe(`SupportInboxMemberRecordsPort contract (${label})`, () => {
    let h: SupportInboxMemberRecordsContractHarness;

    beforeAll(() => {
      h = makeHarness();
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('findOwnClaimCard', () => {
      it('answers the claim with that id and that owner, with the five card fields as stored and nothing else', async () => {
        await h.storeClaim(
          record(1, 1, {
            status: 'approved',
            currency: 'USD',
            createdAt: T('2026-01-01T00:00:00.000Z'),
          }),
        );
        await h.storeClaim(
          record(2, 1, {
            status: 'pending',
            currency: 'THB',
            purchase_date: T('2026-10-01T02:00:00.000Z'),
            createdAt: T('2026-10-02T03:00:00.000Z'),
            offer_snapshot: { name: 'Contract Shop', code: 'offer-1' },
          }),
        );

        await expect(h.port().findOwnClaimCard(own(2, 1))).resolves.toEqual({
          status: 'pending',
          currency: 'THB',
          purchase_date: T('2026-10-01T02:00:00.000Z'),
          createdAt: T('2026-10-02T03:00:00.000Z'),
          offer_snapshot: { name: 'Contract Shop' },
        });
      });

      it('answers null for a claim another member owns, and for a claim that is not there', async () => {
        await h.storeClaim(record(1, 2, { status: 'pending' }));
        await h.storeClaim(record(2, 1, { status: 'pending' }));

        const port = h.port();
        await expect(port.findOwnClaimCard(own(1, 1))).resolves.toBeNull();
        await expect(port.findOwnClaimCard(own(9, 1))).resolves.toBeNull();
        await expect(port.findOwnClaimCard(own(1, 2))).resolves.toEqual({
          status: 'pending',
        });
      });

      it('answers a field of another type as stored, and no shop name when the snapshot stores none', async () => {
        await h.storeClaim(
          record(1, 1, {
            status: 7,
            currency: null,
            purchase_date: '2026-10-01',
            offer_snapshot: { code: 'offer-2' },
          }),
        );
        await h.storeClaim(record(2, 1, { status: 'pending' }));

        const port = h.port();
        await expect(port.findOwnClaimCard(own(1, 1))).resolves.toEqual({
          status: 7,
          currency: null,
          purchase_date: '2026-10-01',
          offer_snapshot: {},
        });
        await expect(port.findOwnClaimCard(own(2, 1))).resolves.toEqual({
          status: 'pending',
        });
      });
    });

    describe('findOwnWithdrawalCard', () => {
      it('answers the withdrawal with that id and that owner, with the three card fields as stored and nothing else', async () => {
        await h.storeWithdrawal(
          record(1, 1, { status: 'rejected', currency: 'USD' }),
        );
        await h.storeWithdrawal(
          record(2, 1, {
            status: 'pending',
            currency: 'THB',
            createdAt: T('2026-10-02T03:00:00.000Z'),
            purchase_date: T('2026-10-01T02:00:00.000Z'),
          }),
        );

        await expect(
          h.port().findOwnWithdrawalCard(own(2, 1)),
        ).resolves.toEqual({
          status: 'pending',
          currency: 'THB',
          createdAt: T('2026-10-02T03:00:00.000Z'),
        });
      });

      it('answers null for a withdrawal another member owns, and for a withdrawal that is not there', async () => {
        await h.storeWithdrawal(record(1, 2, { status: 'pending' }));
        await h.storeWithdrawal(record(2, 1, { status: 'pending' }));

        const port = h.port();
        await expect(port.findOwnWithdrawalCard(own(1, 1))).resolves.toBeNull();
        await expect(port.findOwnWithdrawalCard(own(9, 1))).resolves.toBeNull();
        await expect(port.findOwnWithdrawalCard(own(1, 2))).resolves.toEqual({
          status: 'pending',
        });
      });

      it('reads withdrawals, never claims with the same id', async () => {
        await h.storeClaim(record(1, 1, { status: 'pending' }));

        await expect(
          h.port().findOwnWithdrawalCard(own(1, 1)),
        ).resolves.toBeNull();
        await expect(h.port().findOwnClaimCard(own(1, 1))).resolves.toEqual({
          status: 'pending',
        });
      });
    });

    describe('findLatestConversion', () => {
      it('answers the newest conversion of that member only: the latest conversion time, then the latest creation time', async () => {
        await h.storeConversion(
          record(1, 2, {
            conversion_status: 'paid',
            datetime_conversion: T('2026-11-30T00:00:00.000Z'),
            createdAt: T('2026-11-30T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(2, 1, {
            conversion_status: 'approved',
            datetime_conversion: T('2026-11-01T00:00:00.000Z'),
            createdAt: T('2026-11-01T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(3, 1, {
            conversion_status: 'pending',
            datetime_conversion: T('2026-11-02T00:00:00.000Z'),
            createdAt: T('2026-11-02T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(4, 1, {
            conversion_status: 'rejected',
            datetime_conversion: T('2026-11-02T00:00:00.000Z'),
            createdAt: T('2026-11-03T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(5, 1, {
            conversion_status: 'paid',
            datetime_conversion: T('2026-10-01T00:00:00.000Z'),
            createdAt: T('2026-12-01T00:00:00.000Z'),
          }),
        );

        await expect(
          h.port().findLatestConversion(oid(MEMBER(1))),
        ).resolves.toEqual({
          conversion_status: 'rejected',
          datetime_conversion: T('2026-11-02T00:00:00.000Z'),
        });
      });

      it('sorts a conversion time stored as a date above one stored as text, and a conversion without one last', async () => {
        await h.storeConversion(
          record(1, 1, {
            conversion_status: 'none',
            createdAt: T('2026-12-01T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(2, 1, {
            conversion_status: 'text',
            datetime_conversion: '2026-12-01T00:00:00.000Z',
          }),
        );
        await h.storeConversion(
          record(3, 1, {
            conversion_status: 'date',
            datetime_conversion: T('2020-01-01T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(4, 2, {
            conversion_status: 'text',
            datetime_conversion: '2026-01-01',
          }),
        );
        await h.storeConversion(
          record(5, 2, { createdAt: T('2026-01-01T00:00:00.000Z') }),
        );

        const port = h.port();
        await expect(
          port.findLatestConversion(oid(MEMBER(1))),
        ).resolves.toEqual({
          conversion_status: 'date',
          datetime_conversion: T('2020-01-01T00:00:00.000Z'),
        });
        await expect(
          port.findLatestConversion(oid(MEMBER(2))),
        ).resolves.toEqual({
          conversion_status: 'text',
          datetime_conversion: '2026-01-01',
        });
      });

      it('answers null for a member with no conversion, and a conversion that stores neither field as an empty row', async () => {
        await h.storeConversion(record(1, 2, { conversion_status: 'paid' }));
        await h.storeConversion(
          record(2, 3, { createdAt: T('2026-01-01T00:00:00.000Z') }),
        );

        const port = h.port();
        await expect(
          port.findLatestConversion(oid(MEMBER(1))),
        ).resolves.toBeNull();
        await expect(
          port.findLatestConversion(oid(MEMBER(3))),
        ).resolves.toEqual({});
      });

      it('sends a link stored as text as the text: it reads a conversion that stores the same text, never the id the text spells', async () => {
        await h.storeConversion(
          record(1, 1, {
            conversion_status: 'approved',
            datetime_conversion: T('2026-11-01T00:00:00.000Z'),
          }),
        );
        await h.storeConversion(
          record(2, 2, {
            user_id: 'legacy-member-text',
            conversion_status: 'paid',
          }),
        );
        await h.storeConversion(
          record(3, 2, {
            user_id: MEMBER(3),
            conversion_status: 'stored-as-text',
          }),
        );

        const port = h.port();
        await expect(
          port.findLatestConversion('legacy-member-text'),
        ).resolves.toEqual({ conversion_status: 'paid' });
        await expect(port.findLatestConversion(MEMBER(3))).resolves.toEqual({
          conversion_status: 'stored-as-text',
        });
        await expect(port.findLatestConversion(MEMBER(1))).resolves.toBeNull();
        await expect(
          port.findLatestConversion(oid(MEMBER(3))),
        ).resolves.toBeNull();
      });
    });

    describe('countOpenClaims', () => {
      it('counts that member pending and under-review claims only', async () => {
        await h.storeClaim(record(1, 2, { status: 'pending' }));
        await h.storeClaim(record(2, 2, { status: 'under_review' }));
        await h.storeClaim(record(3, 1, { status: 'pending' }));
        await h.storeClaim(record(4, 1, { status: 'under_review' }));
        await h.storeClaim(record(5, 1, { status: 'investigating' }));
        await h.storeClaim(record(6, 1, { status: 'approved' }));
        await h.storeClaim(record(7, 1, { status: 'rejected' }));
        await h.storeClaim(record(8, 1, { status: 'pending' }));
        await h.storeClaim(record(9, 1));
        await h.storeWithdrawal(record(10, 1, { status: 'pending' }));

        const port = h.port();
        await expect(port.countOpenClaims(oid(MEMBER(1)))).resolves.toBe(3);
        await expect(port.countOpenClaims(oid(MEMBER(3)))).resolves.toBe(0);
      });

      it('sends a link stored as text as the text: it counts claims that store the same text, never the id the text spells', async () => {
        await h.storeClaim(record(1, 1, { status: 'pending' }));
        await h.storeClaim(
          record(2, 2, { user_id: 'legacy-member-text', status: 'pending' }),
        );
        await h.storeClaim(
          record(3, 2, { user_id: 'legacy-member-text', status: 'approved' }),
        );
        await h.storeClaim(
          record(4, 2, { user_id: MEMBER(3), status: 'under_review' }),
        );

        const port = h.port();
        await expect(port.countOpenClaims('legacy-member-text')).resolves.toBe(
          1,
        );
        await expect(port.countOpenClaims(MEMBER(3))).resolves.toBe(1);
        await expect(port.countOpenClaims(MEMBER(1))).resolves.toBe(0);
        await expect(port.countOpenClaims(oid(MEMBER(3)))).resolves.toBe(0);
      });
    });

    describe('listMembersWithOpenDisputes', () => {
      it('answers the member of each pending, under-review or investigating claim, for the members asked only', async () => {
        await h.storeClaim(record(1, 4, { status: 'pending' }));
        await h.storeClaim(record(2, 1, { status: 'pending' }));
        await h.storeClaim(record(3, 1, { status: 'investigating' }));
        await h.storeClaim(record(4, 2, { status: 'under_review' }));
        await h.storeClaim(record(5, 3, { status: 'approved' }));
        await h.storeClaim(record(6, 3, { status: 'rejected' }));
        await h.storeClaim(record(7, 3));
        await h.storeWithdrawal(record(8, 3, { status: 'pending' }));

        const answer = await h
          .port()
          .listMembersWithOpenDisputes([
            oid(MEMBER(1)),
            oid(MEMBER(2)),
            oid(MEMBER(3)),
          ]);
        expect([...answer].sort()).toEqual([MEMBER(1), MEMBER(1), MEMBER(2)]);
      });

      it('answers an empty list when no member is asked, or none of them has an open claim', async () => {
        await h.storeClaim(record(1, 1, { status: 'pending' }));
        await h.storeClaim(record(2, 2, { status: 'approved' }));

        const port = h.port();
        await expect(port.listMembersWithOpenDisputes([])).resolves.toEqual([]);
        await expect(
          port.listMembersWithOpenDisputes([oid(MEMBER(2)), oid(MEMBER(3))]),
        ).resolves.toEqual([]);
      });
    });

    describe('a store failure', () => {
      it('rejects every method, and none answers null, zero or an empty list in its place', async () => {
        const port = h.brokenPort();
        const member = oid(MEMBER(1));

        await expect(port.findOwnClaimCard(own(1, 1))).rejects.toBeDefined();
        await expect(
          port.findOwnWithdrawalCard(own(1, 1)),
        ).rejects.toBeDefined();
        await expect(port.findLatestConversion(member)).rejects.toBeDefined();
        await expect(port.countOpenClaims(member)).rejects.toBeDefined();
        await expect(
          port.listMembersWithOpenDisputes([member]),
        ).rejects.toBeDefined();
      });
    });
  });
}
