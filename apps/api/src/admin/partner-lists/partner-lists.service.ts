import mongoose from 'mongoose';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';

import {
  shortListMinimum,
  type CatalogueSweepSource,
} from 'src/affiliate/catalogue-visibility';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { isHqCountrySet, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { AcceptPartnerListDto } from './partner-lists.dto';

/**
 * #3112, "accept this list".
 *
 * The short-list guard (#3837, `affiliate/catalogue-visibility.ts`) refuses
 * to hide anything while a partner's list is under 80% of its last good list.
 * When the brands really left the partner, every later list is short too, so
 * the guard would refuse for ever. This lets a super admin accept the latest
 * refused list as the new last good list; the next sync then compares against
 * it and hides through the normal guarded path.
 *
 * What it never does:
 *  - hide or show a programme. It writes only the partner's
 *    `partner_feed_baselines` document (the module registers no other model);
 *  - accept a list it did not show: the confirm carries the refused list the
 *    preview showed, and the write is guarded on it still being the pending
 *    one;
 *  - accept a list cut short at its page budget (`feed_incomplete`): the
 *    guard refuses those whatever the baseline, so accepting one would only
 *    lower the bar for a later broken list.
 *
 * The write and its `catalogue.partner_list_accepted` audit row commit
 * together. Accepting the same list again changes nothing and writes no
 * second audit row.
 */

const SOURCES: readonly CatalogueSweepSource[] = ['involve', 'optimise'];

const PARTNER_NAME: Record<CatalogueSweepSource, string> = {
  involve: 'Involve',
  optimise: 'Optimise',
};

const REASON_MIN = 10;
const REASON_MAX = 500;

const PARTNER_LISTS_HQ_ONLY =
  'Accepting a partner list is HQ-only: it changes what every market hides.';

type RefusalWhy = 'short_list' | 'feed_incomplete';

export type PartnerListCannotAccept =
  'nothing_refused' | 'feed_incomplete' | 'empty_list';

export type PartnerListStatus = {
  source: CatalogueSweepSource;
  partner: string;
  /** Brands in the last good list, the one the guard compares against. */
  last_good_count: number | null;
  last_good_at: string | null;
  /** The smallest list that may hide brands today. */
  minimum_count: number | null;
  /** The latest refused list, only while no good run has followed it. */
  refused: { count: number; at: string; why: RefusalWhy } | null;
  can_accept: boolean;
  cannot_accept_reason: PartnerListCannotAccept | null;
  last_accepted: {
    count: number | null;
    previous_count: number | null;
    at: string | null;
    by_label: string | null;
  } | null;
};

export type PartnerListAcceptPreview = PartnerListStatus & {
  /** What the confirm must echo back, and what accepting changes. */
  accept: {
    refused_count: number;
    refused_at: string;
    new_last_good_count: number;
    new_minimum_count: number;
  } | null;
};

export type PartnerListAcceptResult = {
  status: 'accepted' | 'already_accepted';
  source: CatalogueSweepSource;
  last_good_count: number | null;
  previous_last_good_count: number | null;
  accepted_at: string | null;
  accepted_by_label: string | null;
};

type BaselineDoc = {
  _id: string;
  last_good_count?: unknown;
  last_good_at?: unknown;
  last_refused_count?: unknown;
  last_refused_at?: unknown;
  last_refused_why?: unknown;
  accepted_count?: unknown;
  accepted_previous_count?: unknown;
  accepted_refused_at?: unknown;
  accepted_at?: unknown;
  accepted_by_label?: unknown;
};

type Pending = { count: number; at: Date; why: RefusalWhy };

type ConfirmInput = { reason: string; refusedAt: Date; refusedCount: number };

type AcceptOutcome =
  | { kind: 'accepted'; previous: number | null }
  | { kind: 'already'; doc: BaselineDoc }
  | { kind: 'nothing_pending' }
  | { kind: 'stale' }
  | { kind: 'blocked'; why: PartnerListCannotAccept };

function dateOf(value: unknown): Date | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
}

const isoOf = (value: unknown): string | null =>
  dateOf(value)?.toISOString() ?? null;

/** A whole count above zero, as the guard reads `last_good_count`. */
function positiveCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function countOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * The refused list still waiting: refused after the last good run. A
 * short-list refusal the current baseline would already let through is not
 * waiting (a sync that read the old baseline just before an accept records
 * its refusal after it); the next sync passes it.
 */
function pendingRefusal(doc: BaselineDoc | null | undefined): Pending | null {
  if (!doc) return null;
  const at = dateOf(doc.last_refused_at);
  const count = countOf(doc.last_refused_count);
  const why = doc.last_refused_why;
  if (!at || count === null) return null;
  if (why !== 'short_list' && why !== 'feed_incomplete') return null;
  const goodAt = dateOf(doc.last_good_at);
  if (goodAt && goodAt.getTime() >= at.getTime()) return null;
  const lastGood = positiveCount(doc.last_good_count);
  if (
    why === 'short_list' &&
    lastGood !== null &&
    count >= shortListMinimum(lastGood)
  ) {
    return null;
  }
  return { count, at, why };
}

