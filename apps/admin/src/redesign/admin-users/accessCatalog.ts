/**
 * Every action an admin can take, in admin menu order, and the starting ticks
 * of each position. Approved by the owner on 16 Nov 2026 on the "Admin Access
 * Setup" board: each position starts from the server rule of that day, with
 * the owner's own changes (Admin no longer marks a crypto payout paid; Admin
 * creates, edits, publishes and closes quests).
 *
 * A start of "S" is Super Admin only, "A" is Admin and up, "E" is Editor and
 * up. Accountant starts with the money approvals it holds today
 * (withdraw:manage + withdraw:approve). Viewer reads only. A custom role gets
 * its ticks on the Roles page, so it starts with none here.
 *
 * The server checks none of these per person yet: the page shows them and
 * keeps every tick read only until it does.
 */
import { isSuperadminApiRole, meetsApiRoleFloor } from "@/lib/rbac/roles";

export type AccessAction = {
  id: string;
  section: string;
  page: string;
  text: string;
  money: boolean;
};

type Start = "S" | "A" | "E";

const ROWS: readonly (readonly [
  string,
  string,
  string,
  string,
  Start,
  boolean,
])[] = [
  [
    "inbox-reply",
    "Inbox",
    "Customer inbox",
    "Reply to a member in chat",
    "E",
    false,
  ],
  [
    "inbox-state",
    "Inbox",
    "Customer inbox",
    "Mark a chat read or unread, follow it, mute it, link it to a member",
    "E",
    false,
  ],
  [
    "inbox-block",
    "Inbox",
    "Customer inbox",
    "Block or unblock a member from chat",
    "E",
    false,
  ],
  [
    "inbox-notes",
    "Inbox",
    "Customer inbox",
    "Add or delete notes about a member",
    "E",
    false,
  ],
  [
    "inbox-saved",
    "Inbox",
    "Customer inbox",
    "Create, edit or delete saved replies",
    "E",
    false,
  ],
  [
    "wd-decide",
    "Money",
    "Withdraw requests",
    "Approve or reject a withdrawal, or ask the member to fix bank details",
    "A",
    true,
  ],
  [
    "wd-paid",
    "Money",
    "Withdraw requests",
    "Mark a crypto payout as paid",
    "S",
    true,
  ],
  [
    "wd-details",
    "Money",
    "Withdraw requests",
    "Change a member's payout details (with a code sent to the member)",
    "A",
    false,
  ],
  [
    "rw-give",
    "Money",
    "Give rewards",
    "Give a money reward to a member",
    "S",
    true,
  ],
  ["rw-release", "Money", "Give rewards", "Release a held reward", "S", true],
  [
    "rw-cancel",
    "Money",
    "Give rewards",
    "Cancel a scheduled reward",
    "S",
    true,
  ],
  [
    "mc-decide",
    "Money",
    "MyCashback contested",
    "Decide a contested MyCashback balance",
    "A",
    true,
  ],
  [
    "mc-claim",
    "Money",
    "MyCashback contested",
    "Request or check a MyCashback claim for a member",
    "A",
    false,
  ],
  [
    "tx-flag",
    "Money",
    "Transactions and fees",
    "Flag a transaction",
    "A",
    false,
  ],
  [
    "fee-edit",
    "Money",
    "Transactions and fees",
    "Change the cashback fee, withdrawal fee, minimum amount or processing time",
    "S",
    true,
  ],
  [
    "held-decide",
    "Conversions",
    "To check",
    "Release or reject held conversions",
    "A",
    true,
  ],
  [
    "unclaimed-attach",
    "Conversions",
    "To check",
    "Attach an unclaimed order to a member",
    "A",
    true,
  ],
  [
    "missing-notes",
    "Conversions",
    "To check",
    "Add notes to a missing-order claim and send it to the partner",
    "E",
    false,
  ],
  [
    "untagged-settings",
    "Conversions",
    "To check",
    "Change the untagged-order alert settings",
    "A",
    false,
  ],
  [
    "rejection-map",
    "Conversions",
    "To check",
    "Match a partner's rejection note to a reason",
    "A",
    false,
  ],
  [
    "test-orders",
    "Conversions",
    "To check",
    "Record a test order and its result",
    "E",
    false,
  ],
  [
    "conv-edit",
    "Conversions",
    "All conversions",
    "Edit a conversion",
    "A",
    true,
  ],
  [
    "conv-release",
    "Conversions",
    "All conversions",
    "Release a conversion held back as suspicious",
    "A",
    true,
  ],
  [
    "refresh-check",
    "Conversions",
    "All conversions",
    "Check what a refresh from the partner would change",
    "A",
    false,
  ],
  [
    "refresh-reread",
    "Conversions",
    "All conversions",
    "Re-read chosen orders from the partner by order ID",
    "A",
    true,
  ],
  [
    "refresh-apply",
    "Conversions",
    "All conversions",
    "Apply a full refresh from the partner",
    "S",
    true,
  ],
  [
    "mem-edit",
    "Members",
    "Accounts",
    "Edit a member's profile (email, phone, name, birthday)",
    "S",
    false,
  ],
  ["mem-delete", "Members", "Accounts", "Delete a member's data", "S", false],
  ["mem-merge", "Members", "Accounts", "Merge two member accounts", "S", false],
  [
    "wallet-adjust",
    "Members",
    "Accounts",
    "Add or take money from a member's wallet",
    "S",
    true,
  ],
  [
    "wallet-freeze",
    "Members",
    "Accounts",
    "Freeze or unfreeze a member's wallet",
    "A",
    true,
  ],
  [
    "wallet-cashback",
    "Members",
    "Accounts",
    "Send a cashback request for a member's order",
    "S",
    true,
  ],
  [
    "credit-override",
    "Members",
    "Accounts",
    "Override a member's credit score",
    "A",
    false,
  ],
  [
    "credit-config",
    "Members",
    "Accounts",
    "Change the credit score rules",
    "S",
    false,
  ],
  [
    "tier-config",
    "Members",
    "Plans and access",
    "Create, edit or delete membership tiers",
    "S",
    false,
  ],
  [
    "tier-member",
    "Members",
    "Plans and access",
    "Change or cancel a member's membership tier",
    "S",
    false,
  ],
  [
    "sub-plans",
    "Members",
    "Plans and access",
    "Create, edit or delete subscription plans",
    "S",
    false,
  ],
  [
    "sub-member",
    "Members",
    "Plans and access",
    "Grant or change a member's subscription",
    "S",
    false,
  ],
  [
    "product-access",
    "Members",
    "Plans and access",
    "Turn products on or off and give members access",
    "S",
    false,
  ],
  ["brand-create", "Brands", "Brands", "Create a brand", "E", false],
  [
    "brand-edit",
    "Brands",
    "Brands",
    "Edit a brand (name, logo, countries, on or off)",
    "E",
    false,
  ],
  ["brand-delete", "Brands", "Brands", "Delete a brand", "E", false],
  [
    "brand-page",
    "Brands",
    "Brands",
    "Edit a brand's country page (info, main link, program order)",
    "S",
    false,
  ],
  ["prog-add", "Brands", "Brands", "Add a program to a brand", "A", false],
  [
    "prog-edit",
    "Brands",
    "Brands",
    "Edit a program (cashback, partner link, details)",
    "S",
    true,
  ],
  ["prog-delete", "Brands", "Brands", "Delete a program", "A", false],
  [
    "prog-review",
    "Brands",
    "Brands",
    "Approve or reject a new program",
    "A",
    false,
  ],
  [
    "prog-upsize",
    "Brands",
    "Brands",
    "Set an upsize (extra cashback for a period)",
    "E",
    true,
  ],
  [
    "prog-tracking",
    "Brands",
    "Brands",
    "Change a program's tracking link",
    "A",
    false,
  ],
  [
    "prog-country",
    "Brands",
    "Brands",
    "Change a program's countries or partner currency",
    "S",
    true,
  ],
  [
    "brand-group",
    "Brands",
    "Brands",
    "Group links into a brand, join brands, undo",
    "S",
    false,
  ],
  [
    "brand-match",
    "Brands",
    "Brands",
    "Match a partner brand to a GoGoCash brand",
    "E",
    false,
  ],
  [
    "brand-products",
    "Brands",
    "Brands",
    "Import a brand's products and pictures",
    "E",
    false,
  ],
  [
    "brand-products-ok",
    "Brands",
    "Brands",
    "Approve an imported product list",
    "A",
    false,
  ],
  [
    "brand-routes",
    "Brands",
    "Brands",
    "Set a brand's partner connections and link routes",
    "S",
    false,
  ],
  ["top-brands", "Brands", "Shop pages", "Pick the top brands", "A", false],
  [
    "landing-rails",
    "Brands",
    "Shop pages",
    "Edit the landing rails",
    "A",
    false,
  ],
  [
    "category",
    "Brands",
    "Shop pages",
    "Create, edit or reorder categories",
    "E",
    false,
  ],
  [
    "discover",
    "Brands",
    "Shop pages",
    "Edit the Discover sections",
    "E",
    false,
  ],
  [
    "search",
    "Brands",
    "Shop pages",
    "Edit search rules, boosts, featured words and blocked words",
    "E",
    false,
  ],
  [
    "home-layout",
    "Brands",
    "Shop pages",
    "Change the app home page layout",
    "S",
    false,
  ],
  [
    "partner-accept",
    "Brands",
    "Partners",
    "Accept a partner's campaign list",
    "S",
    false,
  ],
  [
    "partner-find",
    "Brands",
    "Partners",
    "Look up a partner campaign",
    "E",
    false,
  ],
  [
    "involve-import",
    "Brands",
    "Partners",
    "Import, edit or delete Involve offers",
    "S",
    false,
  ],
  [
    "partner-sync",
    "Brands",
    "Partners",
    "Sync offers and shops from partners",
    "S",
    false,
  ],
  [
    "commission",
    "Brands",
    "Programs",
    "Fetch the best commission and set the commission link",
    "A",
    false,
  ],
  ["prog-rules", "Brands", "Programs", "Set a program's rules", "S", false],
  [
    "terms",
    "Brands",
    "Programs",
    "Edit terms by category, retire a category",
    "E",
    false,
  ],
  [
    "terms-purge",
    "Brands",
    "Programs",
    "Delete a category's terms for good",
    "S",
    false,
  ],
  [
    "marketplace",
    "Brands",
    "Programs",
    "Add, edit or import marketplace shops",
    "S",
    false,
  ],
  [
    "stuck-clear",
    "Brands",
    "Tracking",
    "Clear stuck tracking links",
    "S",
    false,
  ],
  [
    "liveness-fix",
    "Brands",
    "Tracking",
    "Re-check, relink or unhide a tracking link",
    "A",
    false,
  ],
  [
    "liveness-override",
    "Brands",
    "Tracking",
    "Clear a manual override, sync the catalog",
    "S",
    false,
  ],
  ["bulk-attach", "Brands", "Tracking", "Bulk attach Impact links", "S", false],
  [
    "ref-program",
    "Marketing",
    "Referral",
    "Change the referral program and referral offer",
    "S",
    true,
  ],
  [
    "invite-decide",
    "Marketing",
    "Referral",
    "Approve or reject an invite claim",
    "A",
    true,
  ],
  [
    "ref-repair",
    "Marketing",
    "Referral",
    "Fix (or undo a fix of) who invited a friend",
    "S",
    true,
  ],
  [
    "coupon-edit",
    "Marketing",
    "Offers and messages",
    "Create, edit or delete a coupon",
    "A",
    false,
  ],
  [
    "coupon-use",
    "Marketing",
    "Offers and messages",
    "Record a coupon use",
    "E",
    false,
  ],
  [
    "feecoupon",
    "Marketing",
    "Offers and messages",
    "Create or edit withdraw fee coupons",
    "E",
    true,
  ],
  [
    "campaign-write",
    "Marketing",
    "Offers and messages",
    "Write and edit a push campaign",
    "E",
    false,
  ],
  [
    "campaign-send",
    "Marketing",
    "Offers and messages",
    "Send, cancel or pull back a campaign",
    "E",
    false,
  ],
  [
    "campaign-approve",
    "Marketing",
    "Offers and messages",
    "Approve a campaign or send it back",
    "A",
    false,
  ],
  [
    "flash-sale",
    "Marketing",
    "Offers and messages",
    "Create, edit or delete a flash sale",
    "E",
    false,
  ],
  [
    "banners",
    "Marketing",
    "Banners and pop-ups",
    "Change the home page banner and page banners",
    "E",
    false,
  ],
  [
    "popups",
    "Marketing",
    "Banners and pop-ups",
    "Create and edit modal pop-ups",
    "E",
    false,
  ],
  [
    "floating",
    "Marketing",
    "Banners and pop-ups",
    "Change the floating widget",
    "E",
    false,
  ],
  ["quest-create", "Quest", "Quests", "Create a quest", "A", false],
  [
    "quest-edit",
    "Quest",
    "Quests",
    "Edit a quest (dates, who can join, tasks, prizes)",
    "A",
    true,
  ],
  [
    "quest-publish",
    "Quest",
    "Quests",
    "Save and publish a quest change",
    "A",
    false,
  ],
  ["quest-close", "Quest", "Quests", "Close a quest", "A", false],
  [
    "quest-media",
    "Quest",
    "Quests",
    "Clean up quest test pictures",
    "S",
    false,
  ],
  ["quest-winners", "Quest", "Results", "Pay the quest winners", "S", true],
  ["give-points", "Quest", "Results", "Give points to a member", "S", false],
  [
    "sponsor-accounts",
    "Quest",
    "Sponsors",
    "Create or edit sponsor accounts",
    "A",
    false,
  ],
  [
    "sponsor-campaigns",
    "Quest",
    "Sponsors",
    "Create and approve sponsor campaigns and missions, start or pause them",
    "A",
    false,
  ],
  [
    "sponsor-links",
    "Quest",
    "Sponsors",
    "Create or cancel sponsor links",
    "A",
    false,
  ],
  [
    "sponsor-invoices",
    "Quest",
    "Sponsors",
    "Create sponsor invoices, mark them paid, send for sign-off",
    "A",
    true,
  ],
  [
    "sponsor-signoff",
    "Quest",
    "Sponsors",
    "Sign off a sponsor invoice",
    "S",
    true,
  ],
  [
    "store-banners",
    "Store",
    "Store",
    "Create, edit or delete store banners",
    "A",
    false,
  ],
  [
    "store-products",
    "Store",
    "Store",
    "Create, edit or delete products, shops and pictures",
    "A",
    false,
  ],
  [
    "store-orders",
    "Store",
    "Store",
    "Change a store order's status",
    "A",
    false,
  ],
  [
    "markets",
    "Settings",
    "Platform",
    "Add a country, launch or pause a market",
    "S",
    false,
  ],
  ["app-menu", "Settings", "Platform", "Change the app menu", "S", false],
  [
    "signin",
    "Settings",
    "Platform",
    "Turn sign-in options on or off",
    "S",
    false,
  ],
  [
    "legal-draft",
    "Settings",
    "Platform",
    "Write legal document drafts",
    "E",
    false,
  ],
  [
    "legal-publish",
    "Settings",
    "Platform",
    "Publish, archive or cancel a legal document",
    "S",
    false,
  ],
  [
    "partner-apps",
    "Settings",
    "Platform",
    "Add or edit partner apps",
    "A",
    false,
  ],
  [
    "partner-keys",
    "Settings",
    "Platform",
    "Create or cancel partner app keys",
    "A",
    false,
  ],
  [
    "admin-invite",
    "Settings",
    "Access and alerts",
    "Invite a new admin",
    "A",
    false,
  ],
  [
    "admin-manage",
    "Settings",
    "Access and alerts",
    "Add an admin, change their role, or remove them",
    "S",
    false,
  ],
  [
    "roles",
    "Settings",
    "Access and alerts",
    "Create, edit or delete roles",
    "S",
    false,
  ],
  [
    "alert-email",
    "Settings",
    "Access and alerts",
    "Change where problem alerts are emailed",
    "S",
    false,
  ],
];

