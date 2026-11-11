import {
  ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  ADMIN_V2_INBOX_PREVIEW_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE,
  adminV2MemberName,
  isUserLocale,
  SUPPORT_CHAT_PAGE_DEFAULT,
  SUPPORT_CHAT_PAGE_MAX,
  SUPPORT_STAFF_TEXT_MAX,
  SUPPORT_UNANSWERED_STATUSES,
  type SupportDeliveryKind,
  type SupportDeliveryState,
  type SupportThreadStatus,
  type AdminV2CustomerInboxCounts,
  type AdminV2CustomerInboxSummaryResponse,
} from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, PipelineStage, Types } from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';

import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  marketScopeFilter,
  type AdminCountrySet,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from '../admin/summary/admin-v2-summary';
import { escapeRegexLiteral } from '../common/escape-regex';
import { sharedSecretMatches } from '../common/shared-secret-token';
import { MissionOrder } from '../offer/schemas/missing-order.schema';
import { User } from '../user/schemas/user.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';

import {
  SupportMessage,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportChannel,
  type SupportThreadBlock,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import { buildClosedLine } from './support-auto-reply';
import { isSupportChatEnabled } from './support-chat-enabled';
import {
  assertStaffReplyAllowed,
  deliverStaffReply,
  type StaffReplyProviders,
} from './support-channel-router';
import {
  supportCopyLocale,
  type SupportCopyLocale,
} from './support-copy-locale';
import {
  SUPPORT_MESSAGE_INDEXES,
  SUPPORT_THREAD_INDEXES,
  SupportIndexBootstrap,
} from './support-inbox-indexes';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { readSupportHours } from './support-hours';
import {
  isLineAutoAckDue,
  isLineReplyAckEnabled,
  isLineReplyDefinitelyUnsent,
  LINE_AUTO_ACK_DEFAULT_LOCALE,
  renderLineAutoAck,
  type LineAutoAckHoursState,
} from './support-line-auto-ack';
import {
  decodeSupportCursor,
  encodeSupportCursor,
  olderThanCursor,
} from './support-paging';
import {
  messengerWindowEndsAt,
  replyLineText,
  type SupportHttpPost,
} from './support-provider-client';
import { SupportWakePushService } from './support-wake-push';
import {
  SupportWebhookSignatureError,
  verifyFacebookMessengerSignature,
  verifyLineMessagingSignature,
} from './support-webhook-signature';

const BODY_MAX = SUPPORT_STAFF_TEXT_MAX;

/**
 * A staff reply sent without `client_request_id` (today's admin UI) is keyed
 * by thread + staff + text inside this window, so a retry after an unclear
 * failure or a double-click is the same claim, never a second paid push. The
 * trade-off: the same staff member sending the identical text to the same
 * thread twice within ~2 minutes sends it once (a client key opts out).
 */
const SUPPORT_REPLY_DEDUPE_WINDOW_MS = 2 * 60 * 1000;

function derivedReplyKey(
  threadId: string,
  actorId: string,
  text: string,
  bucket: number,
): string {
  const digest = createHash('sha256')
    .update(`${actorId}\n${text}`)
    .digest('hex')
    .slice(0, 32);
  return `out:${threadId}:auto:${digest}:${bucket}`;
}

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** D-13: threads are retained for 730 days after their last activity. */
const SUPPORT_RETENTION_MS = 730 * 24 * 60 * 60 * 1000;

function clipBody(value: string): string {
  return value.slice(0, BODY_MAX);
}

function supportRetainUntil(lastActivityAt: Date): Date {
  return new Date(lastActivityAt.getTime() + SUPPORT_RETENTION_MS);
}

/** Pre-S4 rows have no `last_message_at`; the inbox sorts them by `last_inbound_at`. */
const THREAD_SORT_AT = mongoose.trusted({
  $ifNull: ['$last_message_at', '$last_inbound_at'],
} as const);

/** `@Schema({ collection })` of SupportThread; `$unionWith` names it. */
const SUPPORT_THREADS_COLLECTION = 'support_threads';

type UnionWithPipeline = Extract<
  PipelineStage.UnionWith['$unionWith'],
  { pipeline: unknown }
>['pipeline'];

/** Legacy thread view: only delivered rows, exactly as before claim-first sends. */
const UNDELIVERED_STATES: SupportDeliveryState[] = ['pending', 'failed'];
const DELIVERED_ONLY = {
  delivery_state: mongoose.trusted({ $nin: UNDELIVERED_STATES }),
};

/** S14 staff mute: the longest a member's in-app sends can be paused (T7). */
const SUPPORT_MUTE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

/** Temporary join field for the scoped list; projected away before serializing. */
const SCOPE_USER_FIELD = '_scope_user';

/** `@Schema({ collection })` of SupportMessage; `$lookup` names it. */
const SUPPORT_MESSAGES_COLLECTION = 'support_messages';

/** #4273: temporary join fields of the list's search; projected away before paging. */
const SEARCH_USER_FIELD = '_search_user';
const SEARCH_LAST_FIELD = '_search_last';
const SEARCH_USER_ID_FIELD = '_search_user_id';

/** #4273: the join field of each chat's newest matching message. */
const LATEST_FIELD = '_latest';

/** A member's topic tap in the app (the v2 list's `topic`). */
const MEMBER_TOPIC_TAP = {
  direction: 'inbound',
  kind: 'topic',
  topic: mongoose.trusted({ $ne: null }),
};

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
    { $match: { gogocash_user_id: mongoose.trusted({ $ne: null }) } },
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
    {
      $match: {
        [SCOPE_USER_FIELD]: mongoose.trusted({ $elemMatch: userScope }),
      },
    },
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
  const words = mongoose.trusted({
    $regex: escapeRegexLiteral(search),
    $options: 'i',
  });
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
        [SEARCH_USER_ID_FIELD]: mongoose.trusted({
          $toString: '$gogocash_user_id',
        }),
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
 * #4273: a member message no admin has opened (stored after staff's read
 * position, or never read), or "Mark as unread" until staff read it again.
 *
 * `inboundAt` is when the member's newest message reached us (its server
 * `createdAt`), never `last_inbound_at`: that is the provider's event time
 * for LINE and Messenger (a redelivery keeps its old time) and the time an
 * in-app send started, so either can fall before a read that came first. A
 * message in the same millisecond as the read counts as read, as the
 * member's "Seen" mark does (`staffLastReadAt >= createdAt`).
 */
function isStaffUnread(row: ThreadRow, inboundAt: Date | null): boolean {
  if (row.staff_marked_unread === true) return true;
  const readAt = row.staff_last_read_at;
  if (!(readAt instanceof Date)) return true;
  return inboundAt instanceof Date && inboundAt.getTime() > readAt.getTime();
}

/** #4273: a search's time cap, the list's and each side-menu count's. */
const SUPPORT_SEARCH_MAX_TIME_MS = 5_000;

/** MongoDB's MaxTimeMSExpired: a read ran past its `maxTimeMS`. */
function isMaxTimeExpired(error: unknown): boolean {
  const { code, codeName } = (error ?? {}) as {
    code?: unknown;
    codeName?: unknown;
  };
  return code === 50 || codeName === 'MaxTimeMSExpired';
}

/** 503 with the contract words; the search itself is never echoed. */
function searchTimedOut(): ServiceUnavailableException {
  return new ServiceUnavailableException(ADMIN_V2_INBOX_SEARCH_TIMEOUT_MESSAGE);
}

/** The list row's words: at most 120 UTF-16 units, never half a character. */
function messagePreview(body: unknown): string {
  if (typeof body !== 'string') return '';
  const cut = body.slice(0, ADMIN_V2_INBOX_PREVIEW_MAX_LENGTH);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * #4361: the paged list's thread filter (channel, status, waiting), shared by
 * the list and its side-menu counts so a count never filters differently
 * from the rows it stands for.
 */
function threadListMatch(query: ThreadListFilters): Record<string, unknown> {
  const match: Record<string, unknown> = {};
  if (query.channel) match.channel = query.channel;
  const statuses = resolveStatusFilter(query.status, query.unanswered);
  if (statuses) match.status = mongoose.trusted({ $in: statuses });
  return match;
}

type InboxCountKey = keyof AdminV2CustomerInboxCounts;

/** The side menu's items, in the order the counts are read. */
const INBOX_SUMMARY_COUNT_KEYS: readonly InboxCountKey[] = [
  'all',
  'waiting',
  'in_app',
  'line_oa',
  'messenger',
];

/** #4273 slice 3: the searched counts' facet naming the members matched. */
const SEARCH_MEMBERS_FACET = 'members';

function noInboxCounts(): AdminV2CustomerInboxCounts {
  return { all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 };
}

/**
 * The four-key summary block plus the in-app switch, read on this call.
 * The boolean stays outside the block: `adminV2SummaryBlock` drops anything
 * else inside `summary`.
 */
function inboxSummaryAnswer(
  counts: AdminV2CustomerInboxCounts,
  now: Date,
): AdminV2CustomerInboxSummaryResponse {
  return {
    ...adminV2SummaryBlock(
      { counts, totals: noSummaryPart(), items: noSummaryPart() },
      now,
    ),
    in_app_enabled: isSupportChatEnabled(),
  };
}

/**
 * #4361: each side-menu item applies the list's filters except the one it
 * sets: `all` applies none, `waiting` sets `unanswered`, a channel item sets
 * `channel` (the search, when there is one, applies to every item).
 */
function inboxSummaryFrames(
  query: ThreadListFilters,
): Record<InboxCountKey, ThreadListFilters> {
  const { channel, status, unanswered } = query;
  return {
    all: {},
    waiting: { channel, status, unanswered: true },
    in_app: { status, unanswered, channel: 'in_app' },
    line_oa: { status, unanswered, channel: 'line_oa' },
    messenger: { status, unanswered, channel: 'messenger' },
  };
}

/**
 * Every support thread that belongs to one member (PDPA export and erasure):
 * threads linked to the account, plus their in-app thread by its key, which
 * is the user id itself (T5).
 */
function memberThreadFilter(userId: Types.ObjectId): Record<string, unknown> {
  return {
    $or: [
      { gogocash_user_id: userId },
      { channel: 'in_app', channel_user_id: userId.toHexString() },
    ],
  };
}

function threadNotFound(): NotFoundException {
  return new NotFoundException('Support thread not found.');
}

function memberIdOf(thread: {
  gogocash_user_id?: Types.ObjectId | null;
}): string | null {
  return thread.gogocash_user_id ? String(thread.gogocash_user_id) : null;
}

function invalidMuteUntil(): BadRequestException {
  return new BadRequestException({
    statusCode: 400,
    code: 'INVALID_MUTE_UNTIL',
    message: 'A mute must end in the future and at most 30 days from now.',
  });
}

function threadMuteForbidden(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'THREAD_MUTE_FORBIDDEN',
    message:
      'Only in-app threads can be muted; LINE and Messenger messages cannot be paused from here.',
  });
}

