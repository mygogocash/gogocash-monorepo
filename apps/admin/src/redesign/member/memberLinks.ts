/**
 * Addresses on the member page. The redesigned hub and profile stay on
 * `/withdraw/[id]`; sections this slice does not rebuild open today's page
 * with `classic=1` so the flag does not hide a workflow.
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
  referrals: string;
  deleteData: string;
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

/** Same origins as the current member breadcrumb (`?from=`). */
export function memberOrigin(from: string | null): MemberOrigin {
  if (from === "users") return { href: "/users", label: "GoGoCash Users" };
  if (from === "mycashback") {
    return { href: "/users/mycashback", label: "MyCashBack Users" };
  }
  return { href: "/withdraw", label: "Withdraw" };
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
    edit: withQuery(userId, {
      ...kept,
      classic: "1",
      tab: "user",
      editUser: "1",
    }),
    profile: withQuery(userId, { ...kept, section: "profile" }),
    benefits: benefitsEnabled
      ? withQuery(userId, { ...kept, classic: "1", tab: "subscription" })
      : null,
    wallet: withQuery(userId, { ...kept, classic: "1", tab: "conversion" }),
    withdrawals: withQuery(userId, { ...kept, classic: "1", tab: "withdraw" }),
    referrals: withQuery(userId, { ...kept, classic: "1", tab: "referrals" }),
    deleteData: withQuery(userId, {
      ...kept,
      classic: "1",
      tab: "deleteData",
    }),
  };
}
