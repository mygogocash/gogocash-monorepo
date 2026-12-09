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
  /** Every stored quest, read outside the port. */
  storedQuests(): Promise<Record<string, unknown>[]>;
  capabilities?: {
    /** PG `0030` stores absent and explicit-null revision counters identically as SQL `NULL`. */
    supportsExplicitNullRevisions?: boolean;
    expectDuplicateError?: (error: unknown) => void;
    expectBrokenError?: (error: unknown, operation: 'read' | 'write') => void;
  };
};

const start = new Date('2099-08-01T00:00:00.000Z');
const end = new Date('2099-08-31T23:59:59.999Z');
const window = { start, end };
const before = (date: Date) => new Date(date.getTime() - 1);
const after = (date: Date) => new Date(date.getTime() + 1);

const sourceId = fixtureId(90);
const draftId = fixtureId(91);

/** A revision draft as `QuestRevisionService.createRevision` builds it. */
function revisionDraft(overrides: Record<string, unknown> = {}): Record<
  string,
  unknown
> & {
  _id: Types.ObjectId;
  revision_request_key: string;
} {
  return {
    _id: draftId,
    revision_of: sourceId,
    revision_source_campaign_revision: 2,
    revision_source_config_revision: 3,
    revision_reason: 'Prepare the next campaign',
    revision_created_by: fixtureId(99).toHexString(),
    revision_request_key: 'quest-revision:august-2099',
    revision_payload_hash: '1'.repeat(64),
    publication_status: 'draft',
    blocked_decisions: ['legacy_points_threshold_semantics'],
    campaign_revision: 0,
    config_revision: 0,
    reward_model: 'task_v2',
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all' },
    reward_caps: { max_awards_per_user: 3, max_referrals_per_user: 20 },
    start_date: start,
    end_date: end,
    status: 'scheduled',
    reward_status: false,
    reward_distribution_mode: 'scheduled',
    reward_distribution_delay_days: 7,
    reward_distribution_scheduled_at: new Date('2099-09-07T00:00:00.000Z'),
    name: 'GGQ August 2099',
    facebook_post: '',
    facebook_page: '',
    line: '',
    banner_en: 'https://cdn.example/banner-en.png',
    banner_th: 'https://cdn.example/banner-th.png',
    banner_assets: {},
    rewards: [
      { rank: 1, reward: 1200, currency: 'THB' },
      { rank: 2, reward: 600, currency: 'USD' },
    ],
    tasks: [
      {
        task_key: 'task-brand',
        task_type: 'brand_purchase',
        offer: offerId,
        offer_id: 10,
        merchant_id: 20,
        points: 50,
        extra_point: 50,
        sort_order: 0,
      },
    ],
    revision_number: 2,
    ...overrides,
  } as Record<string, unknown> & {
    _id: Types.ObjectId;
    revision_request_key: string;
  };
}

/** The reward and payout fields a draft carries, as the service gives them. */
const REWARD_FIELDS = [
  'reward_caps',
  'reward_distribution_mode',
  'reward_distribution_delay_days',
  'reward_distribution_scheduled_at',
  'reward_status',
  'reward_model',
  'rewards',
  'blocked_decisions',
  'campaign_revision',
  'config_revision',
  'revision_number',
  'publication_status',
] as const;

const startsAfter = new Date('2099-07-15T00:00:00.000Z');
const publication = {
  publishedAt: startsAfter,
  publishedBy: fixtureId(98).toHexString(),
  requestKey: 'quest-publish:august-2099',
  payloadHash: 'a'.repeat(64),
};
/**
 * The publish compare-and-set's expectation. Every predicate has its own
 * value (campaign 4, config 5, source campaign 2, source config 3), so a
 * filter that crosses two of them misses the draft (#7970 M1).
 */
const expected = {
  campaignRevision: 4,
  configRevision: 5,
  sourceCampaignRevision: 2,
  sourceConfigRevision: 3,
  startsAfter,
};

/**
 * A draft that holds `expected`, stored with a `status` other than the
 * `'scheduled'` the publication sets, so a publication that leaves `status`
 * alone shows in the answer and the stored row (#7970 M2).
 */