function threadBlockForbidden(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'THREAD_BLOCK_FORBIDDEN',
    message: ADMIN_V2_INBOX_BLOCK_FORBIDDEN_MESSAGE,
  });
}

/** #4273: a team flag or block write; `changed` false when it was already so. */
export type SupportThreadFlagResult = {
  changed: boolean;
  gogocashUserId: string | null;
};

export type SupportBlockResult = {
  block: { reason: string; at: Date; byLabel: string };
  gogocashUserId: string | null;
};

export type SupportMuteResult = {
  ok: true;
  supportBlockedUntil: Date | null;
  /** False when the mute was already in this state (no audit row needed). */
  changed: boolean;
  gogocashUserId: string | null;
};

export type SupportSendReplyResult = {
  ok: true;
  providerMessageId: string;
  messageId: string;
  deliveryState: SupportDeliveryState;
  /** True when this request matched an earlier claim; no provider call was made. */
  duplicate: boolean;
};

export type SupportThreadListQuery = {
  channel?: string;
  status?: SupportThreadStatus;
  unanswered?: boolean;
  cursor?: string;
  limit?: number;
  /**
   * #4273: trimmed, 1 to 100 characters (the DTO checks it). The paged list
   * and its side-menu counts; capped at `SUPPORT_SEARCH_MAX_TIME_MS`.
   */
  search?: string;
};

/** The list filters a side-menu count can apply (no paging). */
export type ThreadListFilters = Pick<
  SupportThreadListQuery,
  'channel' | 'status' | 'unanswered' | 'search'
>;

/** #4273 slice 3: the searched side-menu counts and the members they matched. */
export type SupportThreadSearchSummary = {
  response: AdminV2CustomerInboxSummaryResponse;
  /**
   * The linked members of the chats the search matched: each once, newest
   * account first, at most `SUPPORT_CHAT_PAGE_MAX`. For the read row only;
   * never sent to the page.
   */
  matchedMemberIds: string[];
};

export type SupportThreadPageQuery = {
  before?: string;
  limit?: number;
};

type ThreadRow = {
  _id: Types.ObjectId;
  channel: SupportChannel;
  channel_user_id: string;
  gogocash_user_id?: Types.ObjectId | null;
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
  support_block?: SupportThreadBlock | null;
  staff_marked_unread?: boolean | null;
  staff_following?: boolean | null;
  staff_alerts_muted?: boolean | null;
};

/** #4273: the fields of a chat's newest message the list row shows. */
type LatestMessageRow = {
  direction: string;
  kind?: string | null;
  body?: string | null;
  topic?: string | null;
  attachment_ids?: string[] | null;
  createdAt?: Date;
};

/**
 * #4273: a chat's newest delivered message, the member's last topic tap, and
 * when the member's newest message reached us (`unread`).
 */
type ThreadLatest = {
  message: LatestMessageRow | null;
  topic: string | null;
  inboundAt: Date | null;
};

const NO_THREAD_LATEST: ThreadLatest = {
  message: null,
  topic: null,
  inboundAt: null,
};

/** Any message from the member, whatever its kind. */
const MEMBER_MESSAGE = { direction: 'inbound' };

type MessageRow = {
  _id: Types.ObjectId;
  direction: string;
  body: string;
  createdAt?: Date;
  sent_by_admin_id?: string | null;
  kind?: string | null;
  system_code?: string | null;
  system_vars?: Record<string, unknown> | null;
  topic?: string | null;
  context?: {
    type: string;
    ref_id: Types.ObjectId | string;
    snapshot?: Record<string, unknown> | null;
  } | null;
  outcome?: string | null;
  attachment_ids?: string[] | null;
  sender_display_name?: string | null;
  delivery_kind?: string | null;
  delivery_state?: string | null;
};

type OutboundClaim = {
  deliver: boolean;
  row: SupportMessageDocument;
};

function threadLinkForbidden(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'THREAD_LINK_FORBIDDEN',
    message: 'In-app threads are already tied to the signed-in member.',
  });
}

function threadAlreadyLinked(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'THREAD_ALREADY_LINKED',
    message: 'This thread is already linked to a member.',
  });
}

function idempotencyKeyReused(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'IDEMPOTENCY_KEY_REUSED',
    message: 'This request id was already used for a different reply.',
  });
}

export type SupportInboxEnv = {
  lineChannelSecret: string;
  lineChannelToken: string;
  facebookVerifyToken: string;
  facebookAppSecret: string;
  facebookPageAccessToken: string;
};

@Injectable()
export class SupportInboxService {
  private readonly logger = new Logger(SupportInboxService.name);

