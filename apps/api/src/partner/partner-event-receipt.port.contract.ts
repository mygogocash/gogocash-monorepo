import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  PartnerEventReceiptPort,
  PartnerEventReceiptRow,
} from './partner-event-receipt.port';

/**
 * The contract every `PartnerEventReceiptPort` adapter keeps. The MongoDB
 * adapter runs it now; a Postgres adapter runs the same suite.
 */
export interface PartnerEventReceiptContractHarness {
  /** A port over the receipts the suite empties before each test. */
  port(): PartnerEventReceiptPort;
  /** Empties the receipts. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id` and `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PartnerEventReceiptPort;
  /** Stores a row outside the port and returns its id. */
  store(
    row: PartnerEventReceiptRow & { createdAt?: Date },
  ): Promise<Types.ObjectId>;
}

function receipt(
  eventId: string,
  overrides: Partial<PartnerEventReceiptRow> = {},
): PartnerEventReceiptRow {
  return {
    partner_key: 'minipay',
    credential_env: 'live',
    event_id: eventId,
    action_key: 'swap',
    outcome: 'accepted',
    config_revision: 3,
    ...overrides,
  };
}

const parked = (
  eventId: string,
  overrides: Partial<PartnerEventReceiptRow> = {},
) =>
  receipt(eventId, {
    outcome: 'quarantined',
    quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
    identity_provider: 'wallet',
    external_user_id: '0xabc',
    user_id: null,
    ...overrides,
  });

