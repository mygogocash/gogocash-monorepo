import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import type { AnalyticsActor } from 'src/analytics/actor-key';
import { requireObjectId } from 'src/common/mongo-query';
import { questVisibleToCountrySet } from './quest-geo-scope';
import {
  QuestTaskActivityEventDto,
  RecordQuestTaskActivityDto,
} from './dto/quest-task-activity.dto';
import { isActiveQuestRecord } from './quest-active-filter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import {
  QuestTaskActivity,
  QuestTaskActivityTaskType,
} from './schemas/quest-task-activity.schema';
import { Quest } from './schemas/quest.schema';

const CATALOG_CACHE_TTL_MS = 60_000;
const BANGKOK_TIMEZONE = 'Asia/Bangkok';

type CatalogCacheEntry = {
  keys: Set<string>;
  expiresAt: number;
};

type AggregationRow = {
  _id: { task_key: string; event_type: 'view' | 'click' };
  task_type?: string | null;
  totalOccurrences: number;
  people: number;
  peopleAuthed: number;
};

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function bangkokDayBucket(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BANGKOK_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function parseRangeBound(
  value: string | undefined,
  endOfDay: boolean,
): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(
      `${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`,
    );
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(
      `The ${endOfDay ? 'to' : 'from'} date you provided is not valid.`,
    );
  }
  return parsed;
}

function clickThroughRatePct(clicks: number, views: number): number | null {
  if (views <= 0) return null;
  return Number(((clicks / views) * 100).toFixed(1));
}

@Injectable()
export class QuestTaskInsightsService {
  private readonly catalogCache = new Map<string, CatalogCacheEntry>();

  constructor(
    @InjectModel(QuestTaskActivity.name)
    private readonly activityModel: Model<QuestTaskActivity>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
    private readonly catalogService: QuestTaskCatalogService,
  ) {}

  resetCatalogCacheForTests(): void {
    this.catalogCache.clear();
  }

  async recordEvents(
    dto: RecordQuestTaskActivityDto,
    actor: AnalyticsActor | null,
    occurredAt: Date = new Date(),
  ): Promise<{ recorded: number; skipped: number }> {
    requireObjectId(dto.questId, 'quest id');
    const events = Array.isArray(dto.events) ? dto.events : [];
    if (!actor) {
      return { recorded: 0, skipped: events.length };
    }

    const questId = new Types.ObjectId(dto.questId);
    const quest = await this.questModel.findById(questId).lean();
    // Soft-skip missing/closed quests — telemetry must not inflate 4xx rates
    // when a screen stays open past quest expiry.
    if (
      !quest ||
      !isActiveQuestRecord(
        quest as unknown as Record<string, unknown>,
        occurredAt,
      )
    ) {
      return { recorded: 0, skipped: events.length };
    }

    const allowedKeys = await this.taskKeysForQuest(dto.questId);
    let recorded = 0;
    let skipped = 0;
    const dayBucket = bangkokDayBucket(occurredAt);

    for (const event of events) {
      if (!allowedKeys.has(event.taskKey)) {
        skipped += 1;
        continue;
      }
      const wrote = await this.upsertEvent(
        questId,
        event,
        actor,
        dayBucket,
        occurredAt,
      );
      if (wrote) recorded += 1;
      else skipped += 1;
    }

    return { recorded, skipped };
  }

