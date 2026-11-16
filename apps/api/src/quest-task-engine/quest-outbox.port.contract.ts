import { Types } from 'mongoose';

import type { QuestOutboxPort, QuestOutboxWrite } from './quest-outbox.port';

/**
 * The contract every QuestOutboxPort adapter keeps (#6403 Part 1). The
 * MongoDB adapter runs it now; a later adapter runs the same suite.
 */
export interface QuestOutboxContractHarness {
  port(): QuestOutboxPort;
  /** Empties the rows. The collection and its unique index stay. */
  reset(): Promise<void>;
  /**
   * Every stored row, read outside the port, without `_id`, `__v`,
   * `createdAt` and `updatedAt`.
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): QuestOutboxPort;
  /** The stored `_id` of a row, read outside the port. */
  idOf(sourceEventId: string): Promise<Types.ObjectId>;
}

const SOURCE = 'account_registration';

function row(
  sourceEventId: string,
  overrides: Partial<QuestOutboxWrite> = {},
): QuestOutboxWrite {
  return {
    source_type: SOURCE,
    source_event_id: sourceEventId,
    aggregate_id: 'member-1',
    event_type: 'account_created',
    transition_version: 1,
    occurred_at: new Date('2026-11-01T00:00:00.000Z'),
    payload: { user_id: 'member-1' },
    status: 'pending',
    attempts: 0,
    available_at: new Date('2026-11-01T00:00:00.000Z'),
    ...overrides,
  };
}

function availableAt(row: Record<string, unknown> | undefined): Date {
  const value = row?.available_at;
  if (!(value instanceof Date)) {
    throw new Error('expected a stored available_at Date');
  }
  return value;
}

function withoutIds(
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return rows.map((entry) => {
    const copy: Record<string, unknown> = { ...entry };
    delete copy._id;
    delete copy.__v;
    delete copy.createdAt;
    delete copy.updatedAt;
    return copy;
  });
}

