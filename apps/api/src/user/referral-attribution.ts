/**
 * One answer to "who invited this person, and how do we know?"
 *
 * Four systems can each believe they know the inviter: the link the friend's
 * phone remembered, the funnel row our own server wrote, a code the friend
 * typed, and a report the inviter filed afterwards. Before this module every
 * one of them was read separately, and nothing said which won when they
 * disagreed. Four definitions of who earns from whom is four ways to pay the
 * wrong person.
 *
 * This decides, once, and every caller reads the same answer.
 *
 * PURE ON PURPOSE. It takes rows and returns a verdict, so the ordering rules
 * below can be tested exhaustively without a database. Resolving a code to an
 * account is the caller's job — that is a lookup, not a judgement.
 *
 * NOTHING HERE PAYS ANYBODY. It names a candidate. Writing `referred_by` stays
 * with `creditReferralClaimNow`, which is the one place that refuses to
 * overwrite an existing inviter.
 */

/**
 * Evidence, strongest first. Position IS rank.
 *
 *  - `route`            our own funnel watched this friend arrive on an invite
 *                       and become a member. Nobody outside can fabricate it.
 *  - `typed_code`       the friend typed the inviter's code themselves. Weaker
 *                       than an observation because it is a claim — but it is a
 *                       claim by the one person with nothing to gain from it.
 *  - `friend_named`     the same thing, said after signing up.
 *  - `inviter_reported` the inviter named the friend. The friend is never
 *                       asked, so this is the only kind nobody vouches for.
 *  - `none`             we do not know, and should not guess.
 */
export const REFERRAL_EVIDENCE = [
  'route',
  'typed_code',
  'friend_named',
  'inviter_reported',
  'none',
] as const;

export type ReferralEvidence = (typeof REFERRAL_EVIDENCE)[number];

export interface ReferralAttributionRow {
  _id?: unknown;
  referral_code?: unknown;
  converted_at?: unknown;
  first_seen_at?: unknown;
  last_seen_at?: unknown;
}

export interface ReferralTypedCodeRow {
  code?: unknown;
  at?: unknown;
}

export interface ReferralAttributionInput {
  /** `User.referred_by` exactly as stored. */
  referredBy?: unknown;
  /** This friend's funnel rows — only converted ones are theirs. */
  visits?: ReferralAttributionRow[];
  /** Codes this friend typed, whenever they typed them. */
  typedCodes?: ReferralTypedCodeRow[];
}

export interface ReferralAttribution {
  /** Who is credited today. Null when nobody is. */
  inviterId: string | null;
  /** How we know, for whoever is credited or proposed. */
  evidence: ReferralEvidence;
  /**
   * Who could be credited, when nobody is yet. Always null once an inviter
   * exists: an existing inviter is never replaced, here or anywhere.
   */
  candidate: { inviterCode: string; evidence: ReferralEvidence } | null;
}

export function resolveReferralAttribution(
  input: ReferralAttributionInput,
): ReferralAttribution {
  const existing =
    typeof input.referredBy === 'string' ? input.referredBy.trim() : '';

  if (existing) {
    /*
     * Already credited. We still say what the evidence looks like, because
     * "credited on nothing but a report" and "credited because we watched it"
     * are different facts about the same row — and the difference is the whole
     * value of the backward check.
     */
    return {
      candidate: null,
      evidence: strongestEvidence(input),
      inviterId: existing,
    };
  }

  const fromRoute = mostRecent(
    (input.visits ?? [])
      // A row that never converted belongs to an install that is not this
      // member's. Crediting from one would hand an inviter somebody else's
      // friend.
      .filter((row) => Boolean(row.converted_at))
      /*
       * Ranked by the CLICK, never by the conversion. One sign-in converts
       * every row on the install in a single write, so they all share one
       * converted_at and ranking by it was a tie that the database's return
       * order settled — usually for the oldest link. converted_at says whether
       * a row counts; it has no say in which one wins.
       */
      .map((row) => ({
        at: row.last_seen_at,
        code: text(row.referral_code),
        id: idText(row._id),
        then: row.first_seen_at,
      })),
  );
  if (fromRoute) {
    return {
      candidate: { evidence: 'route', inviterCode: fromRoute },
      evidence: 'route',
      inviterId: null,
    };
  }

  const fromTyped = mostRecent(
    (input.typedCodes ?? []).map((row) => ({
      at: row.at,
      code: text(row.code),
    })),
  );
  if (fromTyped) {
    return {
      candidate: { evidence: 'typed_code', inviterCode: fromTyped },
      evidence: 'typed_code',
      inviterId: null,
    };
  }

  return { candidate: null, evidence: 'none', inviterId: null };
}