function cannotAccept(pending: Pending | null): PartnerListCannotAccept | null {
  if (!pending) return 'nothing_refused';
  if (pending.why !== 'short_list') return 'feed_incomplete';
  if (pending.count < 1) return 'empty_list';
  return null;
}

function statusOf(
  source: CatalogueSweepSource,
  doc: BaselineDoc | null | undefined,
): PartnerListStatus {
  const lastGood = positiveCount(doc?.last_good_count);
  const pending = pendingRefusal(doc);
  const blocked = cannotAccept(pending);
  const acceptedAt = dateOf(doc?.accepted_at);
  return {
    source,
    partner: PARTNER_NAME[source],
    last_good_count: lastGood,
    last_good_at: lastGood === null ? null : isoOf(doc?.last_good_at),
    minimum_count: lastGood === null ? null : shortListMinimum(lastGood),
    refused: pending
      ? {
          count: pending.count,
          at: pending.at.toISOString(),
          why: pending.why,
        }
      : null,
    can_accept: blocked === null,
    cannot_accept_reason: blocked,
    last_accepted: acceptedAt
      ? {
          count: positiveCount(doc?.accepted_count),
          previous_count: positiveCount(doc?.accepted_previous_count),
          at: acceptedAt.toISOString(),
          by_label:
            typeof doc?.accepted_by_label === 'string'
              ? doc.accepted_by_label
              : null,
        }
      : null,
  };
}

function sameAcceptedList(doc: BaselineDoc, input: ConfirmInput): boolean {
  const acceptedRefusedAt = dateOf(doc.accepted_refused_at);
  return (
    acceptedRefusedAt !== null &&
    acceptedRefusedAt.getTime() === input.refusedAt.getTime() &&
    doc.accepted_count === input.refusedCount
  );
}

function parseSource(source: unknown): CatalogueSweepSource {
  if (
    typeof source === 'string' &&
    (SOURCES as readonly string[]).includes(source)
  ) {
    return source as CatalogueSweepSource;
  }
  throw new NotFoundException('This partner has no short-list guard.');
}

function assertHq(access: AdminGeoAccess): void {
  if (!isHqCountrySet(access.countrySet)) {
    throw new ForbiddenException(PARTNER_LISTS_HQ_ONLY);
  }
}

/** The DTO validates the same rules; checked again so no caller skips them. */
function confirmInput(dto: AcceptPartnerListDto): ConfirmInput {
  const reason = typeof dto?.reason === 'string' ? dto.reason.trim() : '';
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new BadRequestException(
      `Say why this smaller list is the new normal (${REASON_MIN} to ${REASON_MAX} characters).`,
    );
  }
  if (dto.confirm !== true) {
    throw new BadRequestException('Confirm the change to accept this list.');
  }
  const refusedAt =
    typeof dto.refused_at === 'string' ? dateOf(dto.refused_at) : null;
  const refusedCount = positiveCount(dto.refused_count);
  if (!refusedAt || refusedCount === null) {
    throw new BadRequestException(
      'Preview the list again: the refused list to accept is missing.',
    );
  }
  return { reason, refusedAt, refusedCount };
}

