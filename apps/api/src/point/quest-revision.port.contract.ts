import type { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { QuestRevisionPort } from './quest-revision.port';
import {
  fixtureId,
  offerId,
  questId,
  type CatalogSeed,
} from './quest-task-catalog.port.contract';

type Harness = {
  port(): QuestRevisionPort;
  brokenPort(): QuestRevisionPort;
  reset(): Promise<void>;
  seed(rows: CatalogSeed): Promise<void>;
};

const start = new Date('2099-08-01T00:00:00.000Z');
const end = new Date('2099-08-31T23:59:59.999Z');
const window = { start, end };
const before = (date: Date) => new Date(date.getTime() - 1);
const after = (date: Date) => new Date(date.getTime() + 1);

/** The offer read has no sort, so the contract compares rows by id. */
function byId<Row extends { _id?: unknown }>(rows: Row[]): Row[] {
  return [...rows].sort((left, right) =>
    (left._id as Types.ObjectId)
      .toHexString()
      .localeCompare((right._id as Types.ObjectId).toHexString()),
  );
}

export function describeQuestRevisionPortContract(
  name: string,
  harness: () => Harness,
) {
  describe(`QuestRevisionPort contract (${name})`, () => {
    beforeEach(async () => harness().reset());

    /** The overlap answer with only `row` stored. */
    async function overlapWith(
      row: Record<string, unknown>,
      excludeId?: Types.ObjectId | null,
    ): Promise<boolean> {
      const { port, reset, seed } = harness();
      await reset();
      await seed({ quests: [row] });
      return port().publishedQuestOverlapping('ggq', window, excludeId);
    }

    it('sourceAtRevisions answers true only for the non-draft source holding both expected revisions', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [
          {
            _id: fixtureId(10),
            publication_status: 'published',
            campaign_revision: 2,
            config_revision: 3,
          },
          // A legacy quest has no publication status and still counts.
          { _id: fixtureId(11), campaign_revision: 2, config_revision: 3 },
          // The decoy: both revisions match, but it is a draft.
          {
            _id: fixtureId(12),
            publication_status: 'draft',
            campaign_revision: 2,
            config_revision: 3,
          },
        ],
      });

      await expect(port().sourceAtRevisions(fixtureId(10), 2, 3)).resolves.toBe(
        true,
      );
      await expect(port().sourceAtRevisions(fixtureId(11), 2, 3)).resolves.toBe(
        true,
      );
      await expect(port().sourceAtRevisions(fixtureId(12), 2, 3)).resolves.toBe(
        false,
      );
      // Another quest holds the revisions, but not this id.
      await expect(port().sourceAtRevisions(fixtureId(13), 2, 3)).resolves.toBe(
        false,
      );
      // Each revision on its own.
      await expect(port().sourceAtRevisions(fixtureId(10), 1, 3)).resolves.toBe(
        false,
      );
      await expect(port().sourceAtRevisions(fixtureId(10), 2, 4)).resolves.toBe(
        false,
      );
    });

    it('sourceAtRevisions matches an expected revision of 0 to a stored 0 or an absent field, never to null or another number', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [
          { _id: fixtureId(20), campaign_revision: 0, config_revision: 0 },
          { _id: fixtureId(21) },
          { _id: fixtureId(22), campaign_revision: null, config_revision: 0 },
          { _id: fixtureId(23), campaign_revision: 0, config_revision: null },
          { _id: fixtureId(24), campaign_revision: 1, config_revision: 0 },
          { _id: fixtureId(25), campaign_revision: 0, config_revision: 1 },
        ],
      });

      const answers = await Promise.all(
        [20, 21, 22, 23, 24, 25].map((number) =>
          port().sourceAtRevisions(fixtureId(number), 0, 0),
        ),
      );
      expect(answers).toEqual([true, true, false, false, false, false]);
      // A revision above 0 never matches an absent field.
      await expect(port().sourceAtRevisions(fixtureId(21), 1, 1)).resolves.toBe(
        false,
      );
      await expect(port().sourceAtRevisions(fixtureId(24), 1, 0)).resolves.toBe(
        true,
      );
      await expect(port().sourceAtRevisions(fixtureId(25), 0, 1)).resolves.toBe(
        true,
      );
    });

    it('publishedQuestOverlapping answers true for a non-draft monthly quest touching either bound of the window', async () => {
      const inside = {
        _id: fixtureId(30),
        quest_type: 'ggq',
        publication_status: 'published',
        start_date: start,
        end_date: end,
      };
      await expect(overlapWith(inside, fixtureId(39))).resolves.toBe(true);
      // Ends on the window's first instant.
      await expect(
        overlapWith({
          ...inside,
          start_date: new Date('2099-07-01T00:00:00.000Z'),
          end_date: start,
        }),
      ).resolves.toBe(true);
      // Starts on the window's last instant.
      await expect(
        overlapWith({
          ...inside,
          start_date: end,
          end_date: new Date('2099-09-30T00:00:00.000Z'),
        }),
      ).resolves.toBe(true);
      // A legacy quest: no kind and no publication status.
      await expect(
        overlapWith({ _id: fixtureId(31), start_date: start, end_date: end }),
      ).resolves.toBe(true);
      // A stored null kind is a monthly quest too.
      await expect(overlapWith({ ...inside, quest_type: null })).resolves.toBe(
        true,
      );
    });

    it('publishedQuestOverlapping leaves out a draft, a sponsor quest, the excluded id and a window that ends or starts just outside', async () => {
      const inside = {
        _id: fixtureId(40),
        quest_type: 'ggq',
        publication_status: 'published',
        start_date: start,
        end_date: end,
      };
      await expect(
        overlapWith({ ...inside, publication_status: 'draft' }),
      ).resolves.toBe(false);
      await expect(
        overlapWith({ ...inside, quest_type: 'sponsor' }),
      ).resolves.toBe(false);
      await expect(overlapWith(inside, fixtureId(40))).resolves.toBe(false);
      await expect(
        overlapWith({
          ...inside,
          start_date: new Date('2099-07-01T00:00:00.000Z'),
          end_date: before(start),
        }),
      ).resolves.toBe(false);
      await expect(
        overlapWith({
          ...inside,
          start_date: after(end),
          end_date: new Date('2099-09-30T00:00:00.000Z'),
        }),
      ).resolves.toBe(false);
    });

    it('publishedQuestOverlapping excludes no quest when no id is given', async () => {
      const row = {
        _id: fixtureId(50),
        publication_status: 'published',
        start_date: start,
        end_date: end,
      };
      await expect(overlapWith(row, null)).resolves.toBe(true);
      await expect(overlapWith(row, undefined)).resolves.toBe(true);
      await expect(overlapWith(row)).resolves.toBe(true);
    });

    it('publishedQuestOverlapping answers false for a sponsor quest and reads nothing', async () => {
      const { port, brokenPort, seed } = harness();
      await seed({
        quests: [
          {
            _id: fixtureId(60),
            quest_type: 'ggq',
            publication_status: 'published',
            start_date: start,
            end_date: end,
          },
          {
            _id: fixtureId(61),
            quest_type: 'sponsor',
            publication_status: 'published',
            start_date: start,
            end_date: end,
          },
        ],
      });
      await expect(
        port().publishedQuestOverlapping('sponsor', window, null),
      ).resolves.toBe(false);
      // A read on the broken store would reject.
      await expect(
        brokenPort().publishedQuestOverlapping('sponsor', window, questId),
      ).resolves.toBe(false);
    });

    it('activeApprovedOfferIdentities answers the requested offers that are neither disabled, pending review nor rejected, with only their identity fields', async () => {
      const { port, seed } = harness();
      const identity = (number: number) => ({
        _id: fixtureId(number),
        offer_id: number,
        merchant_id: number + 1000,
      });
      await seed({
        offers: [
          {
            ...identity(70),
            status: 'approved',
            disabled: false,
            offer_name: 'Field outside the projection',
          },
          // No status and no disabled flag.
          identity(71),
          { ...identity(72), disabled: null, status: null },
          // The decoys: each fails one predicate.
          { ...identity(73), disabled: true },
          { ...identity(74), status: 'pending_review' },
          { ...identity(75), status: 'rejected' },
          // Active, but not requested.
          identity(76),
          // Requested, but only its id is stored.
          { _id: fixtureId(77) },
        ],
      });

      const rows = await port().activeApprovedOfferIdentities(
        [70, 71, 72, 73, 74, 75, 77, 78].map(fixtureId),
      );
      rows.forEach((row) => expectPlainRow(row));
      expect(byId(rows)).toStrictEqual([
        identity(70),
        identity(71),
        identity(72),
        { _id: fixtureId(77) },
      ]);
    });

    it('activeApprovedOfferIdentities answers an empty list for no ids or no match', async () => {
      const { port, seed } = harness();
      await seed({
        offers: [{ _id: fixtureId(80), offer_id: 1, merchant_id: 2 }],
      });
      await expect(port().activeApprovedOfferIdentities([])).resolves.toEqual(
        [],
      );
      await expect(
        port().activeApprovedOfferIdentities([fixtureId(81)]),
      ).resolves.toEqual([]);
    });

    it('sourceAtRevisions propagates a failed quest read', async () => {
      await expect(
        harness().brokenPort().sourceAtRevisions(questId, 0, 0),
      ).rejects.toMatchObject({ code: 2 });
    });

    it('publishedQuestOverlapping propagates a failed quest read', async () => {
      await expect(
        harness().brokenPort().publishedQuestOverlapping('ggq', window, null),
      ).rejects.toMatchObject({ code: 2 });
    });

    it('activeApprovedOfferIdentities propagates a failed offer read', async () => {
      await expect(
        harness().brokenPort().activeApprovedOfferIdentities([offerId]),
      ).rejects.toMatchObject({ code: 2 });
    });
  });
}
