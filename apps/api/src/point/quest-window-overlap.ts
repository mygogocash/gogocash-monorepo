import mongoose from 'mongoose';
import { ConflictException } from '@nestjs/common';

export const QUEST_WINDOW_OVERLAP = 'QUEST_WINDOW_OVERLAP';

/**
 * GGQ runs one campaign at a time — 1st of the month 00:01 to the last day
 * 23:59, never overlapping. Nothing enforced that on the direct create route:
 * overlap protection lived only in the revision preflight, so two quests
 * created from the admin form could both cover the same dates.
 *
 * That failure is silent rather than loud. `getQuestOpen` and the customer
 * task catalog both do `findOne(activeQuestFilter()).sort({ start_date: -1 })`,
 * so with two live quests the app shows only the newer one and the other
 * disappears from every customer surface with no error raised anywhere.
 *
 * SPONSOR QUESTS WILL OVERLAP DELIBERATELY. The rule is therefore expressed as
 * "no other quest of the same kind may cover these dates", with the kind
 * carried by `scope` — today every quest is a GGQ so the scope is empty and
 * the check spans all quests. When the quest-type field lands, sponsor quests
 * pass their own scope (or skip the check entirely) and this stays as written.
 */
export function overlappingQuestFilter(
  startDate: Date,
  endDate: Date,
  options: {
    excludeQuestId?: unknown;
    /** Extra match narrowing the check to one quest kind (Phase 2). */
    scope?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  // Two windows overlap when each starts on or before the other ends. Stated
  // this way it also catches full containment and identical windows, which a
  // start-only or end-only comparison would miss.
  const filter: Record<string, unknown> = {
    ...(options.scope ?? {}),
    publication_status: mongoose.trusted({ $ne: 'draft' }),
    status: mongoose.trusted({ $ne: 'close' }),
    start_date: mongoose.trusted({ $lte: endDate }),
    end_date: mongoose.trusted({ $gte: startDate }),
  };
  if (options.excludeQuestId) {
    filter._id = mongoose.trusted({ $ne: options.excludeQuestId });
  }
  return filter;
}

/**
 * Operator-facing refusal. The wording names the clash and the fix rather than
 * the rule, because the person reading it is choosing dates on a form.
 */
export function questWindowOverlapConflict(
  conflictName?: string | null,
): ConflictException {
  const named =
    typeof conflictName === 'string' && conflictName.trim()
      ? ` "${conflictName.trim()}"`
      : '';
  return new ConflictException({
    code: QUEST_WINDOW_OVERLAP,
    message: `Another quest${named} already runs during these dates. Choose dates that don't overlap.`,
  });
}
