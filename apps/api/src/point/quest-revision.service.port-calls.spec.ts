import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import type { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import type { QuestRevisionPort } from './quest-revision.port';
import { QuestRevisionService } from './quest-revision.service';
import type { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QUEST_CONFIG_REVISION_CONFLICT } from './quest-task.contract';
import { fakeQuestRevisionStore } from './testing/quest-revision.fake';

/** The payload digest the service stores with a request key. */
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** The revision draft id the service derives from the source and the key. */
function revisionIdFor(sourceId: Types.ObjectId, requestKey: string) {
  return new Types.ObjectId(
    createHash('sha256')
      .update(`quest-revision:${sourceId.toHexString()}:${requestKey}`)
      .digest('hex')
      .slice(0, 24),
  );
}

/** A task-v2 draft that clears every publication check the service makes. */
function publishableDraft(
  id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: id,
    revision_of: new Types.ObjectId('5f0000000000000000000a90'),
    revision_source_campaign_revision: 2,
    revision_source_config_revision: 3,
    publication_status: 'draft',
    reward_model: 'task_v2',
    // Every counter has its own value, so a crossed pair misses (#7970 M1).
    campaign_revision: 4,
    config_revision: 5,
    // Not the 'scheduled' the publication sets (#7970 M2).
    status: 'open',
    name: 'GGQ August 2099',
    start_date: new Date('2099-08-01T00:00:00.000Z'),
    end_date: new Date('2099-08-31T00:00:00.000Z'),
    tasks: [
      {
        task_key: 'task_referral_12345678',
        task_type: 'friend_referral',
        points: 50,
        enabled: true,
        wording_en: 'Invite an eligible friend',
        completion_rule: 'account_created',
      },
    ],
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: 20 },
    rewards: [{ rank: 1, reward: 1200 }],
    banner_en: 'https://cdn.example/banner-en.png',
    banner_th: 'https://cdn.example/banner-th.png',
    sub_banner_en: 'https://cdn.example/sub-en.png',
    sub_banner_th: 'https://cdn.example/sub-th.png',
    blocked_decisions: [],
    ...overrides,
  };
}

/** Freezes only the clock: the stand-in and Mongoose keep their real timers. */
function freezeClockAt(now: Date) {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'nextTick',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
    ],
  });
}

/**
 * #6403 Part 13b-2: the ids the revision service asks QuestRevisionPort for.
 * The service spec's model stubs answer the same rows for any id, so these
 * tests pin the requested ids on a port stand-in.
 */
