/**
 * Admin guide how-tos (tab 80, #4272). App-local content: drafted from the
 * approved boards and the new menu names. The team checks each title when
 * that page ships (decision 1 on #4272).
 */

export type GuideGroupId =
  | "money"
  | "conversions"
  | "brands-and-partners"
  | "marketing-and-quest"
  | "members"
  | "settings";

export type GuideHowTo = {
  /** Stable id for the list and the open panel. */
  id: string;
  group: GuideGroupId;
  /** Sentence case title as the list and panel show it. */
  title: string;
  /** The destination page's menu label. */
  pageLabel: string;
  /** Path the "Open page" link uses. */
  pageHref: string;
  /** When this draft was last checked. ISO date-time. */
  updatedAt: string;
  /** Short numbered steps; search matches these too. */
  steps: readonly string[];
};

export type GuideGroup = {
  id: GuideGroupId;
  label: string;
};

/** Board 1A group order: Money → … → Settings. */
export const GUIDE_GROUPS: readonly GuideGroup[] = [
  { id: "money", label: "Money" },
  { id: "conversions", label: "Conversions" },
  { id: "brands-and-partners", label: "Brands and partners" },
  { id: "marketing-and-quest", label: "Marketing and quest" },
  { id: "members", label: "Members" },
  { id: "settings", label: "Settings" },
] as const;

/**
 * Eighteen how-tos, three per group. Titles follow the new menu; steps are a
 * draft until each owning page ships.
 */
