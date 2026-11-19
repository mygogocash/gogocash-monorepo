import type { SupportDeliveryState } from '@gogocash/contracts';
import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model, type PipelineStage } from 'mongoose';

import {
  isHqCountrySet,
  marketScopeFilter,
  type AdminCountrySet,
} from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { escapeRegexLiteral } from '../common/escape-regex';
import { User } from '../user/schemas/user.schema';

import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SUPPORT_INBOX_COUNT_KEYS,
  SUPPORT_SEARCH_MAX_TIME_MS,
  SupportInboxListPort,
  type SupportInboxCountKey,
  type SupportInboxLatestKind,
  type SupportInboxLatestMessage,
  type SupportInboxLatestRow,
  type SupportInboxListThread,
  type SupportInboxPageQuery,
  type SupportInboxPageThread,
  type SupportInboxSearchCountQuery,
  type SupportInboxSearchCounts,
  type SupportInboxThreadFilter,
  type SupportInboxUsername,
} from './support-inbox-list.port';
import { olderThanCursor } from './support-paging';

/** Pre-S4 rows have no `last_message_at`; the inbox sorts them by `last_inbound_at`. */
const THREAD_SORT_AT = {
  $ifNull: ['$last_message_at', '$last_inbound_at'],
} as const;

/** `@Schema({ collection })` of SupportThread; `$unionWith` names it. */
const SUPPORT_THREADS_COLLECTION = 'support_threads';

/** `@Schema({ collection })` of SupportMessage; `$lookup` names it. */
const SUPPORT_MESSAGES_COLLECTION = 'support_messages';

type UnionWithPipeline = Extract<
  PipelineStage.UnionWith['$unionWith'],
  { pipeline: unknown }
>['pipeline'];

/** Legacy thread view: only delivered rows, exactly as before claim-first sends. */
const UNDELIVERED_STATES: SupportDeliveryState[] = ['pending', 'failed'];
const DELIVERED_ONLY = { delivery_state: { $nin: UNDELIVERED_STATES } };

/** A member's topic tap in the app (the v2 list's `topic`). */
const MEMBER_TOPIC_TAP = {
  direction: 'inbound',
  kind: 'topic',
  topic: { $ne: null },
};

/** Any message from the member, whatever its kind. */
const MEMBER_MESSAGE = { direction: 'inbound' };

const LATEST_MATCH: Record<SupportInboxLatestKind, Record<string, unknown>> = {
  delivered: DELIVERED_ONLY,
  topic_tap: MEMBER_TOPIC_TAP,
  member_message: MEMBER_MESSAGE,
};

/** Temporary join field for the scoped list; projected away before serializing. */
const SCOPE_USER_FIELD = '_scope_user';

/** #4273: temporary join fields of the list's search; projected away before paging. */
const SEARCH_USER_FIELD = '_search_user';
const SEARCH_LAST_FIELD = '_search_last';
const SEARCH_USER_ID_FIELD = '_search_user_id';

/** #4273: the join field of each chat's newest matching message. */
const LATEST_FIELD = '_latest';

/** #4273 slice 3: the searched counts' facet naming the members matched. */
const SEARCH_MEMBERS_FACET = 'members';

/**
 * S14 (T3): pipeline stages that keep only threads linked to a member whose
 * launch market is in the admin's country set. Unlinked LINE/Messenger threads
 * carry no market, so they are HQ-only. The member market check is the same
 * `marketScopeFilter` every other scoped admin list uses, including its fold
 * of a missing `market` into the home market.
 */
function threadScopeStages(countrySet: AdminCountrySet): PipelineStage[] {
  const userScope = marketScopeFilter(countrySet);
  if (!userScope) return [];
  return [
    { $match: { gogocash_user_id: { $ne: null } } },
    {
      $lookup: {
        from: 'users',
        localField: 'gogocash_user_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, market: 1 } }],
        as: SCOPE_USER_FIELD,
      },
    },
    // $elemMatch: an empty join (the member no longer exists) never matches.
    { $match: { [SCOPE_USER_FIELD]: { $elemMatch: userScope } } },
    { $project: { [SCOPE_USER_FIELD]: 0 } },
  ];
}

/**
 * #4273 (BE-08): the v2 list's search, run after the market scope and before
 * paging. One case-insensitive, literal match (regex characters escaped)
 * against the member's username, the User ID, the LINE or Messenger ID and
 * the words of the chat's newest delivered message, as the admin mock does.
 * Each chat costs two indexed joins (users by `_id`, messages by
 * `(thread_id, createdAt, _id)`), read only until the page is full. The
 * search text is never logged.
 */
