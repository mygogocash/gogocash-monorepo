import { Types } from 'mongoose';

import type { MintLedgerRetentionPort } from './mint-ledger-retention.port';

export interface MintLedgerRetentionContractHarness {
  port(): MintLedgerRetentionPort;
  reset(): Promise<void>;
  seedReservations(rows: readonly Record<string, unknown>[]): Promise<void>;
  seedUsers(rows: readonly Record<string, unknown>[]): Promise<void>;
  reservations(): Promise<Record<string, unknown>[]>;
}

const NOW = new Date('2026-11-22T05:00:00.000Z');
const MEMBER = new Types.ObjectId('6398a1000000000000000001');

export function describeMintLedgerRetentionPortContract(
  name: string,
  harness: () => MintLedgerRetentionContractHarness,
): void {
  describe(`MintLedgerRetentionPort contract: ${name}`, () => {
    let h: MintLedgerRetentionContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('findDueReservations limits to the committed window', async () => {
      await h.seedReservations([
        {
          _id: 'due',
          status: 'committed',
          user_id: MEMBER,
          offer_id: 1,
          created_at: NOW,
          expires_at: new Date(NOW.getTime() + 60_000),
        },
        {
          _id: 'late',
          status: 'committed',
          user_id: MEMBER,
          offer_id: 2,
          created_at: NOW,
          expires_at: new Date(NOW.getTime() + 10 * 24 * 60 * 60 * 1000),
        },
      ]);
      const rows = await h.port().findDueReservations({
        now: NOW,
        windowEnd: new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000),
        limit: 10,
      });
      expect(rows.map((row) => row._id)).toEqual(['due']);
    });

    it('findLiveMembers keeps only members who are not erased', async () => {
      await h.seedUsers([
        { _id: MEMBER, anonymized_at: null, deletion_requested_at: null },
        {
          _id: new Types.ObjectId('6398a1000000000000000003'),
          anonymized_at: NOW,
          deletion_requested_at: null,
        },
      ]);
      const rows = await h.port().findLiveMembers([MEMBER]);
      expect(rows).toHaveLength(1);
      expect(String(rows[0]._id)).toBe(String(MEMBER));
    });

    it('extendReservationExpiry never lowers expires_at', async () => {
      const later = new Date(NOW.getTime() + 120_000);
      await h.seedReservations([
        {
          _id: 'r1',
          status: 'committed',
          user_id: MEMBER,
          offer_id: 1,
          created_at: NOW,
          expires_at: later,
        },
      ]);
      await h
        .port()
        .extendReservationExpiry('r1', new Date(NOW.getTime() + 60_000));
      const row = (await h.reservations())[0];
      expect(new Date(String(row.expires_at)).getTime()).toBe(later.getTime());
    });
  });
}