export const GUIDE_HOW_TOS: readonly GuideHowTo[] = [
  // Money
  {
    id: "approve-withdraw",
    group: "money",
    title: "Approve a withdraw request",
    pageLabel: "Withdraw requests",
    pageHref: "/withdraw",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Money › Withdraw requests.",
      "Pick a row that is waiting for review.",
      "Check the member, amount and payout method, then Approve or Reject.",
    ],
  },
  {
    id: "pay-referral-payout",
    group: "money",
    title: "Pay a referral payout",
    pageLabel: "Referral payouts",
    pageHref: "/referral-payouts",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Money › Referral payouts.",
      "Find the inviter whose cash bonus is ready to pay.",
      "Confirm the amount and mark the payout paid when the transfer is done.",
    ],
  },
  {
    id: "change-fee-structure",
    group: "money",
    title: "Change the fee structure",
    pageLabel: "Fee structure",
    pageHref: "/fee",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Money › Fee structure.",
      "Edit the system cashback fee, withdraw mins or fees as needed.",
      "Save. New conversions use the new rates from then on.",
    ],
  },
  // Conversions
  {
    id: "review-held-conversion",
    group: "conversions",
    title: "Review a held conversion",
    pageLabel: "Held conversions",
    pageHref: "/conversion/held",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Conversions › Held conversions.",
      "Open a held row and read why it was held.",
      "Release it, keep it held, or reject with a note.",
    ],
  },
  {
    id: "check-missing-conversion",
    group: "conversions",
    title: "Check a missing conversion",
    pageLabel: "Missing conversions",
    pageHref: "/missing-orders",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Conversions › Missing conversions.",
      "Find the member's claim by order ID, email or brand.",
      "Send it to the partner, or approve or reject from the panel.",
    ],
  },
  {
    id: "refresh-from-partner",
    group: "conversions",
    title: "Refresh from a partner",
    pageLabel: "Refresh from partner",
    pageHref: "/conversion/refresh",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Conversions › Refresh from partner.",
      "Pick the partner and the month to pull.",
      "Read what will change, then Apply when the list looks right.",
    ],
  },
  // Brands and partners
  {
    id: "create-brand",
    group: "brands-and-partners",
    title: "Create a brand",
    pageLabel: "Create brand",
    pageHref: "/brands/create-brand",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Brands › Create brand.",
      "Paste a partner campaign link or fill the brand fields.",
      "Review the draft and publish when the shop page is ready.",
    ],
  },
  {
    id: "set-commission-rates",
    group: "brands-and-partners",
    title: "Set commission rates",
    pageLabel: "Commission",
    pageHref: "/brands?tab=commission",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Partners › Commission.",
      "Find the brand and open its commission row.",
      "Update the rates and save. Live offers pick up the new rates.",
    ],
  },
  {
    id: "fix-stuck-tracking-link",
    group: "brands-and-partners",
    title: "Fix a stuck tracking link",
    pageLabel: "Stuck tracking links",
    pageHref: "/stuck-reservations",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Partners › Stuck tracking links.",
      "Find the member click that never opened a shop.",
      "Release or re-mint the link, then ask the member to Shop Now again.",
    ],
  },
  // Marketing and quest
  {
    id: "publish-home-banner",
    group: "marketing-and-quest",
    title: "Publish a home page banner",
    pageLabel: "Home page banner",
    pageHref: "/banner",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Marketing › Home page banner.",
      "Pick a slot, set the art and link, and choose the markets.",
      "Save. The home rail shows the new banner on the next load.",
    ],
  },
  {
    id: "create-quest",
    group: "marketing-and-quest",
    title: "Create a quest",
    pageLabel: "Create quest",
    pageHref: "/quest/create",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Quest › Create quest.",
      "Fill About the quest, then add tasks and prizes.",
      "Check and launch when the window and rewards look right.",
    ],
  },
  {
    id: "give-quest-points",
    group: "marketing-and-quest",
    title: "Give quest points",
    pageLabel: "Give points",
    pageHref: "/points",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Quest › Give points.",
      "Find the member and the quest score to adjust.",
      "Enter the points and a note, then confirm the grant.",
    ],
  },
  // Members
  {
    id: "find-gogocash-user",
    group: "members",
    title: "Find a GoGoCash user",
    pageLabel: "GoGoCash users",
    pageHref: "/users",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Members › GoGoCash users.",
      "Search by email, phone or user ID.",
      "Open the row to see wallet, conversions and account details.",
    ],
  },
  {
    id: "open-mycashback-user",
    group: "members",
    title: "Open a MyCashback user",
    pageLabel: "MyCashback users",
    pageHref: "/users/mycashback",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Members › MyCashback users.",
      "Search for the enrolled member.",
      "Open View cashback for balances and buyer details.",
    ],
  },
  {
    id: "check-product-access",
    group: "members",
    title: "Check product access",
    pageLabel: "Product access",
    pageHref: "/product-access",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Members › Product access.",
      "Search for the member or the product gate.",
      "Confirm whether they are on the allowlist, then add or remove as needed.",
    ],
  },
  // Settings
  {
    id: "turn-sign-in-option",
    group: "settings",
    title: "Turn a sign-in option on",
    pageLabel: "Sign-in options",
    pageHref: "/auth-providers",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Settings › Sign-in options.",
      "Pick the market, then flip the provider switch for that platform.",
      "Save. Apple on iOS stays on when Guideline 4.8 applies.",
    ],
  },
  {
    id: "see-alert-routing",
    group: "settings",
    title: "See who gets an alert",
    pageLabel: "Alert routing",
    pageHref: "/notifications?tab=ops",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Settings › Alert routing.",
      "Read the alert list and the copied roles for each event.",
      "Who gets each alert is set on the server — this page is read only.",
    ],
  },
  {
    id: "check-feature-status",
    group: "settings",
    title: "Check feature status",
    pageLabel: "Feature status",
    pageHref: "/feature-status",
    updatedAt: "2026-10-27T10:00:00+07:00",
    steps: [
      "Open Settings › Feature status.",
      "Read which admin features are on today.",
      "Nothing to change here — engineering sets each switch.",
    ],
  },
] as const;

/** Case-insensitive match on title or any step. Empty query keeps every how-to. */
export function filterHowTos(
  howTos: readonly GuideHowTo[],
  query: string,
): GuideHowTo[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...howTos];
  return howTos.filter((howTo) => {
    if (howTo.title.toLowerCase().includes(needle)) return true;
    return howTo.steps.some((step) => step.toLowerCase().includes(needle));
  });
}

/** Groups that still have at least one matching how-to, in board order. */
export function groupsWithHowTos(
  howTos: readonly GuideHowTo[],
): { group: GuideGroup; howTos: GuideHowTo[] }[] {
  const byGroup = new Map<GuideGroup["id"], GuideHowTo[]>();
  for (const howTo of howTos) {
    const bucket = byGroup.get(howTo.group);
    if (bucket) bucket.push(howTo);
    else byGroup.set(howTo.group, [howTo]);
  }
  const rows: { group: GuideGroup; howTos: GuideHowTo[] }[] = [];
  for (const group of GUIDE_GROUPS) {
    const bucket = byGroup.get(group.id);
    if (bucket && bucket.length > 0) {
      rows.push({ group, howTos: bucket });
    }
  }
  return rows;
}

export function findHowTo(id: string | null): GuideHowTo | null {
  if (!id) return null;
  return GUIDE_HOW_TOS.find((howTo) => howTo.id === id) ?? null;
}