  // G1: built lazily before the first support write, once per process. The
  // closure reads the models at call time, after construction.
  private readonly indexBootstrap = new SupportIndexBootstrap(
    () => [
      {
        name: 'support_threads',
        collection: this.threads?.collection,
        specs: SUPPORT_THREAD_INDEXES,
      },
      {
        name: 'support_messages',
        collection: this.messages?.collection,
        specs: SUPPORT_MESSAGE_INDEXES,
      },
    ],
    this.logger,
  );

  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversions: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly missingOrders: Model<MissionOrder>,
    // S10: text-free wake push after a staff reply on an in_app thread.
    // Optional so specs and callers that never reply in-app need not wire it.
    @Optional()
    private readonly wakePush?: SupportWakePushService,
    // #4273 slice 2: notes for admins are erased with the member. Not
    // optional to Nest (the module provides it); a hand-built service
    // without it fails the erasure, never skipping the notes.
    private readonly memberNotes?: SupportInboxNotesService,
  ) {}

  private requireMemberNotes(): SupportInboxNotesService {
    if (!this.memberNotes) {
      throw new Error(
        'Support member notes are not wired; the PDPA erasure needs them.',
      );
    }
    return this.memberNotes;
  }

  private env(): SupportInboxEnv {
    return {
      lineChannelSecret: process.env.LINE_MESSAGING_CHANNEL_SECRET ?? '',
      lineChannelToken: process.env.LINE_MESSAGING_CHANNEL_TOKEN ?? '',
      facebookVerifyToken: process.env.FACEBOOK_MESSENGER_VERIFY_TOKEN ?? '',
      facebookAppSecret: process.env.FACEBOOK_MESSENGER_APP_SECRET ?? '',
      facebookPageAccessToken: process.env.FACEBOOK_PAGE_ACCESS_TOKEN ?? '',
    };
  }

  facebookVerifyChallenge(input: {
    mode?: string;
    token?: string;
    challenge?: string;
  }): string {
    const expected = this.env().facebookVerifyToken.trim();
    if (!expected) {
      throw new ServiceUnavailableException(
        'Facebook Messenger is not configured.',
      );
    }
    // #5862 (#5899 review I2): compared in constant time, as SHA-256 digests
    // through one timingSafeEqual (`sharedSecretMatches`), so the time taken
    // says nothing about the token or its length. A repeated query parameter
    // arrives as an array: refused like any other wrong token, never a 500.
    if (
      input.mode !== 'subscribe' ||
      typeof input.token !== 'string' ||
      !sharedSecretMatches(input.token, expected)
    ) {
      throw new ForbiddenException('Facebook Messenger verify failed.');
    }
    if (!input.challenge) {
      throw new BadRequestException('Facebook Messenger challenge is missing.');
    }
    return input.challenge;
  }

  /**
   * Stores every new LINE text message. With `LINE_REPLY_ACK_ENABLED=1` it
   * then sends at most one free reply-ack per sender (S5, plan §8.1) — only
   * for a message stored by this call, so never for a duplicate or a
   * redelivery. Ack failures never change the result or the 200.
   */
  async ingestLineWebhook(
    input: {
      rawBody: Buffer;
      signature?: string;
      payload: unknown;
    },
    options?: { post?: SupportHttpPost },
  ): Promise<{ accepted: number }> {
    const secret = this.env().lineChannelSecret;
    try {
      verifyLineMessagingSignature({
        rawBody: input.rawBody,
        secret,
        signature: input.signature ?? '',
      });
    } catch (error) {
      if (error instanceof SupportWebhookSignatureError) {
        throw new UnauthorizedException('Invalid LINE Messaging signature.');
      }
      throw error;
    }
    const events = extractLineEvents(input.payload);
    let accepted = 0;
    // First new message per sender only. The reply token lives in this local
    // map for the length of the request: never stored, never logged.
    const acks = new Map<string, LineAckCandidate>();
    for (const event of events) {
      const stored = await this.storeInbound({
        channel: 'line_oa',
        channelUserId: event.userId,
        providerMessageId: event.messageId,
        body: event.text,
        inboundAt: event.at,
        messagingWindowEndsAt: null,
      });
      if (!stored) continue;
      accepted += 1;
      if (event.replyToken && !acks.has(event.userId)) {
        acks.set(event.userId, {
          userId: event.userId,
          messageId: event.messageId,
          replyToken: event.replyToken,
        });
      }
    }
    if (acks.size > 0 && isLineReplyAckEnabled()) {
      const now = new Date();
      await Promise.all(
        [...acks.values()].map((ack) =>
          this.sendLineAutoAck(ack, now, options?.post),
        ),
      );
    }
    return { accepted };
  }

  /**
   * One free LINE reply-ack (S5). At most one per thread per 12h: the slot is
   * claimed with a compare-and-set on `last_auto_ack_at` before LINE is
   * called, so concurrent webhooks cannot both ack. It is released again only
   * when LINE definitely did not send the reply (a 4xx refusal), so the next
   * new message can try with its own token. After a timeout, a network error
   * or a 5xx LINE may already have delivered it, so the slot stays claimed and
   * the outcome is logged as `result=unknown`; no row is written, because
   * nothing confirms the ack was sent. On success an outbound `line_reply`
   * auto-reply row records what was sent (idempotent on `ack:<inbound id>`);
   * the thread status does not move. Never throws; logs a result, reason and
   * status code only.
   */
  private async sendLineAutoAck(
    ack: LineAckCandidate,
    now: Date,
    post?: SupportHttpPost,
  ): Promise<void> {
    try {
      const channelToken = this.env().lineChannelToken;
      if (!channelToken.trim()) {
        this.logger.warn(
          'support.line_ack result=skipped reason=not_configured',
        );
        return;
      }
      const thread = await this.threads.findOne({
        channel: 'line_oa',
        channel_user_id: ack.userId,
      });
      if (!thread || !isLineAutoAckDue(thread.last_auto_ack_at, now)) return;

      const locale = await this.lineAckLocale(thread);
      const { hours, invalid } = readSupportHours();
      if (invalid) this.logger.warn('support.hours_config_invalid');
      const rendered = renderLineAutoAck(locale, hours, now);

      const previous = thread.last_auto_ack_at ?? null;
      const claim = await this.threads.updateOne(
        { _id: thread._id, last_auto_ack_at: previous },
        { $set: { last_auto_ack_at: now } },
      );
      if (!claim.matchedCount) return;

      const result = await replyLineText({
        channelToken,
        replyToken: ack.replyToken,
        text: rendered.text,
        post,
      });
      if (!result.ok) {
        const unsent = isLineReplyDefinitelyUnsent(result);
        if (unsent) {
          await this.threads.updateOne(
            { _id: thread._id, last_auto_ack_at: now },
            { $set: { last_auto_ack_at: previous } },
          );
        }
        this.logger.warn(
          `support.line_ack result=${unsent ? 'failed' : 'unknown'} reason=${
            result.reason
          } status=${result.status ?? 'none'}`,
        );
        return;
      }
      this.logger.log('support.line_ack result=sent');
      await this.recordLineAutoAck(thread, ack.messageId, {
        text: rendered.text,
        locale,
        hours: rendered.hours,
        at: now,
      });
    } catch (error) {
      this.logger.error(
        `support.line_ack result=error code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
  }

  /**
   * The language the ack is written in (support is English and Thai only,
   * `support-copy-locale.ts`): the linked member's saved locale, where any
   * locale other than `th` or `en` (today `vi`) gets English; Thai for an
   * unlinked LINE OA sender or a member with no valid saved locale.
   */
  private async lineAckLocale(
    thread: SupportThreadDocument,
  ): Promise<SupportCopyLocale> {
    if (!thread.gogocash_user_id) return LINE_AUTO_ACK_DEFAULT_LOCALE;
    const user = await this.users
      .findById(thread.gogocash_user_id)
      .select({ locale: 1 })
      .lean();
    const locale: unknown = user?.locale;
    return isUserLocale(locale)
      ? supportCopyLocale(locale)
      : LINE_AUTO_ACK_DEFAULT_LOCALE;
  }

  /**
   * The ack was delivered: from here on a failed write is logged, never
   * thrown, and `last_auto_ack_at` stays set so no second ack is sent.
   */
  private async recordLineAutoAck(
    thread: SupportThreadDocument,
    inboundMessageId: string,
    sent: {
      text: string;
      /** The language actually sent, never the member's raw saved locale. */
      locale: SupportCopyLocale;
      hours: LineAutoAckHoursState;
      at: Date;
    },
  ): Promise<void> {
    try {
      await this.messages.create({
        thread_id: thread._id,
        channel: 'line_oa',
        provider_message_id: `ack:${inboundMessageId}`,
        direction: 'outbound',
        body: sent.text,
        sent_by_admin_id: null,
        kind: 'auto_reply',
        system_code: 'ack',
        system_vars: { locale: sent.locale, hours: sent.hours },
        delivery_kind: 'line_reply',
        delivery_state: 'sent',
      });
      await this.threads.updateOne(
        { _id: thread._id },
        {
          $max: {
            last_message_at: sent.at,
            retain_until: supportRetainUntil(sent.at),
          },
        },
      );
    } catch (error) {
      if (isDuplicateKey(error)) return;
      this.logger.error(
        `support.line_ack_record_failed code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
  }

  async ingestFacebookWebhook(input: {
    rawBody: Buffer;
    signature?: string;
    payload: unknown;
  }): Promise<{ accepted: number }> {
    const secret = this.env().facebookAppSecret;
    try {
      verifyFacebookMessengerSignature({
        rawBody: input.rawBody,
        secret,
        signature: input.signature ?? '',
      });
    } catch (error) {
      if (error instanceof SupportWebhookSignatureError) {
        throw new UnauthorizedException('Invalid Messenger signature.');
      }
      throw error;
    }
    const events = extractMessengerEvents(input.payload);
    let accepted = 0;
    for (const event of events) {
      if (event.direction === 'outbound') {
        await this.storeOutboundEcho({
          channel: 'messenger',
          channelUserId: event.userId,
          providerMessageId: event.messageId,
          body: event.text,
          at: event.at,
          metadata: event.metadata,
        });
        continue;
      }
      const stored = await this.storeInbound({
        channel: 'messenger',
        channelUserId: event.userId,
        providerMessageId: event.messageId,
        body: event.text,
        inboundAt: event.at,
        messagingWindowEndsAt: messengerWindowEndsAt(event.at),
      });
      if (stored) accepted += 1;
    }
    return { accepted };
  }

  /**
   * G1: build the support indexes (once per process). Never throws — existing
   * LINE/Messenger traffic keeps flowing when a build fails.
   */
  ensureSupportIndexes(): Promise<void> {
    return this.indexBootstrap.ensure();
  }

  /**
   * Gate for NEW writes (the in-app member routes, S10): 503
   * `SUPPORT_STORAGE_NOT_READY` until every support index exists, so the
   * unique fences those writes rely on are real.
   */
  requireSupportStorageReady(): Promise<void> {
    return this.indexBootstrap.assertReady();
  }

  /**
   * Legacy list (no `paged=1`): unchanged contract, newest inbound first.
   * S14: limited to the admin's markets (unlinked threads are HQ-only).
   */
  async listThreads(limit = 50, access: AdminGeoAccess = HQ_ACCESS) {
    const cap = Math.min(Math.max(limit, 1), 100);
    if (isHqCountrySet(access.countrySet)) {
      const rows = await this.threads
        .find({})
        .sort({ last_inbound_at: -1 })
        .limit(cap)
        .lean();
      return this.serializeThreads(rows as ThreadRow[]);
    }
    if (isEmptyCountryAssignment(access.countrySet)) return [];
    const rows = (await this.threads.aggregate([
      ...threadScopeStages(access.countrySet),
      { $sort: { last_inbound_at: -1 } },
      { $limit: cap },
    ])) as ThreadRow[];
    return this.serializeThreads(rows);
  }

  /**
   * `paged=1` list: keyset-paged on `(last_message_at desc, _id desc)`, with
   * `last_inbound_at` standing in for rows the backfill has not reached yet.
   * S14: limited to the admin's markets (unlinked threads are HQ-only); an
   * empty country assignment sees nothing.
   */
  async listThreadsPaged(
    query: SupportThreadListQuery = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const limit = query.limit ?? SUPPORT_CHAT_PAGE_DEFAULT;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { items: [], next_cursor: null };
    }
    const match = threadListMatch(query);
    const cursor = query.cursor ? decodeSupportCursor(query.cursor) : null;
    const scope = isHqCountrySet(access.countrySet)
      ? []
      : threadScopeStages(access.countrySet);
    const search = query.search ? threadSearchStages(query.search) : [];

    // The list is polled every 15s per staff member. Sorting on the computed
    // `sort_at` cannot use an index (a collection scan and an in-memory sort
    // of every thread per poll), so the two sources of `sort_at` are read as
    // two index-ordered branches — rows with `last_message_at` on
    // `(last_message_at, _id)`, rows the backfill has not reached on
    // `last_message_at: null` then `last_inbound_at` — each cut to one page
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
      { $limit: limit + 1 },
    ];
    const pipeline: PipelineStage[] = [
      ...branch('last_message_at', {
        last_message_at: mongoose.trusted({ $ne: null }),
      }),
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
      { $limit: limit + 1 },
    ];

    // A search reads two joins per chat in scope until the page is full, so
    // one that matches little is capped; the list without one is read as
    // before.
    const rows = (await (query.search
      ? this.searchAggregate(pipeline)
      : this.threads.aggregate(pipeline))) as Array<
      ThreadRow & { sort_at?: Date | null }
    >;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const next_cursor =
      rows.length > limit && last?.sort_at instanceof Date
        ? encodeSupportCursor(last.sort_at, last._id)
        : null;
    return {
      items: await this.serializeThreads(page),
      next_cursor,
    };
  }

  /**
   * #4361 (BE-02, page 12): `GET /admin/customer-inbox/summary`, the side
   * menu counts. Each count applies the paged list's filters except the one
   * its menu item sets (`waiting` sets `unanswered`, a channel item sets
   * `channel`, `all` applies none), through the list's own filter and market
   * scope, so a count equals the rows its item opens. One bounded `$count`
   * per item; an empty country assignment counts nothing without reading.
   * Counts only: no member and no message text leave the aggregate.
   *
   * #4273 slice 3 (review round 1, L3): these counts never take a search. A
   * searched count is an existence check that must be logged, so it has one
   * way in, `summarizeThreadSearch`, which also names the members for the
   * read row; a search passed here is refused before anything is read, so
   * no other caller (an MCP twin, an export) can count without that row.
   * The page should refresh these counts on a view change, not on the list's
   * 15 s poll: each call runs five counts, and for a country or region admin
   * each one joins users once per linked thread.
   */
  async summarizeThreads(
    query: Omit<ThreadListFilters, 'search'> = {},
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<AdminV2CustomerInboxSummaryResponse> {
    if ((query as ThreadListFilters).search !== undefined) {
      throw new Error(
        'summarizeThreads takes no search: a searched count goes through summarizeThreadSearch, whose members the caller must log.',
      );
    }
    const counts = noInboxCounts();
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const scope = threadScopeStages(access.countrySet);
      const count = async (frame: ThreadListFilters): Promise<number> => {
        const pipeline: PipelineStage[] = [
          { $match: threadListMatch(frame) },
          ...scope,
          { $count: 'threads' },
        ];
        const [row] = (await this.threads.aggregate(pipeline, {
          maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
        })) as Array<{ threads?: unknown }>;
        return Math.trunc(Number(row?.threads) || 0);
      };
      const frames = inboxSummaryFrames(query);
      const totals = await Promise.all(
        INBOX_SUMMARY_COUNT_KEYS.map((key) => count(frames[key])),
      );
      INBOX_SUMMARY_COUNT_KEYS.forEach((key, index) => {
        counts[key] = totals[index] ?? 0;
      });
    }
    return inboxSummaryAnswer(counts, now);
  }

  /**
   * #4273 slice 3 (#5295 review round 2, L1 and L2): the side-menu counts for
   * a search. A search joins two collections for every chat in scope, and a
   * count never stops early, so the five counts are one pass: the market
   * scope and the search run once, then each menu item counts the rows that
   * reach it through the list's own filter (`$facet`), so each count still
   * equals the rows its item opens with the same search. Capped at
   * `SUPPORT_SEARCH_MAX_TIME_MS` (503 past it, the search never echoed); an
   * empty country assignment counts nothing without reading.
   *
   * A searched count is an existence check (a count filtered by a User ID or
   * a LINE ID confirms a member's chat), so the same pass names the members
   * whose chats it matched, for the read row the controller writes (R103:
   * as the list's row does). Each member once, newest account first, at most
   * the list's largest page (`SUPPORT_CHAT_PAGE_MAX`); an unlinked chat names
   * nobody. No message text leaves the aggregate.
   */
  async summarizeThreadSearch(
    query: ThreadListFilters & { search: string },
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<SupportThreadSearchSummary> {
    const counts = noInboxCounts();
    let matchedMemberIds: string[] = [];
    if (!isEmptyCountryAssignment(access.countrySet)) {
      const frames = inboxSummaryFrames(query);
      const facet: Record<string, PipelineStage.FacetPipelineStage[]> = {
        [SEARCH_MEMBERS_FACET]: [
          { $match: { gogocash_user_id: mongoose.trusted({ $ne: null }) } },
          { $group: { _id: '$gogocash_user_id' } },
          { $sort: { _id: -1 } },
          { $limit: SUPPORT_CHAT_PAGE_MAX },
        ],
      };
      for (const key of INBOX_SUMMARY_COUNT_KEYS) {
        facet[key] = [
          { $match: threadListMatch(frames[key]) },
          { $count: 'threads' },
        ];
      }
      const [row] = (await this.searchAggregate([
        ...threadScopeStages(access.countrySet),
        ...threadSearchStages(query.search),
        { $facet: facet },
      ])) as Array<
        Record<string, Array<{ threads?: unknown; _id?: unknown }> | undefined>
      >;
      for (const key of INBOX_SUMMARY_COUNT_KEYS) {
        counts[key] = Math.trunc(Number(row?.[key]?.[0]?.threads) || 0);
      }
      matchedMemberIds = (row?.[SEARCH_MEMBERS_FACET] ?? []).map((member) =>
        String(member._id),
      );
    }
    return {
      response: inboxSummaryAnswer(counts, now),
      matchedMemberIds,
    };
  }

  /**
   * #4273: a searched read of the threads, capped at
   * `SUPPORT_SEARCH_MAX_TIME_MS`; past the cap it answers 503 with the
   * contract words. Any other error passes unchanged.
   */
  private async searchAggregate(pipeline: PipelineStage[]): Promise<unknown> {
    try {
      return await this.threads.aggregate(pipeline, {
        maxTimeMS: SUPPORT_SEARCH_MAX_TIME_MS,
      });
    } catch (error) {
      if (isMaxTimeExpired(error)) throw searchTimedOut();
      throw error;
    }
  }

  /**
   * Legacy thread view (no `paged=1`): every delivered message, oldest first.
   * S14: a thread outside the admin's markets is a 404, like a missing one.
   */
  async getThread(threadId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const thread = await this.requireThreadInScope(threadId, access);
    const messages = await this.messages
      .find({ thread_id: thread._id, ...DELIVERED_ONLY })
      .sort({ createdAt: 1 })
      .lean();
    const [serialized] = await this.serializeThreads([
      thread as unknown as ThreadRow,
    ]);
    return {
      thread: serialized,
      messages: messages.map((row) => this.serializeMessage(row as MessageRow)),
      snapshot: await this.snapshotForThread(thread),
    };
  }

  /**
   * `paged=1` thread view: the newest `limit` messages older than `before`,
   * returned oldest-first, including pending/failed staff claims so the
   * inbox can show their delivery state.
   */
  async getThreadPaged(
    threadId: string,
    query: SupportThreadPageQuery = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const thread = await this.requireThreadInScope(threadId, access);
    const limit = query.limit ?? SUPPORT_CHAT_PAGE_DEFAULT;
    const filter: Record<string, unknown> = { thread_id: thread._id };
    if (query.before) {
      Object.assign(
        filter,
        olderThanCursor('createdAt', decodeSupportCursor(query.before)),
      );
    }
    const rows = (await this.messages
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean()) as MessageRow[];
    const page = rows.slice(0, limit).reverse();
    const oldest = page[0];
    const next_before =
      rows.length > limit && oldest?.createdAt instanceof Date
        ? encodeSupportCursor(oldest.createdAt, oldest._id)
        : null;
    const [serialized] = await this.serializeThreads([
      thread as unknown as ThreadRow,
    ]);
    return {
      thread: serialized,
      messages: page.map((row) => this.serializeMessage(row)),
      snapshot: await this.snapshotForThread(thread),
      next_before,
    };
  }

  /**
   * Manual link (G3). Refused for `in_app` threads (identity comes from the
   * app session) and for threads that are already linked — relinking would
   * silently move a conversation to another member. The write re-checks both
   * conditions so two admins cannot race each other.
   */
  async linkThread(threadId: string, userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('userId is invalid.');
    }
    const user = await this.users.findById(userId).select({ _id: 1 }).lean();
    if (!user) {
      throw new NotFoundException('User not found.');
    }
    const thread = await this.requireThread(threadId);
    if (thread.channel === 'in_app') throw threadLinkForbidden();
    if (thread.gogocash_user_id) throw threadAlreadyLinked();

    const result = await this.threads.updateOne(
      {
        _id: thread._id,
        channel: mongoose.trusted({ $ne: 'in_app' }),
        gogocash_user_id: null,
      },
      { $set: { gogocash_user_id: user._id, linked_how: 'admin' } },
    );
    if (!result.matchedCount) throw threadAlreadyLinked();
    return this.getThread(threadId);
  }

  /**
   * Staff reply, claim-first (plan §5.5, T9):
   * 1. the router refuses channels that cannot be sent to (in_app → 409,
   *    closed Messenger window → 403) before anything is written;
   * 2. an outbound row is inserted as `pending` under
   *    `out:<threadId>:<client_request_id>` — or, without a client key, under
   *    a server-derived key (thread + staff + text, 2-minute window) — and
   *    the unique `(channel, provider_message_id)` index is the fence;
   * 3. only the request that won the claim calls the provider, then marks the
   *    row `sent` or `failed`.
   * A duplicate request returns the existing row with no provider call. A
   * `failed` row may be retried with the same key; LINE attempts of one claim
   * share an `X-Line-Retry-Key`, so a retry after an ambiguous failure is
   * delivered at most once. Once the provider accepted the message, a failed
   * bookkeeping write is logged and the sent result is still returned (the
   * row stays `pending`, which keeps fencing retries) — never a 500.
   */
  async sendReply(
    threadId: string,
    body: string,
    actor: { id: string },
    options?: {
      now?: Date;
      post?: SupportHttpPost;
      clientRequestId?: string;
      providers?: StaffReplyProviders;
    },
  ): Promise<SupportSendReplyResult> {
    const text = clipBody(body.trim());
    if (!text) {
      throw new BadRequestException('Reply body is required.');
    }
    const thread = await this.requireThread(threadId);
    const now = options?.now ?? new Date();
    const deliveryKind = assertStaffReplyAllowed(thread, now);
    await this.ensureSupportIndexes();

    const providerMessageId = options?.clientRequestId
      ? `out:${String(thread._id)}:${options.clientRequestId}`
      : await this.derivedClaimKey(thread, actor.id, text, now);
    const claim = await this.claimOutbound({
      thread,
      providerMessageId,
      text,
      actorId: actor.id,
      deliveryKind,
      now,
    });
    if (!claim.deliver) {
      return this.sendResult(claim.row, true);
    }

    try {
      await deliverStaffReply(
        {
          target: thread,
          text,
          env: this.env(),
          claimKey: claim.row.provider_message_id,
          ...(claim.row.provider_retry_key
            ? { retryKey: claim.row.provider_retry_key }
            : {}),
          post: options?.post,
        },
        options?.providers,
      );
    } catch (error) {
      await this.markOutbound(claim.row._id, 'failed');
      throw error;
    }
    // The provider accepted it: from here on nothing may turn this into an
    // error, or the admin retries and pays for a second message.
    //
    // An in-app claim is invisible to the member while `pending`, and the
    // member app polls for messages after its newest (createdAt, _id). Kept
    // at its claim time, a reply could become visible behind a member message
    // written while it was pending — already polled — and never be read (the
    // next mark-read would even count it read). So it takes the moment it
    // becomes visible. LINE / Messenger rows keep their claim time.
    await this.markOutbound(
      claim.row._id,
      'sent',
      thread.channel === 'in_app' ? { stampVisibleNow: true } : undefined,
    );

    try {
      await this.threads.updateOne(
        { _id: thread._id },
        {
          $max: {
            last_message_at: now,
            retain_until: supportRetainUntil(now),
          },
        },
      );
      // The thread moves to `waiting_customer` only while nothing changed it
      // since this reply read it. A member message that landed during the
      // provider call (new `last_inbound_at`) or a concurrent close keeps its
      // state: the member spoke last, so the thread stays in the queue.
      await this.threads.updateOne(
        {
          _id: thread._id,
          status: thread.status,
          last_inbound_at: thread.last_inbound_at,
        },
        { $set: { status: 'waiting_customer' } },
      );
    } catch (error) {
      this.logger.error(
        `support.thread_state_write_failed code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
    this.logger.log(
      `support.outbound channel=${thread.channel} delivery_kind=${deliveryKind}`,
    );
    if (thread.channel === 'in_app' && this.wakePush) {
      // Never throws; coalesced to one push per member per 5 minutes.
      await this.wakePush.notifyStaffReply({
        thread,
        messageId: String(claim.row._id),
        now,
      });
    }
    return {
      ok: true,
      providerMessageId,
      messageId: String(claim.row._id),
      deliveryState: 'sent',
      duplicate: false,
    };
  }

  /**
   * S10: the member's own in-app thread, created on their first message.
   * Keyed only on `(in_app, <user id>)` — the unique index is the fence — and
   * always tied to that same user (`linked_how: 'app_session'`). Starts in
   * `self_serve`; the member's message then sets the real status. A thread
   * whose owner does not match is never served.
   *
   * Every call moves `retain_until` (S14) before the caller inserts the
   * message: the retention sweep deletes a due thread only while its
   * `retain_until` has not moved, so it can no longer delete the thread under
   * the new message and leave that row pointing at nothing.
   */
  async getOrCreateMemberThread(
    userId: string,
    now: Date,
  ): Promise<SupportThreadDocument> {
    if (!EXACT_OBJECT_ID_HEX.test(userId)) {
      throw new NotFoundException('Support thread not found.');
    }
    await this.requireSupportStorageReady();
    const key = { channel: 'in_app' as const, channel_user_id: userId };
    let thread: SupportThreadDocument | null;
    try {
      thread = await this.threads.findOneAndUpdate(
        key,
        {
          $setOnInsert: {
            ...key,
            gogocash_user_id: new Types.ObjectId(userId),
            linked_how: 'app_session',
            status: 'self_serve',
            last_inbound_at: now,
            messaging_window_ends_at: null,
            last_message_at: now,
          },
          $max: { retain_until: supportRetainUntil(now) },
        },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (error) {
      // Lost a concurrent first-message race: the winner's thread exists.
      if (!isDuplicateKey(error)) throw error;
      thread = await this.threads.findOne(key);
    }
    if (!thread || String(thread.gogocash_user_id ?? '') !== userId) {
      throw new NotFoundException('Support thread not found.');
    }
    return thread;
  }

  /**
   * `POST /admin/customer-inbox/:threadId/close` (S10 API). Idempotent: a
   * thread that is already closed is returned as is, with no second system
   * line. The write is conditional on "not closed" so two admins closing at
   * once record one closure. In-app threads get a "Conversation closed"
   * system line (no provider call; LINE/Messenger threads are only marked,
   * since a system row there would read as a paid message in the ledger).
   */
  async closeThread(
    threadId: string,
    actorId: string,
    options?: { now?: Date },
  ): Promise<{ ok: true; alreadyClosed: boolean; closedAt: Date | null }> {
    const thread = await this.requireThread(threadId);
    const now = options?.now ?? new Date();
    if (thread.status === 'closed') {
      return { ok: true, alreadyClosed: true, closedAt: thread.closed_at };
    }
    const inApp = thread.channel === 'in_app';
    const updated = await this.threads.findOneAndUpdate(
      { _id: thread._id, status: mongoose.trusted({ $ne: 'closed' }) },
      {
        $set: {
          status: 'closed',
          closed_at: now,
          closed_by_admin_id: actorId,
          resolved_via: 'staff',
        },
        $max: {
          retain_until: supportRetainUntil(now),
          ...(inApp ? { last_message_at: now } : {}),
        },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      const current = await this.requireThread(threadId);
      return { ok: true, alreadyClosed: true, closedAt: current.closed_at };
    }
    if (inApp) {
      const line = buildClosedLine('staff');
      try {
        await this.messages.create({
          thread_id: thread._id,
          channel: 'in_app',
          provider_message_id: `sys:closed:${String(thread._id)}:${now.getTime()}`,
          direction: 'outbound',
          body: line.body,
          // Not a staff reply: it must not count as one or end a wait.
          sent_by_admin_id: null,
          kind: 'system',
          system_code: line.system_code,
          system_vars: line.system_vars,
          delivery_kind: 'in_app',
        });
      } catch (error) {
        if (!isDuplicateKey(error)) {
          this.logger.error(
            `support.close_line_write_failed code=${
              (error as { code?: unknown })?.code ?? 'unknown'
            }`,
          );
        }
      }
    }
    this.logger.log(`support.thread_closed channel=${thread.channel}`);
    return { ok: true, alreadyClosed: false, closedAt: now };
  }

  /**
   * `POST /admin/customer-inbox/:threadId/read`: staff have seen the thread
   * up to now. Monotonic (`$max`), so a replay or an older request never moves
   * it back. Drives the member's "Seen" label (D-20).
   */
  async markThreadRead(
    threadId: string,
    options?: { now?: Date },
  ): Promise<void> {
    const thread = await this.requireThread(threadId);
    await this.threads.updateOne(
      { _id: thread._id },
      {
        $max: { staff_last_read_at: options?.now ?? new Date() },
        // #4273: opening the chat clears "Mark as unread".
        $set: { staff_marked_unread: false },
      },
    );
  }

  /**
   * #4273 `POST /admin/customer-inbox/:threadId/unread`: "Mark as unread",
   * shared by the team, until staff read the chat again (`markThreadRead`).
   */
  async markThreadUnread(threadId: string): Promise<SupportThreadFlagResult> {
    return this.setTeamFlag(threadId, 'staff_marked_unread', true);
  }

  /** #4273 `POST /admin/customer-inbox/:threadId/following`, shared by the team. */
  async setThreadFollowing(
    threadId: string,
    following: boolean,
  ): Promise<SupportThreadFlagResult> {
    return this.setTeamFlag(threadId, 'staff_following', following);
  }

  /**
   * #4273 `POST /admin/customer-inbox/:threadId/alerts`: alerts off is a team
   * flag the page reads to skip its new-message alert. The member can still
   * write and the chat stays in Waiting.
   */
  async setThreadAlertsMuted(
    threadId: string,
    muted: boolean,
  ): Promise<SupportThreadFlagResult> {
    return this.setTeamFlag(threadId, 'staff_alerts_muted', muted);
  }

  /**
   * #4273 `POST /admin/customer-inbox/:threadId/block`: refuse the member's
   * new in-app messages, with no end date, until staff lift it. In-app chats
   * only (409 `THREAD_BLOCK_FORBIDDEN`): LINE and Messenger messages cannot
   * be stopped from here, so they always reach the inbox. A second block
   * replaces the reason, the time and the admin. The reason is never logged.
   */
  async blockThread(
    threadId: string,
    reason: string,
    actor: { id: string; label: string },
    options?: { now?: Date },
  ): Promise<SupportBlockResult> {
    const thread = await this.requireThread(threadId);
    if (thread.channel !== 'in_app') throw threadBlockForbidden();
    const block: SupportThreadBlock = {
      reason,
      at: options?.now ?? new Date(),
      by_admin_id: actor.id,
      by_label: actor.label,
    };
    const result = await this.threads.updateOne(
      { _id: thread._id, channel: 'in_app' },
      { $set: { support_block: block } },
    );
    if (!result.matchedCount) throw threadNotFound();
    this.logger.log('support.thread_blocked channel=in_app');
    return {
      block: { reason: block.reason, at: block.at, byLabel: block.by_label },
      gogocashUserId: memberIdOf(thread),
    };
  }

  /** #4273 `DELETE /admin/customer-inbox/:threadId/block`: lift a block. */
  async unblockThread(threadId: string): Promise<SupportThreadFlagResult> {
    const thread = await this.requireThread(threadId);
    if (thread.channel !== 'in_app') throw threadBlockForbidden();
    const result = await this.threads.updateOne(
      { _id: thread._id, support_block: mongoose.trusted({ $ne: null }) },
      { $set: { support_block: null } },
    );
    const changed = await this.matchedOrGone(thread._id, result.matchedCount);
    if (changed) this.logger.log('support.thread_unblocked channel=in_app');
    return { changed, gogocashUserId: memberIdOf(thread) };
  }

  /**
   * One team flag, set only when it differs, so `changed` (and the activity
   * event it drives) is exact under concurrent writes. Absent reads as false.
   */
  private async setTeamFlag(
    threadId: string,
    field: 'staff_marked_unread' | 'staff_following' | 'staff_alerts_muted',
    value: boolean,
  ): Promise<SupportThreadFlagResult> {
    const thread = await this.requireThread(threadId);
    const result = await this.threads.updateOne(
      {
        _id: thread._id,
        [field]: value ? mongoose.trusted({ $ne: true }) : true,
      },
      { $set: { [field]: value } },
    );
    return {
      changed: await this.matchedOrGone(thread._id, result.matchedCount),
      gogocashUserId: memberIdOf(thread),
    };
  }

  /**
   * A conditional chat-state write that matched nothing either found it
   * already so (`false`) or lost the chat to an erasure after the read (404,
   * never a 200 for a write that stored nothing).
   */
  private async matchedOrGone(
    threadId: Types.ObjectId,
    matchedCount: number,
  ): Promise<boolean> {
    if (matchedCount > 0) return true;
    const still = await this.threads.countDocuments(
      { _id: threadId },
      { limit: 1 },
    );
    if (!still) throw threadNotFound();
    return false;
  }

  /**
   * S14 (T3): 404 unless the admin's markets cover this thread. The admin
   * controller calls it before every write, so a thread an admin cannot see
   * cannot be answered, linked, closed, read or muted either.
   */
  async assertThreadInScope(
    threadId: string,
    access: AdminGeoAccess,
  ): Promise<void> {
    await this.requireThreadInScope(threadId, access);
  }

  /**
   * `POST /admin/customer-inbox/:threadId/mute` (S14, T7): pause the member's
   * in-app sends until `until` (at most 30 days out); `null` lifts the mute.
   * While it is active every member send returns 403 `SUPPORT_CHAT_PAUSED`
   * with `until` (SupportChatService). Only in-app threads: a LINE or
   * Messenger mute would claim to stop messages it cannot stop.
   */
  async muteThread(
    threadId: string,
    until: Date | null,
    options?: { now?: Date },
  ): Promise<SupportMuteResult> {
    const thread = await this.requireThread(threadId);
    if (thread.channel !== 'in_app') throw threadMuteForbidden();
    const now = options?.now ?? new Date();
    if (until !== null) {
      const at = until.getTime();
      if (
        Number.isNaN(at) ||
        at <= now.getTime() ||
        at > now.getTime() + SUPPORT_MUTE_MAX_MS
      ) {
        throw invalidMuteUntil();
      }
    }
    const current = thread.support_blocked_until;
    const wasActive =
      current instanceof Date && current.getTime() > now.getTime();
    const changed =
      until === null
        ? wasActive
        : !(wasActive && current.getTime() === until.getTime());
    await this.threads.updateOne(
      { _id: thread._id },
      { $set: { support_blocked_until: until } },
    );
    if (changed) {
      this.logger.log(
        `support.thread_${until ? 'muted' : 'unmuted'} channel=in_app`,
      );
    }
    return {
      ok: true,
      supportBlockedUntil: until,
      changed,
      gogocashUserId: thread.gogocash_user_id
        ? String(thread.gogocash_user_id)
        : null,
    };
  }

  /**
   * Server-side idempotency key for a staff reply with no `client_request_id`.
   * An existing claim from the previous 2-minute bucket is reused, so a retry
   * that crosses a bucket boundary still lands on the same claim.
   */
  private async derivedClaimKey(
    thread: SupportThreadDocument,
    actorId: string,
    text: string,
    now: Date,
  ): Promise<string> {
    const threadId = String(thread._id);
    const bucket = Math.floor(now.getTime() / SUPPORT_REPLY_DEDUPE_WINDOW_MS);
    const previous = derivedReplyKey(threadId, actorId, text, bucket - 1);
    const earlier = await this.messages.findOne({
      channel: thread.channel,
      provider_message_id: previous,
    });
    return earlier
      ? previous
      : derivedReplyKey(threadId, actorId, text, bucket);
  }

  /**
   * PDPA export (S14, plan §14): the member's in-app thread and every thread
   * linked to the account, with each message's kind, topic, context type,
   * outcome and attachment count. Allowlisted field by field: no staff ids or
   * names, no provider or LINE/Messenger user ids, no context record ids or
   * snapshots, no system variables. Image files join the export with S15.
   * #4273 founder decision 1A (6 Nov 2026): notes for admins about the
   * member are left out, as R43 left staff notes out of the withdrawal
   * export; they are given on request through the rights process.
   */
  async gatherForUser(userId: string): Promise<{
    supportThreads: Record<string, unknown>[];
    supportMessages: Record<string, unknown>[];
  }> {
    if (!Types.ObjectId.isValid(userId)) {
      return { supportThreads: [], supportMessages: [] };
    }
    const oid = new Types.ObjectId(userId);
    const threads = (await this.threads
      .find(memberThreadFilter(oid))
      .lean()) as Array<ThreadRow & { createdAt?: Date }>;
    const ids = threads.map((row) => row._id);
    const messages = ids.length
      ? ((await this.messages
          .find({ thread_id: mongoose.trusted({ $in: ids }) })
          .sort({ createdAt: 1, _id: 1 })
          .lean()) as Array<MessageRow & { channel?: string }>)
      : [];
    return {
      supportThreads: threads.map((row) => ({
        channel: row.channel,
        status: row.status,
        createdAt: row.createdAt ?? null,
        lastInboundAt: row.last_inbound_at,
        lastMessageAt: row.last_message_at ?? null,
        closedAt: row.closed_at ?? null,
        resolvedVia: row.resolved_via ?? null,
        csat: row.csat
          ? {
              score: row.csat.score,
              reason: row.csat.reason ?? null,
              at: row.csat.at,
            }
          : null,
        supportBlockedUntil: row.support_blocked_until ?? null,
        // #4273: staff's block of the in-app chat; the admin is not exported.
        block: row.support_block
          ? { reason: row.support_block.reason, at: row.support_block.at }
          : null,
      })),
      supportMessages: messages.map((row) => ({
        channel: row.channel,
        direction: row.direction,
        kind: row.kind ?? 'text',
        body: row.body,
        topic: row.topic ?? null,
        contextType: row.context?.type ?? null,
        outcome: row.outcome ?? null,
        attachmentCount: row.attachment_ids?.length ?? 0,
        ...(row.direction === 'outbound'
          ? { deliveryState: row.delivery_state ?? 'sent' }
          : {}),
        createdAt: row.createdAt,
      })),
    };
  }

  /**
   * PDPA erasure (S14, plan §14), called from the account-deletion purge,
   * which retries the member on the next run if this throws. Covers the
   * in-app thread by its key as well as every linked thread, then any row
   * written into a deleted thread during the erasure, then the member's own
   * in-app messages by their key (`in_app:<user id>:…`), which also reaches
   * a row whose thread a concurrent delete already removed. Without a
   * transaction, a staff or provider write that inserts in the same instant
   * as that last pass can still be left behind.
   *
   * S15 (images) must delete the threads' `support_attachments` objects from
   * storage HERE, before the rows, and throw on failure, so a storage outage
   * never leaves files whose rows are gone.
   *
   * #4273 slice 2: then every note for admins about the member, chat or not.
   */
  async deleteForUser(userId: string): Promise<void> {
    const memberNotes = this.requireMemberNotes();
    if (!Types.ObjectId.isValid(userId)) return;
    const oid = new Types.ObjectId(userId);
    const threads = await this.threads
      .find(memberThreadFilter(oid))
      .select({ _id: 1 })
      .lean();
    const ids = threads.map((row) => row._id);
    let threadsDeleted = 0;
    let messagesDeleted = 0;
    if (ids.length > 0) {
      const messages = await this.messages.deleteMany({
        thread_id: mongoose.trusted({ $in: ids }),
      });
      const removed = await this.threads.deleteMany({
        _id: mongoose.trusted({ $in: ids }),
      });
      threadsDeleted = removed.deletedCount ?? 0;
      messagesDeleted = messages.deletedCount ?? 0;
      // A write that read a thread before the thread delete (LINE / Messenger
      // inbound, an ack, a staff reply) can insert after the message delete.
      // Rows that now point at a deleted thread go too; a thread an inbound
      // write re-created (unlinked, same id) keeps its message for staff.
      const back = await this.threads
        .find({ _id: mongoose.trusted({ $in: ids }) })
        .select({ _id: 1 })
        .lean();
      const recreated = new Set(back.map((row) => String(row._id)));
      const gone = ids.filter((id) => !recreated.has(String(id)));
      if (gone.length > 0) {
        const late = await this.messages.deleteMany({
          thread_id: mongoose.trusted({ $in: gone }),
        });
        messagesDeleted += late.deletedCount ?? 0;
      }
    }
    // After the threads, so a member send that landed in between is caught.
    // Anchored prefix on the unique (channel, provider_message_id) index; the
    // id is hex only, so nothing in it is a regex character.
    const own = await this.messages.deleteMany({
      channel: 'in_app',
      provider_message_id: mongoose.trusted({
        $regex: `^in_app:${oid.toHexString()}:`,
      }),
    });
    messagesDeleted += own.deletedCount ?? 0;
    const notesDeleted = await memberNotes.deleteForUser(oid);
    if (threadsDeleted === 0 && messagesDeleted === 0 && notesDeleted === 0) {
      return;
    }
    this.logger.log(
      `support.member_data_deleted threads=${threadsDeleted} messages=${messagesDeleted} notes=${notesDeleted}`,
    );
  }

  /**
   * #4273 review round 1, M1: the account-deletion purge's second,
   * best-effort pass after its anonymizing write. A note written while the
   * purge ran can land after `deleteForUser`; the account is not revisited,
   * and the notes routes refuse it from then on. Deletes the notes only.
   */
  async deleteNotesForUser(userId: string): Promise<number> {
    const memberNotes = this.requireMemberNotes();
    if (!Types.ObjectId.isValid(userId)) return 0;
    return memberNotes.deleteForUser(new Types.ObjectId(userId));
  }

  /**
   * S14 (T3): the thread if the admin's markets cover it. Unlinked LINE /
   * Messenger threads are HQ-only; an empty country assignment covers
   * nothing. Out of scope answers exactly like a missing thread.
   */
  private async requireThreadInScope(
    threadId: string,
    access: AdminGeoAccess,
  ): Promise<SupportThreadDocument> {
    const thread = await this.requireThread(threadId);
    if (isHqCountrySet(access.countrySet)) return thread;
    const userScope = marketScopeFilter(access.countrySet);
    if (!userScope || !thread.gogocash_user_id) throw threadNotFound();
    const member = await this.users
      .findOne({ _id: thread.gogocash_user_id, ...userScope })
      .select({ _id: 1 })
      .lean();
    if (!member) throw threadNotFound();
    return thread;
  }

  private async requireThread(
    threadId: string,
  ): Promise<SupportThreadDocument> {
    if (!Types.ObjectId.isValid(threadId)) throw threadNotFound();
    const thread = await this.threads.findById(threadId);
    if (!thread) throw threadNotFound();
    return thread;
  }

  /**
   * #3667 (BE-01): each thread carries `memberName` from the linked member's
   * username. Unlinked chats (and blank usernames) get a null name.
   */
  private async serializeThreads(rows: ThreadRow[]) {
    const [usernames, latest] = await Promise.all([
      this.usernamesByUserId(
        rows
          .map((row) =>
            row.gogocash_user_id ? String(row.gogocash_user_id) : null,
          )
          .filter((id): id is string => id !== null),
      ),
      this.latestByThread(rows),
    ]);
    return rows.map((row) =>
      this.serializeThread(row, usernames, latest.get(String(row._id))),
    );
  }

  /**
   * #4273: each chat's newest delivered message (all chats), the member's
   * last topic tap (in-app chats only; LINE and Messenger have none), and
   * when the member's newest message was stored (only for chats staff have
   * read and not marked unread: the others are unread whatever it says), one
   * aggregate each for the whole page.
   */
  private async latestByThread(
    rows: ThreadRow[],
  ): Promise<Map<string, ThreadLatest>> {
    const inApp = rows.filter((row) => row.channel === 'in_app');
    const read = rows.filter(
      (row) =>
        row.staff_last_read_at instanceof Date &&
        row.staff_marked_unread !== true,
    );
    const [messages, topics, inbound] = await Promise.all([
      this.newestMessagePerThread(
        rows.map((row) => row._id),
        DELIVERED_ONLY,
      ),
      this.newestMessagePerThread(
        inApp.map((row) => row._id),
        MEMBER_TOPIC_TAP,
      ),
      this.newestMessagePerThread(
        read.map((row) => row._id),
        MEMBER_MESSAGE,
      ),
    ]);
    const latest = new Map<string, ThreadLatest>();
    for (const row of rows) {
      const id = String(row._id);
      const topic = topics.get(id)?.topic;
      const inboundAt = inbound.get(id)?.createdAt;
      latest.set(id, {
        message: messages.get(id) ?? null,
        topic: typeof topic === 'string' ? topic : null,
        inboundAt: inboundAt instanceof Date ? inboundAt : null,
      });
    }
    return latest;
  }

  /**
   * The newest message matching `match` in each chat: one indexed join per
   * chat on `(thread_id, createdAt, _id)`, read newest first, one row kept.
   */
  private async newestMessagePerThread(
    threadIds: Types.ObjectId[],
    match: Record<string, unknown>,
  ): Promise<Map<string, LatestMessageRow>> {
    const newest = new Map<string, LatestMessageRow>();
    if (threadIds.length === 0) return newest;
    const rows = (await this.threads.aggregate([
      { $match: { _id: mongoose.trusted({ $in: threadIds }) } },
      {
        $lookup: {
          from: SUPPORT_MESSAGES_COLLECTION,
          localField: '_id',
          foreignField: 'thread_id',
          pipeline: [
            { $match: match },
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
    ])) as Array<{ _id: unknown; [LATEST_FIELD]?: LatestMessageRow[] }>;
    for (const row of rows ?? []) {
      const [message] = row[LATEST_FIELD] ?? [];
      if (message) newest.set(String(row._id), message);
    }
    return newest;
  }

  private async usernamesByUserId(
    userIds: string[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(userIds.filter((id) => id.length > 0))];
    const map = new Map<string, string>();
    if (ids.length === 0) return map;
    const users = (await this.users
      .find({ _id: mongoose.trusted({ $in: ids }) })
      .select({ username: 1 })
      .lean()) as Array<{ _id: unknown; username?: unknown }>;
    for (const user of users ?? []) {
      map.set(
        String(user._id),
        typeof user.username === 'string' ? user.username : '',
      );
    }
    return map;
  }

  private serializeThread(
    row: ThreadRow,
    usernames: Map<string, string> = new Map(),
    latest: ThreadLatest = NO_THREAD_LATEST,
  ) {
    const gogocashUserId = row.gogocash_user_id
      ? String(row.gogocash_user_id)
      : null;
    return {
      id: String(row._id),
      channel: row.channel,
      channelUserId: row.channel_user_id,
      gogocashUserId,
      linked: Boolean(row.gogocash_user_id),
      linkedHow: row.linked_how ?? null,
      status: row.status,
      lastInboundAt: row.last_inbound_at,
      messagingWindowEndsAt: row.messaging_window_ends_at ?? null,
      // S4 additions (additive; absent fields read as null).
      lastMessageAt: row.last_message_at ?? row.last_inbound_at ?? null,
      memberLastReadAt: row.member_last_read_at ?? null,
      staffLastReadAt: row.staff_last_read_at ?? null,
      closedAt: row.closed_at ?? null,
      resolvedVia: row.resolved_via ?? null,
      csat: row.csat
        ? {
            score: row.csat.score,
            reason: row.csat.reason ?? null,
            at: row.csat.at,
          }
        : null,
      supportBlockedUntil: row.support_blocked_until ?? null,
      memberName: adminV2MemberName(
        gogocashUserId ? usernames.get(gogocashUserId) : undefined,
      ),
      // #4273 (v2 inbox).
      lastMessage: this.serializeLastMessage(latest.message),
      topic: latest.topic,
      unread: isStaffUnread(row, latest.inboundAt),
      following: row.staff_following === true,
      alertsMuted: row.staff_alerts_muted === true,
      block: this.serializeBlock(row.support_block),
    };
  }

  /** #4273: the list row's newest message; text only, never an attachment key. */
  private serializeLastMessage(row: LatestMessageRow | null) {
    if (!row) return null;
    return {
      direction: row.direction,
      kind: row.kind ?? 'text',
      preview: messagePreview(row.body),
      hasPhotos: (row.attachment_ids?.length ?? 0) > 0,
      at: row.createdAt,
    };
  }

  /** #4273: a block as admins see it: the reason, when, and which admin. */
  private serializeBlock(block: SupportThreadBlock | null | undefined) {
    if (!block) return null;
    return {
      reason: block.reason,
      at: block.at,
      byLabel: block.by_label,
    };
  }

  /** Staff view of one message. Never includes provider ids or storage keys. */
  private serializeMessage(row: MessageRow) {
    return {
      id: String(row._id),
      direction: row.direction,
      body: row.body,
      createdAt: row.createdAt,
      sentByAdminId: row.sent_by_admin_id ?? null,
      // S4 additions (additive; absent fields read as their legacy meaning).
      kind: row.kind ?? 'text',
      systemCode: row.system_code ?? null,
      systemVars: row.system_vars ?? null,
      topic: row.topic ?? null,
      context: row.context
        ? {
            type: row.context.type,
            refId: String(row.context.ref_id),
            snapshot: row.context.snapshot ?? null,
          }
        : null,
      outcome: row.outcome ?? null,
      attachmentIds: row.attachment_ids ?? [],
      senderDisplayName: row.sender_display_name ?? null,
      deliveryKind: row.delivery_kind ?? null,
      deliveryState: row.delivery_state ?? 'sent',
    };
  }

  private sendResult(
    row: SupportMessageDocument,
    duplicate: boolean,
  ): SupportSendReplyResult {
    return {
      ok: true,
      providerMessageId: row.provider_message_id,
      messageId: String(row._id),
      deliveryState: row.delivery_state ?? 'sent',
      duplicate,
    };
  }

  /**
   * Moves `retain_until` on an existing thread before a write inserts a
   * message into it (S14). The retention sweep deletes a due thread only
   * while `retain_until` has not moved, so from here on it can no longer
   * delete the thread under the new row. False when the thread is already
   * gone (swept or erased): the caller must not insert.
   */
  private async holdThreadForWrite(
    threadId: Types.ObjectId,
    at: Date,
  ): Promise<boolean> {
    const held = await this.threads.updateOne(
      { _id: threadId },
      { $max: { retain_until: supportRetainUntil(at) } },
    );
    return held.matchedCount > 0;
  }

  /**
   * Claims the outbound row before any provider call. Returns
   * `deliver: true` only to the request that owns the claim. A new claim
   * first holds the thread (`holdThreadForWrite`); a thread deleted since
   * the read answers 404 before anything is written or sent.
   */
  private async claimOutbound(input: {
    thread: SupportThreadDocument;
    providerMessageId: string;
    text: string;
    actorId: string;
    deliveryKind: SupportDeliveryKind;
    now: Date;
  }): Promise<OutboundClaim> {
    const key = {
      channel: input.thread.channel,
      provider_message_id: input.providerMessageId,
    };
    // Sequential retries are caught here even where the unique index has not
    // been built yet; the index is the fence for concurrent ones.
    let current = await this.messages.findOne(key);
    if (!current) {
      if (!(await this.holdThreadForWrite(input.thread._id, input.now))) {
        throw threadNotFound();
      }
      try {
        const row = await this.messages.create({
          thread_id: input.thread._id,
          ...key,
          direction: 'outbound',
          body: input.text,
          sent_by_admin_id: input.actorId,
          kind: 'text',
          delivery_kind: input.deliveryKind,
          delivery_state: 'pending',
          provider_retry_key: randomUUID(),
        });
        return { deliver: true, row };
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
      }
      current = await this.messages.findOne(key);
      if (!current) {
        throw new ServiceUnavailableException(
          'Reply claim could not be read back. Try again.',
        );
      }
    }
    if (
      current.direction !== 'outbound' ||
      String(current.thread_id) !== String(input.thread._id) ||
      current.body !== input.text
    ) {
      throw idempotencyKeyReused();
    }
    if (current.delivery_state === 'failed') {
      // The retry keeps the claim's LINE retry key, so if the failed attempt
      // was in fact accepted, LINE answers 409 instead of sending again.
      const reclaimed = await this.messages.findOneAndUpdate(
        { _id: current._id, delivery_state: 'failed' },
        {
          $set: {
            delivery_state: 'pending',
            sent_by_admin_id: input.actorId,
            ...(current.provider_retry_key
              ? {}
              : { provider_retry_key: randomUUID() }),
          },
        },
        { returnDocument: 'after' },
      );
      if (reclaimed) return { deliver: true, row: reclaimed };
    }
    return { deliver: false, row: current };
  }

  /**
   * True when a page echo is one of our own staff replies: its Send API
   * `metadata` is the claim key of an outbound row in this thread. That row
   * already records the reply, so no second row is written; a claim still
   * `pending` or `failed` is marked `sent`, because the echo proves Meta
   * delivered it (and so a retry will not send it twice).
   */
  private async absorbOwnEcho(
    thread: SupportThreadDocument,
    metadata: string | undefined,
  ): Promise<boolean> {
    if (!metadata || !metadata.startsWith('out:')) return false;
    const claim = await this.messages.findOne({
      channel: thread.channel,
      provider_message_id: metadata,
    });
    if (
      !claim ||
      claim.direction !== 'outbound' ||
      String(claim.thread_id) !== String(thread._id)
    ) {
      return false;
    }
    if (
      claim.delivery_state === 'pending' ||
      claim.delivery_state === 'failed'
    ) {
      await this.markOutbound(claim._id, 'sent');
    }
    return true;
  }

  /**
   * Never masks the provider outcome: a failed state write is logged (ids and
   * codes only), not thrown over it. After a `sent` the row stays `pending`,
   * which still fences retries of the same claim.
   */
  private async markOutbound(
    messageId: Types.ObjectId,
    state: 'sent' | 'failed',
    options?: { stampVisibleNow?: boolean },
  ): Promise<void> {
    try {
      // Taken as late as possible: right before the write that makes it
      // visible.
      const visibleAt = options?.stampVisibleNow ? new Date() : undefined;
      await this.messages.updateOne(
        { _id: messageId },
        {
          $set: {
            delivery_state: state,
            ...(visibleAt ? { createdAt: visibleAt } : {}),
          },
        },
        // `createdAt` is immutable under `timestamps`; a plain $set of it is
        // silently dropped.
        visibleAt ? { overwriteImmutable: true } : undefined,
      );
    } catch (error) {
      this.logger.error(
        `support.outbound_state_write_failed state=${state} code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
  }

  private async snapshotForThread(thread: SupportThreadDocument): Promise<{
    linked: boolean;
    country: string | null;
    lastConversion: { status: string; at: Date | null } | null;
    openMissingOrders: number;
  }> {
    const userId = thread.gogocash_user_id;
    if (!userId) {
      return {
        linked: false,
        country: null,
        lastConversion: null,
        openMissingOrders: 0,
      };
    }
    const [user, lastConversion, openMissingOrders] = await Promise.all([
      this.users.findById(userId).select({ country: 1 }).lean(),
      this.conversions
        .findOne({ user_id: userId })
        .sort({ datetime_conversion: -1, createdAt: -1 })
        .select({ conversion_status: 1, datetime_conversion: 1 })
        .lean(),
      this.missingOrders.countDocuments({
        user_id: userId,
        status: mongoose.trusted({ $in: ['pending', 'under_review'] }),
      }),
    ]);
    return {
      linked: true,
      country:
        typeof user?.country === 'string' && user.country.trim()
          ? user.country.trim().toUpperCase()
          : null,
      lastConversion: lastConversion
        ? {
            status: String(lastConversion.conversion_status ?? ''),
            at:
              lastConversion.datetime_conversion instanceof Date
                ? lastConversion.datetime_conversion
                : lastConversion.datetime_conversion
                  ? new Date(String(lastConversion.datetime_conversion))
                  : null,
          }
        : null,
      openMissingOrders,
    };
  }

  private async tryAutoLink(thread: SupportThreadDocument): Promise<void> {
    if (thread.gogocash_user_id) return;
    if (thread.channel !== 'line_oa') return;
    const user = await this.users
      .findOne({ id_line: thread.channel_user_id })
      .select({ _id: 1 })
      .lean();
    if (!user) return;
    thread.gogocash_user_id = user._id as Types.ObjectId;
    thread.linked_how = 'id_line';
    await thread.save();
  }

  private async storeInbound(input: {
    channel: SupportChannel;
    channelUserId: string;
    providerMessageId: string;
    body: string;
    inboundAt: Date;
    messagingWindowEndsAt: Date | null;
  }): Promise<boolean> {
    await this.ensureSupportIndexes();
    const existing = await this.messages.findOne({
      channel: input.channel,
      provider_message_id: input.providerMessageId,
    });
    if (existing) return false;

    const threadKey = {
      channel: input.channel,
      channel_user_id: input.channelUserId,
    };
    // Find-or-create. Status and timestamps move AFTER the message insert
    // wins, so a redelivered duplicate that slips past the check above can no
    // longer re-open a thread staff already answered (T9). Only
    // `retain_until` moves here, before the insert (S14): the retention sweep
    // deletes a due thread only while `retain_until` has not moved, so it
    // cannot delete the thread under the new message. A duplicate carries the
    // same event time, so it moves nothing.
    const created = await this.threads.findOneAndUpdate(
      threadKey,
      {
        $setOnInsert: {
          ...threadKey,
          gogocash_user_id: null,
          linked_how: null,
          status: 'open',
          last_inbound_at: input.inboundAt,
          messaging_window_ends_at: input.messagingWindowEndsAt,
          last_message_at: input.inboundAt,
        },
        $max: { retain_until: supportRetainUntil(input.inboundAt) },
      },
      { upsert: true, returnDocument: 'after' },
    );
    let inserted: { _id: Types.ObjectId };
    try {
      inserted = await this.messages.create({
        thread_id: created._id,
        channel: input.channel,
        provider_message_id: input.providerMessageId,
        direction: 'inbound',
        body: clipBody(input.body),
        sent_by_admin_id: null,
        kind: 'text',
      });
    } catch (error) {
      if (isDuplicateKey(error)) return false;
      throw error;
    }
    // An upsert: if the thread was deleted under the insert (account erasure
    // of a linked member), it comes back unlinked under the same id, so the
    // provider's message still reaches staff and never points at nothing.
    const thread = await this.threads.findOneAndUpdate(
      threadKey,
      {
        $set: {
          last_inbound_at: input.inboundAt,
          messaging_window_ends_at: input.messagingWindowEndsAt,
          status: 'open',
        },
        $max: {
          last_message_at: input.inboundAt,
          retain_until: supportRetainUntil(input.inboundAt),
        },
        $setOnInsert: {
          _id: created._id,
          gogocash_user_id: null,
          linked_how: null,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (String(thread._id) !== String(created._id)) {
      // Another write re-created the thread under a new id first.
      await this.messages.updateOne(
        { _id: inserted._id },
        { $set: { thread_id: thread._id } },
      );
    }
    this.logger.log(`support.inbound channel=${input.channel}`);
    await this.tryAutoLink(thread);
    return true;
  }

  private async storeOutboundEcho(input: {
    channel: SupportChannel;
    channelUserId: string;
    providerMessageId: string;
    body: string;
    at: Date;
    metadata?: string;
  }): Promise<void> {
    await this.ensureSupportIndexes();
    const thread = await this.threads.findOne({
      channel: input.channel,
      channel_user_id: input.channelUserId,
    });
    if (!thread) return;
    if (await this.absorbOwnEcho(thread, input.metadata)) return;
    // Held before the insert, so a racing retention sweep keeps the thread;
    // an echo for a thread deleted since the read is dropped.
    if (!(await this.holdThreadForWrite(thread._id, input.at))) return;
    try {
      await this.messages.create({
        thread_id: thread._id,
        channel: input.channel,
        provider_message_id: input.providerMessageId,
        direction: 'outbound',
        body: clipBody(input.body),
        sent_by_admin_id: null,
        kind: 'text',
      });
    } catch (error) {
      if (isDuplicateKey(error)) return;
      throw error;
    }
    await this.threads.updateOne(
      { _id: thread._id },
      {
        $max: {
          last_message_at: input.at,
          retain_until: supportRetainUntil(input.at),
        },
      },
    );
  }
}

/**
 * `status` narrows to one value; `unanswered` narrows to the staff-queue
 * statuses; both together intersect (possibly to nothing).
 */
function resolveStatusFilter(
  status: SupportThreadStatus | undefined,
  unanswered: boolean | undefined,
): SupportThreadStatus[] | undefined {
  const queue: readonly SupportThreadStatus[] = SUPPORT_UNANSWERED_STATUSES;
  if (status && unanswered) return queue.includes(status) ? [status] : [];
  if (status) return [status];
  if (unanswered) return [...queue];
  return undefined;
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

type LineAckCandidate = {
  userId: string;
  messageId: string;
  replyToken: string;
};

type LineInboundEvent = {
  userId: string;
  messageId: string;
  text: string;
  at: Date;
  /**
   * In memory only — never stored or logged. Null when the event must not be
   * answered: a redelivery (`deliveryContext.isRedelivery`), a group or room
   * message (a reply would post into the group), standby mode (another
   * channel owns replies), or no usable token.
   */
  replyToken: string | null;
};

/** Provider user / message ids are bounded opaque strings, never objects. */
const PROVIDER_ID_MAX = 256;

function isProviderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PROVIDER_ID_MAX
  );
}

/** LINE reply tokens are short opaque strings; anything longer is not one. */
const LINE_REPLY_TOKEN_MAX = 256;

function lineReplyToken(rec: Record<string, unknown>): string | null {
  const source = rec.source as { type?: unknown } | undefined;
  const delivery = rec.deliveryContext as
    { isRedelivery?: unknown } | undefined;
  if (source?.type !== 'user') return null;
  if (rec.mode === 'standby') return null;
  if (delivery?.isRedelivery === true) return null;
  const token = rec.replyToken;
  return typeof token === 'string' &&
    token.length > 0 &&
    token.length <= LINE_REPLY_TOKEN_MAX
    ? token
    : null;
}

function extractLineEvents(payload: unknown): LineInboundEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];
  const out: LineInboundEvent[] = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    const rec = event as Record<string, unknown>;
    if (rec.type !== 'message') continue;
    const source = rec.source as { userId?: unknown } | undefined;
    const message = rec.message as
      { id?: unknown; type?: string; text?: string } | undefined;
    // Ids reach the thread and message queries as values: anything but a
    // non-empty string (an object would read as a query operator) is skipped,
    // never thrown, so one bad event cannot fail the rest of the batch.
    if (
      !isProviderId(source?.userId) ||
      message?.type !== 'text' ||
      !isProviderId(message.id)
    ) {
      continue;
    }
    const text = typeof message.text === 'string' ? message.text : '';
    const ts =
      typeof rec.timestamp === 'number' ? new Date(rec.timestamp) : new Date();
    out.push({
      userId: source.userId,
      messageId: message.id,
      text,
      at: ts,
      replyToken: lineReplyToken(rec),
    });
  }
  return out;
}