describe('QuestRevisionService port requests (#6403 Part 13b-2)', () => {
  const originalEnv = process.env;
  const actorId = new Types.ObjectId().toHexString();
  const input = {
    request_key: 'quest-revision:port-calls',
    expected_campaign_revision: 2,
    expected_config_revision: 3,
    start_date: new Date('2099-08-01T00:00:00.000Z'),
    end_date: new Date('2099-08-31T23:59:59.999Z'),
    reason: 'Prepare the next campaign',
  };
  // Before the input window, so the future-window check never reads the
  // machine clock (#7970 CR1).
  const now = new Date('2099-07-15T00:00:00.000Z');

  let port: Record<keyof QuestRevisionPort, jest.Mock>;
  let catalog: { getAdminCatalog: jest.Mock };
  let service: QuestRevisionService;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      QUEST_REVISION_WORKFLOW_ENABLED: 'true',
      QUEST_REVISION_PUBLISH_READY: 'true',
      QUEST_TASK_V2_ENABLED: 'true',
    };
    freezeClockAt(now);
    port = {
      sourceAtRevisions: jest.fn().mockResolvedValue(true),
      publishedQuestOverlapping: jest.fn().mockResolvedValue(false),
      activeApprovedOfferIdentities: jest.fn().mockResolvedValue([]),
      questById: jest.fn().mockResolvedValue(null),
      revisionOwners: jest.fn(),
      insertRevisionDraft: jest.fn(async (draft: Record<string, unknown>) => ({
        outcome: 'upserted',
        row: draft,
      })),
      publishDraft: jest.fn(),
      latestRevisionOf: jest.fn().mockResolvedValue(null),
    };
    catalog = { getAdminCatalog: jest.fn() };
    service = new QuestRevisionService(
      port as unknown as QuestRevisionPort,
      catalog as unknown as QuestTaskCatalogService,
      {
        evaluate: jest.fn().mockResolvedValue({ checked: true, blockers: [] }),
      } as unknown as QuestRevisionPreflightService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  function source(id: Types.ObjectId, tasks: Array<Record<string, unknown>>) {
    return {
      _id: id,
      campaign_revision: 2,
      config_revision: 3,
      reward_model: 'legacy_v1',
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T23:59:59.999Z'),
      status: 'open',
      rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      tasks,
    };
  }

  function requestedIds(mock: jest.Mock) {
    return mock.mock.calls.map(([ids]: [Types.ObjectId[]]) =>
      ids.map((id) => id.toHexString()),
    );
  }

  it('publishRevision reads the draft it was asked to publish', async () => {
    const questId = new Types.ObjectId();

    await expect(
      service.publishRevision(
        questId.toHexString(),
        {
          request_key: 'quest-revision-publish:port-calls',
          expected_campaign_revision: 1,
          expected_config_revision: 1,
        },
        actorId,
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(port.questById.mock.calls.map(([id]) => String(id))).toStrictEqual([
      questId.toHexString(),
    ]);
  });

  it('createRevision asks for the offers of the source quest stored brand tasks', async () => {
    const sourceId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    port.questById.mockResolvedValueOnce(null).mockResolvedValueOnce(
      source(sourceId, [
        {
          offer: offerId,
          offer_id: 999,
          merchant_id: 888,
          extra_point: 50,
          enabled: true,
          wording: 'Buy from Traveloka',
          sort_order: 0,
        },
      ]),
    );

    await service.createRevision(sourceId.toHexString(), input, actorId);

    expect(requestedIds(port.activeApprovedOfferIdentities)).toStrictEqual([
      [offerId.toHexString()],
    ]);
    expect(catalog.getAdminCatalog).not.toHaveBeenCalled();
  });

  it('createRevision asks for the offers of the legacy fallback brand tasks', async () => {
    const sourceId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(source(sourceId, []));
    catalog.getAdminCatalog.mockResolvedValue({
      tasks: [
        {
          source: 'legacy_offer_fallback',
          task_kind: 'brand_purchase',
          task_key: `legacy:offer:${offerId}`,
          points: 50,
          sort_order: 0,
          wording_en: 'Make an order on Traveloka',
          wording_th: 'สั่งซื้อที่ Traveloka',
          offer: { id: String(offerId), name: 'Traveloka' },
        },
      ],
    });

    await service.createRevision(sourceId.toHexString(), input, actorId);

    expect(requestedIds(port.activeApprovedOfferIdentities)).toStrictEqual([
      [offerId.toHexString()],
    ]);
  });
  /*
   * #7970 L1: every port call's arguments and every answer branch, pinned in
   * PR CI. The source is campaign 2, config 3; the draft to publish is
   * campaign 4, config 5, so no two expected values are equal.
   */
  const brandOfferId = new Types.ObjectId('5f0000000000000000000b10');
  function brandSource(sourceId: Types.ObjectId) {
    return source(sourceId, [
      {
        offer: brandOfferId,
        offer_id: 999,
        merchant_id: 888,
        extra_point: 50,
        enabled: true,
        wording: 'Buy from Traveloka',
        sort_order: 0,
      },
    ]);
  }

  function createDigest(sourceId: Types.ObjectId) {
    return digest({
      source_id: sourceId.toHexString(),
      request_key: input.request_key,
      expected_campaign_revision: 2,
      expected_config_revision: 3,
      start_date: input.start_date.toISOString(),
      end_date: input.end_date.toISOString(),
      reason: input.reason,
    });
  }

  const hexes = (mock: jest.Mock) =>
    mock.mock.calls.map((call: unknown[]) =>
      call.map((arg) => (arg instanceof Types.ObjectId ? String(arg) : arg)),
    );

  it('createRevision answers the stored draft of the same id and digest without reading the source', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c01');
    const draftId = revisionIdFor(sourceId, input.request_key);
    port.questById.mockResolvedValueOnce({
      _id: draftId,
      revision_payload_hash: createDigest(sourceId),
      name: 'Stored draft a1',
    });

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).resolves.toMatchObject({
      quest: { _id: draftId, name: 'Stored draft a1' },
    });
    expect(hexes(port.questById)).toStrictEqual([[String(draftId)]]);
    expect(port.sourceAtRevisions).not.toHaveBeenCalled();
    expect(port.insertRevisionDraft).not.toHaveBeenCalled();
  });

  it('createRevision refuses a stored draft of the same id under another digest', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c02');
    port.questById.mockResolvedValueOnce({
      _id: revisionIdFor(sourceId, input.request_key),
      revision_payload_hash: 'f'.repeat(64),
    });

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).rejects.toMatchObject({
      status: 409,
      message: 'request_key was already used for a different quest revision',
    });
    expect(port.insertRevisionDraft).not.toHaveBeenCalled();
  });

  it('createRevision sends the source, its expected revisions, the window and the next lineage number to the port', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c03');
    const draftId = revisionIdFor(sourceId, input.request_key);
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandSource(sourceId));
    port.latestRevisionOf.mockResolvedValueOnce({
      _id: new Types.ObjectId('5f0000000000000000000c0a'),
      revision_number: 6,
    });

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).resolves.toMatchObject({
      quest: {
        _id: draftId,
        revision_number: 7,
        revision_source_campaign_revision: 2,
        revision_source_config_revision: 3,
      },
    });
    expect(hexes(port.questById)).toStrictEqual([
      [String(draftId)],
      [String(sourceId)],
    ]);
    expect(hexes(port.publishedQuestOverlapping)).toStrictEqual([
      [
        'ggq',
        { start: input.start_date, end: input.end_date },
        String(draftId),
      ],
    ]);
    expect(hexes(port.sourceAtRevisions)).toStrictEqual([
      [String(sourceId), 2, 3],
    ]);
    expect(hexes(port.latestRevisionOf)).toStrictEqual([[String(sourceId)]]);
    expect(port.insertRevisionDraft).toHaveBeenCalledTimes(1);
    expect(port.insertRevisionDraft.mock.calls[0][0]).toMatchObject({
      _id: draftId,
      revision_of: sourceId,
      revision_source_campaign_revision: 2,
      revision_source_config_revision: 3,
      revision_request_key: input.request_key,
      revision_payload_hash: createDigest(sourceId),
      revision_created_by: actorId,
      revision_number: 7,
      publication_status: 'draft',
      campaign_revision: 0,
      config_revision: 0,
      status: 'scheduled',
    });
  });

  it('createRevision checks the window against the quest type of the source it revises', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c0c');
    const draftId = revisionIdFor(sourceId, input.request_key);
    port.questById.mockResolvedValueOnce(null).mockResolvedValueOnce({
      ...brandSource(sourceId),
      quest_type: 'sponsor',
    });

    await service.createRevision(sourceId.toHexString(), input, actorId);

    expect(hexes(port.publishedQuestOverlapping)).toStrictEqual([
      [
        'sponsor',
        { start: input.start_date, end: input.end_date },
        String(draftId),
      ],
    ]);
  });

  it('createRevision refuses with a revision conflict and inserts nothing when the source moved', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c04');
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandSource(sourceId));
    port.sourceAtRevisions.mockResolvedValueOnce(false);

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Source quest changed while the revision was being prepared.',
      },
    });
    expect(port.insertRevisionDraft).not.toHaveBeenCalled();
  });

  it('createRevision refuses and inserts nothing when another published quest overlaps the window', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c05');
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandSource(sourceId));
    port.publishedQuestOverlapping.mockResolvedValueOnce(true);

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Quest revision window overlaps another published quest.',
    });
    expect(port.insertRevisionDraft).not.toHaveBeenCalled();
  });

  const otherQuestId = new Types.ObjectId('5f0000000000000000000cff');
  it.each([
    [
      'the draft itself',
      (id: Types.ObjectId, hash: string) => ({
        idOwner: { _id: id, revision_payload_hash: hash, name: 'Owner a1' },
        requestOwner: { _id: id, revision_payload_hash: hash },
      }),
      'Owner a1',
    ],
    [
      'the id owner before another quest holding the key',
      (id: Types.ObjectId, hash: string) => ({
        idOwner: { _id: id, revision_payload_hash: hash, name: 'Owner b2' },
        requestOwner: { _id: otherQuestId, revision_payload_hash: hash },
      }),
      'Owner b2',
    ],
  ])(
    'createRevision answers the owner of a duplicate insert when it is %s',
    async (_name, owners, ownerName) => {
      const sourceId = new Types.ObjectId('5f0000000000000000000c06');
      const draftId = revisionIdFor(sourceId, input.request_key);
      port.questById
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(brandSource(sourceId));
      port.insertRevisionDraft.mockResolvedValueOnce({ outcome: 'duplicate' });
      port.revisionOwners.mockResolvedValueOnce(
        owners(draftId, createDigest(sourceId)),
      );

      await expect(
        service.createRevision(sourceId.toHexString(), input, actorId),
      ).resolves.toMatchObject({ quest: { _id: draftId, name: ownerName } });
      expect(hexes(port.revisionOwners)).toStrictEqual([
        [String(draftId), input.request_key],
      ]);
      expect(port.insertRevisionDraft).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [
      'the draft id under another digest',
      (id: Types.ObjectId) => ({
        idOwner: { _id: id, revision_payload_hash: 'f'.repeat(64) },
        requestOwner: null,
      }),
    ],
    [
      'another quest holding the key',
      (_id: Types.ObjectId, hash: string) => ({
        idOwner: null,
        requestOwner: { _id: otherQuestId, revision_payload_hash: hash },
      }),
    ],
  ])(
    'createRevision refuses a duplicate insert owned by %s',
    async (_name, owners) => {
      const sourceId = new Types.ObjectId('5f0000000000000000000c07');
      const draftId = revisionIdFor(sourceId, input.request_key);
      port.questById
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(brandSource(sourceId));
      port.insertRevisionDraft.mockResolvedValueOnce({ outcome: 'duplicate' });
      port.revisionOwners.mockResolvedValueOnce(
        owners(draftId, createDigest(sourceId)),
      );

      await expect(
        service.createRevision(sourceId.toHexString(), input, actorId),
      ).rejects.toMatchObject({
        status: 409,
        message: 'request_key was already used for a different quest revision',
      });
      expect(port.insertRevisionDraft).toHaveBeenCalledTimes(1);
    },
  );

  it('createRevision retries a duplicate insert with no owner under the next lineage number', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c08');
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandSource(sourceId));
    port.latestRevisionOf
      .mockResolvedValueOnce({ revision_number: 4 })
      .mockResolvedValueOnce({ revision_number: 5 });
    port.insertRevisionDraft.mockResolvedValueOnce({ outcome: 'duplicate' });
    port.revisionOwners.mockResolvedValueOnce({
      idOwner: null,
      requestOwner: null,
    });

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).resolves.toMatchObject({ quest: { revision_number: 6 } });
    expect(
      port.insertRevisionDraft.mock.calls.map(
        ([draft]: [Record<string, unknown>]) => draft.revision_number,
      ),
    ).toStrictEqual([5, 6]);
    expect(hexes(port.latestRevisionOf)).toStrictEqual([
      [String(sourceId)],
      [String(sourceId)],
    ]);
  });

  it('createRevision gives up with a revision conflict after five duplicate inserts with no owner', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000c09');
    port.questById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(brandSource(sourceId));
    port.insertRevisionDraft.mockResolvedValue({ outcome: 'duplicate' });
    port.revisionOwners.mockResolvedValue({
      idOwner: null,
      requestOwner: null,
    });

    await expect(
      service.createRevision(sourceId.toHexString(), input, actorId),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message:
          'Another quest revision was created concurrently. Reload and try again.',
      },
    });
    expect(port.insertRevisionDraft).toHaveBeenCalledTimes(5);
  });

  it.each([
    [
      'an upserted row under another digest',
      (draft: Record<string, unknown>) => ({
        outcome: 'upserted',
        row: { ...draft, revision_payload_hash: 'e'.repeat(64) },
      }),
    ],
    ['a stale answer', () => ({ outcome: 'stale' })],
  ])(
    'createRevision refuses when the insert answers %s',
    async (_name, answer) => {
      const sourceId = new Types.ObjectId('5f0000000000000000000c0b');
      port.questById
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(brandSource(sourceId));
      port.insertRevisionDraft.mockImplementationOnce(
        async (draft: Record<string, unknown>) => answer(draft),
      );

      await expect(
        service.createRevision(sourceId.toHexString(), input, actorId),
      ).rejects.toMatchObject({
        status: 409,
        message: 'Quest revision creation lost its idempotency fence',
      });
      expect(port.revisionOwners).not.toHaveBeenCalled();
    },
  );

  const publishInput = {
    request_key: 'quest-publish:port-calls',
    expected_campaign_revision: 4,
    expected_config_revision: 5,
  };
  function publishDigest(questId: Types.ObjectId) {
    return digest({
      quest_id: questId.toHexString(),
      request_key: publishInput.request_key,
      expected_campaign_revision: 4,
      expected_config_revision: 5,
    });
  }

  it('publishRevision answers an already published draft of the same key and digest without publishing again', async () => {
    const questId = new Types.ObjectId('5f0000000000000000000d01');
    port.questById.mockResolvedValueOnce(
      publishableDraft(questId, {
        publication_status: 'published',
        publish_request_key: publishInput.request_key,
        publish_payload_hash: publishDigest(questId),
      }),
    );

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).resolves.toMatchObject({
      published: true,
      quest: { _id: questId, publication_status: 'published' },
    });
    expect(port.publishDraft).not.toHaveBeenCalled();
  });

  it('publishRevision refuses an already published draft under another digest', async () => {
    const questId = new Types.ObjectId('5f0000000000000000000d02');
    port.questById.mockResolvedValueOnce(
      publishableDraft(questId, {
        publication_status: 'published',
        publish_request_key: publishInput.request_key,
        publish_payload_hash: 'f'.repeat(64),
      }),
    );

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).rejects.toMatchObject({
      status: 409,
      message: 'Quest revision is already published',
    });
    expect(port.publishDraft).not.toHaveBeenCalled();
  });

  it('publishRevision refuses when another quest holds the publication key', async () => {
    const questId = new Types.ObjectId('5f0000000000000000000d03');
    port.questById.mockResolvedValueOnce(publishableDraft(questId));
    port.publishDraft.mockResolvedValueOnce('duplicate');

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).rejects.toMatchObject({
      status: 409,
      message: 'request_key was already used to publish another quest revision',
    });
    expect(hexes(port.questById)).toStrictEqual([[String(questId)]]);
  });

  it.each([
    ['the same key and digest', {}, true],
    ['another digest', { publish_payload_hash: 'f'.repeat(64) }, false],
    [
      'another key',
      { publish_request_key: 'quest-publish:another-request' },
      false,
    ],
    ['an unpublished draft', { publication_status: 'draft' }, false],
  ])(
    'publishRevision re-reads a stale publication and answers it only for %s',
    async (_name, replayOverrides, answered) => {
      const questId = new Types.ObjectId('5f0000000000000000000d04');
      port.questById
        .mockResolvedValueOnce(publishableDraft(questId))
        .mockResolvedValueOnce(
          publishableDraft(questId, {
            publication_status: 'published',
            publish_request_key: publishInput.request_key,
            publish_payload_hash: publishDigest(questId),
            name: 'Winner copy c3',
            ...replayOverrides,
          }),
        );
      port.publishDraft.mockResolvedValueOnce('stale');

      const answer = service.publishRevision(
        questId.toHexString(),
        publishInput,
        actorId,
      );
      if (answered) {
        await expect(answer).resolves.toMatchObject({
          published: true,
          quest: { _id: questId, name: 'Winner copy c3' },
        });
      } else {
        await expect(answer).rejects.toMatchObject({
          status: 409,
          response: {
            code: QUEST_CONFIG_REVISION_CONFLICT,
            message: 'Quest revision changed or started before publication.',
          },
        });
      }
      expect(hexes(port.questById)).toStrictEqual([
        [String(questId)],
        [String(questId)],
      ]);
    },
  );

  it('publishRevision refuses a stale publication whose draft is gone', async () => {
    const questId = new Types.ObjectId('5f0000000000000000000d05');
    port.questById
      .mockResolvedValueOnce(publishableDraft(questId))
      .mockResolvedValueOnce(null);
    port.publishDraft.mockResolvedValueOnce('stale');

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: QUEST_CONFIG_REVISION_CONFLICT },
    });
  });
});

