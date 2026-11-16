import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationCampaignPort } from './notification-campaign.port';

/**
 * The contract every `NotificationCampaignPort` adapter keeps (#6400 Part 7).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 */
export interface NotificationCampaignContractHarness {
  port(): NotificationCampaignPort;
  /** Empties the rows. The storage stays. */
  reset(): Promise<void>;
  /** Writes one campaign exactly as given (any fields), outside the port. */
  store(
    campaign: Record<string, unknown> & { _id: Types.ObjectId },
  ): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): NotificationCampaignPort;
}

const sortedByKey = <T extends { _id: Types.ObjectId }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

export function describeNotificationCampaignPortContract(
  name: string,
  harness: () => NotificationCampaignContractHarness,
): void {
  describe(`NotificationCampaignPort contract: ${name}`, () => {
    let h: NotificationCampaignContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists nothing for no ids, and for ids with no campaign', async () => {
      await h.store({ _id: new Types.ObjectId(), category: 'service' });
      await expect(h.port().listCopyByIds([])).resolves.toEqual([]);
      await expect(
        h.port().listCopyByIds([new Types.ObjectId()]),
      ).resolves.toEqual([]);
    });

    it('lists only the asked campaigns as plain { _id, category, copy }, with no operator field', async () => {
      const [a, b, c] = [1, 2, 3].map(
        (n) => new Types.ObjectId(`65f00000000000000000000${n}`),
      );
      const copy = {
        en: { title: 'New shops', body: 'Look.', cta_label: 'Go' },
      };
      await h.store({
        _id: a,
        name: 'internal',
        category: 'service',
        copy,
        status: 'sent',
        approved_by: 'admin-2',
        retract_reason: 'staff note',
      });
      await h.store({
        _id: b,
        category: 'promotional',
        copy: { en: { title: 'B', body: 'b' } },
      });
      await h.store({ _id: c, category: 'service', copy });

      const rows = await h.port().listCopyByIds([a, b, new Types.ObjectId()]);

      expectPlainRow(rows);
      expect(sortedByKey(rows)).toEqual([
        { _id: a, category: 'service', copy },
        {
          _id: b,
          category: 'promotional',
          copy: { en: { title: 'B', body: 'b' } },
        },
      ]);
    });

    it('leaves out a field the stored campaign lacks, as the old read did', async () => {
      const id = new Types.ObjectId();
      await h.store({ _id: id, name: 'legacy' });
      await expect(h.port().listCopyByIds([id])).resolves.toEqual([
        { _id: id },
      ]);
    });

    describe('the member feed view (#6400 Part 9)', () => {
      it('lists nothing for no ids, and for ids with no campaign', async () => {
        await h.store({ _id: new Types.ObjectId(), status: 'sent' });
        await expect(h.port().listMemberViewByIds([])).resolves.toEqual([]);
        await expect(
          h.port().listMemberViewByIds([new Types.ObjectId()]),
        ).resolves.toEqual([]);
      });

      it('lists only the asked campaigns as plain rows of the member fields, with no operator field', async () => {
        const [a, b, c] = [1, 2, 3].map(
          (n) => new Types.ObjectId(`65f10000000000000000000${n}`),
        );
        const copy = {
          en: { title: 'New shops', body: 'Look.', cta_label: 'Go' },
        };
        const expires = new Date('2026-12-01T00:00:00Z');
        const retracted = new Date('2026-11-10T00:00:00Z');
        await h.store({
          _id: a,
          name: 'internal',
          status: 'sent',
          channels: ['inbox', 'push'],
          category: 'promotional',
          copy,
          path: '/wallet',
          expires_at: expires,
          retracted_at: retracted,
          approved_by: 'admin-2',
          retract_reason: 'staff note',
          audience: { kind: 'all' },
        });
        await h.store({ _id: b, status: 'cancelled' });
        await h.store({ _id: c, status: 'sent', channels: ['inbox'] });

        const rows = await h
          .port()
          .listMemberViewByIds([a, b, new Types.ObjectId()]);

        expectPlainRow(rows);
        expect(sortedByKey(rows)).toEqual([
          {
            _id: a,
            status: 'sent',
            channels: ['inbox', 'push'],
            category: 'promotional',
            copy,
            path: '/wallet',
            expires_at: expires,
            retracted_at: retracted,
          },
          { _id: b, status: 'cancelled' },
        ]);
      });

      it('throws on a database failure, never an empty answer', async () => {
        await expect(
          h.brokenPort().listMemberViewByIds([new Types.ObjectId()]),
        ).rejects.toThrow();
      });
    });

    it('throws on a database failure, never an empty answer', async () => {
      await expect(
        h.brokenPort().listCopyByIds([new Types.ObjectId()]),
      ).rejects.toThrow();
    });
  });
}
