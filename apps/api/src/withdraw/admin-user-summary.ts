import { Types } from 'mongoose';

import { hasLinkedMyCashback } from 'src/user/mycashback-link';

/**
 * The GoGoCash profile fields `listCheckWithdrawNew` returns to the admin
 * withdraw/user page.
 *
 * BACKGROUND — why this file exists
 * The payload used to carry exactly `{ email, mobile }`. The admin page renders
 * nineteen further fields (name, username, wallet, address, credit score,
 * account timestamps, MyCashback identifiers), so every one of them showed an
 * em dash for EVERY user — the page looked like it had lost the record rather
 * than like it had never asked for it.
 *
 * That alone is cosmetic. The consequence was not: `Account created` and `Last
 * updated` fall back to the LINKED MyCashback document when the GoGoCash value
 * is absent (#1465, so a MyCashback-only account still shows dates). With the
 * GoGoCash timestamps never sent, the fallback fired for linked users too, and
 * the page confidently displayed the MYCASHBACK account's creation date under a
 * GoGoCash label. Observed on a real support ticket: a GoGoCash row created
 * 2025-12-29 (per its own ObjectId) rendered as "Account created: 11/02/2025",
 * which is when the linked MyCashback account was opened.
 *
 * WHY AN ALLOWLIST, NOT A SPREAD
 * `listCheckWithdrawNew` also serves the CUSTOMER route (`POST
 * /withdraw/list-check`). Returning the raw document there would ship password
 * hashes, `id_firebase` and `session_version` over the wire. Fields are named
 * one by one so adding a sensitive column to the user schema can never widen
 * this response by accident.
 *
 * This allowlist is also why withdrawing collection of `id_card` / `passport`
 * changed nothing here: they were never in it. Nothing read them, which is the
 * finding that led to dropping the fields.
 *
 * Note that `users` holds no first/last name — GoGoCash never collects them —
 * so those stay blank on the page legitimately. `address` IS the crypto wallet
 * (the admin users table labels it "Wallet"); the postal address is
 * `legal_address`.
 */
export type WithdrawUserSummary = {
  _id?: string;
  email?: string;
  /**
   * Legacy MyCashback email carried on the GoGoCash row since the migration.
   *
   * READ-ONLY, AND NOT AN OWNERSHIP SIGNAL. It is surfaced so support can see
   * what the record actually holds instead of guessing, and for no other
   * purpose. It must never be matched against `usermycashbacks`, never be used
   * to infer or create a link, and never be treated as proof that this person
   * owns any MyCashback account — a link exists only when an operator has
   * explicitly recorded one in `mycashback_linked_ids`, and account linking is
   * product-disabled (`mycashback-linking-availability.ts`).
   *
   * It has no request-driven write path either (#832): a customer-writable
   * field must never be an ownership signal, because one could type a
   * stranger's address into it.
   */
  emailMcb?: string;
  mobile?: string;
  username?: string;
  wallet?: string;
  streetAddress?: string;
  city?: string;
  country?: string;
  zipCode?: string;
  birthdate?: string;
  gender?: string;
  creditScore?: number;
  emailVerified?: boolean;
  phoneVerified?: boolean;
  createdAt?: string;
  updatedAt?: string;
  /**
   * Whether an operator has EXPLICITLY recorded a MyCashback link for this
   * account (`mycashback_linked_ids` is non-empty).
   *
   * Resolved through `hasLinkedMyCashback()` — the same authority the money and
   * balance paths read — so this flag can never disagree with what settles.
   * Reporting an existing link is not creating one: account linking is
   * product-disabled and nothing here writes.
   *
   * Deliberately a boolean, not the ids: the admin page needs to state whether
   * a link exists, and shipping the ids would put MyCashback account
   * identifiers on the customer route for no reader.
   *
   * The unclaimed-MyCashback payload does not use this projection, so the flag
   * is absent there — correct, since an unclaimed account is by definition
   * unlinked.
   */
  hasLinkedMyCashback?: boolean;
  /**
   * #4066: the member's account deletion, as the member flow and the admin
   * "Delete personal data" action write it. `deletionScheduledFor` is when
   * the nightly purge anonymizes the account; `anonymizedAt` is set once it
   * has. Null when there is none. The member's own list-check returns this
   * summary too; it is their own data.
   */
  deletionRequestedAt?: string | null;
  deletionScheduledFor?: string | null;
  anonymizedAt?: string | null;
};

/** The subset of a user document this projection reads. */
export type WithdrawSummarySourceUser = {
  _id?: Types.ObjectId | string;
  email?: string;
  email_mcb?: string;
  mobile?: string;
  username?: string;
  address?: string;
  legal_address?: string;
  city?: string;
  country?: string;
  zip?: string;
  birthdate?: string;
  gender?: string;
  credit_score?: number;
  email_verified?: boolean;
  verified_phone_e164?: string;
  createdAt?: Date | string;
  updatedAt?: Date | string;
  mycashback_linked_ids?: (Types.ObjectId | string)[] | null;
  deletion_requested_at?: Date | string | null;
  deletion_scheduled_for?: Date | string | null;
  anonymized_at?: Date | string | null;
};

/**
 * Empty strings are the schema default for most contact columns, so they carry
 * no information. Collapsing them to `undefined` lets the client render its own
 * em dash instead of an invisible blank cell.
 */
function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Mongo `.lean()` yields Date; a hydrated doc may already hold a string. */
function isoDate(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

export function buildWithdrawUserSummary(
  user: WithdrawSummarySourceUser,
): WithdrawUserSummary {
  return {
    _id: user?._id ? String(user._id) : undefined,
    email: text(user?.email),
    emailMcb: text(user?.email_mcb),
    mobile: text(user?.mobile),
    username: text(user?.username),
    wallet: text(user?.address),
    streetAddress: text(user?.legal_address),
    city: text(user?.city),
    country: text(user?.country),
    zipCode: text(user?.zip),
    birthdate: text(user?.birthdate),
    gender: text(user?.gender),
    creditScore:
      typeof user?.credit_score === 'number' ? user.credit_score : undefined,
    emailVerified: Boolean(user?.email_verified),
    // Possession of a verified E.164 number IS the verification record — there
    // is no separate boolean on the schema.
    phoneVerified: Boolean(text(user?.verified_phone_e164)),
    createdAt: isoDate(user?.createdAt),
    updatedAt: isoDate(user?.updatedAt),
    hasLinkedMyCashback: hasLinkedMyCashback(user),
    deletionRequestedAt:
      isoDate(user?.deletion_requested_at ?? undefined) ?? null,
    deletionScheduledFor:
      isoDate(user?.deletion_scheduled_for ?? undefined) ?? null,
    anonymizedAt: isoDate(user?.anonymized_at ?? undefined) ?? null,
  };
}
