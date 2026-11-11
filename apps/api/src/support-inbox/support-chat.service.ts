import { createHash } from 'node:crypto';

import {
  SUPPORT_CHAT_TEXT_MAX,
  SUPPORT_TOPICS,
  isUserLocale,
  normalizeUserLocale,
  type SupportChatHome,
  type SupportChatMessagesPage,
  type SupportChatSendResult,
  type SupportContextType,
  type SupportDeliveryState,
  type SupportSelfServeOutcome,
  type SupportTopic,
  type UserLocale,
} from '@gogocash/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { User } from '../user/schemas/user.schema';

import type { SendMemberSupportMessageDto } from './dto/support-chat-send.dto';
import {
  SupportMessage,
  type SupportContextSnapshot,
  type SupportMessageDocument,
} from './schemas/support-message.schema';
import {
  SupportThread,
  type SupportThreadDocument,
} from './schemas/support-thread.schema';
import {
  SUPPORT_AUTO_ACK_COOLDOWN_MS,
  buildAckReply,
  buildCouponHelp,
  buildStatusAnswer,
  type SupportAutoReplyDraft,
} from './support-auto-reply';
import { SupportChatContextService } from './support-chat-context.service';
import {
  serializeMemberMessage,
  serializeMemberThread,
  type MemberMessageRow,
} from './support-chat-serializer';
import { readSupportHours, supportHoursSummary } from './support-hours';
import { SupportInboxService } from './support-inbox.service';
import {
  decodeSupportCursor,
  encodeSupportCursor,
  olderThanCursor,
  parseSupportPageLimit,
  type SupportCursor,
} from './support-paging';

/**
 * Member side of the in-app support chat (plan 2026-09-27 §5.3, §7, S10).
 *
 * T1: no method takes a thread id or another user's id. Every read and write
 * is keyed on `(channel: 'in_app', channel_user_id: <signed-in user id>)` and
 * asserts `gogocash_user_id` is that same user, so member B can never reach
 * anything of member A's, and a LINE/Messenger thread linked to the member is
 * never returned (different channel).
 *
 * Logs carry ids, kinds and codes only — never message text.
 */

/** Rolling 24h cap on one member thread's own messages (T7). */
const SUPPORT_CHAT_DAILY_CAP = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The unread badge counts to 99. */
const UNREAD_CAP = 99;
/**
 * An `after` poll also repeats the messages from this long behind its cursor.
 * `createdAt` is taken in the API before the insert commits, so two writes in
 * flight together can become visible in the other order: a poll that already
 * read the newer one would otherwise step past the older one for good. The
 * window only has to outlast one write (insert round trip, a GC pause, clock
 * skew between API instances); the app merges repeats by id.
 */
const AFTER_POLL_OVERLAP_MS = 2_000;

/** Staff claims the member must never see: in flight or not delivered. */
const UNDELIVERED_STATES: SupportDeliveryState[] = ['pending', 'failed'];
const VISIBLE_TO_MEMBER = {
  delivery_state: mongoose.trusted({ $nin: UNDELIVERED_STATES }),
};

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Bidi marks, overrides and isolates (plus the BOM), stripped before the
 * length check (D-14, T7) so a message cannot reorder what staff read.
 * Zero-width joiners stay: they are part of emoji and some scripts.
 */
const BIDI_CODE_POINTS = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066,
  0x2067, 0x2068, 0x2069, 0xfeff,
]);

/**
 * C0 controls (except newline), DEL and the C1 range. A code-point test
 * rather than a regex character class, which trips `no-control-regex`
 * (same trade as `admin-point-grant.ts`).
 */
function isStrippedCodePoint(code: number): boolean {
  if (code === 0x0a) return false;
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  return BIDI_CODE_POINTS.has(code);
}

type MemberThreadLean = {
  _id: Types.ObjectId;
  channel: string;
  channel_user_id: string;
  gogocash_user_id?: Types.ObjectId | null;
  status?: string | null;
  last_message_at?: Date | null;
  member_last_read_at?: Date | null;
  member_last_read_id?: Types.ObjectId | null;
  staff_last_read_at?: Date | null;
  support_blocked_until?: Date | null;
  /** #4273: present while staff block the chat; only its presence is read. */
  support_block?: unknown;
};