function threadSearchStages(search: string): PipelineStage[] {
  const words = { $regex: escapeRegexLiteral(search), $options: 'i' };
  return [
    {
      $lookup: {
        from: 'users',
        localField: 'gogocash_user_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, username: 1 } }],
        as: SEARCH_USER_FIELD,
      },
    },
    {
      $lookup: {
        from: SUPPORT_MESSAGES_COLLECTION,
        localField: '_id',
        foreignField: 'thread_id',
        pipeline: [
          { $match: DELIVERED_ONLY },
          { $sort: { createdAt: -1, _id: -1 } },
          { $limit: 1 },
          { $project: { _id: 0, body: 1 } },
        ],
        as: SEARCH_LAST_FIELD,
      },
    },
    {
      $addFields: {
        [SEARCH_USER_ID_FIELD]: { $toString: '$gogocash_user_id' },
      },
    },
    {
      $match: {
        $or: [
          { [`${SEARCH_USER_FIELD}.username`]: words },
          { [SEARCH_USER_ID_FIELD]: words },
          { channel_user_id: words },
          { [`${SEARCH_LAST_FIELD}.body`]: words },
        ],
      },
    },
    {
      $project: {
        [SEARCH_USER_FIELD]: 0,
        [SEARCH_LAST_FIELD]: 0,
        [SEARCH_USER_ID_FIELD]: 0,
      },
    },
  ];
}

/**
 * #4361: the paged list's thread filter (channel, status), shared by both
 * sources of the list and by its side-menu counts, so a count never filters
 * differently from the rows it stands for.
 */
function threadListMatch(
  query: SupportInboxThreadFilter,
): Record<string, unknown> {
  const match: Record<string, unknown> = {};
  if (query.channel) match.channel = query.channel;
  if (query.statuses) match.status = { $in: [...query.statuses] };
  return match;
}

/** A stored chat as a lean read or an aggregate answers it. */
type StoredThread = {
  _id: unknown;
  channel: SupportInboxListThread['channel'];
  channel_user_id: string;
  gogocash_user_id?: unknown;
  linked_how?: string | null;
  status: string;
  last_inbound_at: Date;
  messaging_window_ends_at?: Date | null;
  last_message_at?: Date | null;
  member_last_read_at?: Date | null;
  staff_last_read_at?: Date | null;
  closed_at?: Date | null;
  resolved_via?: string | null;
  csat?: { score: string; reason?: string | null; at: Date } | null;
  support_blocked_until?: Date | null;
  support_block?: { reason: string; at: Date; by_label: string } | null;
  staff_marked_unread?: boolean | null;
  staff_following?: boolean | null;
  staff_alerts_muted?: boolean | null;
  sort_at?: Date | null;
};

/** The list's fields of a stored chat, ids as hex, nothing else. */
function listThread(row: StoredThread): SupportInboxListThread {
  return {
    _id: String(row._id),
    channel: row.channel,
    channel_user_id: row.channel_user_id,
    gogocash_user_id: row.gogocash_user_id
      ? String(row.gogocash_user_id)
      : null,
    linked_how: row.linked_how ?? null,
    status: row.status,
    last_inbound_at: row.last_inbound_at,
    messaging_window_ends_at: row.messaging_window_ends_at ?? null,
    last_message_at: row.last_message_at ?? null,
    member_last_read_at: row.member_last_read_at ?? null,
    staff_last_read_at: row.staff_last_read_at ?? null,
    closed_at: row.closed_at ?? null,
    resolved_via: row.resolved_via ?? null,
    csat: row.csat
      ? {
          score: row.csat.score,
          reason: row.csat.reason ?? null,
          at: row.csat.at,
        }
      : null,
    support_blocked_until: row.support_blocked_until ?? null,
    support_block: row.support_block
      ? {
          reason: row.support_block.reason,
          at: row.support_block.at,
          by_label: row.support_block.by_label,
        }
      : null,
    staff_marked_unread: row.staff_marked_unread ?? null,
    staff_following: row.staff_following ?? null,
    staff_alerts_muted: row.staff_alerts_muted ?? null,
  };
}

/** A newest message as the join projects it. */
type StoredLatest = {
  direction: string;
  kind?: string | null;
  body?: string | null;
  topic?: string | null;
  attachment_ids?: string[] | null;
  createdAt: Date;
};

function latestMessage(message: StoredLatest): SupportInboxLatestMessage {
  return {
    direction: message.direction,
    kind: message.kind ?? null,
    body: message.body ?? null,
    topic: message.topic ?? null,
    attachment_ids: message.attachment_ids ?? null,
    createdAt: message.createdAt,
  };
}

