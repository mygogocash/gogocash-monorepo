import { Types } from 'mongoose';

import type { DailyCheckinMemberPort } from './daily-checkin-member.port';

/**
 * The contract every `DailyCheckinMemberPort` adapter keeps (#6403 Part 8r).
 * The MongoDB adapter runs it on a real replica set and over the in-memory
 * stand-in, so the two cannot drift.
 */
export interface DailyCheckinMemberContractHarness {
  /** A port over the member store the suite empties before each test. */
  port(): DailyCheckinMemberPort;
  /** Empties the member store. */
  reset(): Promise<void>;
  /** Writes one member document exactly as given, outside the port. */
  storeMember(row: Record<string, unknown>): Promise<void>;
  /** A port whose store fails every read. */
  brokenPort(): DailyCheckinMemberPort;
}

export function describeDailyCheckinMemberPortContract(
  name: string,
  harness: () => DailyCheckinMemberContractHarness,
): void {
  describe(`DailyCheckinMemberPort contract: ${name}`, () => {
    let h: DailyCheckinMemberContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    it('answers true for a stored member, read by its id', async () => {
      await h.storeMember({ _id: other, market: 'TH' });
      await h.storeMember({
        _id: member,
        market: 'TH',
        username: 'contract-member',
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      await expect(h.port().memberExists(member)).resolves.toBe(true);
    });

    it('answers false for an id no member holds, while other members are stored', async () => {
      await h.storeMember({ _id: other, market: 'TH' });
      await h.storeMember({ _id: new Types.ObjectId(), market: 'VN' });
      await expect(h.port().memberExists(member)).resolves.toBe(false);
    });

    it('answers false on an empty member store', async () => {
      await expect(h.port().memberExists(member)).resolves.toBe(false);
    });

    it('answers true whatever the member’s status: disabled, anonymized, or scheduled for deletion', async () => {
      await h.storeMember({
        _id: member,
        disabled: true,
        anonymized_at: new Date('2026-11-02T00:00:00.000Z'),
        deletion_requested_at: new Date('2026-11-01T00:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-12-01T00:00:00.000Z'),
      });
      await expect(h.port().memberExists(member)).resolves.toBe(true);
    });

    it('answers true for a member document that holds nothing but its _id', async () => {
      await h.storeMember({ _id: member });
      await expect(h.port().memberExists(member)).resolves.toBe(true);
    });

    it('rejects when the store fails, and never answers false', async () => {
      await h.storeMember({ _id: member, market: 'TH' });
      await expect(h.brokenPort().memberExists(member)).rejects.toThrow();
      await expect(h.brokenPort().memberExists(other)).rejects.toThrow();
    });
  });
}
