import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { CampaignInboxItemPort } from './campaign-inbox-item.port';

/**
 * The contract every `CampaignInboxItemPort` adapter keeps (#6400 Part 7).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 */
export interface CampaignInboxItemContractHarness {
  port(): CampaignInboxItemPort;
  /** Empties the rows. The storage stays. */
  reset(): Promise<void>;
  /** Writes one item exactly as given, outside the port. */
  store(item: {
    _id?: Types.ObjectId;
    user_id: Types.ObjectId;
    campaign_id: Types.ObjectId;
    created_at: Date;
  }): Promise<void>;
  /** Every stored row, read outside the port, as `{ user_id, campaign_id }`. */
  stored(): Promise<
    Array<{ user_id: Types.ObjectId; campaign_id: Types.ObjectId }>
  >;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CampaignInboxItemPort;
}

const at = (n: number) => new Date(Date.UTC(2026, 8, n));

export function describeCampaignInboxItemPortContract(
  name: string,
  harness: () => CampaignInboxItemContractHarness,
): void {
  describe(`CampaignInboxItemPort contract: ${name}`, () => {
    let h: CampaignInboxItemContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    it('lists nothing and deletes nothing for a member with no rows', async () => {
      await h.store({
        user_id: other,
        campaign_id: new Types.ObjectId(),
        created_at: at(1),
      });
      await expect(h.port().listForMember(member)).resolves.toEqual([]);
      await expect(h.port().deleteForMember(member)).resolves.toBe(0);
      expect(await h.stored()).toHaveLength(1);
    });

    it('lists only this member, newest first with the _id breaking a tie, as plain { _id, campaign_id, created_at }', async () => {
      const [c1, c2, c3, c4] = [1, 2, 3, 4].map(() => new Types.ObjectId());
      const [i1, i2, i3] = [1, 2, 3].map(
        (n) => new Types.ObjectId(`66a00000000000000000000${n}`),
      );
      await h.store({
        _id: i1,
        user_id: member,
        campaign_id: c1,
        created_at: at(1),
      });
      await h.store({
        _id: i2,
        user_id: member,
        campaign_id: c2,
        created_at: at(5),
      });
      await h.store({
        _id: i3,
        user_id: member,
        campaign_id: c3,
        created_at: at(5),
      });
      await h.store({ user_id: other, campaign_id: c4, created_at: at(9) });

      const rows = await h.port().listForMember(member);

      expectPlainRow(rows);
      expect(rows).toEqual([
        { _id: i3, campaign_id: c3, created_at: at(5) },
        { _id: i2, campaign_id: c2, created_at: at(5) },
        { _id: i1, campaign_id: c1, created_at: at(1) },
      ]);
      expect(Object.keys(rows[0]).sort()).toEqual([
        '_id',
        'campaign_id',
        'created_at',
      ]);
    });

    it('deletes every row of the member, answers the count, and keeps the other member rows', async () => {
      const kept = new Types.ObjectId();
      for (const n of [1, 2, 3]) {
        await h.store({
          user_id: member,
          campaign_id: new Types.ObjectId(),
          created_at: at(n),
        });
      }
      await h.store({ user_id: other, campaign_id: kept, created_at: at(1) });

      await expect(h.port().deleteForMember(member)).resolves.toBe(3);

      expect(await h.stored()).toEqual([{ user_id: other, campaign_id: kept }]);
      await expect(h.port().deleteForMember(member)).resolves.toBe(0);
      await expect(h.port().listForMember(other)).resolves.toHaveLength(1);
    });

    it('an erasure given no id (undefined or null, which the type forbids) removes no member rows', async () => {
      await h.store({
        user_id: member,
        campaign_id: new Types.ObjectId(),
        created_at: at(1),
      });
      await h.store({
        user_id: other,
        campaign_id: new Types.ObjectId(),
        created_at: at(1),
      });

      // An adapter may refuse or may match nothing. It must never read a
      // missing id as "every member".
      for (const missing of [undefined, null]) {
        const outcome = await h
          .port()
          .deleteForMember(missing as never)
          .then(
            (count) => count,
            () => 'refused' as const,
          );
        expect(['refused', 0]).toContain(outcome);
      }

      expect(await h.stored()).toHaveLength(2);
    });

    it('throws on a database failure, for a read and for an erasure', async () => {
      await expect(h.brokenPort().listForMember(member)).rejects.toThrow();
      await expect(h.brokenPort().deleteForMember(member)).rejects.toThrow();
    });
  });
}