function publishableDraft(overrides: Record<string, unknown> = {}) {
  return revisionDraft({
    campaign_revision: expected.campaignRevision,
    config_revision: expected.configRevision,
    status: 'open',
    ...overrides,
  });
}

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
      const { port, seed, capabilities } = harness();
      const supportsNullRevisions =
        capabilities?.supportsExplicitNullRevisions !== false;
      await seed({
        quests: [
          { _id: fixtureId(20), campaign_revision: 0, config_revision: 0 },
          { _id: fixtureId(21) },
          ...(supportsNullRevisions
            ? [
                {
                  _id: fixtureId(22),
                  campaign_revision: null,
                  config_revision: 0,
                },
                {
                  _id: fixtureId(23),
                  campaign_revision: 0,
                  config_revision: null,
                },
              ]
            : []),
          { _id: fixtureId(24), campaign_revision: 1, config_revision: 0 },
          { _id: fixtureId(25), campaign_revision: 0, config_revision: 1 },
        ],
      });

      const ids = supportsNullRevisions
        ? [20, 21, 22, 23, 24, 25]
        : [20, 21, 24, 25];
      const answers = await Promise.all(
        ids.map((number) => port().sourceAtRevisions(fixtureId(number), 0, 0)),
      );
      expect(answers).toEqual(
        supportsNullRevisions
          ? [true, true, false, false, false, false]
          : [true, true, false, false],
      );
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
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .sourceAtRevisions(questId, 0, 0)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('publishedQuestOverlapping propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .publishedQuestOverlapping('ggq', window, null)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('activeApprovedOfferIdentities propagates a failed offer read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .activeApprovedOfferIdentities([offerId])
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });
    it('questById answers the stored quest as a plain row with every stored field, or null', async () => {
      const { port, seed } = harness();
      const stored = {
        _id: fixtureId(100),
        publication_status: 'published',
        campaign_revision: 2,
        // A field the schema does not name is still answered (a lean read).
        unschemaed_field: 'kept',
        rewards: [{ rank: 1, reward: 10 }],
      };
      const draft = revisionDraft();
      await seed({ quests: [stored, { _id: fixtureId(101) }, draft] });

      const row = await port().questById(fixtureId(100));
      expectPlainRow(row);
      expect(row).toStrictEqual(stored);
      // A draft is read as any other quest: the publish step reads one.
      const draftRow = await port().questById(draftId);
      expectPlainRow(draftRow);
      expect(draftRow).toStrictEqual(draft);
      await expect(port().questById(fixtureId(102))).resolves.toBeNull();
    });

    it('revisionOwners answers the quest with the draft id and the quest holding the request key, each or null', async () => {
      const { port, seed } = harness();
      const idOwner = {
        _id: fixtureId(110),
        revision_request_key: 'quest-revision:another-key',
      };
      const requestOwner = {
        _id: fixtureId(111),
        revision_request_key: 'quest-revision:the-key',
      };
      // The decoy: a quest publishing under the key holds no revision key.
      const decoy = {
        _id: fixtureId(112),
        publish_request_key: 'quest-revision:the-key',
      };
      await seed({ quests: [idOwner, requestOwner, decoy] });

      const owners = await port().revisionOwners(
        fixtureId(110),
        'quest-revision:the-key',
      );
      expectPlainRow(owners.idOwner);
      expectPlainRow(owners.requestOwner);
      expect(owners).toStrictEqual({ idOwner, requestOwner });
      await expect(
        port().revisionOwners(fixtureId(113), 'quest-revision:no-owner'),
      ).resolves.toStrictEqual({ idOwner: null, requestOwner: null });
      // One row may own both.
      await expect(
        port().revisionOwners(fixtureId(111), 'quest-revision:the-key'),
      ).resolves.toStrictEqual({ idOwner: requestOwner, requestOwner });
    });

    it('insertRevisionDraft stores a new draft with every reward field as given and answers the stored row', async () => {
      const { port, seed, storedQuests } = harness();
      const source = { _id: sourceId, publication_status: 'published' };
      await seed({ quests: [source] });
      const draft = revisionDraft();

      const answer = await port().insertRevisionDraft(draft);
      expect(answer.outcome).toBe('upserted');
      const row = (answer as { row: Record<string, unknown> }).row;
      expectPlainRow(row);
      for (const field of REWARD_FIELDS) {
        expect({ field, value: row[field] }).toEqual({
          field,
          value: draft[field],
        });
      }
      expect(row).toMatchObject({
        _id: draftId,
        revision_of: sourceId,
        revision_request_key: draft.revision_request_key,
        revision_payload_hash: '1'.repeat(64),
        tasks: [expect.objectContaining({ offer: offerId, points: 50 })],
      });
      const stored = await storedQuests();
      expect(stored).toHaveLength(2);
      expect(
        stored.find((quest) => String(quest._id) === String(draftId)),
      ).toStrictEqual(row);
    });

    it('insertRevisionDraft answers the stored draft, unchanged, for the same id and request key', async () => {
      const { port, storedQuests } = harness();
      const first = await port().insertRevisionDraft(revisionDraft());
      const [before] = await storedQuests();

      const replay = await port().insertRevisionDraft(
        revisionDraft({
          revision_payload_hash: '2'.repeat(64),
          revision_number: 3,
        }),
      );
      expect(replay).toMatchObject({
        outcome: 'upserted',
        row: {
          _id: draftId,
          revision_payload_hash: '1'.repeat(64),
          revision_number: 2,
        },
      });
      const after = await storedQuests();
      expect(after).toHaveLength(1);
      // Only the write time moves; the draft keeps every field it had.
      const { updatedAt: _before, ...kept } = before;
      expect(after[0]).toMatchObject(kept);
      expect((first as { row: unknown }).row).toMatchObject(kept);
    });

    it.each([
      [
        'its id, under another request key',
        { _id: draftId, revision_request_key: 'quest-revision:other' },
      ],
      [
        'its request key, under another id',
        {
          _id: fixtureId(120),
          revision_request_key: 'quest-revision:august-2099',
        },
      ],
      [
        'its lineage number',
        { _id: fixtureId(121), revision_of: sourceId, revision_number: 2 },
      ],
    ])(
      'insertRevisionDraft answers duplicate and writes nothing when another quest holds %s',
      async (_name, holder) => {
        const { port, seed, storedQuests } = harness();
        await seed({ quests: [holder] });
        const before = await storedQuests();

        await expect(
          port().insertRevisionDraft(revisionDraft()),
        ).resolves.toEqual({ outcome: 'duplicate' });
        await expect(storedQuests()).resolves.toStrictEqual(before);
      },
    );

    it('insertRevisionDraft stores the draft beside another lineage number and another source', async () => {
      const { port, seed, storedQuests } = harness();
      await seed({
        quests: [
          { _id: fixtureId(122), revision_of: sourceId, revision_number: 1 },
          {
            _id: fixtureId(123),
            revision_of: fixtureId(124),
            revision_number: 2,
          },
        ],
      });
      await expect(
        port().insertRevisionDraft(revisionDraft()),
      ).resolves.toMatchObject({ outcome: 'upserted', row: { _id: draftId } });
      await expect(storedQuests()).resolves.toHaveLength(3);
    });

    it('insertRevisionDraft gives one draft to two concurrent inserts of one key', async () => {
      const { port, storedQuests } = harness();
      const answers = await Promise.all([
        port().insertRevisionDraft(revisionDraft()),
        port().insertRevisionDraft(revisionDraft()),
      ]);
      // The loser either finds the winner's row or meets its key.
      for (const answer of answers) {
        if (answer.outcome === 'upserted') {
          expect(answer.row).toMatchObject({ _id: draftId });
        } else {
          expect(answer).toEqual({ outcome: 'duplicate' });
        }
      }
      expect(answers.some(({ outcome }) => outcome === 'upserted')).toBe(true);
      await expect(storedQuests()).resolves.toHaveLength(1);
    });

    it('insertRevisionDraft gives one lineage number to only one of two drafts racing for it', async () => {
      const { port, storedQuests } = harness();
      const answers = await Promise.all([
        port().insertRevisionDraft(revisionDraft()),
        port().insertRevisionDraft(
          revisionDraft({
            _id: fixtureId(125),
            revision_request_key: 'quest-revision:racing-key',
          }),
        ),
      ]);
      expect(answers.map(({ outcome }) => outcome).sort()).toEqual([
        'duplicate',
        'upserted',
      ]);
      const stored = await storedQuests();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        revision_of: sourceId,
        revision_number: 2,
      });
    });

    it('publishDraft publishes a draft that holds every expectation and answers the published row', async () => {
      const { port, seed, storedQuests } = harness();
      const draft = publishableDraft();
      await seed({ quests: [draft] });
      // The draft holds distinct revisions and a status the write replaces.
      await expect(storedQuests()).resolves.toStrictEqual([
        expect.objectContaining({
          campaign_revision: 4,
          config_revision: 5,
          status: 'open',
        }),
      ]);

      const row = await port().publishDraft(draftId, expected, publication);
      expectPlainRow(row);
      expect(row).toMatchObject({
        ...Object.fromEntries(
          REWARD_FIELDS.filter((field) => field !== 'publication_status').map(
            (field) => [field, draft[field]],
          ),
        ),
        _id: draftId,
        publication_status: 'published',
        published_at: publication.publishedAt,
        published_by: publication.publishedBy,
        publish_request_key: publication.requestKey,
        publish_payload_hash: publication.payloadHash,
        status: 'scheduled',
      });
      const stored = await storedQuests();
      expect(stored).toStrictEqual([row]);
      expect(stored[0]).toMatchObject({
        campaign_revision: 4,
        config_revision: 5,
        publication_status: 'published',
        status: 'scheduled',
      });
    });

    it.each([
      ['another id', {}, { id: fixtureId(130) }],
      ['a published quest', { publication_status: 'published' }, {}],
      ['a legacy quest with no status', { publication_status: undefined }, {}],
      ['another campaign revision', { campaign_revision: 1 }, {}],
      ['another config revision', { config_revision: 1 }, {}],
      ['no campaign revision', { campaign_revision: undefined }, {}],
      ['no config revision', { config_revision: undefined }, {}],
      // The service's pre-check reads a missing counter as 0, so expected 0 is
      // the one missing-counter state that reaches this compare-and-set; a
      // missing counter still misses there (#7970 M3).
      [
        'no campaign revision, expected campaign 0',
        { campaign_revision: undefined },
        { expected: { ...expected, campaignRevision: 0 } },
      ],
      [
        'no config revision, expected config 0',
        { config_revision: undefined },
        { expected: { ...expected, configRevision: 0 } },
      ],
      [
        'the campaign and config revisions crossed (campaign 5, config 4)',
        { campaign_revision: 5, config_revision: 4 },
        {},
      ],
      [
        'another source campaign revision',
        { revision_source_campaign_revision: 9 },
        {},
      ],
      [
        'another source config revision',
        { revision_source_config_revision: 9 },
        {},
      ],
      [
        'no source campaign revision',
        { revision_source_campaign_revision: undefined },
        {},
      ],
      [
        'no source config revision',
        { revision_source_config_revision: undefined },
        {},
      ],
      [
        'the source revisions crossed (source campaign 3, source config 2)',
        {
          revision_source_campaign_revision: 3,
          revision_source_config_revision: 2,
        },
        {},
      ],
      ['a window that starts at the instant', { start_date: startsAfter }, {}],
      [
        'a window that started before the instant',
        { start_date: new Date(startsAfter.getTime() - 1) },
        {},
      ],
    ])(
      'publishDraft answers stale and writes nothing for %s',
      async (
        _name,
        stored,
        call: { id?: Types.ObjectId; expected?: typeof expected },
      ) => {
        const { port, seed, storedQuests } = harness();
        const draft = Object.fromEntries(
          Object.entries(publishableDraft(stored)).filter(
            ([, value]) => value !== undefined,
          ),
        );
        await seed({ quests: [draft] });
        const before = await storedQuests();
        // The stale row is stored as the case names it.
        const kept = Object.entries(stored);
        expect(before).toStrictEqual([
          expect.objectContaining(
            Object.fromEntries(kept.filter(([, value]) => value !== undefined)),
          ),
        ]);
        for (const [field] of kept.filter(([, value]) => value === undefined)) {
          expect(before[0]).not.toHaveProperty(field);
        }

        await expect(
          port().publishDraft(
            call.id ?? draftId,
            call.expected ?? expected,
            publication,
          ),
        ).resolves.toBe('stale');
        await expect(storedQuests()).resolves.toStrictEqual(before);
      },
    );

    it('publishDraft answers stale for a replay of its own publication and writes nothing', async () => {
      const { port, seed, storedQuests } = harness();
      await seed({ quests: [publishableDraft()] });
      const published = await port().publishDraft(
        draftId,
        expected,
        publication,
      );
      const before = await storedQuests();
      expect(before).toStrictEqual([published]);

      await expect(
        port().publishDraft(draftId, expected, publication),
      ).resolves.toBe('stale');
      await expect(storedQuests()).resolves.toStrictEqual(before);
    });

    it('publishDraft gives one publication to two concurrent publishes of one draft', async () => {
      const { port, seed, storedQuests } = harness();
      await seed({ quests: [publishableDraft()] });
      const other = {
        ...publication,
        requestKey: 'quest-publish:the-other-request',
        payloadHash: 'b'.repeat(64),
      };

      const answers = await Promise.all([
        port().publishDraft(draftId, expected, publication),
        port().publishDraft(draftId, expected, other),
      ]);
      const winners = answers.filter((answer) => typeof answer === 'object');
      expect(winners).toHaveLength(1);
      expect(answers.filter((answer) => answer === 'stale')).toHaveLength(1);
      const stored = await storedQuests();
      expect(stored).toStrictEqual(winners);
      expect(stored[0]).toMatchObject({ publication_status: 'published' });
    });

    it('publishDraft answers duplicate and writes nothing when another quest holds the publication key', async () => {
      const { port, seed, storedQuests } = harness();
      await seed({
        quests: [
          publishableDraft(),
          {
            _id: fixtureId(131),
            publication_status: 'published',
            publish_request_key: publication.requestKey,
          },
        ],
      });
      const before = await storedQuests();

      await expect(
        port().publishDraft(draftId, expected, publication),
      ).resolves.toBe('duplicate');
      await expect(storedQuests()).resolves.toStrictEqual(before);
    });

    it('latestRevisionOf answers the direct revision with the highest number, with only its id and number', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [
          // The source itself carries a higher number, but is no revision of itself.
          { _id: sourceId, revision_number: 8 },
          {
            _id: fixtureId(140),
            revision_of: sourceId,
            revision_number: 1,
            name: 'one',
          },
          {
            _id: fixtureId(141),
            revision_of: sourceId,
            revision_number: 3,
            name: 'three',
          },
          {
            _id: fixtureId(142),
            revision_of: sourceId,
            revision_number: 2,
            name: 'two',
          },
          // A child with no number sorts below every number.
          { _id: fixtureId(143), revision_of: sourceId, name: 'none' },
          // Another source's revision with a higher number.
          {
            _id: fixtureId(144),
            revision_of: fixtureId(145),
            revision_number: 9,
          },
        ],
      });

      const row = await port().latestRevisionOf(sourceId);
      expectPlainRow(row);
      expect(row).toStrictEqual({ _id: fixtureId(141), revision_number: 3 });
      await expect(port().latestRevisionOf(fixtureId(146))).resolves.toBeNull();
    });

    it('latestRevisionOf answers a child with no number when it is the only one', async () => {
      const { port, seed } = harness();
      await seed({
        quests: [{ _id: fixtureId(147), revision_of: sourceId, name: 'none' }],
      });
      await expect(port().latestRevisionOf(sourceId)).resolves.toStrictEqual({
        _id: fixtureId(147),
      });
    });

    it.each([
      ['_id', { _id: fixtureId(150) }],
      [
        'revision_request_key',
        { revision_request_key: 'quest-revision:clash' },
      ],
      ['publish_request_key', { publish_request_key: 'quest-publish:clash' }],
      [
        'revision_of and revision_number',
        { revision_of: sourceId, revision_number: 7 },
      ],
    ])(
      'seed refuses a second quest with the same %s and keeps the rows stored before it',
      async (_index, clash) => {
        const { seed, storedQuests, capabilities } = harness();
        const expectDuplicateError =
          capabilities?.expectDuplicateError ??
          ((error: unknown) => expect(error).toMatchObject({ code: 11000 }));
        await expect(
          seed({
            quests: [
              { _id: fixtureId(150), ...clash },
              { _id: fixtureId(151) },
              {
                ...clash,
                _id: _index === '_id' ? fixtureId(150) : fixtureId(152),
              },
              { _id: fixtureId(153) },
            ],
          }).then(
            () => 'answered',
            (error) => {
              expectDuplicateError(error);
              return 'rejected';
            },
          ),
        ).resolves.toBe('rejected');
        const stored = await storedQuests();
        expect(
          stored.map(({ _id }) => (_id as Types.ObjectId).toHexString()),
        ).toStrictEqual([
          fixtureId(150).toHexString(),
          fixtureId(151).toHexString(),
        ]);
      },
    );

    it('seed accepts quests that carry none of the sparse index fields', async () => {
      const { seed, storedQuests } = harness();
      await seed({
        quests: [{ _id: fixtureId(154) }, { _id: fixtureId(155) }],
      });
      await expect(storedQuests()).resolves.toHaveLength(2);
    });

    it('questById propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .questById(questId)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('revisionOwners propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .revisionOwners(questId, 'quest-revision:key')
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('latestRevisionOf propagates a failed quest read', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 2 }));
      await expect(
        harness()
          .brokenPort()
          .latestRevisionOf(questId)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'read');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('insertRevisionDraft propagates a refused write', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 166 }));
      await expect(
        harness()
          .brokenPort()
          .insertRevisionDraft(revisionDraft())
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'write');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });

    it('publishDraft propagates a refused write', async () => {
      const expectBrokenError =
        harness().capabilities?.expectBrokenError ??
        ((error: unknown) => expect(error).toMatchObject({ code: 166 }));
      await expect(
        harness()
          .brokenPort()
          .publishDraft(draftId, expected, publication)
          .then(
            () => 'answered',
            (error) => {
              expectBrokenError(error, 'write');
              return 'rejected';
            },
          ),
      ).resolves.toBe('rejected');
    });
  });
}