/**
 * Did our own funnel watch this friend arrive on THIS inviter's invite?
 *
 * The report form is the one route where nobody vouches for the attribution:
 * the inviter names a friend, and the friend is never asked. The owner chose to
 * credit those anyway and to record which ones were proven rather than trusted
 * — so that if this is ever abused, the abuse is visible. This is the check
 * that tells the two apart.
 *
 * Both link shapes count. `?ref=K7M2QX` stores the six-character code and the
 * older `?referral_id=` stores the inviter's raw id; plenty of the second are
 * still in circulation, and reading only the first would file every one of
 * those real arrivals as unproven.
 */
export function routeConfirmsInviter(input: {
  visits?: ReferralAttributionRow[];
  inviterId: string;
  inviterCode?: string | null;
}): boolean {
  const id = text(input.inviterId).toLowerCase();
  const code = text(input.inviterCode).toUpperCase();
  if (!id && !code) return false;

  return (input.visits ?? []).some((row) => {
    // A row that never converted belongs to an install this member never
    // became, so it says nothing about who invited them.
    if (!row.converted_at) return false;
    const carried = text(row.referral_code);
    if (!carried) return false;
    return (
      (code !== '' && carried.toUpperCase() === code) ||
      (id !== '' && carried.toLowerCase() === id)
    );
  });
}

/**
 * Could this link have brought this person in? Only one opened at or before
 * the moment the account was made (#2819).
 *
 * One opened later is an existing member tapping a friend's share. Before
 * #2826 a sign-in converted every row on the install, rows like that
 * included, so they are still in the collection and every reader of
 * converted rows has to refuse them: the reconciler, the report form's route
 * check and the admin invite code search all ask here. A row with no
 * readable first-opened time, or a member with no readable creation time,
 * proves nothing, so it never counts.
 */
export function openedBeforeJoining(
  visit: { first_seen_at?: unknown } | null | undefined,
  joinedAt: unknown,
): boolean {
  const joined = storedDate(joinedAt);
  const firstSeen = storedDate(visit?.first_seen_at);
  return (
    joined !== null &&
    firstSeen !== null &&
    firstSeen.getTime() <= joined.getTime()
  );
}

/** A stored date, or null when it is missing or unreadable. */
export function storedDate(value: unknown): Date | null {
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime()) ? at : null;
}

function strongestEvidence(input: ReferralAttributionInput): ReferralEvidence {
  const hasRoute = (input.visits ?? []).some(
    (row) => Boolean(row.converted_at) && text(row.referral_code) !== '',
  );
  if (hasRoute) return 'route';
  const hasTyped = (input.typedCodes ?? []).some(
    (row) => text(row.code) !== '',
  );
  return hasTyped ? 'typed_code' : 'none';
}

/**
 * Most recent wins — the founder's rule for links since 2026-08-11. The
 * backward check has to agree with the forward one, or the same friend would
 * be credited to different inviters depending on which system was asked.
 *
 * Ties are broken, never left to input order: the same friend must name the
 * same inviter every night, whatever order the database hands the rows back
 * in. A tie on `at` is ordinary rather than rare — a member step after sign-up
 * stamps one last_seen_at on every row the friend has — so `then` (when the
 * link was first opened) goes next, then the row id (later written wins), and
 * the code last so even rows carrying none of those still give one answer.
 */
function mostRecent(
  rows: { at: unknown; code: string; then?: unknown; id?: string }[],
): string | null {
  const usable = rows.filter((row) => row.code !== '');
  if (!usable.length) return null;
  return [...usable].sort(
    (a, b) =>
      dateValue(b.at) - dateValue(a.at) ||
      dateValue(b.then) - dateValue(a.then) ||
      compareText(b.id ?? '', a.id ?? '') ||
      compareText(a.code, b.code),
  )[0].code;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * A row id as comparable text. Object ids are fixed-width hex, so comparing
 * the text orders them the way their bytes are ordered — time first.
 */
function idText(value: unknown): string {
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (value && typeof value === 'object' && 'toHexString' in value) {
    const hex = (value as { toHexString: () => unknown }).toHexString();
    return typeof hex === 'string' ? hex.toLowerCase() : '';
  }
  return '';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dateValue(value: unknown): number {
  const at = value instanceof Date ? value : new Date(String(value ?? ''));
  const ms = at.getTime();
  return Number.isFinite(ms) ? ms : 0;
}
