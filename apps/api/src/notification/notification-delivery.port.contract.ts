import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  describeCountIndexReady,
  describeOutcomeCounts,
  type CountIndexHarness,
  type OutcomeCountsHarness,
} from './email-outcome-counts.contract-cases';
import type {
  NotificationDeliveryClaim,
  NotificationDeliveryPort,
  NotificationDeliverySlot,
} from './notification-delivery.port';

/**
 * The contract every `NotificationDeliveryPort` adapter keeps (#6400 Part 4).
 * The MongoDB adapter runs it now; a later adapter runs the same suite. It
 * pins what the Activity read did before the move, including the order of
 * rows with equal `createdAt`, which no code chose but the store. Part 6 adds
 * the 30-day count reads of the admin email counts.
 */
export type NotificationDeliverySeed = {
  user_id: Types.ObjectId;
  event_key: string;
  channel: string;
  idempotency_key: string;
  status: 'claimed' | 'sent' | 'failed' | 'skipped';
  sent_at?: Date;
  vars?: Record<string, string>;
  /** Left out: a legacy row with no `createdAt`. */
  createdAt?: Date;
};

export interface NotificationDeliveryContractHarness {
  port(): NotificationDeliveryPort;
  reset(): Promise<void>;
  /** Stores the rows one after another, in the order given. */
  seed(rows: NotificationDeliverySeed[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): NotificationDeliveryPort;
  /** The count reads, on ports over a store that holds the count index. */
  countReads(): OutcomeCountsHarness;
  /** `countIndexReady`, on ports over stores set up each way. */
  countIndex(): CountIndexHarness;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Writes one row exactly as given, outside the port: no schema check, no default, no timestamp. */
  storeRaw(row: Record<string, unknown>): Promise<void>;
  /** The collection's indexes, read outside the port. */
  indexes(): Promise<
    Array<{
      name: string;
      key: Record<string, number>;
      unique?: boolean;
      partialFilterExpression?: Record<string, unknown>;
    }>
  >;
  /** Drops the unique idempotency-key index, outside the port. `reset()` builds it again. */
  dropIdempotencyIndex(): Promise<void>;
}

const MEMBER = new Types.ObjectId('639900000000000000000001');
const OTHER = new Types.ObjectId('639900000000000000000002');
const CHANNEL = 'in_app';
const T = (day: number) => new Date(Date.UTC(2026, 10, day, 10, 0, 0));

let counter = 0;
function row(
  overrides: Partial<NotificationDeliverySeed> = {},
): NotificationDeliverySeed {
  counter += 1;
  return {
    user_id: MEMBER,
    event_key: 'contract.event.first',
    channel: CHANNEL,
    idempotency_key: `contract-${counter}`,
    status: 'sent',
    createdAt: T(1),
    ...overrides,
  };
}

const SLOT_AT = new Date(Date.UTC(2020, 0, 2, 3, 4, 5));
const SLOT_LATER = new Date(Date.UTC(2020, 5, 6, 7, 8, 9));
const SLOT_EVENT = 'campaign.promotional_push';
const SLOT_CHANNEL = 'promo_push_cap';

let slotCounter = 0;
const slot = (
  overrides: Partial<NotificationDeliverySlot> = {},
): NotificationDeliverySlot => {
  slotCounter += 1;
  return {
    userId: new Types.ObjectId(),
    eventKey: SLOT_EVENT,
    channel: SLOT_CHANNEL,
    idempotencyKey: `promo_push_cap:contract:${slotCounter}:${new Types.ObjectId().toHexString()}`,
    sentAt: SLOT_AT,
    ...overrides,
  };
};

/** A row as the store holds it, without the store's own bookkeeping. */
const withoutStoreFields = (r: Record<string, unknown>) => {
  const {
    _id: _ignoredId,
    __v: _ignoredVersion,
    createdAt: _ignoredCreated,
    updatedAt: _ignoredUpdated,
    ...rest
  } = r;
  return rest;
};

/**
 * What the campaign consumer does for one member: try the candidate keys in
 * order and keep the first one that answers `'claimed'`; null when every key
 * is held. The loop is the service's, written here so the contract can race
 * it; it is not part of the port.
 */
const claimFirstFree = async (
  port: NotificationDeliveryPort,
  base: NotificationDeliverySlot,
  keys: readonly string[],
): Promise<string | null> => {
  for (const idempotencyKey of keys) {
    if ((await port.claimSlot({ ...base, idempotencyKey })) === 'claimed') {
      return idempotencyKey;
    }
  }
  return null;
};

const settle = (promise: Promise<unknown>) =>
  promise.then(
    (answer) => ({ answer }),
    (error: unknown) => ({ error }),
  );

const keyOf = (r: unknown) =>
  (r as { idempotency_key: string }).idempotency_key;

export function describeNotificationDeliveryPortContract(
  name: string,
  harness: () => NotificationDeliveryContractHarness,
): void {
  describe(`NotificationDeliveryPort contract: ${name}`, () => {
    let h: NotificationDeliveryContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const pageKeys = async (skip: number, limit: number) =>
      (await h.port().findVisiblePage(MEMBER, CHANNEL, { skip, limit })).map(
        keyOf,
      );

    it('answers 0 and an empty page for a member with no rows', async () => {
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(0);
      await expect(
        h.port().findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 }),
      ).resolves.toEqual([]);
    });

    it('counts every status but failed, and the page holds the same rows', async () => {
      await h.seed([
        row({ idempotency_key: 'sent', status: 'sent', createdAt: T(1) }),
        row({ idempotency_key: 'claimed', status: 'claimed', createdAt: T(2) }),
        row({ idempotency_key: 'skipped', status: 'skipped', createdAt: T(3) }),
        row({ idempotency_key: 'failed', status: 'failed', createdAt: T(4) }),
      ]);
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(3);
      const page = await h
        .port()
        .findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 });
      expect(page.map(keyOf)).toEqual(['skipped', 'claimed', 'sent']);
    });

    it('reads only that member and that channel', async () => {
      await h.seed([
        row({ idempotency_key: 'mine', createdAt: T(1) }),
        row({ idempotency_key: 'email', channel: 'email', createdAt: T(2) }),
        row({ idempotency_key: 'theirs', user_id: OTHER, createdAt: T(3) }),
      ]);
      await expect(h.port().countVisible(MEMBER, CHANNEL)).resolves.toBe(1);
      await expect(h.port().countVisible(OTHER, CHANNEL)).resolves.toBe(1);
      await expect(h.port().countVisible(MEMBER, 'email')).resolves.toBe(1);
      expect(await pageKeys(0, 20)).toEqual(['mine']);
    });

    it('sorts newest first by createdAt', async () => {
      await h.seed([
        row({ idempotency_key: 'old', createdAt: T(1) }),
        row({ idempotency_key: 'new', createdAt: T(9) }),
        row({ idempotency_key: 'mid', createdAt: T(5) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual(['new', 'mid', 'old']);
    });

    it('breaks a tie in the order the rows were stored, and keeps that order across page boundaries (no tie-breaker is added)', async () => {
      await h.seed([
        row({ idempotency_key: 'tie-a', createdAt: T(5) }),
        row({ idempotency_key: 'tie-b', createdAt: T(5) }),
        row({ idempotency_key: 'tie-c', createdAt: T(5) }),
        row({ idempotency_key: 'newer', createdAt: T(6) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual([
        'newer',
        'tie-a',
        'tie-b',
        'tie-c',
      ]);
      // The same tie, cut at every boundary: each row appears exactly once.
      expect([...(await pageKeys(0, 2)), ...(await pageKeys(2, 2))]).toEqual([
        'newer',
        'tie-a',
        'tie-b',
        'tie-c',
      ]);
      expect(await pageKeys(1, 1)).toEqual(['tie-a']);
    });

    it('puts a row with no createdAt last', async () => {
      await h.seed([
        row({ idempotency_key: 'undated', createdAt: undefined }),
        row({ idempotency_key: 'dated', createdAt: T(2) }),
      ]);
      expect(await pageKeys(0, 20)).toEqual(['dated', 'undated']);
    });

    it('pages at the boundaries: full pages, a last partial page, and an empty page past the end, all agreeing with the count', async () => {
      await h.seed(
        Array.from({ length: 5 }, (_, i) =>
          row({ idempotency_key: `p${i}`, createdAt: T(i + 1) }),
        ),
      );
      const count = await h.port().countVisible(MEMBER, CHANNEL);
      expect(count).toBe(5);
      expect(await pageKeys(0, 2)).toEqual(['p4', 'p3']);
      expect(await pageKeys(2, 2)).toEqual(['p2', 'p1']);
      expect(await pageKeys(4, 2)).toEqual(['p0']);
      expect(await pageKeys(6, 2)).toEqual([]);
      expect(await pageKeys(5, 2)).toEqual([]);
      expect(await pageKeys(0, 5)).toHaveLength(5);
      expect(await pageKeys(0, 1)).toEqual(['p4']);
      expect(await pageKeys(0, 50)).toHaveLength(count);
    });

    it('returns plain rows holding the fields the Activity read maps, as stored', async () => {
      await h.seed([
        row({
          idempotency_key: 'full',
          event_key: 'contract.event.second',
          createdAt: T(3),
          sent_at: T(4),
          vars: { amount: '12.50', currency: 'USDT', method: 'bank' },
        }),
        row({ idempotency_key: 'legacy', createdAt: T(2) }),
      ]);
      const page = await h
        .port()
        .findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 });
      expectPlainRow(page);
      expect(page).toHaveLength(2);
      const [full, legacy] = page;
      expect(full._id).toBeInstanceOf(Types.ObjectId);
      expect(full.event_key).toBe('contract.event.second');
      expect(full.createdAt).toEqual(T(3));
      expect(full.sent_at).toEqual(T(4));
      expect(full.vars).toEqual({
        amount: '12.50',
        currency: 'USDT',
        method: 'bank',
      });
      expectPlainRow(full.vars);
      expect(legacy.vars ?? undefined).toBeUndefined();
      expect(legacy.sent_at ?? undefined).toBeUndefined();
    });

    it('throws from both methods when the database fails, never 0 or an empty page', async () => {
      const port = h.brokenPort();
      await expect(port.countVisible(MEMBER, CHANNEL)).rejects.toThrow();
      await expect(
        port.findVisiblePage(MEMBER, CHANNEL, { skip: 0, limit: 20 }),
      ).rejects.toThrow();
    });

    describe('claimSlot', () => {
      const rowsWithKey = async (key: string) =>
        (await h.stored()).filter((r) => r.idempotency_key === key);

      it('stores one row with exactly the fields given, the caller sentAt and not the store clock, status sent, and answers claimed', async () => {
        const input = slot();
        await expect(h.port().claimSlot(input)).resolves.toBe('claimed');
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        const stored = withoutStoreFields(rows[0]);
        expect(Object.keys(stored).sort()).toEqual([
          'channel',
          'event_key',
          'idempotency_key',
          'sent_at',
          'status',
          'user_id',
        ]);
        expect(String(stored.user_id)).toBe(String(input.userId));
        expect(stored.event_key).toBe(SLOT_EVENT);
        expect(stored.channel).toBe(SLOT_CHANNEL);
        expect(stored.idempotency_key).toBe(input.idempotencyKey);
        expect(stored.status).toBe('sent');
        expect(stored.sent_at).toEqual(SLOT_AT);
      });

      it('answers held for a key already claimed, and leaves the stored row exactly as it was', async () => {
        const first = slot();
        await h.port().claimSlot(first);
        const before = await h.stored();
        await expect(
          h.port().claimSlot({
            ...first,
            userId: new Types.ObjectId(),
            eventKey: 'other_event',
            channel: 'email',
            sentAt: SLOT_LATER,
          }),
        ).resolves.toBe('held');
        expect(await h.stored()).toEqual(before);
      });

      it('answers held for the same key claimed again by the same member', async () => {
        const first = slot();
        await h.port().claimSlot(first);
        await expect(h.port().claimSlot(first)).resolves.toBe('held');
        expect(await h.stored()).toHaveLength(1);
      });

      it('treats a different key of the same member as a separate claim', async () => {
        const first = slot();
        await h.port().claimSlot(first);
        await expect(
          h.port().claimSlot({
            ...first,
            idempotencyKey: `${first.idempotencyKey}:2`,
          }),
        ).resolves.toBe('claimed');
        expect(await h.stored()).toHaveLength(2);
      });

      it('twenty claims at once for one key end with one row, one answering claimed and nineteen held, and none failing, ten times over', async () => {
        for (let round = 0; round < 10; round += 1) {
          await h.reset();
          const input = slot();
          const outcomes = await Promise.all(
            Array.from({ length: 20 }, () => settle(h.port().claimSlot(input))),
          );
          expect(outcomes.filter((o) => 'error' in o)).toEqual([]);
          const answers = outcomes.map((o) => (o as { answer: string }).answer);
          expect(answers.filter((a) => a === 'claimed')).toHaveLength(1);
          expect(answers.filter((a) => a === 'held')).toHaveLength(19);
          expect(await rowsWithKey(input.idempotencyKey)).toHaveLength(1);
          expect(await h.stored()).toHaveLength(1);
        }
      });

      it('N+3 claims racing through the loop for one member with N keys: exactly N win, each on its own key, ten times over', async () => {
        for (const n of [1, 2, 3, 5]) {
          for (let round = 0; round < 10; round += 1) {
            await h.reset();
            const base = slot();
            const keys = Array.from(
              { length: n },
              (_, i) => `${base.idempotencyKey}:${i + 1}`,
            );
            const winners = await Promise.all(
              Array.from({ length: n + 3 }, () =>
                claimFirstFree(h.port(), base, keys),
              ),
            );
            const won = winners.filter((w): w is string => w !== null);
            expect(won).toHaveLength(n);
            expect([...new Set(won)].sort()).toEqual([...keys].sort());
            expect(winners.filter((w) => w === null)).toHaveLength(3);
            const stored = await h.stored();
            expect(stored).toHaveLength(n);
            expect(stored.map((r) => r.idempotency_key).sort()).toEqual(
              [...keys].sort(),
            );
          }
        }
      });

      it('a store failure throws and is never answered as held or claimed', async () => {
        const outcome = await settle(h.brokenPort().claimSlot(slot()));
        expect(outcome).toHaveProperty('error');
        expect(outcome).not.toHaveProperty('answer');
      });

      it('throws for a row the store refuses as invalid, never answers held for it, and stores nothing', async () => {
        for (const refused of [
          slot({ userId: undefined as never }),
          slot({ eventKey: undefined as never }),
          slot({ channel: undefined as never }),
          slot({ idempotencyKey: undefined as never }),
          slot({ idempotencyKey: '' }),
        ]) {
          const outcome = await settle(h.port().claimSlot(refused));
          expect(outcome).toHaveProperty('error');
          expect(outcome).not.toHaveProperty('answer');
        }
        expect(await h.stored()).toEqual([]);
      });

      it('is guarded by the unique idempotency-key index: its name, key and partial filter are pinned, and without it two claims of one key both win', async () => {
        expect(await h.indexes()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_notification_delivery_idempotency_key',
              key: { idempotency_key: 1 },
              unique: true,
              partialFilterExpression: {
                idempotency_key: { $type: 'string', $gt: '' },
              },
            }),
          ]),
        );
        await h.dropIdempotencyIndex();
        const input = slot();
        await expect(h.port().claimSlot(input)).resolves.toBe('claimed');
        await expect(h.port().claimSlot(input)).resolves.toBe('claimed');
        expect(await rowsWithKey(input.idempotencyKey)).toHaveLength(2);
        // The next case's reset() builds the index again.
      });
    });

    describe('releaseSlot', () => {
      it('deletes exactly the row with that key and answers true, leaving every other row', async () => {
        const mine = slot();
        const sameMemberOtherKey = slot({ userId: mine.userId });
        const other = slot();
        for (const s of [mine, sameMemberOtherKey, other]) {
          await h.port().claimSlot(s);
        }
        await expect(h.port().releaseSlot(mine.idempotencyKey)).resolves.toBe(
          true,
        );
        expect((await h.stored()).map((r) => r.idempotency_key).sort()).toEqual(
          [sameMemberOtherKey.idempotencyKey, other.idempotencyKey].sort(),
        );
      });

      it('answers false for an unknown key and deletes nothing', async () => {
        await h.port().claimSlot(slot());
        const before = await h.stored();
        await expect(h.port().releaseSlot('no-such-key')).resolves.toBe(false);
        expect(await h.stored()).toEqual(before);
      });

      it('answers false the second time for one key', async () => {
        const input = slot();
        await h.port().claimSlot(input);
        await expect(h.port().releaseSlot(input.idempotencyKey)).resolves.toBe(
          true,
        );
        await expect(h.port().releaseSlot(input.idempotencyKey)).resolves.toBe(
          false,
        );
      });

      it.each([
        ['undefined', undefined],
        ['null', null],
        ['the empty string', ''],
      ])(
        'a missing key (%s) deletes no row, also rows that have no idempotency_key at all',
        async (_label, missing) => {
          await h.storeRaw({ user_id: new Types.ObjectId(), channel: 'push' });
          await h.storeRaw({
            user_id: new Types.ObjectId(),
            channel: 'push',
            idempotency_key: null,
          });
          await h.storeRaw({
            user_id: new Types.ObjectId(),
            channel: 'push',
            idempotency_key: '',
          });
          await h.port().claimSlot(slot());
          const before = await h.stored();
          expect(before).toHaveLength(4);
          const outcome = await settle(h.port().releaseSlot(missing as never));
          // It may answer false or throw, but it must never answer true.
          expect(outcome).not.toEqual({ answer: true });
          expect(await h.stored()).toEqual(before);
        },
      );

      it('a released slot can be claimed again', async () => {
        const input = slot();
        await h.port().claimSlot(input);
        await expect(h.port().claimSlot(input)).resolves.toBe('held');
        await h.port().releaseSlot(input.idempotencyKey);
        await expect(h.port().claimSlot(input)).resolves.toBe('claimed');
        expect(await h.stored()).toHaveLength(1);
      });

      it('a store failure throws and is never answered as false or true', async () => {
        const outcome = await settle(h.brokenPort().releaseSlot('any-key'));
        expect(outcome).toHaveProperty('error');
        expect(outcome).not.toHaveProperty('answer');
      });
    });

    describe('the service writes (#6400 Part 20)', () => {
      const AT = new Date(Date.UTC(2021, 1, 2, 3, 4, 5));
      let writeCounter = 0;
      const claim = (
        overrides: Partial<NotificationDeliveryClaim> = {},
      ): NotificationDeliveryClaim => {
        writeCounter += 1;
        return {
          userId: new Types.ObjectId(),
          eventKey: 'withdrawal.paid',
          channel: 'email',
          idempotencyKey: `withdrawal.paid:email:contract-${writeCounter}-${new Types.ObjectId().toHexString()}`,
          ...overrides,
        };
      };
      const only = async () => {
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        return rows[0];
      };
      const byKey = async (key: string) =>
        (await h.stored()).filter((r) => r.idempotency_key === key);

      describe('claimOccurrence', () => {
        it('stores one row with exactly the fields given and status claimed, no time, and answers claimed', async () => {
          const input = claim();
          await expect(h.port().claimOccurrence(input)).resolves.toBe(
            'claimed',
          );
          const stored = withoutStoreFields(await only());
          expect(Object.keys(stored).sort()).toEqual([
            'channel',
            'event_key',
            'idempotency_key',
            'status',
            'user_id',
          ]);
          expect(String(stored.user_id)).toBe(String(input.userId));
          expect(stored.event_key).toBe('withdrawal.paid');
          expect(stored.channel).toBe('email');
          expect(stored.idempotency_key).toBe(input.idempotencyKey);
          expect(stored.status).toBe('claimed');
        });

        it('answers duplicate for a key already claimed, whatever its status, and leaves the stored row exactly as it was', async () => {
          const first = claim();
          await h.port().claimOccurrence(first);
          const before = await h.stored();
          await expect(
            h.port().claimOccurrence({
              ...first,
              userId: new Types.ObjectId(),
              eventKey: 'other_event',
              channel: 'push',
            }),
          ).resolves.toBe('duplicate');
          expect(await h.stored()).toEqual(before);

          const settled = claim();
          await h.port().claimOccurrence(settled);
          await h.port().settleAfterSend(settled.idempotencyKey, {
            status: 'sent',
            sentAt: AT,
          });
          const afterSettle = await h.stored();
          await expect(h.port().claimOccurrence(settled)).resolves.toBe(
            'duplicate',
          );
          expect(await h.stored()).toEqual(afterSettle);
        });

        it('twenty claims at once for one key end with one row, one answering claimed and nineteen duplicate, and none failing', async () => {
          const input = claim();
          const outcomes = await Promise.all(
            Array.from({ length: 20 }, () =>
              settle(h.port().claimOccurrence(input)),
            ),
          );
          expect(outcomes.filter((o) => 'error' in o)).toEqual([]);
          const answers = outcomes.map((o) => (o as { answer: string }).answer);
          expect(answers.filter((a) => a === 'claimed')).toHaveLength(1);
          expect(answers.filter((a) => a === 'duplicate')).toHaveLength(19);
          expect(await byKey(input.idempotencyKey)).toHaveLength(1);
          expect(await h.stored()).toHaveLength(1);
        });

        it('a store failure throws and is never answered as duplicate or claimed', async () => {
          const outcome = await settle(h.brokenPort().claimOccurrence(claim()));
          expect(outcome).toHaveProperty('error');
          expect(outcome).not.toHaveProperty('answer');
        });

        it('throws for a row the store refuses as invalid, never answers duplicate for it, and stores nothing', async () => {
          for (const refused of [
            claim({ userId: undefined as never }),
            claim({ eventKey: undefined as never }),
            claim({ channel: undefined as never }),
            claim({ idempotencyKey: undefined as never }),
          ]) {
            const outcome = await settle(h.port().claimOccurrence(refused));
            expect(outcome).toHaveProperty('error');
            expect(outcome).not.toHaveProperty('answer');
          }
          expect(await h.stored()).toEqual([]);
        });
      });

      describe('recordActivity', () => {
        const activity = (overrides = {}) => ({
          ...claim({ channel: 'in_app' }),
          sentAt: AT,
          vars: { amount: '100.00', currency: 'THB', reference: 'wd_1' },
          ...overrides,
        });

        it('stores one row with exactly the fields given, the caller sentAt and vars, status sent, and answers written', async () => {
          const input = activity();
          await expect(h.port().recordActivity(input)).resolves.toBe('written');
          const stored = withoutStoreFields(await only());
          expect(Object.keys(stored).sort()).toEqual([
            'channel',
            'event_key',
            'idempotency_key',
            'sent_at',
            'status',
            'user_id',
            'vars',
          ]);
          expect(String(stored.user_id)).toBe(String(input.userId));
          expect(stored.channel).toBe('in_app');
          expect(stored.idempotency_key).toBe(input.idempotencyKey);
          expect(stored.status).toBe('sent');
          expect(stored.sent_at).toEqual(AT);
          expect(stored.vars).toEqual({
            amount: '100.00',
            currency: 'THB',
            reference: 'wd_1',
          });
        });

        it('stores no vars key for empty vars, as the store does, and drops a vars key the schema does not declare', async () => {
          await h.port().recordActivity(activity({ vars: {} }));
          expect(await only()).not.toHaveProperty('vars');
          await h.reset();
          await h
            .port()
            .recordActivity(
              activity({ vars: { amount: '1', flag_reason: 'internal' } }),
            );
          expect((await only()).vars).toEqual({ amount: '1' });
        });

        it('answers duplicate for a key already there, and leaves the stored row exactly as it was', async () => {
          const first = activity();
          await h.port().recordActivity(first);
          const before = await h.stored();
          await expect(
            h.port().recordActivity({
              ...first,
              userId: new Types.ObjectId(),
              sentAt: new Date(AT.getTime() + 1000),
              vars: { amount: '999' },
            }),
          ).resolves.toBe('duplicate');
          expect(await h.stored()).toEqual(before);
        });

        it('twenty writes at once for one key end with one row, one written and nineteen duplicate', async () => {
          const input = activity();
          const outcomes = await Promise.all(
            Array.from({ length: 20 }, () =>
              settle(h.port().recordActivity(input)),
            ),
          );
          expect(outcomes.filter((o) => 'error' in o)).toEqual([]);
          const answers = outcomes.map((o) => (o as { answer: string }).answer);
          expect(answers.filter((a) => a === 'written')).toHaveLength(1);
          expect(answers.filter((a) => a === 'duplicate')).toHaveLength(19);
          expect(await h.stored()).toHaveLength(1);
        });

        it('a store failure, and a row the store refuses, throw and are never answered as duplicate', async () => {
          for (const outcome of [
            await settle(h.brokenPort().recordActivity(activity())),
            await settle(
              h.port().recordActivity(activity({ userId: undefined })),
            ),
            await settle(
              h.port().recordActivity(activity({ sentAt: 'not a date' })),
            ),
          ]) {
            expect(outcome).toHaveProperty('error');
            expect(outcome).not.toHaveProperty('answer');
          }
          expect(await h.stored()).toEqual([]);
        });
      });

      describe('recordUndeliverableSkip', () => {
        const skip = (overrides = {}) => ({
          ...claim(),
          idempotencyKey: `withdrawal.paid:email:u-${(writeCounter += 1)}:undeliverable`,
          undeliverableReason: 'hard_bounce' as const,
          ...overrides,
        });

        it('stores one row with exactly the fields given, status skipped, skip_reason undeliverable and the reason, and answers written', async () => {
          const input = skip({ undeliverableReason: 'complaint' });
          await expect(h.port().recordUndeliverableSkip(input)).resolves.toBe(
            'written',
          );
          const stored = withoutStoreFields(await only());
          expect(Object.keys(stored).sort()).toEqual([
            'channel',
            'event_key',
            'idempotency_key',
            'skip_reason',
            'status',
            'undeliverable_reason',
            'user_id',
          ]);
          expect(stored.status).toBe('skipped');
          expect(stored.skip_reason).toBe('undeliverable');
          expect(stored.undeliverable_reason).toBe('complaint');
          expect(stored.channel).toBe('email');
          expect(stored.idempotency_key).toBe(input.idempotencyKey);
        });

        it('answers duplicate for a key already there, and leaves the stored row exactly as it was', async () => {
          const first = skip();
          await h.port().recordUndeliverableSkip(first);
          const before = await h.stored();
          await expect(
            h.port().recordUndeliverableSkip({
              ...first,
              undeliverableReason: 'complaint',
            }),
          ).resolves.toBe('duplicate');
          expect(await h.stored()).toEqual(before);
        });

        it('a store failure and a row the store refuses throw and are never answered as duplicate', async () => {
          for (const outcome of [
            await settle(h.brokenPort().recordUndeliverableSkip(skip())),
            await settle(
              h.port().recordUndeliverableSkip(skip({ userId: undefined })),
            ),
          ]) {
            expect(outcome).toHaveProperty('error');
            expect(outcome).not.toHaveProperty('answer');
          }
          expect(await h.stored()).toEqual([]);
        });
      });

      describe('settleAfterSend', () => {
        const claimed = async () => {
          const mine = claim();
          const neighbour = claim();
          await h.port().claimOccurrence(mine);
          await h.port().claimOccurrence(neighbour);
          return { mine, neighbour };
        };
        const rowOf = async (key: string) =>
          withoutStoreFields((await byKey(key))[0]);

        it('a sent push or LINE row gets status and sent_at, and nothing else changes', async () => {
          const { mine, neighbour } = await claimed();
          const otherBefore = await byKey(neighbour.idempotencyKey);
          const before = await rowOf(mine.idempotencyKey);
          await expect(
            h.port().settleAfterSend(mine.idempotencyKey, {
              status: 'sent',
              sentAt: AT,
            }),
          ).resolves.toBe('applied');
          expect(await rowOf(mine.idempotencyKey)).toEqual({
            ...before,
            status: 'sent',
            sent_at: AT,
          });
          expect(await byKey(neighbour.idempotencyKey)).toEqual(otherBefore);
        });

        it('a failed push or LINE row gets status failed only', async () => {
          const { mine } = await claimed();
          const before = await rowOf(mine.idempotencyKey);
          await expect(
            h.port().settleAfterSend(mine.idempotencyKey, { status: 'failed' }),
          ).resolves.toBe('applied');
          const after = await rowOf(mine.idempotencyKey);
          expect(after).toEqual({ ...before, status: 'failed' });
          expect(after).not.toHaveProperty('sent_at');
          expect(after).not.toHaveProperty('provider_error_kind');
        });

        it('a failed email row gets status failed and the provider error kind', async () => {
          const { mine, neighbour } = await claimed();
          const otherBefore = await byKey(neighbour.idempotencyKey);
          const before = await rowOf(mine.idempotencyKey);
          await expect(
            h.port().settleAfterSend(mine.idempotencyKey, {
              status: 'failed',
              providerErrorKind: 'rate_limited',
            }),
          ).resolves.toBe('applied');
          expect(await rowOf(mine.idempotencyKey)).toEqual({
            ...before,
            status: 'failed',
            provider_error_kind: 'rate_limited',
          });
          expect(await byKey(neighbour.idempotencyKey)).toEqual(otherBefore);
        });

        it('a sent email row gets status, provider message id and sent_at', async () => {
          const { mine, neighbour } = await claimed();
          const otherBefore = await byKey(neighbour.idempotencyKey);
          const before = await rowOf(mine.idempotencyKey);
          await expect(
            h.port().settleAfterSend(mine.idempotencyKey, {
              status: 'sent',
              providerMessageId: 're_123',
              sentAt: AT,
            }),
          ).resolves.toBe('applied');
          expect(await rowOf(mine.idempotencyKey)).toEqual({
            ...before,
            status: 'sent',
            provider_message_id: 're_123',
            sent_at: AT,
          });
          expect(await byKey(neighbour.idempotencyKey)).toEqual(otherBefore);
        });

        it('answers lost for a key with no row and creates nothing', async () => {
          await claimed();
          const before = await h.stored();
          for (const settlement of [
            { status: 'sent' as const, sentAt: AT },
            { status: 'failed' as const },
          ]) {
            await expect(
              h.port().settleAfterSend('no-such-key', settlement),
            ).resolves.toBe('lost');
          }
          expect(await h.stored()).toEqual(before);
        });

        it('a store failure throws and is never answered as applied or lost', async () => {
          const outcome = await settle(
            h.brokenPort().settleAfterSend('any-key', { status: 'failed' }),
          );
          expect(outcome).toHaveProperty('error');
          expect(outcome).not.toHaveProperty('answer');
        });
      });
    });

    describeOutcomeCounts('NotificationDeliveryPort', () => h.countReads(), {
      first: 'withdrawal.paid',
      second: 'security.new_sign_in',
    });
    describeCountIndexReady('NotificationDeliveryPort', () => h.countIndex());
  });
}
