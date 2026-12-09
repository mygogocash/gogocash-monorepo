import type { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { QuestAutoClosePort } from './quest-auto-close.port';
import {
  fixtureId,
  type CatalogSeed,
} from './quest-task-catalog.port.contract';

const start = new Date('2026-10-31T17:00:00.000Z');
const end = new Date('2026-11-28T00:00:00.000Z');

type Harness = {
  port(): QuestAutoClosePort;
  brokenPort(): QuestAutoClosePort;
  reset(): Promise<void>;
  seed(rows: CatalogSeed): Promise<void>;
  capabilities?: {
    /** PG `0030` stores absent and explicit-null `status` identically as SQL `NULL`. */
    supportsExplicitNullStatus?: boolean;
    /** PG `0030` declares `end_date timestamptz` so non-date strings cannot be stored. */
    supportsUnreadableEndDate?: boolean;
    /** Custom verifier for broken-store errors (defaults to Mongo error `{ code: 2 }`). */
    expectBrokenError?: (error: unknown) => void;
  };
};

/** The sweep's query has no sort, so the contract compares rows by id. */
function byId<Row extends { _id: unknown }>(rows: Row[]): Row[] {
  return [...rows].sort((left, right) =>
    (left._id as Types.ObjectId)
      .toHexString()
      .localeCompare((right._id as Types.ObjectId).toHexString()),
  );
}

export function describeQuestAutoClosePortContract(
  name: string,
  harness: () => Harness,
) {
  describe(`QuestAutoClosePort contract (${name})`, () => {
    beforeEach(async () => harness().reset());

    it('questsNotClosed answers every quest not stored closed, a missing or null status included, and leaves a closed quest out', async () => {
      const { port, seed, capabilities } = harness();
      const due = {
        start_date: start,
        end_date: end,
        campaign_revision: 2,
      };
      const supportsNullStatus =
        capabilities?.supportsExplicitNullStatus !== false;
      await seed({
        quests: [
          { _id: fixtureId(21), status: 'open', ...due },
          // The decoy: every field the same, but stored closed.
          { _id: fixtureId(22), status: 'close', ...due },
          { _id: fixtureId(23), ...due },
          ...(supportsNullStatus
            ? [{ _id: fixtureId(24), status: null, ...due }]
            : []),
          { _id: fixtureId(25), status: 'scheduled', ...due },
        ],
      });

      const rows = await port().questsNotClosed();
      rows.forEach((row) => expectPlainRow(row));
      expect(byId(rows)).toStrictEqual([
        { _id: fixtureId(21), status: 'open', ...due },
        { _id: fixtureId(23), ...due },
        ...(supportsNullStatus
          ? [{ _id: fixtureId(24), status: null, ...due }]
          : []),
        { _id: fixtureId(25), status: 'scheduled', ...due },
      ]);
    });

    it('questsNotClosed answers only the five candidate fields, each as stored, and leaves absent fields absent', async () => {
      const { port, seed, capabilities } = harness();
      const endDateField =
        capabilities?.supportsUnreadableEndDate === false
          ? {}
          : { end_date: 'unreadable' };
      await seed({
        quests: [
          {
            _id: fixtureId(31),
            status: 'open',
            start_date: start,
            ...endDateField,
            campaign_revision: 7,
            // Stored fields outside the projection.
            name: 'Field outside candidate projection',
            tasks: [{ task_key: 'brand-shop' }],
            rewards: [{ rank: 1, point: 100 }],
          },
          { _id: fixtureId(32), status: 'open' },
        ],
      });

      const rows = await port().questsNotClosed();
      rows.forEach((row) => expectPlainRow(row));
      expect(byId(rows)).toStrictEqual([
        {
          _id: fixtureId(31),
          status: 'open',
          start_date: start,
          ...endDateField,
          campaign_revision: 7,
        },
        { _id: fixtureId(32), status: 'open' },
      ]);
      expect(byId(rows)[0].start_date).toBeInstanceOf(Date);
    });

    it('questsNotClosed answers an empty list when no quest is stored or every quest is closed', async () => {
      const { port, seed } = harness();
      await expect(port().questsNotClosed()).resolves.toEqual([]);
      await seed({
        quests: [
          { _id: fixtureId(41), status: 'close', end_date: end },
          { _id: fixtureId(42), status: 'close' },
        ],
      });
      await expect(port().questsNotClosed()).resolves.toEqual([]);
    });

    it('questsNotClosed propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .questsNotClosed()
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error);
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });
  });
}