@Injectable()
export class PartnerListsService {
  constructor(
    @InjectModel(PartnerFeedBaseline.name)
    private readonly baselines: Model<PartnerFeedBaseline>,
    private readonly activity: AdminActivityService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** Every partner the guard runs for. List sizes and dates only. */
  async status(): Promise<{ data: PartnerListStatus[] }> {
    const docs = (await this.baselines
      .find({ _id: mongoose.trusted({ $in: [...SOURCES] }) })
      .lean<BaselineDoc[]>()
      .exec()) as BaselineDoc[] | null;
    const byId = new Map(
      (Array.isArray(docs) ? docs : []).map((doc) => [String(doc._id), doc]),
    );
    return {
      data: SOURCES.map((source) => statusOf(source, byId.get(source))),
    };
  }

  /** What accepting would change. Writes nothing. */
  async preview(
    source: string,
    access: AdminGeoAccess,
  ): Promise<PartnerListAcceptPreview> {
    assertHq(access);
    const src = parseSource(source);
    const doc = await this.readBaseline(src);
    const status = statusOf(src, doc);
    const pending = pendingRefusal(doc);
    return {
      ...status,
      accept:
        status.can_accept && pending
          ? {
              refused_count: pending.count,
              refused_at: pending.at.toISOString(),
              new_last_good_count: pending.count,
              new_minimum_count: shortListMinimum(pending.count),
            }
          : null,
    };
  }

  async accept(
    source: string,
    dto: AcceptPartnerListDto,
    access: AdminGeoAccess,
    actor: AdminActor,
  ): Promise<PartnerListAcceptResult> {
    assertHq(access);
    const src = parseSource(source);
    const input = confirmInput(dto);
    const now = new Date();

    let outcome: AcceptOutcome | undefined;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        outcome = await this.acceptInSession(src, input, actor, now, session);
      });
    } finally {
      await session.endSession();
    }
    return this.answer(src, outcome, input, actor, now);
  }

  private async readBaseline(
    source: CatalogueSweepSource,
    session?: ClientSession,
  ): Promise<BaselineDoc | null> {
    return (await this.baselines
      .findOne({ _id: source }, null, session ? { session } : undefined)
      .lean<BaselineDoc | null>()
      .exec()) as BaselineDoc | null;
  }

  private async acceptInSession(
    source: CatalogueSweepSource,
    input: ConfirmInput,
    actor: AdminActor,
    now: Date,
    session: ClientSession,
  ): Promise<AcceptOutcome> {
    const before = await this.readBaseline(source, session);
    if (before && sameAcceptedList(before, input)) {
      return { kind: 'already', doc: before };
    }
    const pending = pendingRefusal(before);
    if (!pending) return { kind: 'nothing_pending' };
    if (
      pending.at.getTime() !== input.refusedAt.getTime() ||
      pending.count !== input.refusedCount
    ) {
      return { kind: 'stale' };
    }
    const blocked = cannotAccept(pending);
    if (blocked) return { kind: 'blocked', why: blocked };

    const previous = positiveCount(before?.last_good_count);
    const written = await this.baselines
      .updateOne(
        {
          _id: source,
          last_refused_at: pending.at,
          last_refused_count: pending.count,
          last_refused_why: 'short_list',
          $or: [
            { last_good_at: null },
            { last_good_at: mongoose.trusted({ $lt: pending.at }) },
          ],
        },
        {
          $set: {
            last_good_count: pending.count,
            // The accepted list's own read time, so the guard's history stays
            // true: this is the list that was read then.
            last_good_at: pending.at,
            accepted_count: pending.count,
            accepted_previous_count: previous,
            accepted_refused_at: pending.at,
            accepted_at: now,
            accepted_by_id: actor.id.slice(0, 128),
            accepted_by_label: actor.label.slice(0, 320),
            accepted_reason: input.reason,
          },
        },
        { session },
      )
      .exec();
    if (written.matchedCount !== 1) return { kind: 'stale' };

    const partner = PARTNER_NAME[source];
    await this.activity.appendRequired(
      {
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'catalogue.partner_list_accepted',
        entity_type: 'partner_feed_baseline',
        entity_id: source,
        summary:
          `Accepted ${partner}'s list of ${pending.count} brands as its new last good list ` +
          `(was ${previous ?? 'none'}). The next ${partner} sync may hide brands it no longer lists.`,
        occurred_at: now,
        metadata: {
          source,
          reason: input.reason,
          previous_last_good_count: previous,
          // #4176 LOW: pair last_good_count the same way minimum_count pairs.
          new_last_good_count: pending.count,
          accepted_count: pending.count,
          refused_at: pending.at.toISOString(),
          previous_minimum_count:
            previous === null ? null : shortListMinimum(previous),
          new_minimum_count: shortListMinimum(pending.count),
        },
      },
      session,
    );
    return { kind: 'accepted', previous };
  }

  private answer(
    source: CatalogueSweepSource,
    outcome: AcceptOutcome | undefined,
    input: ConfirmInput,
    actor: AdminActor,
    now: Date,
  ): PartnerListAcceptResult {
    const partner = PARTNER_NAME[source];
    switch (outcome?.kind) {
      case 'accepted':
        return {
          status: 'accepted',
          source,
          last_good_count: input.refusedCount,
          previous_last_good_count: outcome.previous,
          accepted_at: now.toISOString(),
          accepted_by_label: actor.label,
        };
      case 'already':
        return {
          status: 'already_accepted',
          source,
          last_good_count: positiveCount(outcome.doc.last_good_count),
          previous_last_good_count: positiveCount(
            outcome.doc.accepted_previous_count,
          ),
          accepted_at: isoOf(outcome.doc.accepted_at),
          accepted_by_label:
            typeof outcome.doc.accepted_by_label === 'string'
              ? outcome.doc.accepted_by_label
              : null,
        };
      case 'nothing_pending':
        throw new ConflictException(
          `Nothing from ${partner} is waiting to be accepted. Preview again.`,
        );
      case 'blocked':
        throw new ConflictException(
          outcome.why === 'feed_incomplete'
            ? `${partner}'s last list stopped before its last page, so it cannot be accepted. The next complete list is checked as usual.`
            : `${partner}'s last list has no brands, so it cannot be accepted.`,
        );
      default:
        throw new ConflictException(
          `${partner}'s list changed since the preview. Preview again before accepting.`,
        );
    }
  }
}
