export type MyCashbackSort = "newest" | "name" | "balance";

/** Minimal shapes the helpers need — satisfied by MyCashbackResponse and mock rows. */
export interface FilterableMcbUser {
  banned?: boolean;
  /** Whether a GoGoCash user explicitly links to this MyCashback account. */
  hasLinkedGoGoCashUser?: boolean;
}
export interface SortableMcbUser {
  createdAt?: string | Date;
  firstName?: string;
  lastName?: string;
  email?: string;
  balance?: { amount?: number }[];
}

/** Sum every currency row (not FX-normalized) — matches API balance sort. */
const balanceOf = (u: SortableMcbUser): number =>
  (u.balance ?? []).reduce((sum, row) => sum + (Number(row?.amount) || 0), 0);

const nameOf = (u: SortableMcbUser): string =>
  `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || (u.email ?? "");

const timeOf = (d?: string | Date): number =>
  d ? new Date(d).getTime() || 0 : 0;

/**
 * Filter MyCashBack users by derived status (input not mutated):
 * - `linked` — a GoGoCash user explicitly links to this account
 * - `unlinked` — no user links to it
 * - `active` — not banned (retained: the API still accepts it)
 * - `banned` — banned
 * - anything else (e.g. "") — no filter
 *
 * `linked`/`unlinked` mirror the API's `$in`/`$nin` against the set of ids in
 * `users.mycashback_linked_ids`, so `unlinked` includes banned accounts too —
 * ban state and link state are independent facts.
 *
 * A missing flag counts as UNLINKED. Absence of evidence of a link must never
 * read as a link: the flag is resolved server-side, and treating undefined as
 * linked would assert a relationship the database never recorded.
 */
export function filterMyCashbackByStatus<T extends FilterableMcbUser>(
  users: T[],
  status: string,
): T[] {
  if (status === "linked")
    return users.filter((u) => u.hasLinkedGoGoCashUser === true);
  if (status === "unlinked")
    return users.filter((u) => u.hasLinkedGoGoCashUser !== true);
  if (status === "active") return users.filter((u) => !u.banned);
  if (status === "banned") return users.filter((u) => u.banned);
  return users;
}

/**
 * Filter MyCashBack users by ban state, independently of `status` (input not
 * mutated):
 * - `active` — not banned
 * - `banned` — banned
 * - anything else (e.g. "") — no filter
 *
 * Separate from `filterMyCashbackByStatus` because ban state and link state are
 * separate facts; the two compose with AND, mirroring the API's two parameters.
 */
export function filterMyCashbackByBanned<T extends FilterableMcbUser>(
  users: T[],
  banned: string,
): T[] {
  if (banned === "active") return users.filter((u) => !u.banned);
  if (banned === "banned") return users.filter((u) => u.banned);
  return users;
}

/**
 * Return a new array of MyCashBack users ordered by `sort` (input not mutated):
 * - `newest` — most recent `createdAt` first (default)
 * - `name` — full name (or email) A–Z, case-insensitive
 * - `balance` — sum of all balance.amount rows, high → low
 */
export function sortMyCashback<T extends SortableMcbUser>(
  users: T[],
  sort: MyCashbackSort = "newest",
): T[] {
  const copy = [...users];
  switch (sort) {
    case "name":
      return copy.sort((a, b) =>
        nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: "base" }),
      );
    case "balance":
      return copy.sort((a, b) => balanceOf(b) - balanceOf(a));
    case "newest":
    default:
      return copy.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
  }
}
