import type { ClientSession } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminActivityChangeRow,
  AdminActivityFilter,
  AdminActivityPort,
  AdminActivityReadRow,
} from './admin-activity.port';

/**
 * The contract every `AdminActivityPort` adapter keeps (#6402 Part 3). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins
 * for its model and connection (CI); a later store runs the same suite.
 *
 * Every read meets decoys: for each condition, a row that differs from a
 * wanted row in that condition alone, stored BEFORE the wanted rows, which
 * the call must leave out. Rows are stored out of time order, so an answer
 * that is not sorted fails. Each insert is read back outside the port with
 * every field. The required insert runs with no transaction, inside a run
 * that commits, inside a run that fails after it (nothing may stay), inside a
 * transaction its caller opened and aborts, and on a caller's session with no
 * open transaction. A store failure is a rejection from every method, never
 * an empty list or a zero.
 */
type Row = Record<string, unknown>;

export interface AdminActivityContractHarness {
  port(): AdminActivityPort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the log. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given, in the order given. */
  store(rows: Row[]): Promise<void>;
  /**
   * The log as stored, read outside any transaction, in stored order, every
   * field but the record's id and the store's own version field.
   */
  stored(): Promise<Row[]>;
  /** The store's id for 24 hex characters. */
  idOf(hex: string): unknown;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminActivityPort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
  /**
   * Runs `fn` in a transaction the caller opens on a session of its own,
   * with the token `mongoTokenFor` gives for it; commits when `fn` answers,
   * aborts and rethrows when it throws.
   */
  callerTransaction(fn: (tx: TransactionToken) => Promise<void>): Promise<void>;
  /**
   * Runs `fn` with a session the caller holds and opens no transaction on,
   * and ends the session after `fn`. MongoDB-only; omitted on non-Mongo stores.
   */
  idleSession?(fn: (session: ClientSession) => Promise<void>): Promise<void>;
  /**
   * Optional Postgres capability flag (`0052` `metadata jsonb` stores both an
   * omitted field and an explicit `null` as SQL `NULL`). Defaults to `true`.
   */
  supportsDistinctNullMetadata?: boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass.
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

const AFTER_THE_WORK = new Error('the run fails after its work is done');
const at = (time: string) => new Date(`2026-11-15T${time}.000Z`);
const ALL: AdminActivityFilter = { includeReads: true };
const PAGE = { skip: 0, limit: 50 };

/** A change row as the service hands it to an insert. */
function changeRow(extra: Partial<AdminActivityChangeRow> = {}) {
  return {
    occurred_at: at('07:08:00'),
    actor_type: 'admin',
    actor_id: '6402030a0000000000000001',
    actor_label: 'Synthetic Admin 1',
    action: 'brand.updated',
    entity_type: 'brand',
    entity_id: '6402030b0000000000000002',
    summary: 'Updated Synthetic Brand 2',
    metadata: {
      market: 'TH',
      changes: [{ field: 'name', from: 'A', to: 'B' }],
    },
    ...extra,
  } satisfies AdminActivityChangeRow;
}

/** An access-log row as the service hands it to an insert. */
function readRow(extra: Partial<AdminActivityReadRow> = {}) {
  return {
    occurred_at: at('07:09:00'),
    actor_type: 'admin',
    actor_id: '6402030a0000000000000001',
    actor_label: 'Synthetic Admin 1',
    action: 'member.viewed',
    entity_type: 'user',
    entity_id: '6402030c0000000000000003',
    summary: 'Viewed a member',
    metadata: { market: 'TH' },
    access_kind: 'read',
    expire_at: at('07:09:00'),
    ...extra,
  } satisfies AdminActivityReadRow;
}

export function describeAdminActivityPortContract(
  name: string,
  makeHarness: () => AdminActivityContractHarness,
): void {
  describe(`AdminActivityPort contract (${name})`, () => {
    const h = makeHarness();
    let serial = 0;

    /** A stored row with a fresh id: every field a log row may hold. */
    function stored(time: string, extra: Row = {}): Row {
      serial += 1;
      const hex = `6402030d${String(serial).padStart(16, '0')}`;
      return {
        _id: h.idOf(hex),
        occurred_at: at(time),
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'Synthetic Admin 1',
        action: 'brand.updated',
        entity_type: 'brand',
        entity_id: 'entity-1',
        summary: 'Updated a brand',
        metadata: { market: 'TH' },
        ...extra,
      };
    }

    /** Asks both reads of the log, and checks they agree on the rows kept. */
    async function eventsFor(filter: AdminActivityFilter): Promise<Row[]> {
      const rows = await h.port().findEvents(filter, PAGE);
      expectPlainRow(rows);
      await expect(h.port().countEvents(filter)).resolves.toBe(rows.length);
      return rows;
    }

    beforeEach(async () => {
      await h.reset();
    });

    describe('insertChange', () => {
      it('stores the row with every field as given, and nothing more', async () => {
        const first = changeRow();
        // A system row: no actor id or label, no entity id, empty metadata.
        const second: AdminActivityChangeRow = {
          occurred_at: at('07:10:00'),
          actor_type: 'system',
          action: 'job.ran',
          entity_type: 'job',
          summary: 'A job ran',
          metadata: {},
        };
        await h.port().insertChange(first);
        await h.port().insertChange(second);
        const [storedFirst, storedSecond] = await h.stored();
        expect(storedFirst).toStrictEqual(first);
        // An empty metadata may be stored as none: MongoDB's model drops an
        // empty object. Every reader takes the two alike.
        const { metadata, ...rest } = storedSecond;
        const { metadata: _empty, ...given } = second;
        expect(rest).toStrictEqual(given);
        expect(metadata ?? {}).toStrictEqual({});
        expect(await h.stored()).toHaveLength(2);
      });

      it('rejects with the store failure and stores nothing', async () => {
        const error = await failureOf(() =>
          h.brokenPort().insertChange(changeRow()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
        expect(await h.stored()).toStrictEqual([]);
      });
    });

    describe('insertRead', () => {
      it('stores the access-log row with its kind, expiry and source as given', async () => {
        const page = readRow();
        const agent = readRow({ via: 'webmcp', summary: 'Agent read' });
        await h.port().insertRead(page);
        await h.port().insertRead(agent);
        expect(await h.stored()).toStrictEqual([page, agent]);
      });

      it('rejects with the store failure', async () => {
        const error = await failureOf(() =>
          h.brokenPort().insertRead(readRow()),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('insertRequiredChange', () => {
      it('with no transaction, stores the row at once', async () => {
        const row = changeRow();
        await h.port().insertRequiredChange(row, null);
        expect(await h.stored()).toStrictEqual([row]);
      });

      it('inside a run, the row is not seen outside before the commit, and is stored after it', async () => {
        const row = changeRow();
        let seenInside: Row[] | undefined;
        await h.transactions().run(async (tx) => {
          await h.port().insertRequiredChange(row, tx);
          seenInside = await h.stored();
        });
        expect(seenInside).toStrictEqual([]);
        expect(await h.stored()).toStrictEqual([row]);
      });

      it('inside a run that fails after the insert, nothing is stored and the run rejects with its own error', async () => {
        const error = await failureOf(() =>
          h.transactions().run(async (tx) => {
            await h.port().insertRequiredChange(changeRow(), tx);
            throw AFTER_THE_WORK;
          }),
        );
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.stored()).toStrictEqual([]);
      });

      it('inside a transaction its caller opened (the session bridge), the row commits and aborts with the caller', async () => {
        const kept = changeRow({ summary: 'Committed by the caller' });
        await h.callerTransaction(async (tx) => {
          await h.port().insertRequiredChange(kept, tx);
          expect(await h.stored()).toStrictEqual([]);
        });
        expect(await h.stored()).toStrictEqual([kept]);

        const error = await failureOf(() =>
          h.callerTransaction(async (tx) => {
            await h
              .port()
              .insertRequiredChange(changeRow({ summary: 'Aborted' }), tx);
            throw AFTER_THE_WORK;
          }),
        );
        expect(error).toBe(AFTER_THE_WORK);
        expect(await h.stored()).toStrictEqual([kept]);
      });

      it('on a caller session with no open transaction, stores the row before the session ends', async () => {
        if (!h.idleSession) return;
        const row = changeRow();
        await h.idleSession(async (session) => {
          await h.port().insertRequiredChange(row, null, session);
          expect(await h.stored()).toStrictEqual([row]);
        });
        expect(await h.stored()).toStrictEqual([row]);
      });

      it('rejects with the store failure, outside a run and inside one, and the run with it', async () => {
        const outside = await failureOf(() =>
          h.brokenPort().insertRequiredChange(changeRow(), null),
        );
        expect(h.isStoreDownError(outside)).toBe(true);
        const inside = await failureOf(() =>
          h.transactions().run(async (tx) => {
            await h.brokenPort().insertRequiredChange(changeRow(), tx);
          }),
        );
        expect(h.isStoreDownError(inside)).toBe(true);
        expect(await h.stored()).toStrictEqual([]);
      });
    });

    describe('findEvents and countEvents', () => {
      it('answers every row, newest first, every field as stored, whatever order they were stored in', async () => {
        const morning = stored('10:00:00');
        const noon = stored('12:00:00', { access_kind: 'write' });
        const late = stored('11:00:00', {
          metadata: { market: 'VN', nested: { a: [1, 'two'] } },
          via: 'webmcp',
        });
        await h.store([morning, noon, late]);
        expect(await eventsFor(ALL)).toStrictEqual([noon, late, morning]);
      });

      it('pages: passes over `skip` rows and answers at most `limit`; the count is of every row', async () => {
        const rows = ['09', '13', '11', '10', '12'].map((hour) =>
          stored(`${hour}:00:00`),
        );
        await h.store(rows);
        await expect(
          h.port().findEvents(ALL, { skip: 1, limit: 2 }),
        ).resolves.toStrictEqual([rows[4], rows[2]]);
        await expect(
          h.port().findEvents(ALL, { skip: 4, limit: 2 }),
        ).resolves.toStrictEqual([rows[0]]);
        await expect(h.port().countEvents(ALL)).resolves.toBe(5);
      });

      it('keeps the rows of one actor', async () => {
        const decoy = stored('12:00:00', { actor_id: 'admin-2' });
        const wanted = stored('10:00:00');
        await h.store([decoy, wanted]);
        expect(await eventsFor({ ...ALL, actorId: 'admin-1' })).toStrictEqual([
          wanted,
        ]);
      });

      it('keeps the rows of one action', async () => {
        const decoy = stored('12:00:00', { action: 'brand.created' });
        const wanted = stored('10:00:00');
        await h.store([decoy, wanted]);
        expect(
          await eventsFor({ ...ALL, action: 'brand.updated' }),
        ).toStrictEqual([wanted]);
      });

      it('keeps the rows of one entity type', async () => {
        const decoy = stored('12:00:00', { entity_type: 'offer' });
        const wanted = stored('10:00:00');
        await h.store([decoy, wanted]);
        expect(await eventsFor({ ...ALL, entityType: 'brand' })).toStrictEqual([
          wanted,
        ]);
      });

      it("keeps the rows about one entity: its own id, or the id among a row's subjects", async () => {
        const decoy = stored('13:00:00', {
          entity_id: 'entity-9',
          metadata: { market: 'TH', subject_ids: ['entity-8'] },
        });
        const own = stored('10:00:00', { entity_id: 'entity-7' });
        const subject = stored('11:00:00', {
          entity_id: 'entity-9',
          metadata: { market: 'TH', subject_ids: ['entity-8', 'entity-7'] },
        });
        await h.store([decoy, own, subject]);
        expect(await eventsFor({ ...ALL, entityId: 'entity-7' })).toStrictEqual(
          [subject, own],
        );
      });

      it("keeps a brand's rows: the brand row, a row stamped with it, a row naming it as a subject; its entity type and entity id are not applied", async () => {
        const otherType = stored('14:00:00', {
          entity_type: 'offer',
          entity_id: 'brand-1',
        });
        const otherBrand = stored('13:00:00', { entity_id: 'brand-2' });
        const brandRow = stored('10:00:00', { entity_id: 'brand-1' });
        const stamped = stored('11:00:00', {
          entity_type: 'offer',
          entity_id: 'offer-5',
          metadata: { market: 'TH', brand_id: 'brand-1' },
        });
        const subject = stored('12:00:00', {
          entity_type: 'offer',
          entity_id: 'offer-6',
          metadata: { market: 'TH', subject_ids: ['brand-1'] },
        });
        await h.store([otherType, otherBrand, brandRow, stamped, subject]);
        expect(
          await eventsFor({
            ...ALL,
            brandId: 'brand-1',
            entityType: 'offer',
            entityId: 'offer-5',
          }),
        ).toStrictEqual([subject, stamped, brandRow]);
      });

      it('finds text in the summary, the actor label or the action, ignoring case, each character as itself', async () => {
        const decoy = stored('14:00:00', {
          summary: 'Renamed AxB',
          actor_label: 'Someone',
          action: 'brand.renamed',
        });
        const inSummary = stored('10:00:00', {
          summary: 'Renamed a.b to c',
          actor_label: 'Someone',
          action: 'brand.renamed',
        });
        const inLabel = stored('11:00:00', {
          summary: 'Other',
          actor_label: 'Admin A.B',
          action: 'brand.renamed',
        });
        const inAction = stored('12:00:00', {
          summary: 'Other',
          actor_label: 'Someone',
          action: 'x.a.b',
        });
        await h.store([decoy, inSummary, inLabel, inAction]);
        expect(await eventsFor({ ...ALL, search: 'A.b' })).toStrictEqual([
          inAction,
          inLabel,
          inSummary,
        ]);
      });

      it('with the reads left out, keeps a change stored as such and one with no kind, never a read', async () => {
        const read = stored('13:00:00', { access_kind: 'read' });
        const write = stored('10:00:00', { access_kind: 'write' });
        const unmarked = stored('11:00:00');
        await h.store([read, write, unmarked]);
        expect(await eventsFor({ includeReads: false })).toStrictEqual([
          unmarked,
          write,
        ]);
        expect(await eventsFor(ALL)).toStrictEqual([read, unmarked, write]);
      });

      it('keeps the rows on and between the two bounds', async () => {
        const before = stored('09:59:59', {
          occurred_at: new Date('2026-11-15T09:59:59.999Z'),
        });
        const after = stored('12:00:00', {
          occurred_at: new Date('2026-11-15T12:00:00.001Z'),
        });
        const start = stored('10:00:00');
        const end = stored('12:00:00');
        await h.store([before, after, start, end]);
        expect(
          await eventsFor({ ...ALL, from: at('10:00:00'), to: at('12:00:00') }),
        ).toStrictEqual([end, start]);
        expect(await eventsFor({ ...ALL, from: at('10:00:00') })).toStrictEqual(
          [after, end, start],
        );
        expect(await eventsFor({ ...ALL, to: at('12:00:00') })).toStrictEqual([
          end,
          start,
          before,
        ]);
      });

      it("keeps the rows of the admin's markets; with no markets given, every row", async () => {
        const vietnam = stored('13:00:00', { metadata: { market: 'VN' } });
        const none = stored('12:00:00', { metadata: {} });
        const thailand = stored('10:00:00');
        const malaysia = stored('11:00:00', { metadata: { market: 'MY' } });
        await h.store([vietnam, none, thailand, malaysia]);
        expect(
          await eventsFor({ ...ALL, markets: ['TH', 'MY'] }),
        ).toStrictEqual([malaysia, thailand]);
        expect(await eventsFor(ALL)).toStrictEqual([
          vietnam,
          none,
          malaysia,
          thailand,
        ]);
      });

      it('with an empty list of markets, matches no row: not the page, not the count, not the export', async () => {
        const vietnam = stored('13:00:00', { metadata: { market: 'VN' } });
        const none = stored('12:00:00', { metadata: {} });
        const thailand = stored('10:00:00');
        const malaysia = stored('11:00:00', { metadata: { market: 'MY' } });
        await h.store([vietnam, none, thailand, malaysia]);
        const filter = { ...ALL, markets: [] };
        expect(await eventsFor(filter)).toStrictEqual([]);
        await expect(h.port().countEvents(filter)).resolves.toBe(0);
        await expect(
          h.port().findEventsForExport(filter, 5),
        ).resolves.toStrictEqual([]);
        // The same rows answer when no list is given.
        await expect(h.port().countEvents(ALL)).resolves.toBe(4);
      });

      it('keeps a legacy row stored with no metadata, or null metadata, as stored: in the page, the count and the export', async () => {
        const distinctNullMetadata = h.supportsDistinctNullMetadata !== false;
        const plain = stored('10:00:00');
        const nullMetadata = stored('11:00:00', { metadata: null });
        const noMetadata = stored('12:00:00');
        delete noMetadata.metadata;
        const expectedNull = distinctNullMetadata
          ? nullMetadata
          : (() => {
              const { metadata: _omit, ...rest } = nullMetadata;
              return rest;
            })();
        // Rows with no market stay out of a market list, never out of the log.
        await h.store([plain, nullMetadata, noMetadata]);
        for (const filter of [ALL, { ...ALL, action: 'brand.updated' }]) {
          expect(await eventsFor(filter)).toStrictEqual([
            noMetadata,
            expectedNull,
            plain,
          ]);
          await expect(
            h.port().findEventsForExport(filter, 5),
          ).resolves.toStrictEqual([noMetadata, expectedNull, plain]);
        }
        expect(await eventsFor({ ...ALL, markets: ['TH'] })).toStrictEqual([
          plain,
        ]);
      });

      it('holds an entity and a search together: both must match', async () => {
        const entityOnly = stored('13:00:00', {
          entity_id: 'entity-7',
          summary: 'Nothing here',
        });
        const searchOnly = stored('12:00:00', {
          entity_id: 'entity-9',
          summary: 'Paused it',
        });
        const both = stored('10:00:00', {
          entity_id: 'entity-7',
          summary: 'Paused it',
        });
        await h.store([entityOnly, searchOnly, both]);
        expect(
          await eventsFor({ ...ALL, entityId: 'entity-7', search: 'paused' }),
        ).toStrictEqual([both]);
      });

      it('holds every condition together', async () => {
        const wanted = stored('11:00:00', {
          actor_id: 'admin-3',
          action: 'offer.paused',
          entity_type: 'offer',
          metadata: { market: 'VN' },
        });
        const decoys = [
          { actor_id: 'admin-4' },
          { action: 'offer.resumed' },
          { entity_type: 'brand' },
          { metadata: { market: 'TH' } },
          { access_kind: 'read' },
        ].map((change) => ({
          ...wanted,
          ...change,
          _id: stored('11:30:00')._id,
        }));
        await h.store([...decoys, wanted]);
        expect(
          await eventsFor({
            actorId: 'admin-3',
            action: 'offer.paused',
            entityType: 'offer',
            includeReads: false,
            from: at('11:00:00'),
            to: at('11:00:00'),
            markets: ['VN'],
          }),
        ).toStrictEqual([wanted]);
      });

      it('rejects with the store failure, never an empty page or a zero', async () => {
        const read = await failureOf(() =>
          h.brokenPort().findEvents(ALL, PAGE),
        );
        expect(h.isStoreDownError(read)).toBe(true);
        const count = await failureOf(() => h.brokenPort().countEvents(ALL));
        expect(h.isStoreDownError(count)).toBe(true);
      });
    });

    describe('findEventsForExport', () => {
      it('answers the id and the export fields only, newest first, up to the limit, for the filter', async () => {
        const decoy = stored('14:00:00', { action: 'brand.created' });
        const oldest = stored('09:00:00');
        const middle = stored('10:00:00', {
          access_kind: 'read',
          via: 'webmcp',
          expire_at: at('23:00:00'),
          extra_field: 'not exported',
        });
        const newest = stored('11:00:00', { access_kind: 'write' });
        await h.store([decoy, oldest, middle, newest]);
        const filter = { ...ALL, action: 'brand.updated' };
        const rows = await h.port().findEventsForExport(filter, 2);
        expectPlainRow(rows);
        const { expire_at: _expiry, extra_field: _extra, ...exported } = middle;
        expect(rows).toStrictEqual([newest, exported]);
        await expect(
          h.port().findEventsForExport(filter, 5),
        ).resolves.toHaveLength(3);
      });

      it('with a list of markets, answers only the rows of those markets: the export keeps the scope the page and the count keep', async () => {
        const base = { action: 'brand.updated' };
        const vietnam = stored('13:00:00', {
          ...base,
          metadata: { market: 'VN' },
        });
        const none = stored('12:00:00', { ...base, metadata: {} });
        const thailand = stored('10:00:00', base);
        const malaysia = stored('11:00:00', {
          ...base,
          metadata: { market: 'MY' },
        });
        const otherAction = stored('14:00:00', {
          action: 'brand.created',
          metadata: { market: 'TH' },
        });
        await h.store([vietnam, none, otherAction, thailand, malaysia]);
        const filter = {
          ...ALL,
          action: 'brand.updated',
          markets: ['TH', 'MY'],
        };
        const rows = await h.port().findEventsForExport(filter, 5);
        expectPlainRow(rows);
        expect(rows).toStrictEqual([malaysia, thailand]);
        await expect(h.port().countEvents(filter)).resolves.toBe(rows.length);
        await expect(
          h.port().findEventsForExport({ ...filter, markets: ['VN'] }, 5),
        ).resolves.toStrictEqual([vietnam]);
        await expect(
          h.port().findEventsForExport({ ...filter, markets: ['TH'] }, 5),
        ).resolves.toStrictEqual([thailand]);
      });

      it('rejects with the store failure, never an empty file', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findEventsForExport(ALL, 5),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });

    describe('findEntityHistory and countEntityHistory', () => {
      const query = {
        entityType: 'user',
        entityId: 'member-1',
        actions: ['user.frozen', 'user.unfrozen'],
      };

      it("answers one entity's changes of the given actions, newest first, never a read, and pages", async () => {
        const base = { entity_type: 'user', entity_id: 'member-1' };
        const decoys = [
          stored('15:00:00', {
            ...base,
            entity_type: 'brand',
            action: 'user.frozen',
          }),
          stored('15:00:01', {
            ...base,
            entity_id: 'member-2',
            action: 'user.frozen',
          }),
          stored('15:00:02', { ...base, action: 'user.viewed' }),
          stored('15:00:03', {
            ...base,
            action: 'user.frozen',
            access_kind: 'read',
          }),
          stored('15:00:04', {
            entity_type: 'user',
            entity_id: 'member-9',
            action: 'user.frozen',
            metadata: { market: 'TH', subject_ids: ['member-1'] },
          }),
        ];
        const frozen = stored('10:00:00', { ...base, action: 'user.frozen' });
        const unfrozen = stored('12:00:00', {
          ...base,
          action: 'user.unfrozen',
          access_kind: 'write',
        });
        const refrozen = stored('11:00:00', {
          ...base,
          action: 'user.frozen',
          metadata: { market: 'VN' },
        });
        await h.store([...decoys, frozen, unfrozen, refrozen]);
        const rows = await h.port().findEntityHistory(query, PAGE);
        expectPlainRow(rows);
        expect(rows).toStrictEqual([unfrozen, refrozen, frozen]);
        await expect(
          h.port().findEntityHistory(query, { skip: 1, limit: 1 }),
        ).resolves.toStrictEqual([refrozen]);
        await expect(h.port().countEntityHistory(query)).resolves.toBe(3);
      });

      it('with an empty list of actions, matches no row: not the page, not the count', async () => {
        const base = { entity_type: 'user', entity_id: 'member-1' };
        await h.store([
          stored('10:00:00', { ...base, action: 'user.frozen' }),
          stored('11:00:00', { ...base, action: 'user.unfrozen' }),
        ]);
        const none = { ...query, actions: [] };
        await expect(
          h.port().findEntityHistory(none, PAGE),
        ).resolves.toStrictEqual([]);
        await expect(h.port().countEntityHistory(none)).resolves.toBe(0);
        // The same rows answer when the actions are listed.
        await expect(h.port().countEntityHistory(query)).resolves.toBe(2);
      });

      it('rejects with the store failure, never an empty history or a zero', async () => {
        const read = await failureOf(() =>
          h.brokenPort().findEntityHistory(query, PAGE),
        );
        expect(h.isStoreDownError(read)).toBe(true);
        const count = await failureOf(() =>
          h.brokenPort().countEntityHistory(query),
        );
        expect(h.isStoreDownError(count)).toBe(true);
      });
    });

    describe('findActorLabels', () => {
      it("answers each matching row's id, entity id and actor label, and no other row", async () => {
        const base = { entity_type: 'conversion', action: 'reward.converted' };
        const decoys = [
          stored('10:00:00', {
            ...base,
            entity_type: 'reward',
            entity_id: 'c-1',
          }),
          stored('10:00:01', {
            ...base,
            action: 'reward.viewed',
            entity_id: 'c-1',
          }),
          stored('10:00:02', { ...base, entity_id: 'c-3' }),
        ];
        const first = stored('11:00:00', { ...base, entity_id: 'c-1' });
        const second = stored('11:00:01', { ...base, entity_id: 'c-2' });
        const unlabelled = stored('11:00:02', { ...base, entity_id: 'c-2' });
        delete unlabelled.actor_label;
        await h.store([...decoys, first, second, unlabelled]);
        const rows = await h.port().findActorLabels({
          entityType: 'conversion',
          entityIds: ['c-1', 'c-2'],
          action: 'reward.converted',
        });
        expectPlainRow(rows);
        const pick = (row: Row) => ({
          _id: row._id,
          entity_id: row.entity_id,
          ...('actor_label' in row ? { actor_label: row.actor_label } : {}),
        });
        const byId = (left: Row, right: Row) =>
          String(left._id).localeCompare(String(right._id));
        expect([...(rows as Row[])].sort(byId)).toStrictEqual(
          [first, second, unlabelled].map(pick).sort(byId),
        );
      });

      it('with an empty list of entity ids, answers no row, whatever the type and action hold', async () => {
        const base = { entity_type: 'conversion', action: 'reward.converted' };
        await h.store([
          stored('10:00:00', { ...base, entity_id: 'c-1' }),
          stored('11:00:00', { ...base, entity_id: 'c-2' }),
        ]);
        const asked = {
          entityType: 'conversion',
          action: 'reward.converted',
        };
        await expect(
          h.port().findActorLabels({ ...asked, entityIds: [] }),
        ).resolves.toStrictEqual([]);
        await expect(
          h.port().findActorLabels({ ...asked, entityIds: ['c-1'] }),
        ).resolves.toHaveLength(1);
      });

      it('rejects with the store failure, never an empty answer', async () => {
        const error = await failureOf(() =>
          h.brokenPort().findActorLabels({
            entityType: 'conversion',
            entityIds: ['c-1'],
            action: 'reward.converted',
          }),
        );
        expect(h.isStoreDownError(error)).toBe(true);
      });
    });
  });
}