export const ACCESS_ACTIONS: readonly AccessAction[] = ROWS.map(
  ([id, section, page, text, , money]) => ({ id, section, page, text, money }),
);

/** The menu sections, in order, that the tick list groups actions under. */
export const ACCESS_SECTIONS: readonly string[] = [
  ...new Set(ACCESS_ACTIONS.map((action) => action.section)),
];

const START = new Map(ROWS.map(([id, , , , start]) => [id, start]));

/** What an Accountant holds today: withdraw:manage and withdraw:approve. */
const ACCOUNTANT_STARTS = new Set([
  "wd-decide",
  "wd-paid",
  "wd-details",
  "mc-decide",
  "mc-claim",
]);

/** True when `position` (a role id) starts with `actionId` ticked. */
export function positionStarts(position: string, actionId: string): boolean {
  const start = START.get(actionId);
  if (start === undefined) return false;
  switch (position) {
    case "super_admin":
      return true;
    case "admin":
      return start !== "S";
    case "editor":
      return start === "E";
    case "accountant":
      return ACCOUNTANT_STARTS.has(actionId);
    default:
      return false;
  }
}

/**
 * Who may give a position. A Super Admin gives any, custom roles included; an
 * Admin gives Editor and Viewer; nobody else adds people.
 */
export function canGivePosition(apiRole: unknown, position: string): boolean {
  if (isSuperadminApiRole(apiRole)) return true;
  if (!meetsApiRoleFloor(apiRole, "approver")) return false;
  return position === "editor" || position === "viewer";
}

/** An admin gives only what they can do: a Super Admin anything, an Admin what an Admin starts with. */
export function canGiveAction(apiRole: unknown, actionId: string): boolean {
  if (isSuperadminApiRole(apiRole)) return true;
  return (
    meetsApiRoleFloor(apiRole, "approver") && positionStarts("admin", actionId)
  );
}

/** The built-in positions, by role id, in the order the page lists them. */
export const POSITION_LABELS: Readonly<Record<string, string>> = {
  super_admin: "Super Admin",
  admin: "Admin",
  accountant: "Accountant",
  editor: "Editor",
  viewer: "Viewer",
};

/** The Access column's words for a position's starting ticks. */
export function accessSummary(position: string): string {
  if (position === "super_admin") return "Everything";
  if (position === "viewer") return "Read only";
  const label = POSITION_LABELS[position];
  return label ? `${label} defaults` : "Custom role";
}