  async getInsights(
    questId: string,
    from?: string,
    to?: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const oid = requireObjectId(questId, 'quest id');
    if (!isHqCountrySet(access.countrySet)) {
      const quest = await this.questModel
        .findById(oid)
        .populate({ path: 'tasks.offer', select: 'countries_iso countries' })
        .lean();
      if (!quest) {
        throw new NotFoundException('Quest not found.');
      }
      if (!questVisibleToCountrySet(quest, access.countrySet)) {
        throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
      }
    }
    const match: Record<string, unknown> = { quest_id: oid };
    const fromDate = parseRangeBound(from, false);
    const toDate = parseRangeBound(to, true);
    if (fromDate || toDate) {
      const occurredAt: Record<string, Date> = {};
      if (fromDate) occurredAt.$gte = fromDate;
      if (toDate) occurredAt.$lte = toDate;
      match.occurred_at = occurredAt;
    }

    const rows = (await this.activityModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            task_key: '$task_key',
            event_type: '$event_type',
            actor_key: '$actor_key',
            actor_kind: '$actor_kind',
          },
          task_type: mongoose.trusted({ $first: '$task_type' }),
          occurrences: mongoose.trusted({ $sum: '$occurrences' }),
        },
      },
      {
        $group: {
          _id: {
            task_key: '$_id.task_key',
            event_type: '$_id.event_type',
          },
          task_type: mongoose.trusted({ $first: '$task_type' }),
          totalOccurrences: mongoose.trusted({ $sum: '$occurrences' }),
          people: mongoose.trusted({ $sum: 1 }),
          peopleAuthed: mongoose.trusted({
            $sum: {
              $cond: [{ $eq: ['$_id.actor_kind', 'user'] }, 1, 0],
            },
          }),
        },
      },
    ])) as AggregationRow[];

    const byTask = new Map<
      string,
      {
        taskKey: string;
        taskType: string | null;
        clicks: number;
        clickPeople: number;
        clickPeopleAuthed: number;
        views: number;
        viewPeople: number;
      }
    >();

    for (const row of rows) {
      const taskKey = String(row._id.task_key);
      const current = byTask.get(taskKey) ?? {
        taskKey,
        taskType: row.task_type ? String(row.task_type) : null,
        clicks: 0,
        clickPeople: 0,
        clickPeopleAuthed: 0,
        views: 0,
        viewPeople: 0,
      };
      if (!current.taskType && row.task_type) {
        current.taskType = String(row.task_type);
      }
      if (row._id.event_type === 'click') {
        current.clicks += row.totalOccurrences;
        current.clickPeople += row.people;
        current.clickPeopleAuthed += row.peopleAuthed;
      } else if (row._id.event_type === 'view') {
        current.views += row.totalOccurrences;
        current.viewPeople += row.people;
      }
      byTask.set(taskKey, current);
    }

    const tasks = [...byTask.values()]
      .sort((left, right) => left.taskKey.localeCompare(right.taskKey))
      .map((task) => ({
        ...task,
        clickThroughRatePct: clickThroughRatePct(task.clicks, task.views),
      }));

    const totals = tasks.reduce(
      (acc, task) => {
        acc.clicks += task.clicks;
        acc.clickPeople += task.clickPeople;
        acc.clickPeopleAuthed += task.clickPeopleAuthed;
        acc.views += task.views;
        acc.viewPeople += task.viewPeople;
        return acc;
      },
      {
        clicks: 0,
        clickPeople: 0,
        clickPeopleAuthed: 0,
        views: 0,
        viewPeople: 0,
      },
    );

    return {
      tasks,
      totals: {
        ...totals,
        clickThroughRatePct: clickThroughRatePct(totals.clicks, totals.views),
      },
    };
  }

  private async taskKeysForQuest(questId: string): Promise<Set<string>> {
    const cached = this.catalogCache.get(questId);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.keys;
    }

    const catalog = await this.catalogService.getAdminCatalog(questId);
    const keys = new Set(
      (catalog.tasks ?? []).map((task) => String(task.task_key)),
    );
    this.catalogCache.set(questId, {
      keys,
      expiresAt: now + CATALOG_CACHE_TTL_MS,
    });
    return keys;
  }

  private async upsertEvent(
    questId: Types.ObjectId,
    event: QuestTaskActivityEventDto,
    actor: AnalyticsActor,
    dayBucket: string,
    occurredAt: Date,
  ): Promise<boolean> {
    const questIdHex = questId.toHexString();
    const dedupeKey = `${questIdHex}:${event.taskKey}:${event.eventType}:${actor.actorKey}:${dayBucket}`;
    const setOnInsert: Record<string, unknown> = {
      quest_id: questId,
      task_key: event.taskKey,
      event_type: event.eventType,
      actor_key: actor.actorKey,
      actor_kind: actor.actorKind,
      day_bucket: dayBucket,
      dedupe_key: dedupeKey,
      occurred_at: occurredAt,
    };
    if (event.taskType) {
      setOnInsert.task_type = event.taskType as QuestTaskActivityTaskType;
    }

    try {
      await this.activityModel.updateOne(
        { dedupe_key: dedupeKey },
        {
          $setOnInsert: setOnInsert,
          $inc: { occurrences: 1 },
          $max: { last_occurred_at: occurredAt },
        },
        { upsert: true },
      );
      return true;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        // Concurrent insert won the race; the peer row already counts this day.
        return true;
      }
      throw error;
    }
  }
}