export function describeQuestOutboxPortContract(
  name: string,
  harness: () => QuestOutboxContractHarness,
): void {
  describe(`QuestOutboxPort contract: ${name}`, () => {
    let h: QuestOutboxContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('createIfAbsent stores the row, and a second call answers created false without changing it', async () => {
      const first = row('event-a', {
        payload: { user_id: 'member-1', amount: 10 },
      });
      await expect(h.port().createIfAbsent(first)).resolves.toEqual({
        created: true,
      });
      expect(await h.stored()).toEqual(withoutIds([first]));

      const replay = row('event-a', {
        payload: { user_id: 'someone-else', amount: 99 },
        status: 'completed',
      });
      await expect(h.port().createIfAbsent(replay)).resolves.toEqual({
        created: false,
      });
      expect(await h.stored()).toEqual(withoutIds([first]));
    });

    it('upsertIfAbsent inserts on the unique key, and a duplicate answers created false without writing over the row', async () => {
      const first = row('event-b', {
        payload: { user_id: 'member-1', keep: true },
      });
      await expect(h.port().upsertIfAbsent(first)).resolves.toEqual({
        created: true,
      });
      const replay = row('event-b', {
        payload: { user_id: 'replaced', keep: false },
        aggregate_id: 'other',
        status: 'completed',
        attempts: 4,
      });
      await expect(h.port().upsertIfAbsent(replay)).resolves.toEqual({
        created: false,
      });
      expect(await h.stored()).toEqual(withoutIds([first]));
    });

    it('upsertIfAbsent of a new key does not change a row that is already stored', async () => {
      const existing = row('event-kept');
      await h.port().upsertIfAbsent(existing);
      const added = row('event-new', { aggregate_id: 'member-2' });
      await expect(h.port().upsertIfAbsent(added)).resolves.toEqual({
        created: true,
      });
      const stored = await h.stored();
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(
        expect.arrayContaining(withoutIds([existing, added])),
      );
    });

    it('two creates of one new key store one row, and exactly one of them is created', async () => {
      const results = await Promise.all([
        h.port().createIfAbsent(row('race-create')),
        h.port().createIfAbsent(row('race-create')),
      ]);
      const created = results.filter((result) => result.created);
      expect(created).toHaveLength(1);
      expect(results).toEqual(
        expect.arrayContaining([{ created: true }, { created: false }]),
      );
      expect(await h.stored()).toHaveLength(1);
    });

    it('two upserts of one new key store one row, and exactly one of them is created', async () => {
      const results = await Promise.all([
        h.port().upsertIfAbsent(row('race-upsert')),
        h.port().upsertIfAbsent(row('race-upsert')),
      ]);
      const created = results.filter((result) => result.created);
      expect(created).toHaveLength(1);
      expect(await h.stored()).toHaveLength(1);
    });

    it('hasSourceEventOrLegacy is true for the exact id and does not need the legacy pattern', async () => {
      await h.port().createIfAbsent(row('partner:minipay:evt'));
      await expect(
        h
          .port()
          .hasSourceEventOrLegacy(
            SOURCE,
            'partner:minipay:evt',
            '^partner:minipay:evt:v\\d+$',
          ),
      ).resolves.toBe(true);
    });

    it('hasSourceEventOrLegacy is true when only the legacy-prefixed row exists', async () => {
      await h.port().createIfAbsent(row('partner:minipay:evt:v3'));
      await expect(
        h
          .port()
          .hasSourceEventOrLegacy(
            SOURCE,
            'partner:minipay:evt',
            '^partner:minipay:evt:v\\d+$',
          ),
      ).resolves.toBe(true);
    });

    it('hasSourceEventOrLegacy is false when neither the exact id nor the legacy pattern matches', async () => {
      await h.port().createIfAbsent(row('partner:minipay:other:v3'));
      await expect(
        h
          .port()
          .hasSourceEventOrLegacy(
            SOURCE,
            'partner:minipay:evt',
            '^partner:minipay:evt:v\\d+$',
          ),
      ).resolves.toBe(false);
    });

    it('findExistingSourceEventIds returns every id in the page, including the last, and no id outside it', async () => {
      await h.port().createIfAbsent(row('page-1'));
      await h.port().createIfAbsent(row('page-2'));
      await h.port().createIfAbsent(row('page-3'));
      await h.port().createIfAbsent(row('not-in-page'));
      const found = await h
        .port()
        .findExistingSourceEventIds(SOURCE, [
          'page-1',
          'missing',
          'page-3',
          'page-2',
        ]);
      expect(new Set(found)).toEqual(new Set(['page-1', 'page-2', 'page-3']));
      expect(found).toHaveLength(3);
    });

    it('findRetryableIds returns only retryable rows, soonest available_at first, and honours the limit', async () => {
      await h.port().upsertIfAbsent(
        row('later', {
          status: 'retryable',
          available_at: new Date('2026-11-02T00:00:00.000Z'),
        }),
      );
      await h.port().upsertIfAbsent(
        row('soon', {
          status: 'retryable',
          available_at: new Date('2026-11-01T00:00:00.000Z'),
        }),
      );
      await h.port().upsertIfAbsent(
        row('pending-first', {
          status: 'pending',
          available_at: new Date('2026-10-01T00:00:00.000Z'),
        }),
      );
      const page = await h.port().findRetryableIds(10);
      expect(page).toHaveLength(2);
      expect(page[0]).toBeInstanceOf(Types.ObjectId);
      const one = await h.port().findRetryableIds(1);
      expect(one).toHaveLength(1);
      const two = await h.port().findRetryableIds(2);
      expect(two).toHaveLength(2);
      expect(two[0].toHexString()).toBe(one[0].toHexString());
      expect(two[1].toHexString()).not.toBe(one[0].toHexString());
      // The single slot is the soonest retryable row, not the pending row
      // that would sort first if the status filter were missing.
      await h.port().requeueRetryable(one);
      const after = await h.stored();
      const soon = after.find((entry) => entry.source_event_id === 'soon');
      const later = after.find((entry) => entry.source_event_id === 'later');
      const pending = after.find(
        (entry) => entry.source_event_id === 'pending-first',
      );
      expect(availableAt(soon).getTime()).not.toBe(
        new Date('2026-11-01T00:00:00.000Z').getTime(),
      );
      expect(availableAt(later).getTime()).toBe(
        new Date('2026-11-02T00:00:00.000Z').getTime(),
      );
      expect(availableAt(pending).getTime()).toBe(
        new Date('2026-10-01T00:00:00.000Z').getTime(),
      );
    });

    it('requeueRetryable moves only retryable rows, and a passed pending id stays put', async () => {
      await h.port().upsertIfAbsent(
        row('retry-me', {
          status: 'retryable',
          available_at: new Date('2026-11-01T00:00:00.000Z'),
        }),
      );
      await h.port().upsertIfAbsent(
        row('leave-me', {
          status: 'pending',
          available_at: new Date('2026-10-01T00:00:00.000Z'),
        }),
      );
      const retryable = await h.port().findRetryableIds(10);
      const before = await h.stored();
      const pendingId = await h.idOf('leave-me');
      expect(await h.port().requeueRetryable([])).toBe(0);
      expect(await h.stored()).toEqual(before);
      const moved = await h.port().requeueRetryable([...retryable, pendingId]);
      expect(moved).toBe(1);
      const after = await h.stored();
      const pending = after.find(
        (entry) => entry.source_event_id === 'leave-me',
      );
      const retried = after.find(
        (entry) => entry.source_event_id === 'retry-me',
      );
      expect(pending).toEqual(
        before.find((entry) => entry.source_event_id === 'leave-me'),
      );
      expect(retried?.status).toBe('retryable');
      expect(availableAt(retried).getTime()).not.toBe(
        new Date('2026-11-01T00:00:00.000Z').getTime(),
      );
    });

    it('a failing store throws from every method and never answers created false, false, or an empty page', async () => {
      const broken = h.brokenPort();
      const sample = row('broken');
      await expect(broken.createIfAbsent(sample)).rejects.toThrow();
      await expect(broken.upsertIfAbsent(sample)).rejects.toThrow();
      await expect(
        broken.hasSourceEventOrLegacy(SOURCE, 'broken', '^broken:v\\d+$'),
      ).rejects.toThrow();
      await expect(
        broken.findExistingSourceEventIds(SOURCE, ['broken']),
      ).rejects.toThrow();
      await expect(broken.findRetryableIds(1)).rejects.toThrow();
      await expect(
        broken.requeueRetryable([new Types.ObjectId()]),
      ).rejects.toThrow();
    });
  });
}
