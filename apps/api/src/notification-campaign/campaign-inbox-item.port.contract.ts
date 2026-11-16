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
  /** Every stored row, read outside the port, with its `created_at`. */
  storedWithTime(): Promise<
    Array<{
      user_id: Types.ObjectId;
      campaign_id: Types.ObjectId;
      created_at: Date;
    }>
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

    describe('the feed page (#6400 Part 9)', () => {
      const ids = [1, 2, 3, 4, 5, 6].map(
        (n) => new Types.ObjectId(`66b00000000000000000000${n}`),
      );
      const campaigns = ids.map(() => new Types.ObjectId());
      // Newest first the feed is: 6 and 5 (one instant, _id breaks the tie),
      // then 4, 3, 2, 1. Row 7 belongs to another member and is the newest.
      const seed = async () => {
        const created = [at(1), at(2), at(3), at(4), at(8), at(8)];
        for (const [i, id] of ids.entries()) {
          await h.store({
            _id: id,
            user_id: member,
            campaign_id: campaigns[i],
            created_at: created[i],
          });
        }
        await h.store({
          user_id: other,
          campaign_id: campaigns[0],
          created_at: at(20),
        });
      };
      const page = async (
        query: Partial<{
          after: { createdAt: Date; id: Types.ObjectId } | null;
          deliveredAfter: Date | null;
          limit: number;
        }> = {},
      ) =>
        (
          await h.port().listFeedPage(member, {
            after: null,
            deliveredAfter: null,
            limit: 50,
            ...query,
          })
        ).map((row) => String(row._id));
      const order = [ids[5], ids[4], ids[3], ids[2], ids[1], ids[0]].map(
        String,
      );

      it('reads only this member, newest first with the _id breaking a tie, as plain whole rows', async () => {
        await seed();

        const rows = await h.port().listFeedPage(member, {
          after: null,
          deliveredAfter: null,
          limit: 50,
        });

        expectPlainRow(rows);
        expect(rows.map((row) => String(row._id))).toEqual(order);
        expect(rows[0]).toEqual({
          _id: ids[5],
          user_id: member,
          campaign_id: campaigns[5],
          created_at: at(8),
        });
      });

      it('gives [] to a member with no rows, and to a page past the end', async () => {
        await seed();
        await expect(
          h.port().listFeedPage(new Types.ObjectId(), {
            after: null,
            deliveredAfter: null,
            limit: 50,
          }),
        ).resolves.toEqual([]);
        expect(await page({ after: { createdAt: at(1), id: ids[0] } })).toEqual(
          [],
        );
      });

      it('returns at most the limit, the newest rows', async () => {
        await seed();
        expect(await page({ limit: 2 })).toEqual(order.slice(0, 2));
        expect(await page({ limit: 1 })).toEqual(order.slice(0, 1));
        expect(await page({ limit: 6 })).toEqual(order);
      });

      it('pages on the place the last page ended on, with no row twice or missed, across a tie at the boundary', async () => {
        await seed();
        const seen: string[] = [];
        let after: { createdAt: Date; id: Types.ObjectId } | null = null;
        for (let round = 0; round < 6; round += 1) {
          const rows = await h
            .port()
            .listFeedPage(member, { after, deliveredAfter: null, limit: 1 });
          if (rows.length === 0) break;
          seen.push(String(rows[0]._id));
          after = { createdAt: rows[0].created_at, id: rows[0]._id };
        }
        expect(seen).toEqual(order);
      });

      it('after keeps strictly older rows: the same instant only with a smaller _id', async () => {
        await seed();
        expect(await page({ after: { createdAt: at(8), id: ids[5] } })).toEqual(
          order.slice(1),
        );
        expect(await page({ after: { createdAt: at(8), id: ids[4] } })).toEqual(
          order.slice(2),
        );
        expect(await page({ after: { createdAt: at(3), id: ids[2] } })).toEqual(
          order.slice(4),
        );
      });

      it('deliveredAfter keeps rows strictly later, with or without after', async () => {
        await seed();
        expect(await page({ deliveredAfter: at(3) })).toEqual(
          order.slice(0, 3),
        );
        expect(await page({ deliveredAfter: at(8) })).toEqual([]);
        expect(
          await page({
            deliveredAfter: at(2),
            after: { createdAt: at(8), id: ids[4] },
          }),
        ).toEqual([order[2], order[3]]);
      });
    });

    describe('one item of a member (#6400 Part 9)', () => {
      it('finds the member own row for the campaign as a plain whole row', async () => {
        const campaign = new Types.ObjectId();
        const id = new Types.ObjectId();
        await h.store({
          _id: id,
          user_id: member,
          campaign_id: campaign,
          created_at: at(3),
        });
        await h.store({
          user_id: member,
          campaign_id: new Types.ObjectId(),
          created_at: at(4),
        });

        const row = await h.port().findForMemberAndCampaign(member, campaign);

        expectPlainRow(row);
        expect(row).toEqual({
          _id: id,
          user_id: member,
          campaign_id: campaign,
          created_at: at(3),
        });
      });

      it('gives null for another member row of the same campaign, and for an unknown campaign', async () => {
        const campaign = new Types.ObjectId();
        await h.store({
          user_id: other,
          campaign_id: campaign,
          created_at: at(3),
        });

        await expect(
          h.port().findForMemberAndCampaign(member, campaign),
        ).resolves.toBeNull();
        await expect(
          h.port().findForMemberAndCampaign(other, new Types.ObjectId()),
        ).resolves.toBeNull();
      });
    });

    describe('the delivery (#6400 Part 9)', () => {
      const members = (n: number) =>
        Array.from({ length: n }, () => new Types.ObjectId());
      const keyOf = (row: {
        user_id: Types.ObjectId;
        campaign_id: Types.ObjectId;
      }) => `${row.campaign_id}:${row.user_id}`;

      beforeEach(async () => {
        await h.port().ensureIndexes();
      });

      it('writes one item per new member at the given instant, answers how many, and leaves other rows alone', async () => {
        const campaign = new Types.ObjectId();
        const [a, b, c] = members(3);
        await h.store({
          user_id: other,
          campaign_id: campaign,
          created_at: at(1),
        });

        await expect(
          h.port().deliver(campaign, [a, b, c], at(5)),
        ).resolves.toBe(3);

        const rows = await h.storedWithTime();
        expect(rows).toHaveLength(4);
        expect(
          rows
            .filter((row) => String(row.user_id) !== String(other))
            .map((row) => [keyOf(row), row.created_at]),
        ).toEqual(
          expect.arrayContaining(
            [a, b, c].map((user) => [`${campaign}:${user}`, at(5)]),
          ),
        );
        expect(
          rows.find((row) => String(row.user_id) === String(other))?.created_at,
        ).toEqual(at(1));
        await expect(h.port().listForMember(a)).resolves.toHaveLength(1);
      });

      it('writes nothing the second time, answers 0, and keeps each original created_at', async () => {
        const campaign = new Types.ObjectId();
        const batch = members(4);

        await expect(h.port().deliver(campaign, batch, at(5))).resolves.toBe(4);
        await expect(h.port().deliver(campaign, batch, at(9))).resolves.toBe(0);

        const rows = await h.storedWithTime();
        expect(rows).toHaveLength(4);
        expect(
          rows.every((row) => row.created_at.getTime() === at(5).getTime()),
        ).toBe(true);
      });

      it('writes exactly the new rows of a batch that mixes new and already delivered members', async () => {
        const campaign = new Types.ObjectId();
        const [old1, old2, fresh1, fresh2, fresh3] = members(5);
        await h.port().deliver(campaign, [old1, old2], at(2));

        await expect(
          h
            .port()
            .deliver(campaign, [fresh1, old1, fresh2, old2, fresh3], at(7)),
        ).resolves.toBe(3);

        const rows = await h.storedWithTime();
        expect(rows).toHaveLength(5);
        const timeOf = (user: Types.ObjectId) =>
          rows.find((row) => String(row.user_id) === String(user))?.created_at;
        expect(timeOf(old1)).toEqual(at(2));
        expect(timeOf(old2)).toEqual(at(2));
        expect(timeOf(fresh1)).toEqual(at(7));
        expect(timeOf(fresh3)).toEqual(at(7));
      });

      it('gives a member listed twice in one batch one item, and counts it once', async () => {
        const campaign = new Types.ObjectId();
        const [a, b] = members(2);

        await expect(
          h.port().deliver(campaign, [a, b, a, a], at(5)),
        ).resolves.toBe(2);

        expect(await h.stored()).toHaveLength(2);
      });

      it('keeps one item per campaign for a member, and a member in two campaigns has two', async () => {
        const [a] = members(1);
        const first = new Types.ObjectId();
        const second = new Types.ObjectId();

        await expect(h.port().deliver(first, [a], at(1))).resolves.toBe(1);
        await expect(h.port().deliver(second, [a], at(2))).resolves.toBe(1);
        await expect(h.port().deliver(first, [a], at(3))).resolves.toBe(0);

        expect(await h.stored()).toHaveLength(2);
      });

      it('writes nothing for an empty batch, and answers 0', async () => {
        await expect(
          h.port().deliver(new Types.ObjectId(), [], at(5)),
        ).resolves.toBe(0);
        expect(await h.stored()).toEqual([]);
      });

      it('ends with one item per member and campaign when drains deliver the same batch at once, none fails, and the counts add up', async () => {
        for (let round = 0; round < 8; round += 1) {
          const campaign = new Types.ObjectId();
          const batch = members(60);
          const settled = await Promise.allSettled([
            h.port().deliver(campaign, batch, at(5)),
            h.port().deliver(campaign, [...batch].reverse(), at(6)),
            h.port().deliver(campaign, batch.slice(10, 50), at(7)),
          ]);

          expect(settled.map((outcome) => outcome.status)).toEqual([
            'fulfilled',
            'fulfilled',
            'fulfilled',
          ]);
          const counts = settled.map((outcome) =>
            outcome.status === 'fulfilled' ? outcome.value : 0,
          );
          const rows = (await h.storedWithTime()).filter(
            (row) => String(row.campaign_id) === String(campaign),
          );
          expect(rows).toHaveLength(60);
          expect(new Set(rows.map(keyOf)).size).toBe(60);
          expect(counts.reduce((sum, n) => sum + n, 0)).toBe(60);
        }
      });
    });

    describe('ensureIndexes (#6400 Part 9)', () => {
      it('is safe to call again and at once, and delivery is exactly-once after it', async () => {
        await Promise.all([
          h.port().ensureIndexes(),
          h.port().ensureIndexes(),
          h.port().ensureIndexes(),
        ]);
        await h.port().ensureIndexes();

        const campaign = new Types.ObjectId();
        const batch = [new Types.ObjectId()];
        await h.port().deliver(campaign, batch, at(1));
        await h.port().deliver(campaign, batch, at(2));
        expect(await h.stored()).toHaveLength(1);
      });
    });

    it('throws on a database failure, for a read, a feed page, a single read and an erasure', async () => {
      await expect(h.brokenPort().listForMember(member)).rejects.toThrow();
      await expect(
        h.brokenPort().listFeedPage(member, {
          after: null,
          deliveredAfter: null,
          limit: 5,
        }),
      ).rejects.toThrow();
      await expect(
        h.brokenPort().findForMemberAndCampaign(member, new Types.ObjectId()),
      ).rejects.toThrow();
      await expect(
        h.brokenPort().deliver(new Types.ObjectId(), [member], at(1)),
      ).rejects.toThrow();
      await expect(h.brokenPort().ensureIndexes()).rejects.toThrow();
      await expect(h.brokenPort().deleteForMember(member)).rejects.toThrow();
    });
  });
}