type MessageLean = MemberMessageRow & {
  thread_id: Types.ObjectId;
  provider_message_id?: string;
  createdAt?: Date;
};

type NormalizedSend =
  | { kind: 'text'; text: string }
  | { kind: 'topic'; topic: SupportTopic }
  | {
      kind: 'context';
      context: { type: SupportContextType; ref_id: string };
    }
  | { kind: 'self_serve_outcome'; outcome: SupportSelfServeOutcome };

function codedError(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
) {
  return { statusCode: status, code, message, ...extra };
}

function kindFieldsMismatch(): BadRequestException {
  return new BadRequestException(
    codedError(
      400,
      'KIND_FIELDS_MISMATCH',
      'The message fields do not match its kind.',
    ),
  );
}

function idempotencyKeyReused(): ConflictException {
  return new ConflictException(
    codedError(
      409,
      'IDEMPOTENCY_KEY_REUSED',
      'This message id was already used for a different message.',
    ),
  );
}

/**
 * The thread was deleted between the message insert and the status write
 * (account erasure). The row is removed first, so a retry with the same
 * `client_message_id` starts clean. Coded, so the app shows "Not sent · Tap
 * to retry" instead of reading a bare 404 as "support chat is off".
 */
function supportThreadGone(): ConflictException {
  return new ConflictException(
    codedError(
      409,
      'SUPPORT_THREAD_GONE',
      'The support conversation changed. Try again.',
    ),
  );
}

/** NFC, CRLF / U+2028 / U+2029 to LF, strip control + bidi characters, trim. */
function normalizeMemberText(raw: string): string {
  const unified = raw.normalize('NFC').replace(/\r\n?|\u2028|\u2029/g, '\n');
  let out = '';
  for (const char of unified) {
    if (!isStrippedCodePoint(char.codePointAt(0) ?? 0)) out += char;
  }
  return out.trim();
}

/**
 * Whitespace and default-ignorable characters (zero-width space/joiners, word
 * joiner, soft hyphen, variation selectors, Hangul fillers) render as nothing.
 * They stay inside real text — Thai word breaks, emoji ZWJ sequences — but a
 * message made only of them is empty, not a blank bubble in the staff queue.
 */
const VISIBLE_CHARACTER = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u;

function hasVisibleCharacter(text: string): boolean {
  return VISIBLE_CHARACTER.test(text);
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function normalizeSend(dto: SendMemberSupportMessageDto): NormalizedSend {
  if (Array.isArray(dto.attachment_ids) && dto.attachment_ids.length > 0) {
    // Images ship in S15 behind their own flag; until then they are refused.
    throw new NotFoundException(
      codedError(
        404,
        'ATTACHMENTS_DISABLED',
        'Images are not available in support chat yet.',
      ),
    );
  }
  const others = {
    body: present(dto.body),
    topic: present(dto.topic),
    context: present(dto.context),
    outcome: present(dto.outcome),
  };
  const onlyThis = (field: keyof typeof others) =>
    others[field] &&
    Object.entries(others).every(([key, set]) => key === field || !set);

  switch (dto.kind) {
    case 'text': {
      if (others.topic || others.context || others.outcome) {
        throw kindFieldsMismatch();
      }
      const text = normalizeMemberText(dto.body ?? '');
      if (!hasVisibleCharacter(text)) {
        throw new BadRequestException(
          codedError(400, 'MESSAGE_EMPTY', 'Type a message first.'),
        );
      }
      if (Array.from(text).length > SUPPORT_CHAT_TEXT_MAX) {
        throw new BadRequestException(
          codedError(
            400,
            'MESSAGE_TOO_LONG',
            `Messages can be up to ${SUPPORT_CHAT_TEXT_MAX} characters.`,
          ),
        );
      }
      return { kind: 'text', text };
    }
    case 'topic':
      if (!onlyThis('topic') || !dto.topic) throw kindFieldsMismatch();
      return { kind: 'topic', topic: dto.topic };
    case 'context':
      if (!onlyThis('context') || !dto.context) throw kindFieldsMismatch();
      return {
        kind: 'context',
        context: { type: dto.context.type, ref_id: dto.context.ref_id },
      };
    case 'self_serve_outcome':
      if (!onlyThis('outcome') || !dto.outcome) throw kindFieldsMismatch();
      return { kind: 'self_serve_outcome', outcome: dto.outcome };
    default:
      throw kindFieldsMismatch();
  }
}

/** Payload identity for idempotent replay: `kind|text|topic|context|outcome`. */
function fingerprint(parts: {
  kind: string;
  text: string | null;
  topic: string | null;
  contextType: string | null;
  contextRef: string | null;
  outcome: string | null;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        parts.kind,
        parts.text,
        parts.topic,
        parts.contextType,
        parts.contextRef,
        parts.outcome,
      ]),
    )
    .digest('hex');
}

