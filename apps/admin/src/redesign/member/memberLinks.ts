/**
 * Addresses on the member page. The redesigned hub and every section stay
 * on `/withdraw/[id]`, one `?section=` each; `classic=1` still opens today's
 * page.
 */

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
 * The list the member was opened from (`?from=`), for the back link only, in
 * the menu's own words. Where the member lives is the breadcrumb's job
 * (`memberHome`), not this.
 */
function memberOrigin(from: string | null): MemberOrigin {
  if (from === "users") return { href: "/users", label: "GoGoCash users" };
  if (from === "mycashback") {
    return { href: "/users/mycashback", label: "MyCashback users" };
  }
  return { href: "/withdraw", label: "Withdraw requests" };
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
): MemberLinks {
  const kept = { from };
  return {
    origin: memberOrigin(from),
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
