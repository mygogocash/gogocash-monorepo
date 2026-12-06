import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';

const questId = new Types.ObjectId().toHexString();

describe('QuestTaskInsightsService', () => {
  const activityModel = {
    updateOne: jest.fn(),
    aggregate: jest.fn(),
  };
  const questModel = {
    findById: jest.fn(),
  };
  const catalogService = {
    getAdminCatalog: jest.fn(),
  };
  let service: QuestTaskInsightsService;

  const openQuest = {
    _id: questId,
    publication_status: 'published',
    status: 'open',
    start_date: new Date('2020-01-01T00:00:00.000Z'),
    end_date: new Date('2099-01-01T00:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new QuestTaskInsightsService(
      new MongoQuestTaskInsightsAdapter(
        activityModel as never,
        questModel as never,
      ),
      catalogService as never,
      // #6403 Part 2a: the roll-up reads the stand-in through the real adapter.
      new MongoQuestTaskActivityAdapter(activityModel as never),
    );
    service.resetCatalogCacheForTests();
    questModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(openQuest),
    });
    catalogService.getAdminCatalog.mockResolvedValue({
      tasks: [
        { task_key: 'task_brand_1', task_kind: 'brand_purchase' },
        {
          task_key: 'legacy:points-threshold:300',
          task_kind: 'points_threshold_bonus',
        },
      ],
    });
  });

  const actor = {
    actorKey: 'u:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    actorKind: 'user' as const,
  };

  it('rejects an invalid quest id before querying Mongo', async () => {
    await expect(
      service.recordEvents(
        {
          questId: 'not-an-object-id',
          events: [{ eventType: 'view', taskKey: 'task_brand_1' }],
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(questModel.findById).not.toHaveBeenCalled();
  });

  it('skips every event when no analytics actor is present', async () => {
    await expect(
      service.recordEvents(
        {
          questId,
          events: [
            { eventType: 'view', taskKey: 'task_brand_1' },
            { eventType: 'click', taskKey: 'task_brand_1' },
          ],
        },
        null,
      ),
    ).resolves.toEqual({ recorded: 0, skipped: 2 });
    expect(activityModel.updateOne).not.toHaveBeenCalled();
  });

  it('soft-skips writes when the quest window is closed', async () => {
    questModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        ...openQuest,
        status: 'close',
      }),
    });

    await expect(
      service.recordEvents(
        {
          questId,
          events: [{ eventType: 'click', taskKey: 'task_brand_1' }],
        },
        actor,
      ),
    ).resolves.toEqual({ recorded: 0, skipped: 1 });
    expect(activityModel.updateOne).not.toHaveBeenCalled();
  });

  it('skips unknown task keys and records known ones with a Bangkok day-bucketed dedupe key', async () => {
    activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });
    const occurredAt = new Date('2026-07-15T16:59:00.000Z'); // still 2026-07-15 in Bangkok

    await expect(
      service.recordEvents(
        {
          questId,
          events: [
            { eventType: 'click', taskKey: 'task_brand_1' },
            { eventType: 'click', taskKey: 'unknown_task' },
          ],
        },
        actor,
        occurredAt,
      ),
    ).resolves.toEqual({ recorded: 1, skipped: 1 });

    const dedupeKey = `${questId}:task_brand_1:click:${actor.actorKey}:2026-07-15`;
    expect(activityModel.updateOne).toHaveBeenCalledTimes(1);
    expect(activityModel.updateOne).toHaveBeenCalledWith(
      { dedupe_key: dedupeKey },
      {
        $setOnInsert: expect.objectContaining({
          quest_id: expect.any(Types.ObjectId),
          task_key: 'task_brand_1',
          event_type: 'click',
          actor_key: actor.actorKey,
          actor_kind: 'user',
          day_bucket: '2026-07-15',
          dedupe_key: dedupeKey,
          occurred_at: occurredAt,
        }),
        $inc: { occurrences: 1 },
        $max: { last_occurred_at: occurredAt },
      },
      { upsert: true },
    );
  });

  it('rolls the Bangkok day bucket after 17:00Z', async () => {
    activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });
    const occurredAt = new Date('2026-07-15T17:01:00.000Z'); // 2026-07-16 in Bangkok

    await service.recordEvents(
      {
        questId,
        events: [{ eventType: 'view', taskKey: 'task_brand_1' }],
      },
      actor,
      occurredAt,
    );

    expect(activityModel.updateOne).toHaveBeenCalledWith(
      {
        dedupe_key: `${questId}:task_brand_1:view:${actor.actorKey}:2026-07-16`,
      },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({ day_bucket: '2026-07-16' }),
      }),
      { upsert: true },
    );
  });

  it('treats a duplicate-key race as a recorded upsert', async () => {
    activityModel.updateOne.mockRejectedValue({ code: 11000 });

    await expect(
      service.recordEvents(
        {
          questId,
          events: [{ eventType: 'view', taskKey: 'task_brand_1' }],
        },
        actor,
      ),
    ).resolves.toEqual({ recorded: 1, skipped: 0 });
  });

  it('soft-skips when the quest does not exist', async () => {
    questModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });

    await expect(
      service.recordEvents(
        {
          questId,
          events: [{ eventType: 'view', taskKey: 'task_brand_1' }],
        },
        actor,
      ),
    ).resolves.toEqual({ recorded: 0, skipped: 1 });
    expect(activityModel.updateOne).not.toHaveBeenCalled();
  });

  it('aggregates insights with a two-stage group (no $addToSet)', async () => {
    activityModel.aggregate.mockResolvedValue([
      {
        _id: { task_key: 'task_brand_1', event_type: 'click' },
        task_type: 'brand_purchase',
        totalOccurrences: 5,
        people: 2,
        peopleAuthed: 1,
      },
      {
        _id: { task_key: 'task_brand_1', event_type: 'view' },
        task_type: 'brand_purchase',
        totalOccurrences: 10,
        people: 4,
        peopleAuthed: 2,
      },
    ]);

    await expect(
      service.getInsights(questId, '2026-07-01', '2026-07-31'),
    ).resolves.toEqual({
      tasks: [
        {
          taskKey: 'task_brand_1',
          taskType: 'brand_purchase',
          clicks: 5,
          clickPeople: 2,
          clickPeopleAuthed: 1,
          views: 10,
          viewPeople: 4,
          clickThroughRatePct: 50,
        },
      ],
      totals: {
        clicks: 5,
        clickPeople: 2,
        clickPeopleAuthed: 1,
        views: 10,
        viewPeople: 4,
        clickThroughRatePct: 50,
      },
    });

    const pipeline = activityModel.aggregate.mock.calls[0][0] as unknown[];
    const serialized = JSON.stringify(pipeline);
    expect(serialized).not.toContain('$addToSet');
    expect(
      pipeline.filter((stage) => '$group' in (stage as object)),
    ).toHaveLength(2);
  });

  it('returns empty tasks and zeroed totals when there is no activity', async () => {
    activityModel.aggregate.mockResolvedValue([]);

    await expect(service.getInsights(questId)).resolves.toEqual({
      tasks: [],
      totals: {
        clicks: 0,
        clickPeople: 0,
        clickPeopleAuthed: 0,
        views: 0,
        viewPeople: 0,
        clickThroughRatePct: null,
      },
    });
  });
});