function fingerprintOfSend(input: NormalizedSend): string {
  return fingerprint({
    kind: input.kind,
    text: input.kind === 'text' ? input.text : null,
    topic: input.kind === 'topic' ? input.topic : null,
    contextType: input.kind === 'context' ? input.context.type : null,
    contextRef:
      input.kind === 'context' ? input.context.ref_id.toLowerCase() : null,
    outcome: input.kind === 'self_serve_outcome' ? input.outcome : null,
  });
}

function fingerprintOfRow(row: MessageLean): string {
  const kind = row.kind ?? 'text';
  return fingerprint({
    kind,
    text: kind === 'text' ? row.body : null,
    topic: row.topic ?? null,
    contextType: row.context?.type ?? null,
    contextRef: row.context ? String(row.context.ref_id).toLowerCase() : null,
    outcome: row.outcome ?? null,
  });
}

const TOPIC_FALLBACK: Record<SupportTopic, string> = {
  missing_cashback: 'Missing cashback',
  withdrawal: 'Withdrawal',
  coupon: 'Coupon',
  account: 'Account',
  other: 'Something else',
};

/** English text stored as `body` for structured taps, so admin always has text. */
function storedBody(input: NormalizedSend): string {
  switch (input.kind) {
    case 'text':
      return input.text;
    case 'topic':
      return `Topic: ${TOPIC_FALLBACK[input.topic]}`;
    case 'context':
      return input.context.type === 'missing_order'
        ? 'Asked about a missing-cashback claim'
        : 'Asked about a withdrawal';
    case 'self_serve_outcome':
      return input.outcome === 'helped'
        ? 'That answers it'
        : 'I still need help';
  }
}

function cursorOf(row: { _id: unknown; createdAt?: Date }): string | null {
  return row.createdAt instanceof Date
    ? encodeSupportCursor(row.createdAt, String(row._id))
    : null;
}

