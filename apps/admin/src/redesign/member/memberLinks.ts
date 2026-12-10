/**
 * Addresses on the member page. The redesigned hub and every section stay
 * on `/withdraw/[id]`, one `?section=` each; `classic=1` still opens today's
 * page.
 */

import { frameLabel } from "../frame/frameNav";

export type MemberOrigin = {
  href: string;
  label: string;
};

export type MemberLinks = {
  origin: MemberOrigin;
  hub: string;
  edit: string;
  profile: string;
  benefits: string | null;
  wallet: string;
  withdrawals: string;
  activity: string;
  login: string;
  referrals: string;
  /** The Messages tab (#5723 slice 2.4), offered to a Super Admin only. */
  messages: string;
  deleteData: string;
  /** Merge two accounts (#4337), behind the `merge` piece. */
  merge: string;
};

function withQuery(
  userId: string,
  query: Record<string, string | null | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value);
  }
  const search = params.toString();
  return `/withdraw/${encodeURIComponent(userId)}${search ? `?${search}` : ""}`;
}

/**
 * The lists that open a member with `?from=`, each by its menu path. A Map,
 * so an address such as `?from=constructor` finds nothing.
 */
const ORIGIN_PATHS: ReadonlyMap<string, string> = new Map([
  ["withdraw", "/withdraw"],
  ["users", "/users"],
  ["mycashback", "/users/mycashback"],
  // Founder, 10 Dec 2026: Review on the deletion requests list.
  ["deletion-requests", "/users/deletion-requests"],
]);

/**
 * Where the hub's back link goes, in the menu's own words: the list the
 * member was opened from (`?from=`). A panel, Membership or the search opens
 * the member with no list to return to; the link then names where the member
 * lives, as the breadcrumb does (`memberHome`), and never claims a list the
 * admin did not come from (#5705 review round 1, M1).
 */
function memberOrigin(
  from: string | null,
  myCashbackOnly: boolean | null,
): MemberOrigin {
  const href =
    (from !== null ? ORIGIN_PATHS.get(from) : undefined) ??
    memberHome(from, myCashbackOnly);
  return { href, label: frameLabel(href) };
}

/**
 * The menu item a member lives under, whatever list opened them: MyCashback
 * users for a MyCashback-only member, GoGoCash users for everyone else. Before
 * the record loads, the list it was opened from decides.
 */
export function memberHome(
  from: string | null,
  myCashbackOnly: boolean | null,
): string {
  const mycashback = myCashbackOnly ?? from === "mycashback";
  return mycashback ? "/users/mycashback" : "/users";
}

export function memberLinks(
  userId: string,
  from: string | null,
  benefitsEnabled: boolean,
  /** The loaded record's, for the back link of a member opened from no list. */
  myCashbackOnly: boolean | null = null,
): MemberLinks {
  const kept = { from };
  return {
    origin: memberOrigin(from, myCashbackOnly),
    hub: withQuery(userId, kept),
    edit: withQuery(userId, { ...kept, section: "profile-edit" }),
    profile: withQuery(userId, { ...kept, section: "profile" }),
    benefits: benefitsEnabled
      ? withQuery(userId, { ...kept, section: "benefits" })
      : null,
    wallet: withQuery(userId, { ...kept, section: "wallet" }),
    withdrawals: withQuery(userId, { ...kept, section: "withdrawals" }),
    activity: withQuery(userId, { ...kept, section: "activity" }),
    login: withQuery(userId, { ...kept, section: "login" }),
    referrals: withQuery(userId, { ...kept, section: "referrals" }),
    messages: withQuery(userId, { ...kept, section: "messages" }),
    deleteData: withQuery(userId, { ...kept, section: "delete" }),
    merge: withQuery(userId, { ...kept, section: "merge" }),
  };
}
