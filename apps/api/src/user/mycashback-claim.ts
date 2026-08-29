/**
 * #810 — claiming a MyCashback account by PROVING possession of the contact
 * stored on that account.
 *
 * The distinction from the heuristic #831 deleted is the whole point. That one
 * INFERRED a link from `users.mobile` — a field the customer can edit — and
 * granted a balance with no proof and no record. This one starts from a contact
 * the customer has just demonstrated control of (a Firebase phone token, or an
 * OTP delivered to the MyCashback row's own email) and links only accounts
 * carrying that exact contact. Possession, not resemblance.
 *
 * These helpers are pure so the matching rules can be tested exhaustively
 * without Mongo; the service owns delivery, persistence and the unique-index
 * race.
 */

/**
 * Thai mobile numbers reach us in two shapes and `usermycashbacks` stores both:
 * a 10-digit national form (`0812345678`, 3,632 of a 4,000-row production
 * sample) and E.164 (`+66812345678`, 343). Firebase only ever asserts E.164, so
 * a claim MUST compare against both or 91% of the collection is unreachable.
 *
 * Production also holds dirty values — a bare `"+"`, a whitespace-only entry,
 * leading and trailing spaces. Those normalise to `null` (unmatchable) rather
 * than to something that could collide.
 *
 * Returns the E.164 form, which is the only shape we compare on.
 */
export function normalizeThaiPhone(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/[\s\-()]/g, '');
  if (!compact) return null;

  if (compact.startsWith('+')) {
    // Already international. Accept only well-formed E.164; a bare "+" or
    // "+66" with no subscriber digits must not become a matchable value.
    return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : null;
  }

  // National form: exactly 10 digits starting 0, which is every Thai mobile.
  // 9-digit values exist in production (5 of 4,000) but are ambiguous — a
  // dropped leading zero or a landline — so they stay unmatchable rather than
  // guessing a prefix onto someone else's number.
  if (/^0\d{9}$/.test(compact)) {
    return `+66${compact.slice(1)}`;
  }

  return null;
}

/**
 * The candidate stored forms to query `usermycashbacks.phoneNumber` for, given
 * a verified E.164 number.
 *
 * Both shapes are indexed (`phoneNumber_1`), so an `$in` over them is a plain
 * index lookup rather than a scan of 1.4M documents. Only exact stored values
 * are returned: no regex, no prefix match, nothing that could widen the claim
 * beyond the number actually proven.
 */
export function storedPhoneVariants(verifiedE164: string): string[] {
  const normalized = normalizeThaiPhone(verifiedE164);
  if (!normalized) return [];
  const variants = new Set<string>([normalized]);
  if (normalized.startsWith('+66')) {
    const national = `0${normalized.slice(3)}`;
    if (/^0\d{9}$/.test(national)) variants.add(national);
  }
  return [...variants];
}

/**
 * Emails are compared case-insensitively on their stored value.
 *
 * `usermycashbacks.email` is indexed (`email_1`) but stores mixed case — the
 * production sample contains `W***@gmail.com` alongside lower-case rows — so the
 * service lower-cases both sides in memory after an indexed fetch of the exact
 * value plus its lower-cased form. Deliberately NOT a case-insensitive regex:
 * `$options: 'i'` cannot use the index, and the legacy money path's
 * `{$regex: '^' + email + '$', $options: 'i'}` is exactly the query this
 * replaces.
 */
export function normalizeClaimEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return null;
  // Same linear-time pattern as EMAIL_RE in user-contact-otp.service (labels
  // exclude '.', so no two adjacent quantifiers can match one character —
  // CodeQL js/polynomial-redos).
  return /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(trimmed) ? trimmed : null;
}

export type ClaimChannel = 'phone' | 'email';

export type ClaimCandidate = {
  /** `usermycashbacks._id`. */
  id: string;
  phoneNumber?: string | null;
  email?: string | null;
  banned?: boolean | null;
};

export type ClaimDecision = {
  /** Accounts whose stored contact genuinely equals the proven one. */
  claimable: string[];
  /**
   * Accounts the query returned that do NOT survive exact comparison. Non-empty
   * here means the query was looser than the rule, which is a bug — the service
   * logs it rather than linking them.
   */
  rejected: string[];
};

/**
 * Second gate: re-check every candidate the database returned against the
 * proven contact, in memory.
 *
 * The query is written to be exact, so this should never reject anything. It
 * exists because #810's root cause was a query whose looseness nobody re-checked
 * — a `$regex` that quietly matched more than intended. An independent
 * comparison against the verified value means a widened query can only produce a
 * logged anomaly, never a wrongly-linked account.
 */
export function decideClaimableAccounts(
  channel: ClaimChannel,
  provenContact: string,
  candidates: ClaimCandidate[],
): ClaimDecision {
  const claimable: string[] = [];
  const rejected: string[] = [];

  const provenPhone =
    channel === 'phone' ? normalizeThaiPhone(provenContact) : null;
  const provenEmail =
    channel === 'email' ? normalizeClaimEmail(provenContact) : null;
  if (!provenPhone && !provenEmail) {
    return { claimable, rejected: candidates.map((candidate) => candidate.id) };
  }

  for (const candidate of candidates) {
    const matches =
      channel === 'phone'
        ? normalizeThaiPhone(candidate.phoneNumber) === provenPhone
        : normalizeClaimEmail(candidate.email) === provenEmail;
    (matches ? claimable : rejected).push(candidate.id);
  }
  return { claimable, rejected };
}

/**
 * Upper bound on how many accounts one verification may claim at once.
 *
 * Production's worst shared number carries 13 accounts and 99.2% of numbers
 * carry exactly one, so this is not a limit real customers meet — it is a
 * blast-radius cap. If a contact somehow resolves to hundreds of accounts, the
 * right response is an operator looking at it, not a bulk transfer of balances
 * on one OTP.
 */
export const MAX_ACCOUNTS_PER_CLAIM = 20;

/**
 * Phone claims cannot send SMS. The admin path emails the code only when every
 * candidate row shares one normalised address — otherwise the operator must use
 * the email channel or the adjudication CLI.
 */
export function uniqueClaimDeliveryEmail(
  candidates: readonly ClaimCandidate[],
): string | null {
  if (candidates.length === 0) return null;
  const emails = candidates.map((candidate) =>
    normalizeClaimEmail(candidate.email),
  );
  if (emails.some((email) => !email)) return null;
  const unique = new Set(emails);
  if (unique.size !== 1) return null;
  return emails[0] ?? null;
}