/** Keyset predicate for an ascending `(createdAt, _id)` scan newer than the cursor. */
function newerThanCursor(cursor: SupportCursor): Record<string, unknown> {
  return {
    $or: [
      { createdAt: mongoose.trusted({ $gt: cursor.at }) },
      { createdAt: cursor.at, _id: mongoose.trusted({ $gt: cursor.id }) },
    ],
  };
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

function retainUntil(at: Date): Date {
  return new Date(at.getTime() + 730 * DAY_MS);
}

@Injectable()
export class SupportChatService {
  private readonly logger = new Logger(SupportChatService.name);

  constructor(
    @InjectModel(SupportThread.name)
    private readonly threads: Model<SupportThreadDocument>,
    @InjectModel(SupportMessage.name)
    private readonly messages: Model<SupportMessageDocument>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    private readonly inbox: SupportInboxService,
    private readonly contexts: SupportChatContextService,
  ) {}

  /** `GET /support/chat`. Never creates a thread. */
  async home(
    userId: string,
    options: { locale?: string; now?: Date } = {},
  ): Promise<SupportChatHome> {
    const now = options.now ?? new Date();
    const [thread, locale] = await Promise.all([
      this.findMemberThread(userId),
      this.resolveLocale(userId, options.locale),
    ]);
    return {
      thread: thread
        ? serializeMemberThread(thread, await this.unreadCount(thread))
        : null,
      topics: [...SUPPORT_TOPICS],
      support_hours: supportHoursSummary(readSupportHours().hours, now, locale),
      // Images ship in S15 behind SUPPORT_CHAT_ATTACHMENTS_ENABLED.
      attachments_enabled: false,
    };
  }

  /**
   * `GET /support/chat/messages`. Without a cursor: the newest `limit`
   * messages. `before`: the page older than it. `after`: messages newer than
   * it, oldest first (the poll), preceded by the messages from the
   * `AFTER_POLL_OVERLAP_MS` just behind it; `latest` only ever moves forward.
   * Pages are always oldest-first.
   */
  async listMessages(
    userId: string,
    query: { before?: string; after?: string; limit?: string; locale?: string },
  ): Promise<SupportChatMessagesPage> {
    if (query.before && query.after) {
      throw new BadRequestException(
        codedError(400, 'CURSOR_CONFLICT', 'Use either before or after.'),
      );
    }
    const before = query.before ? decodeSupportCursor(query.before) : null;
    const after = query.after ? decodeSupportCursor(query.after) : null;
    const limit = parseSupportPageLimit(query.limit);

    const thread = await this.findMemberThread(userId);
    if (!thread) return { items: [], next_before: null, latest: null };
    const locale = await this.resolveLocale(userId, query.locale);
    const base: Record<string, unknown> = {
      thread_id: thread._id,
      ...VISIBLE_TO_MEMBER,
    };
    const view = { staffLastReadAt: thread.staff_last_read_at, locale };

    if (after) {
      // Two reads, each with its own limit: the overlap can never crowd the
      // newer rows out of the page, so every poll still makes progress.
      const [newer, overlap] = await Promise.all([
        this.messages
          .find({ ...base, ...newerThanCursor(after) })
          .sort({ createdAt: 1, _id: 1 })
          .limit(limit)
          .lean() as Promise<MessageLean[]>,
        this.messages
          .find({
            ...base,
            createdAt: mongoose.trusted({
              $gte: new Date(after.at.getTime() - AFTER_POLL_OVERLAP_MS),
            }),
            ...olderThanCursor('createdAt', after),
          })
          .sort({ createdAt: -1, _id: -1 })
          .limit(limit)
          .lean() as Promise<MessageLean[]>,
      ]);
      const rows = [...overlap.reverse(), ...newer];
      const newest = newer[newer.length - 1];
      return {
        items: rows.map((row) => serializeMemberMessage(row, view)),
        next_before: null,
        latest: newest ? cursorOf(newest) : (query.after ?? null),
      };
    }

    const rows = (await this.messages
      .find({
        ...base,
        ...(before ? olderThanCursor('createdAt', before) : {}),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .lean()) as MessageLean[];
    const page = rows.slice(0, limit).reverse();
    const oldest = page[0];
    const newest = page[page.length - 1];
    return {
      items: page.map((row) => serializeMemberMessage(row, view)),
      next_before: rows.length > limit && oldest ? cursorOf(oldest) : null,
      latest: !before && newest ? cursorOf(newest) : null,
    };
  }

  /**
   * `POST /support/chat/messages`. `created: false` is an identical replay of
   * an earlier request (the controller answers 200 instead of 201).
   *
   * Idempotency: `provider_message_id = in_app:<sub>:<client_message_id>`; the
   * unique `(channel, provider_message_id)` index is the fence, and a reused
   * key with a different payload is 409 `IDEMPOTENCY_KEY_REUSED`.
   */
  async send(
    userId: string,
    dto: SendMemberSupportMessageDto,
    options: { now?: Date } = {},
  ): Promise<{ created: boolean; result: SupportChatSendResult }> {
    const now = options.now ?? new Date();
    await this.inbox.requireSupportStorageReady();
    const input = normalizeSend(dto);
    // Lower-cased so `ABC…` and `abc…` are one key, not two messages.
    const providerMessageId = `in_app:${userId}:${dto.client_message_id.toLowerCase()}`;
    const payload = fingerprintOfSend(input);
    const locale = await this.resolveLocale(userId);

    const existing = (await this.messages
      .findOne({ channel: 'in_app', provider_message_id: providerMessageId })
      .lean()) as MessageLean | null;
    if (existing) return this.replay(userId, existing, payload, locale);

    const current = await this.findMemberThread(userId);
    if (current) {
      this.assertNotPaused(current, now);
      await this.assertDailyCap(current._id, now);
    }
    const context =
      input.kind === 'context'
        ? await this.contexts.resolve(userId, input.context)
        : null;

    const thread = await this.inbox.getOrCreateMemberThread(userId, now);
    let row: MessageLean;
    try {
      const created = await this.messages.create({
        thread_id: thread._id,
        channel: 'in_app',
        provider_message_id: providerMessageId,
        direction: 'inbound',
        body: storedBody(input),
        sent_by_admin_id: null,
        kind: input.kind,
        topic: input.kind === 'topic' ? input.topic : null,
        context:
          input.kind === 'context' && context
            ? {
                type: input.context.type,
                ref_id: context.refId,
                snapshot: context.snapshot,
              }
            : null,
        outcome: input.kind === 'self_serve_outcome' ? input.outcome : null,
      });
      row = (
        typeof created.toObject === 'function' ? created.toObject() : created
      ) as MessageLean;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      // A concurrent request with the same key won the insert.
      const winner = (await this.messages
        .findOne({ channel: 'in_app', provider_message_id: providerMessageId })
        .lean()) as MessageLean | null;
      if (!winner) throw error;
      return this.replay(userId, winner, payload, locale);
    }

    const updated = await this.applyMemberStatus(thread._id, input, now);
    if (!updated) {
      // Nothing may outlive the erasure: no thread points at this row.
      await this.messages.deleteOne({ _id: row._id });
      throw supportThreadGone();
    }
    await this.insertAutoReplies(updated, row, input, context, now);
    this.logger.log(`support.inbound channel=in_app kind=${input.kind}`);

    return {
      created: true,
      result: {
        message: serializeMemberMessage(row, {
          staffLastReadAt: updated.staff_last_read_at,
          locale,
        }),
        thread: serializeMemberThread(updated, await this.unreadCount(updated)),
      },
    };
  }

  /**
   * `POST /support/chat/read`: the member has seen everything up to the
   * cursor's `(createdAt, _id)`, the same order the pages use, so a message
   * written in the same millisecond as the cursor but after it stays unread.
   * Monotonic and clamped to now, so it is idempotent and a future cursor
   * cannot hide later replies.
   *
   * Stored as `member_last_read_at` + `member_last_read_id`. A null id (rows
   * marked before the id existed, or a clamped cursor) covers every message
   * at that millisecond, as the timestamp alone always did.
   */
  async markRead(
    userId: string,
    through: string,
    options: { now?: Date } = {},
  ): Promise<void> {
    const cursor = decodeSupportCursor(through);
    const thread = await this.findMemberThread(userId);
    if (!thread) return;
    const now = options.now ?? new Date();
    const clamped = cursor.at.getTime() > now.getTime();
    const at = clamped ? now : cursor.at;
    const id = clamped ? null : cursor.id;
    const owner = {
      _id: thread._id,
      channel: 'in_app',
      channel_user_id: userId,
    };
    // Two compare-and-set steps, each only ever moving the position forward,
    // so concurrent marks settle on the furthest one: a later millisecond
    // first, then a later id within the same millisecond.
    const laterMillisecond: Record<string, unknown> = {
      ...owner,
      $or: [
        { member_last_read_at: null },
        { member_last_read_at: mongoose.trusted({ $lt: at }) },
      ],
    };
    const moved = await this.threads.updateOne(laterMillisecond, {
      $set: { member_last_read_at: at, member_last_read_id: id },
    });
    if (moved.matchedCount) return;
    const laterIdSameMillisecond: Record<string, unknown> = {
      ...owner,
      member_last_read_at: at,
      // `$lt` never matches a null id: that already covers the whole
      // millisecond.
      member_last_read_id: id
        ? mongoose.trusted({ $lt: id })
        : mongoose.trusted({ $ne: null }),
    };
    await this.threads.updateOne(laterIdSameMillisecond, {
      $set: { member_last_read_id: id },
    });
  }

  /* ------------------------------------------------------------------------ */

  private async findMemberThread(
    userId: string,
  ): Promise<MemberThreadLean | null> {
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return null;
    const row = (await this.threads
      .findOne({ channel: 'in_app', channel_user_id: userId })
      .lean()) as MemberThreadLean | null;
    if (!row) return null;
    if (String(row.gogocash_user_id ?? '') !== userId) {
      // Never serve a thread whose owner does not match its key.
      this.logger.warn('support.member_thread_owner_mismatch');
      return null;
    }
    return row;
  }

  private async resolveLocale(
    userId: string,
    requested?: string,
  ): Promise<UserLocale> {
    if (requested && isUserLocale(requested)) return requested;
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return normalizeUserLocale(null);
    const user = (await this.users
      .findById(new Types.ObjectId(userId))
      .select({ locale: 1 })
      .lean()) as { locale?: string } | null;
    return normalizeUserLocale(user?.locale);
  }

  private async unreadCount(thread: MemberThreadLean): Promise<number> {
    const filter: Record<string, unknown> = {
      thread_id: thread._id,
      direction: 'outbound',
      ...VISIBLE_TO_MEMBER,
    };
    const readAt = thread.member_last_read_at;
    if (readAt instanceof Date) {
      const readId = thread.member_last_read_id;
      if (readId instanceof Types.ObjectId) {
        Object.assign(filter, newerThanCursor({ at: readAt, id: readId }));
      } else {
        filter.createdAt = mongoose.trusted({ $gt: readAt });
      }
    }
    const count = await this.messages.countDocuments(filter, {
      limit: UNREAD_CAP,
    });
    return Math.min(count, UNREAD_CAP);
  }

  /**
   * A staff mute (until a time) or a v2 block (#4273, no end date) refuses
   * the member's send with 403 `SUPPORT_CHAT_PAUSED`, a code the app already
   * shows. A block sends no `until` and never its reason.
   */
  private assertNotPaused(thread: MemberThreadLean, now: Date): void {
    if (thread.support_block) {
      throw new ForbiddenException(
        codedError(
          403,
          'SUPPORT_CHAT_PAUSED',
          'Support chat is paused for this account.',
        ),
      );
    }
    const until = thread.support_blocked_until;
    if (until instanceof Date && until.getTime() > now.getTime()) {
      throw new ForbiddenException(
        codedError(
          403,
          'SUPPORT_CHAT_PAUSED',
          'Support chat is paused for this account.',
          { until: until.toISOString() },
        ),
      );
    }
  }

  private async assertDailyCap(
    threadId: Types.ObjectId,
    now: Date,
  ): Promise<void> {
    const sent = await this.messages.countDocuments(
      {
        thread_id: threadId,
        direction: 'inbound',
        createdAt: mongoose.trusted({ $gte: new Date(now.getTime() - DAY_MS) }),
      },
      { limit: SUPPORT_CHAT_DAILY_CAP },
    );
    if (sent >= SUPPORT_CHAT_DAILY_CAP) {
      throw new HttpException(
        codedError(
          429,
          'RATE_LIMITED',
          "You've sent a lot of messages today. Please try again later.",
        ),
        429,
      );
    }
  }

  private async replay(
    userId: string,
    existing: MessageLean,
    payload: string,
    locale: UserLocale,
  ): Promise<{ created: boolean; result: SupportChatSendResult }> {
    const thread = await this.findMemberThread(userId);
    if (
      !thread ||
      existing.direction !== 'inbound' ||
      String(existing.thread_id) !== String(thread._id) ||
      fingerprintOfRow(existing) !== payload
    ) {
      throw idempotencyKeyReused();
    }
    return {
      created: false,
      result: {
        message: serializeMemberMessage(existing, {
          staffLastReadAt: thread.staff_last_read_at,
          locale,
        }),
        thread: serializeMemberThread(thread, await this.unreadCount(thread)),
      },
    };
  }

  /**
   * Status rules for `in_app` (plan §5.3), applied only after the message
   * insert won, so a replay can never move the thread:
   *  - `text` / `need_help` → `open` (the staff queue), re-opening a closed
   *    thread;
   *  - `helped` → `closed`, `resolved_via: 'self_serve'`;
   *  - `topic` / `context` keep the thread out of the queue: a closed thread
   *    re-opens as `self_serve`, anything else keeps its status.
   *
   * `null` when the thread no longer exists. The retention sweep cannot cause
   * that (`getOrCreateMemberThread` moved `retain_until` before the insert);
   * account erasure can.
   */
  private async applyMemberStatus(
    threadId: Types.ObjectId,
    input: NormalizedSend,
    now: Date,
  ): Promise<MemberThreadLean | null> {
    const reopen = {
      closed_at: null,
      closed_by_admin_id: null,
      resolved_via: null,
    };
    const toQueue =
      input.kind === 'text' ||
      (input.kind === 'self_serve_outcome' && input.outcome === 'need_help');
    const helped =
      input.kind === 'self_serve_outcome' && input.outcome === 'helped';

    if (toQueue) {
      await this.threads.updateOne(
        { _id: threadId },
        { $set: { status: 'open', ...reopen } },
      );
    } else if (helped) {
      await this.threads.updateOne(
        { _id: threadId, status: mongoose.trusted({ $ne: 'closed' }) },
        {
          $set: {
            status: 'closed',
            closed_at: now,
            closed_by_admin_id: null,
            resolved_via: 'self_serve',
          },
        },
      );
    } else {
      await this.threads.updateOne(
        { _id: threadId, status: 'closed' },
        { $set: { status: 'self_serve', ...reopen } },
      );
    }

    return (await this.threads
      .findOneAndUpdate(
        { _id: threadId },
        {
          $set: { last_inbound_at: now },
          $max: { last_message_at: now, retain_until: retainUntil(now) },
        },
        { returnDocument: 'after' },
      )
      .lean()) as MemberThreadLean | null;
  }

  /**
   * Free, deterministic auto-replies (plan §7). Failures are logged (codes
   * only) and never fail the member's send: the message is already stored.
   */
  private async insertAutoReplies(
    thread: MemberThreadLean,
    inbound: MessageLean,
    input: NormalizedSend,
    context: { refId: Types.ObjectId; snapshot: SupportContextSnapshot } | null,
    now: Date,
  ): Promise<void> {
    const inboundId = String(inbound._id);
    try {
      if (
        input.kind === 'text' ||
        (input.kind === 'self_serve_outcome' && input.outcome === 'need_help')
      ) {
        // Claim the 12h ack slot atomically: one ack per thread per window,
        // however many messages arrive at once.
        const cutoff = new Date(now.getTime() - SUPPORT_AUTO_ACK_COOLDOWN_MS);
        const claimed = await this.threads.updateOne(
          {
            _id: thread._id,
            $or: [
              { last_auto_ack_at: null },
              { last_auto_ack_at: mongoose.trusted({ $lt: cutoff }) },
            ],
          },
          { $set: { last_auto_ack_at: now } },
        );
        if (claimed.matchedCount) {
          await this.insertAutoReply(
            thread._id,
            `auto:ack:${inboundId}`,
            buildAckReply(readSupportHours().hours, now),
            {},
          );
        }
      } else if (input.kind === 'context' && context) {
        await this.insertAutoReply(
          thread._id,
          `auto:status:${inboundId}`,
          buildStatusAnswer(input.context.type, context.snapshot),
          {
            context: {
              type: input.context.type,
              ref_id: context.refId,
              snapshot: context.snapshot,
            },
          },
        );
      } else if (input.kind === 'topic' && input.topic === 'coupon') {
        await this.insertAutoReply(
          thread._id,
          `auto:coupon:${inboundId}`,
          buildCouponHelp(),
          { topic: 'coupon' },
        );
      }
    } catch (error) {
      this.logger.error(
        `support.auto_reply_failed code=${
          (error as { code?: unknown })?.code ?? 'unknown'
        }`,
      );
    }
  }

  private async insertAutoReply(
    threadId: Types.ObjectId,
    providerMessageId: string,
    draft: SupportAutoReplyDraft,
    extra: Record<string, unknown>,
  ): Promise<void> {
    try {
      const row = await this.messages.create({
        thread_id: threadId,
        channel: 'in_app',
        provider_message_id: providerMessageId,
        direction: 'outbound',
        body: draft.body,
        sent_by_admin_id: null,
        kind: 'auto_reply',
        system_code: draft.system_code,
        system_vars: draft.system_vars,
        delivery_kind: 'in_app',
        ...extra,
      });
      const at = row.createdAt instanceof Date ? row.createdAt : new Date();
      await this.threads.updateOne(
        { _id: threadId },
        { $max: { last_message_at: at, retain_until: retainUntil(at) } },
      );
    } catch (error) {
      // Already written for this inbound message (a replayed insert).
      if (isDuplicateKey(error)) return;
      throw error;
    }
  }
}
