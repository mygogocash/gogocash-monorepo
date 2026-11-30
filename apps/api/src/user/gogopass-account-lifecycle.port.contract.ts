import { Types } from 'mongoose';

import type { GoGoPassAccountLifecyclePort } from './gogopass-account-lifecycle.port';

/**
 * The contract every GoGoPassAccountLifecyclePort adapter keeps
 * (#6399 Part 6). The five updates stay in today's order. A failure on
 * the membership write throws and does not release permits.
 *
 * The store keeps production's unique fences, and every seed is a row they
 * let production hold (#6419 Part 4a). The last case shows the fences
 * refuse a second membership or permit for one member.
 */
export interface GoGoPassLifecycleContractHarness {
  port(): GoGoPassAccountLifecyclePort;
  /** Membership write throws; permit and billing writes are the real ones. */
  firstWriteFailsPort(): GoGoPassAccountLifecyclePort;
  reset(): Promise<void>;
  stored(): Promise<{
    memberships: Array<Record<string, unknown>>;
    permits: Array<Record<string, unknown>>;
    billing: Array<Record<string, unknown>>;
  }>;
  /** Each store rejects a row its collection's unique indexes refuse. */
  storeMembership(row: Record<string, unknown>): Promise<void>;
  storePermit(row: Record<string, unknown>): Promise<void>;
  storeBilling(row: Record<string, unknown>): Promise<void>;
  brokenPort(): GoGoPassAccountLifecyclePort;
}

const MEMBER = new Types.ObjectId('639906000000000000000001');
const OTHER = new Types.ObjectId('639906000000000000000002');
const NOW = new Date('2026-11-16T05:00:00.000Z');
const LATER = new Date('2026-12-01T00:00:00.000Z');
const EARLIER = new Date('2026-11-01T00:00:00.000Z');

function history(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({
    action: 'released_after_provider_inactive',
    at: EARLIER,
    n: index,
  }));
}

