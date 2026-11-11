import mongoose from 'mongoose';
/**
 * What KIND of campaign a quest is.
 *
 * GGQ is the monthly campaign and runs one at a time — 1st 00:01 to the last
 * day 23:59, never overlapping, because every customer surface reads a single
 * active quest and a second one would silently disappear from the app.
 *
 * A sponsor quest is a different product. A sponsor buys their own competition
 * with its own leaderboard and its own prizes, so sponsor quests run ALONGSIDE
 * the monthly campaign and alongside each other on purpose.
 *
 * The name matches the seam already parked for it in `quest-window-overlap.ts`
 * and the `quest_type` field in the analytics contract, rather than inventing a
 * third spelling for the same idea.
 */
export type QuestType = 'ggq' | 'sponsor';

/**
 * Read the stored field, defaulting to GGQ.
 *
 * Every quest that exists today predates the field, and every one of them is a
 * GGQ — so "absent" must mean "ggq" rather than "unknown". Anything unreadable
 * also lands on 'ggq' because that is the STRICT direction: a corrupt row is
 * held to the overlap rule instead of being quietly exempted from it.
 */
export function normalizeQuestType(value: unknown): QuestType {
  return value === 'sponsor' ? 'sponsor' : 'ggq';
}

/**
 * A Mongo clause matching quests of one kind.
 *
 * `$in: [..., null]` is the only form that also matches a MISSING field, which
 * is the state of every quest in the database right now. `{ quest_type: 'ggq' }`
 * on its own would match none of them — and a rule that stops seeing existing
 * quests is a rule that lets a second GGQ go live.
 *
 * Deliberately ONE flat key. This gets spread into filters that already own
 * `$and` and `$or`, and a second top-level `$or` would replace theirs.
 */
export function questTypeMatch(type: QuestType): Record<string, unknown> {
  return type === 'sponsor'
    ? { quest_type: 'sponsor' }
    : { quest_type: mongoose.trusted({ $in: ['ggq', null] }) };
}

/**
 * Which quests may block this one's window.
 *
 * `null` means the window check does not run at all for sponsor quests, rather
 * than a filter designed to match nothing — a "matches nothing" filter is one
 * typo away from matching everything, and this rule guards what customers can
 * see.
 */
export function questWindowOverlapScope(
  type: QuestType,
): Record<string, unknown> | null {
  return type === 'sponsor' ? null : questTypeMatch('ggq');
}