/*
 * #7970 M1, M2 and L1: the service over the real adapter on the in-memory
 * collections. A crossed or dropped argument meets the compare-and-set and
 * changes the answer and the stored rows, not only a mock's arguments.
 */
describe('QuestRevisionService on the stand-in store (#7970)', () => {
  const originalEnv = process.env;
  const actorId = '5f0000000000000000000e99';
  const now = new Date('2099-07-15T00:00:00.000Z');
  const store = fakeQuestRevisionStore();
  let adapter: MongoQuestRevisionAdapter;
  let service: QuestRevisionService;

  beforeEach(async () => {
    process.env = {
      ...originalEnv,
      QUEST_REVISION_WORKFLOW_ENABLED: 'true',
      QUEST_REVISION_PUBLISH_READY: 'true',
      QUEST_TASK_V2_ENABLED: 'true',
    };
    freezeClockAt(now);
    await store.reset();
    adapter = new MongoQuestRevisionAdapter(
      store.models.quest,
      store.models.offer,
    );
    for (const method of [
      'questById',
      'sourceAtRevisions',
      'publishedQuestOverlapping',
      'latestRevisionOf',
      'insertRevisionDraft',
      'publishDraft',
    ] as const) {
      jest.spyOn(adapter, method);
    }
    service = new QuestRevisionService(
      adapter,
      { getAdminCatalog: jest.fn() } as unknown as QuestTaskCatalogService,
      {
        evaluate: jest.fn().mockResolvedValue({ checked: true, blockers: [] }),
      } as unknown as QuestRevisionPreflightService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    process.env = originalEnv;
    await store.close();
  });

  const publishInput = {
    request_key: 'quest-publish:stand-in',
    expected_campaign_revision: 4,
    expected_config_revision: 5,
  };
  const questId = new Types.ObjectId('5f0000000000000000000e01');
  const publishDigest = digest({
    quest_id: questId.toHexString(),
    request_key: publishInput.request_key,
    expected_campaign_revision: 4,
    expected_config_revision: 5,
  });

  it('publishRevision sends the draft expectation and publication, and stores the draft as published and scheduled', async () => {
    await store.seed({ quests: [publishableDraft(questId)] });

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).resolves.toMatchObject({
      published: true,
      quest: {
        _id: questId,
        publication_status: 'published',
        status: 'scheduled',
        campaign_revision: 4,
        config_revision: 5,
      },
    });
    expect(jest.mocked(adapter.publishDraft).mock.calls).toStrictEqual([
      [
        questId,
        {
          campaignRevision: 4,
          configRevision: 5,
          sourceCampaignRevision: 2,
          sourceConfigRevision: 3,
          startsAfter: now,
        },
        {
          publishedAt: now,
          publishedBy: actorId,
          requestKey: publishInput.request_key,
          payloadHash: publishDigest,
        },
      ],
    ]);
    await expect(store.storedQuests()).resolves.toStrictEqual([
      {
        ...publishableDraft(questId),
        publication_status: 'published',
        published_at: now,
        published_by: actorId,
        publish_request_key: publishInput.request_key,
        publish_payload_hash: publishDigest,
        status: 'scheduled',
        // The model's timestamps stamp the write, at the frozen instant.
        updatedAt: now,
      },
    ]);
  });

  it('publishRevision refuses with a revision conflict and stores nothing when the window starts at the instant', async () => {
    await store.seed({
      quests: [publishableDraft(questId, { start_date: now })],
    });
    const before = await store.storedQuests();

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Quest revision changed or started before publication.',
      },
    });
    expect(jest.mocked(adapter.questById)).toHaveBeenCalledTimes(2);
    await expect(store.storedQuests()).resolves.toStrictEqual(before);
  });

  it('publishRevision refuses with a revision conflict and stores nothing for a draft with no campaign revision at expected campaign 0', async () => {
    // The pre-check reads the missing counter as 0, so only the
    // compare-and-set can refuse this draft (#7970 M3).
    const { campaign_revision: _dropped, ...draft } = publishableDraft(questId);
    await store.seed({ quests: [draft] });
    const before = await store.storedQuests();
    expect(before).toHaveLength(1);
    expect(before[0]).not.toHaveProperty('campaign_revision');
    expect(before[0]).toMatchObject({
      publication_status: 'draft',
      config_revision: 5,
    });

    await expect(
      service.publishRevision(
        questId.toHexString(),
        { ...publishInput, expected_campaign_revision: 0 },
        actorId,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: QUEST_CONFIG_REVISION_CONFLICT,
        message: 'Quest revision changed or started before publication.',
      },
    });
    expect(jest.mocked(adapter.publishDraft).mock.calls).toHaveLength(1);
    expect(jest.mocked(adapter.publishDraft).mock.calls[0][1]).toMatchObject({
      campaignRevision: 0,
      configRevision: 5,
    });
    await expect(store.storedQuests()).resolves.toStrictEqual(before);
  });

  it('publishRevision refuses and stores nothing when another quest holds the publication key', async () => {
    await store.seed({
      quests: [
        publishableDraft(questId),
        {
          _id: new Types.ObjectId('5f0000000000000000000e02'),
          publication_status: 'published',
          publish_request_key: publishInput.request_key,
        },
      ],
    });
    const before = await store.storedQuests();

    await expect(
      service.publishRevision(questId.toHexString(), publishInput, actorId),
    ).rejects.toMatchObject({
      status: 409,
      message: 'request_key was already used to publish another quest revision',
    });
    await expect(store.storedQuests()).resolves.toStrictEqual(before);
  });

  it('createRevision stores the draft with the source revisions and the next lineage number', async () => {
    const sourceId = new Types.ObjectId('5f0000000000000000000e10');
    const requestKey = 'quest-revision:stand-in';
    const draftId = revisionIdFor(sourceId, requestKey);
    const createInput = {
      request_key: requestKey,
      expected_campaign_revision: 2,
      expected_config_revision: 3,
      start_date: new Date('2099-08-01T00:00:00.000Z'),
      end_date: new Date('2099-08-31T23:59:59.999Z'),
      reason: 'Prepare the next campaign',
    };
    const sourceQuest = {
      _id: sourceId,
      publication_status: 'published',
      campaign_revision: 2,
      config_revision: 3,
      reward_model: 'task_v2',
      start_date: new Date('2099-06-01T00:00:00.000Z'),
      end_date: new Date('2099-06-30T23:59:59.999Z'),
      status: 'open',
      name: 'GGQ June 2099',
      rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      tasks: [
        {
          task_key: 'task_referral_12345678',
          task_type: 'friend_referral',
          points: 50,
          enabled: true,
          wording_en: 'Invite an eligible friend',
          completion_rule: 'account_created',
          sort_order: 0,
        },
      ],
    };
    const child = {
      _id: new Types.ObjectId('5f0000000000000000000e11'),
      revision_of: sourceId,
      revision_number: 4,
      publication_status: 'draft',
    };
    await store.seed({ quests: [sourceQuest, child] });

    await expect(
      service.createRevision(sourceId.toHexString(), createInput, actorId),
    ).resolves.toMatchObject({
      quest: {
        _id: draftId,
        revision_number: 5,
        revision_source_campaign_revision: 2,
        revision_source_config_revision: 3,
      },
    });
    expect(jest.mocked(adapter.sourceAtRevisions).mock.calls).toStrictEqual([
      [sourceId, 2, 3],
    ]);
    expect(jest.mocked(adapter.latestRevisionOf).mock.calls).toStrictEqual([
      [sourceId],
    ]);
    const stored = await store.storedQuests();
    expect(stored).toHaveLength(3);
    expect(stored.slice(0, 2)).toStrictEqual([sourceQuest, child]);
    expect(stored[2]).toMatchObject({
      _id: draftId,
      revision_of: sourceId,
      revision_source_campaign_revision: 2,
      revision_source_config_revision: 3,
      revision_request_key: requestKey,
      revision_payload_hash: digest({
        source_id: sourceId.toHexString(),
        request_key: requestKey,
        expected_campaign_revision: 2,
        expected_config_revision: 3,
        start_date: createInput.start_date.toISOString(),
        end_date: createInput.end_date.toISOString(),
        reason: createInput.reason,
      }),
      revision_created_by: actorId,
      revision_number: 5,
      publication_status: 'draft',
      campaign_revision: 0,
      config_revision: 0,
      status: 'scheduled',
    });
  });
});