export function describeGoGoPassAccountLifecyclePortContract(
  name: string,
  harness: () => GoGoPassLifecycleContractHarness,
): void {
  describe(`GoGoPassAccountLifecyclePort contract: ${name}`, () => {
    let h: GoGoPassLifecycleContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /**
     * Rows production can hold under its unique fences: one membership per
     * member (`uniq_membership_user_id`), and one permit per member whatever
     * its status (`uniq_gogopass_permit_user` keys every ObjectId `user_id`,
     * `uniq_gogopass_permit_app_user` every non-empty `app_user_id`). So the
     * member holds one permit per case, and another member holds a permit
     * at slot 4, in the same status when the case asks for it.
     */
    async function seed(
      memberPermit: Record<string, unknown>,
      otherPermitStatus = 'reserved',
    ) {
      await h.storeMembership({
        user_id: MEMBER,
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        provider_status: 'active',
        provider_app_user_id: 'rc-member-1',
        provider_management_url: 'https://example.test/manage',
        benefits_terminated_at: LATER,
        end_date: LATER,
        last_verified_at: EARLIER,
      });
      await h.storeMembership({
        user_id: OTHER,
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        provider_app_user_id: 'rc-other',
        benefits_terminated_at: LATER,
        end_date: LATER,
      });
      await h.storePermit(memberPermit);
      await h.storePermit({
        slot: 4,
        status: otherPermitStatus,
        user_id: OTHER,
        app_user_id: 'rc-other',
      });
      await h.storeBilling({
        event_id: 'evt-linked',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
        price_minor: 100,
      });
      await h.storeBilling({
        event_id: 'evt-app',
        app_user_id: 'rc-member-1',
        price_minor: 200,
      });
      await h.storeBilling({
        event_id: 'evt-other',
        user_id: OTHER,
        app_user_id: 'rc-other',
        price_minor: 300,
      });
    }

    it('expires this member, releases their reserved permit, and unlinks their billing rows', async () => {
      await seed({
        slot: 1,
        status: 'reserved',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
        activated_at: EARLIER,
        reservation_attempt_id: 'attempt-1',
        reserved_until: LATER,
      });

      await h.port().prepareAnonymization(MEMBER, NOW, 'rc-member-1');

      const stored = await h.stored();
      expect(stored.memberships).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            user_id: MEMBER,
            source: 'revenuecat',
            status: 'expired',
            will_renew: false,
            provider_status: 'account_deleted',
            benefits_terminated_at: NOW,
            end_date: NOW,
            last_verified_at: NOW,
          }),
          expect.objectContaining({
            user_id: OTHER,
            source: 'revenuecat',
            status: 'active',
            provider_app_user_id: 'rc-other',
          }),
        ]),
      );
      const revenuecat = stored.memberships.find(
        (row) =>
          row.user_id instanceof Types.ObjectId &&
          row.source === 'revenuecat' &&
          (row.user_id as Types.ObjectId).equals(MEMBER),
      );
      expect(revenuecat).not.toHaveProperty('provider_app_user_id');
      expect(revenuecat).not.toHaveProperty('provider_management_url');

      const reserved = stored.permits.find((row) => row.slot === 1);
      expect(reserved).toEqual(
        expect.objectContaining({ status: 'available' }),
      );
      expect(reserved).not.toHaveProperty('user_id');
      expect(reserved).not.toHaveProperty('app_user_id');

      expect(stored.permits.find((row) => row.slot === 4)).toEqual(
        expect.objectContaining({
          status: 'reserved',
          user_id: OTHER,
          app_user_id: 'rc-other',
        }),
      );

      const linked = stored.billing.find(
        (row) => row.event_id === 'evt-linked',
      );
      const appOnly = stored.billing.find((row) => row.event_id === 'evt-app');
      const other = stored.billing.find((row) => row.event_id === 'evt-other');
      expect(linked).not.toHaveProperty('user_id');
      expect(linked).not.toHaveProperty('app_user_id');
      expect(linked).toEqual(expect.objectContaining({ price_minor: 100 }));
      expect(appOnly).not.toHaveProperty('app_user_id');
      expect(appOnly).toEqual(expect.objectContaining({ price_minor: 200 }));
      expect(other).toEqual(
        expect.objectContaining({
          user_id: OTHER,
          app_user_id: 'rc-other',
          price_minor: 300,
        }),
      );
    });

    it('releases a purchase-started permit and keeps its last 20 history events', async () => {
      await seed(
        {
          slot: 2,
          status: 'purchase_started',
          user_id: MEMBER,
          app_user_id: 'rc-member-1',
          purchase_started_at: EARLIER,
          reconciliation_history: history(20),
        },
        'purchase_started',
      );

      await h.port().prepareAnonymization(MEMBER, NOW, 'rc-member-1');

      const stored = await h.stored();
      const started = stored.permits.find((row) => row.slot === 2);
      const events = started?.reconciliation_history as Array<
        Record<string, unknown>
      >;
      expect(started).toEqual(expect.objectContaining({ status: 'available' }));
      expect(started).not.toHaveProperty('user_id');
      expect(events).toHaveLength(20);
      expect(events[0]).toEqual(expect.objectContaining({ n: 1 }));
      expect(events[19]).toEqual(
        expect.objectContaining({
          action: 'released_on_account_purge',
          at: NOW,
        }),
      );
      expect(stored.permits.find((row) => row.slot === 4)).toEqual(
        expect.objectContaining({
          status: 'purchase_started',
          user_id: OTHER,
          app_user_id: 'rc-other',
        }),
      );
    });

    it('unlinks an activated permit and keeps it activated', async () => {
      await seed(
        {
          slot: 3,
          status: 'activated',
          user_id: MEMBER,
          app_user_id: 'rc-member-1',
          reservation_attempt_id: 'attempt-3',
          reserved_until: LATER,
        },
        'activated',
      );

      await h.port().prepareAnonymization(MEMBER, NOW, 'rc-member-1');

      const stored = await h.stored();
      const activated = stored.permits.find((row) => row.slot === 3);
      expect(activated).toEqual(
        expect.objectContaining({ status: 'activated' }),
      );
      expect(activated).not.toHaveProperty('user_id');
      expect(stored.permits.find((row) => row.slot === 4)).toEqual(
        expect.objectContaining({
          status: 'activated',
          user_id: OTHER,
          app_user_id: 'rc-other',
        }),
      );
    });

    it('leaves an available permit as it is, the member link included', async () => {
      await seed({
        slot: 5,
        status: 'available',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
      });

      await h.port().prepareAnonymization(MEMBER, NOW, 'rc-member-1');

      const stored = await h.stored();
      expect(stored.permits.find((row) => row.slot === 5)).toEqual(
        expect.objectContaining({
          status: 'available',
          user_id: MEMBER,
          app_user_id: 'rc-member-1',
        }),
      );
    });

    it('leaves a membership RevenueCat does not manage', async () => {
      await h.storeMembership({
        user_id: MEMBER,
        source: 'admin',
        status: 'active',
        will_renew: false,
        end_date: LATER,
      });

      await h.port().prepareAnonymization(MEMBER, NOW, 'rc-member-1');

      expect((await h.stored()).memberships).toEqual([
        expect.objectContaining({
          user_id: MEMBER,
          source: 'admin',
          status: 'active',
        }),
      ]);
    });

    it('a blank RevenueCat id does not unlink another app user id', async () => {
      await h.storeBilling({
        event_id: 'evt-app',
        app_user_id: 'rc-member-1',
        price_minor: 200,
      });
      await h.storeBilling({
        event_id: 'evt-linked',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
        price_minor: 100,
      });

      await h.port().prepareAnonymization(MEMBER, NOW, '   ');

      const stored = await h.stored();
      expect(stored.billing.find((row) => row.event_id === 'evt-app')).toEqual(
        expect.objectContaining({
          app_user_id: 'rc-member-1',
          price_minor: 200,
        }),
      );
      expect(
        stored.billing.find((row) => row.event_id === 'evt-linked'),
      ).not.toHaveProperty('user_id');
    });

    it('a member with no rows still completes', async () => {
      await expect(
        h.port().prepareAnonymization(MEMBER, NOW),
      ).resolves.toBeUndefined();
      const stored = await h.stored();
      expect(stored.memberships).toEqual([]);
      expect(stored.permits).toEqual([]);
      expect(stored.billing).toEqual([]);
    });

    it('a failed membership write throws and leaves the permit', async () => {
      await h.storePermit({
        slot: 1,
        status: 'reserved',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
      });

      await expect(
        h
          .firstWriteFailsPort()
          .prepareAnonymization(MEMBER, NOW, 'rc-member-1'),
      ).rejects.toThrow();

      const stored = await h.stored();
      expect(stored.permits).toEqual([
        expect.objectContaining({
          slot: 1,
          status: 'reserved',
          user_id: MEMBER,
          app_user_id: 'rc-member-1',
        }),
      ]);
    });

    it('a down database throws', async () => {
      await expect(
        h.brokenPort().prepareAnonymization(MEMBER, NOW, 'rc-member-1'),
      ).rejects.toThrow();
    });

    it('the store refuses a second membership or permit for one member', async () => {
      await h.storeMembership({
        user_id: MEMBER,
        source: 'revenuecat',
        status: 'active',
      });
      await h.storePermit({
        slot: 1,
        status: 'reserved',
        user_id: MEMBER,
        app_user_id: 'rc-member-1',
      });

      await expect(
        h.storeMembership({
          user_id: MEMBER,
          source: 'admin',
          status: 'active',
        }),
      ).rejects.toThrow(/uniq_membership_user_id/);
      await expect(
        h.storePermit({ slot: 2, status: 'activated', user_id: MEMBER }),
      ).rejects.toThrow(/uniq_gogopass_permit_user/);
      await expect(
        h.storePermit({
          slot: 3,
          status: 'available',
          app_user_id: 'rc-member-1',
        }),
      ).rejects.toThrow(/uniq_gogopass_permit_app_user/);

      const stored = await h.stored();
      expect(stored.memberships).toHaveLength(1);
      expect(stored.permits).toEqual([expect.objectContaining({ slot: 1 })]);
    });
  });
}