export function describePartnerEventReceiptPortContract(
  name: string,
  harness: () => PartnerEventReceiptContractHarness,
): void {
  describe(`PartnerEventReceiptPort contract: ${name}`, () => {
    let h: PartnerEventReceiptContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds a receipt by its exact partner and event, and null for any other pair', async () => {
      await h.port().insert(receipt('e1', { rejection_message: 'm' }));
      const found = await h.port().findByEvent('minipay', 'e1');
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({
          partner_key: 'minipay',
          event_id: 'e1',
          outcome: 'accepted',
          config_revision: 3,
        }),
      );
      expect(found?.createdAt).toBeInstanceOf(Date);
      await expect(h.port().findByEvent('minipay', 'e2')).resolves.toBeNull();
      await expect(h.port().findByEvent('other', 'e1')).resolves.toBeNull();
    });

    it('adds the whole receipt with the schema defaults, and a second one for the same partner and event is a duplicate that changes nothing', async () => {
      const port = h.port();
      await expect(port.insert(receipt('e1'))).resolves.toBe('inserted');
      await expect(
        port.insert(
          receipt('e1', { outcome: 'rejected', action_key: 'other' }),
        ),
      ).resolves.toBe('duplicate');
      // The same event under another partner is a different receipt.
      await expect(
        port.insert(receipt('e1', { partner_key: 'p2' })),
      ).resolves.toBe('inserted');
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            partner_key: 'minipay',
            event_id: 'e1',
            outcome: 'accepted',
            action_key: 'swap',
            quarantine_reason: null,
            user_id: null,
            amount_minor: null,
          }),
        ]),
      );
    });

    it('lets the schema refuse a row with a bad outcome, as a failure and not as a duplicate', async () => {
      await expect(
        h.port().insert(receipt('e1', { outcome: 'bogus' as never })),
      ).rejects.toThrow();
      expect(await h.stored()).toEqual([]);
    });

    it('counts only accepted LIVE receipts of the exact partner created at or after the instant', async () => {
      const day = new Date('2026-11-10T00:00:00.000Z');
      const before = new Date('2026-11-09T23:59:59.999Z');
      const after = new Date('2026-11-10T08:00:00.000Z');
      await h.store({ ...receipt('a'), createdAt: after });
      await h.store({ ...receipt('b'), createdAt: day });
      await h.store({ ...receipt('c'), createdAt: before });
      await h.store({
        ...receipt('d', { credential_env: 'sandbox' }),
        createdAt: after,
      });
      await h.store({
        ...receipt('e', { outcome: 'rejected' }),
        createdAt: after,
      });
      await h.store({
        ...receipt('f', { partner_key: 'p2' }),
        createdAt: after,
      });
      await expect(
        h.port().countAcceptedLiveSince('minipay', day),
      ).resolves.toBe(2);
      await expect(
        h.port().countAcceptedLiveSince('nobody', day),
      ).resolves.toBe(0);
    });

    it('lists the receipts parked for one provider and external user, and no others', async () => {
      await h.store(parked('p1'));
      await h.store(parked('p2'));
      await h.store(parked('other-user', { external_user_id: '0xdef' }));
      await h.store(parked('other-provider', { identity_provider: 'phone' }));
      await h.store(
        parked('other-reason', { quarantine_reason: 'SETTLEMENT_HELD' }),
      );
      await h.store(parked('has-user', { user_id: new Types.ObjectId() }));
      await h.store(
        receipt('accepted', {
          identity_provider: 'wallet',
          external_user_id: '0xabc',
        }),
      );
      const rows = await h.port().findUnlinkedQuarantined('wallet', '0xabc');
      expectPlainRow(rows);
      expect(rows.map((r) => r.event_id).sort()).toEqual(['p1', 'p2']);
      await expect(
        h.port().findUnlinkedQuarantined('wallet', 'nobody'),
      ).resolves.toEqual([]);
    });

    it('accepts a parked receipt once: sets the user, clears the reason, and then answers false', async () => {
      const id = await h.store(parked('p1'));
      const user = new Types.ObjectId();
      await expect(h.port().acceptUnlinked(id, user)).resolves.toBe(true);
      const [row] = await h.stored();
      expect(row).toEqual(
        expect.objectContaining({
          outcome: 'accepted',
          quarantine_reason: null,
          user_id: user,
        }),
      );
      const other = new Types.ObjectId();
      await expect(h.port().acceptUnlinked(id, other)).resolves.toBe(false);
      expect((await h.stored())[0].user_id).toEqual(user);
    });

    it('does not accept a receipt that is not parked unlinked, or that does not exist', async () => {
      const held = await h.store(
        parked('p1', { quarantine_reason: 'SETTLEMENT_HELD' }),
      );
      const done = await h.store(receipt('p2'));
      const owned = await h.store(
        parked('p3', { user_id: new Types.ObjectId() }),
      );
      const user = new Types.ObjectId();
      for (const id of [held, done, owned, new Types.ObjectId()]) {
        await expect(h.port().acceptUnlinked(id, user)).resolves.toBe(false);
      }
      const stored = await h.stored();
      expect(stored.filter((r) => String(r.user_id) === String(user))).toEqual(
        [],
      );
    });

    it('stamps only the user on a parked receipt and leaves it quarantined, once', async () => {
      const id = await h.store(parked('p1'));
      const user = new Types.ObjectId();
      await h.port().stampUnlinkedUser(id, user);
      const [row] = await h.stored();
      expect(row).toEqual(
        expect.objectContaining({
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: user,
        }),
      );
      await h.port().stampUnlinkedUser(id, new Types.ObjectId());
      expect((await h.stored())[0].user_id).toEqual(user);
      await expect(
        h.port().stampUnlinkedUser(new Types.ObjectId(), user),
      ).resolves.toBeUndefined();
    });

    it('throws from every method when the database fails, never an empty answer, zero, false or a duplicate', async () => {
      const port = h.brokenPort();
      const id = new Types.ObjectId();
      await expect(port.findByEvent('minipay', 'e1')).rejects.toThrow();
      await expect(
        port.countAcceptedLiveSince('minipay', new Date()),
      ).rejects.toThrow();
      await expect(port.insert(receipt('e1'))).rejects.toThrow();
      await expect(
        port.findUnlinkedQuarantined('wallet', '0xabc'),
      ).rejects.toThrow();
      await expect(port.acceptUnlinked(id, id)).rejects.toThrow();
      await expect(port.stampUnlinkedUser(id, id)).rejects.toThrow();
    });
  });
}