type MessengerEvent = {
  userId: string;
  messageId: string;
  text: string;
  at: Date;
  direction: 'inbound' | 'outbound';
  /** Echoes only: the Send API `metadata` we attached (our claim key). */
  metadata?: string;
};

/** Longest `metadata` Meta accepts on the Send API. */
const MESSENGER_METADATA_MAX = 1000;

function extractMessengerEvents(payload: unknown): MessengerEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const entries = (payload as { entry?: unknown }).entry;
  if (!Array.isArray(entries)) return [];
  const out: MessengerEvent[] = [];
  for (const entry of entries) {
    const messaging = (entry as { messaging?: unknown })?.messaging;
    if (!Array.isArray(messaging)) continue;
    for (const item of messaging) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const message = rec.message as
        | {
            mid?: unknown;
            text?: string;
            is_echo?: boolean;
            metadata?: unknown;
          }
        | undefined;
      if (!isProviderId(message?.mid)) continue;
      const isEcho = Boolean(message.is_echo);
      const sender = rec.sender as { id?: unknown } | undefined;
      const recipient = rec.recipient as { id?: unknown } | undefined;
      const userId = isEcho ? recipient?.id : sender?.id;
      if (!isProviderId(userId)) continue;
      const ts =
        typeof rec.timestamp === 'number'
          ? new Date(rec.timestamp)
          : new Date();
      const metadata =
        isEcho &&
        typeof message.metadata === 'string' &&
        message.metadata.length <= MESSENGER_METADATA_MAX
          ? message.metadata
          : undefined;
      out.push({
        userId,
        messageId: message.mid,
        text: typeof message.text === 'string' ? message.text : '',
        at: ts,
        direction: isEcho ? 'outbound' : 'inbound',
        ...(metadata ? { metadata } : {}),
      });
    }
  }
  return out;
}