/**
 * `SupportInboxListPort` on MongoDB: the `support_threads` collection, with
 * `support_messages` and `users` joined by name, and `users` for the
 * usernames (#6468 Part 7a; the side-menu counts, Part 7b). Each method sends
 * the command `SupportInboxService` sent before the move, call for call: the
 * same pipelines, built the same way, the same filters, sorts, limits and
 * projections, the same `maxTimeMS` on a searched read
 * (`SUPPORT_SEARCH_MAX_TIME_MS`) and on a count
 * (`ADMIN_V2_SUMMARY_MAX_TIME_MS`) and none on the others, and the same lean
 * reads. Ids cross the port as hex; the driver still sees `ObjectId`s. A
 * store failure is left to throw, and a searched read past its time limit
 * throws the server's own error: the service answers it. Nothing here logs.
 *
 * The user module owns `User`. The inbox reads its market and username here,
 * in its own adapter, and no named exception is needed (#6402, 18 Nov 2026).
 */
@Injectable()
export class MongoSupportInboxListAdapter extends SupportInboxListPort {
  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
  ) {
    super();
  }

  async listNewestInbound(query: {
    countrySet: AdminCountrySet;
    limit: number;
  }): Promise<SupportInboxListThread[]> {
    if (isHqCountrySet(query.countrySet)) {
      const rows = await this.threads
        .find({})
        .sort({ last_inbound_at: -1 })
        .limit(query.limit)
        .lean();
      return (rows as StoredThread[]).map(listThread);
    }
    const rows = (await this.threads.aggregate([
      ...threadScopeStages(query.countrySet),
      { $sort: { last_inbound_at: -1 } },
      { $limit: query.limit },
    ])) as StoredThread[];
    return rows.map(listThread);
  }

  async listPage(
    query: SupportInboxPageQuery,
  ): Promise<SupportInboxPageThread[]> {
    const match = threadListMatch(query);
    const cursor = query.before
      ? { at: query.before.at, id: new Types.ObjectId(query.before.id) }
      : null;
    const scope = isHqCountrySet(query.countrySet)
      ? []
      : threadScopeStages(query.countrySet);
    const search = query.search ? threadSearchStages(query.search) : [];

    // The list is polled every 15s per staff member. Sorting on the computed
    // `sort_at` cannot use an index (a collection scan and an in-memory sort
    // of every thread per poll), so the two sources of `sort_at` are read as
    // two index-ordered branches (rows with `last_message_at` on
    // `(last_message_at, _id)`, rows the backfill has not reached on
    // `last_message_at: null` then `last_inbound_at`), each cut to one page
    // (after the market scope) before the union is merged. Same order, same
    // cursor as sorting everything on `sort_at`.
    const branch = (
      field: 'last_message_at' | 'last_inbound_at',
      source: Record<string, unknown>,
    ): PipelineStage[] => [
      {
        $match: {
          ...match,
          ...source,
          ...(cursor ? olderThanCursor(field, cursor) : {}),
        },
      },
      { $sort: { [field]: -1, _id: -1 } },
      ...scope,
      ...search,
      { $limit: query.limit },
    ];
    const pipeline: PipelineStage[] = [
      ...branch('last_message_at', { last_message_at: { $ne: null } }),
      {
        $unionWith: {
          coll: SUPPORT_THREADS_COLLECTION,
          pipeline: branch('last_inbound_at', {
            last_message_at: null,
          }) as UnionWithPipeline,
        },
      },
      { $addFields: { sort_at: THREAD_SORT_AT } },
      { $sort: { sort_at: -1, _id: -1 } },
      { $limit: query.limit },
    ];

    // A search reads two joins per chat in scope until the page is full, so
    // one that matches little is capped; the list without one is read as
    // before.
    const rows = (await (query.search
      ? this.threads.aggregate(pipeline, {
          maxTimeMS: SUPPORT_SEARCH_MAX_TIME_MS,
        })
      : this.threads.aggregate(pipeline))) as StoredThread[];
    return rows.map((row) => ({
      ...listThread(row),
      sort_at: row.sort_at ?? null,
    }));
  }

  /**
   * The newest message matching `kind` in each chat: one indexed join per
   * chat on `(thread_id, createdAt, _id)`, read newest first, one row kept.
   */
  async newestMessagePerThread(
    threadIds: readonly string[],
    kind: SupportInboxLatestKind,
  ): Promise<SupportInboxLatestRow[]> {
    if (threadIds.length === 0) return [];
    const ids = threadIds.map((id) => new Types.ObjectId(id));
    const rows = (await this.threads.aggregate([
      { $match: { _id: { $in: ids } } },
      {
        $lookup: {
          from: SUPPORT_MESSAGES_COLLECTION,
          localField: '_id',
          foreignField: 'thread_id',
          pipeline: [
            { $match: LATEST_MATCH[kind] },
            { $sort: { createdAt: -1, _id: -1 } },
            { $limit: 1 },
            {
              $project: {
                _id: 0,
                direction: 1,
                kind: 1,
                body: 1,
                topic: 1,
                attachment_ids: 1,
                createdAt: 1,
              },
            },
          ],
          as: LATEST_FIELD,
        },
      },
      { $project: { [LATEST_FIELD]: 1 } },
    ])) as Array<{ _id: unknown; [LATEST_FIELD]?: StoredLatest[] }>;
    const newest: SupportInboxLatestRow[] = [];
    for (const row of rows ?? []) {
      const [message] = row[LATEST_FIELD] ?? [];
      if (message) {
        newest.push({
          threadId: String(row._id),
          message: latestMessage(message),
        });
      }
    }
    return newest;
  }

  async usernamesByUserId(
    userIds: readonly string[],
  ): Promise<SupportInboxUsername[]> {
    const ids = [...new Set(userIds.filter((id) => id.length > 0))];
    if (ids.length === 0) return [];
    const users = (await this.users
      .find({ _id: { $in: ids } })
      .select({ username: 1 })
      .lean()) as Array<{ _id: unknown; username?: unknown }>;
    return (users ?? []).map((user) => ({
      userId: String(user._id),
      username: typeof user.username === 'string' ? user.username : '',
    }));
  }

  /**
   * #4361 (BE-02, #6468 Part 7b): one side-menu count, the list's filter,
   * then its market scope, then one bounded `$count`, as
   * `SupportInboxService.summarizeThreads` sent it before the move. `$count`
   * answers no row when no chat reaches it: that count is 0.
   */
  async countThreads(query: {
    filter: SupportInboxThreadFilter;
    countrySet: AdminCountrySet;
  }): Promise<number> {
    const pipeline: PipelineStage[] = [
      { $match: threadListMatch(query.filter) },
      ...threadScopeStages(query.countrySet),
      { $count: 'threads' },
    ];
    const [row] = (await this.threads.aggregate(pipeline, {
      maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
    })) as Array<{ threads?: unknown }>;
    return Math.trunc(Number(row?.threads) || 0);
  }

  /**
   * #4273 slice 3 (#6468 Part 7b): the five side-menu counts for a search in
   * one pass, as `SupportInboxService.summarizeThreadSearch` sent them before
   * the move. The market scope and the search run once, then each item
   * counts the chats that reach it through its own filter (`$facet`), and the
   * same pass names the members whose chats it matched. Async, so a model
   * that throws at once still rejects, and the service's 503 sees every
   * error of the read (#6804 review, L1).
   */
  async countSearchedThreads(
    query: SupportInboxSearchCountQuery,
  ): Promise<SupportInboxSearchCounts> {
    const facet: Record<string, PipelineStage.FacetPipelineStage[]> = {
      [SEARCH_MEMBERS_FACET]: [
        { $match: { gogocash_user_id: { $ne: null } } },
        { $group: { _id: '$gogocash_user_id' } },
        { $sort: { _id: -1 } },
        { $limit: query.memberLimit },
      ],
    };
    for (const key of SUPPORT_INBOX_COUNT_KEYS) {
      facet[key] = [
        { $match: threadListMatch(query.filters[key]) },
        { $count: 'threads' },
      ];
    }
    const [row] = (await this.searchAggregate([
      ...threadScopeStages(query.countrySet),
      ...threadSearchStages(query.search),
      { $facet: facet },
    ])) as Array<
      Record<string, Array<{ threads?: unknown; _id?: unknown }> | undefined>
    >;
    const counts = {} as Record<SupportInboxCountKey, number>;
    for (const key of SUPPORT_INBOX_COUNT_KEYS) {
      counts[key] = Math.trunc(Number(row?.[key]?.[0]?.threads) || 0);
    }
    return {
      counts,
      memberIds: (row?.[SEARCH_MEMBERS_FACET] ?? []).map((member) =>
        String(member._id),
      ),
    };
  }

  /**
   * #4273: a searched read of the chats, capped at
   * `SUPPORT_SEARCH_MAX_TIME_MS`. Past the cap the server's own error is
   * thrown; the service answers it with 503 (#6468 Part 7b moved this
   * wrapper's read here and left its catch in the service).
   */
  private searchAggregate(pipeline: PipelineStage[]) {
    return this.threads.aggregate(pipeline, {
      maxTimeMS: SUPPORT_SEARCH_MAX_TIME_MS,
    });
  }
}

/** The inbox list port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_INBOX_LIST_PORT_PROVIDER: Provider = {
  provide: SupportInboxListPort,
  useClass: MongoSupportInboxListAdapter,
};
