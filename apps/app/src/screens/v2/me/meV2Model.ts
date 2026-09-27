import {
  isSafeGoGoPassManagementUrl,
  normalizeGoGoPassStore,
  resolveGoGoPassPlanChangeScope,
  type GoGoPassClientPlatform,
} from "@gogocash/contracts";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";
import { supportChatHref } from "@mobile/chat/supportChatLinks";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import type { ServiceToneId } from "@mobile/theme/serviceColors";

/*
 * Pure model for the v2 "Me" tab (Gojek-pattern profile).
 *
 * The v2 page is a re-layout of the SAME destinations the legacy profile hub
 * shows, never a second menu definition: callers pass in the lists the legacy
 * screen renders (after filterHiddenProfileMenuItems and the legal grouping),
 * and every item lands somewhere — a quick tile, a grouped row, or a surface
 * that already covers it. FE-080: a control reachable today stays reachable.
 *
 * No React Native imports, so the logic suite can exercise it directly.
 */

export type MeV2MenuItem = {
  readonly href: string;
  readonly label: string;
  readonly external?: true | boolean;
};

export type MeV2GroupId = "shopping" | "money" | "account" | "help";

/** Glyph ids; the component layer maps them to `@mobile/theme/icons`. */
export type MeV2IconId =
  | "activity"
  | "ageVerification"
  | "chat"
  | "connect"
  | "faq"
  | "gototrack"
  | "helpCenter"
  | "legal"
  | "membership"
  | "missingOrders"
  | "person"
  | "quest"
  | "rating"
  | "settings"
  | "spend"
  | "withdrawMethod";

export type MeV2Row = {
  readonly key: string;
  readonly href: string;
  readonly label: string;
  readonly tone: ServiceToneId;
  readonly icon: MeV2IconId;
  readonly external: boolean;
};

export type MeV2Group = {
  readonly id: MeV2GroupId;
  readonly rows: readonly MeV2Row[];
};

export type MeV2Menu = {
  readonly invite: MeV2Row | null;
  readonly favorite: MeV2Row | null;
  readonly groups: readonly MeV2Group[];
};

/** Group order on the page; the Manage account group is rendered after these. */
export const ME_V2_GROUP_ORDER: readonly MeV2GroupId[] = [
  "shopping",
  "money",
  "account",
  "help",
];

/** English titles, translated at render through tc(). */
export const ME_V2_GROUP_TITLES: Record<MeV2GroupId, string> = {
  shopping: "Shopping & tracking",
  money: "Money",
  account: "Account",
  help: "Help & privacy",
};

type Placement = {
  readonly group: MeV2GroupId;
  readonly tone: ServiceToneId;
  readonly icon: MeV2IconId;
};

/**
 * "Help & chat" (in-app support chat plan §10.1, S13): the member's support
 * thread, first in Help & privacy. Only added while support chat is on.
 */
export const ME_V2_SUPPORT_CHAT_ITEM: MeV2MenuItem = {
  href: supportChatHref({ src: "me_row" }),
  label: "Help & chat",
};

/*
 * Category hues (research me.json "category hue system") mapped onto the
 * contrast-tested serviceColors seeds: tracking = gototrack teal, rewards =
 * quest orange, money = shop green, membership = gold, info = the blue seed,
 * privacy = the violet seed, neutral = more. One hue per row, never per state.
 * Insertion order is the in-group order.
 */
const PLACEMENTS: ReadonlyArray<readonly [href: string, placement: Placement]> = [
  ["/gototrack", { group: "shopping", tone: "gototrack", icon: "gototrack" }],
  ["/missing-orders", { group: "shopping", tone: "gototrack", icon: "missingOrders" }],
  ["/quest/history", { group: "shopping", tone: "quest", icon: "quest" }],
  ["/spend", { group: "shopping", tone: "spend", icon: "spend" }],
  ["/method", { group: "money", tone: "shop", icon: "withdrawMethod" }],
  ["/credit-score", { group: "money", tone: "credit-score", icon: "rating" }],
  ["/membership", { group: "money", tone: "membership", icon: "membership" }],
  ["/profile/info", { group: "account", tone: "travel", icon: "person" }],
  ["/language", { group: "account", tone: "travel", icon: "settings" }],
  ["/activity", { group: "account", tone: "travel", icon: "activity" }],
  ["/age-verification", { group: "account", tone: "golink", icon: "ageVerification" }],
  [ME_V2_SUPPORT_CHAT_ITEM.href, { group: "help", tone: "travel", icon: "chat" }],
  ["/faqs", { group: "help", tone: "more", icon: "faq" }],
  ["/legal-terms", { group: "help", tone: "golink", icon: "legal" }],
];

const PLACEMENT_BY_HREF = new Map(PLACEMENTS.map(([href, placement]) => [href, placement]));
const PLACEMENT_ORDER = new Map(PLACEMENTS.map(([href], index) => [href, index]));

const EXTERNAL_ICONS: Record<string, MeV2IconId> = {
  "Help Center": "helpCenter",
  "Connect with GoGoCash": "connect",
};

/** Hrefs a v2 surface other than a row already covers. */
export const ME_V2_TILE_HREFS = { invite: "/referral", favorite: "/favorite" } as const;
/**
 * `/wallet` is the v2 Activity tab (always in the bottom bar) and the cashback
 * strip's destination; `/profile` is this page. Neither needs a row.
 */
export const ME_V2_SURFACE_COVERED_HREFS: readonly string[] = ["/wallet", "/profile"];

/** Fixed v2 controls that exist regardless of the menu lists. */
export const ME_V2_FIXED_DESTINATIONS = {
  editProfile: "/profile/info",
  wallet: "/wallet",
  withdraw: "/withdraw",
  membership: "/membership",
  accountDeletion: "/account-deletion",
} as const;

function isExternal(item: MeV2MenuItem): boolean {
  return item.external === true;
}

/**
 * While support chat is on, "Help Center" (the LINE OA link) points to the
 * in-app thread instead, so it folds into the one "Help & chat" row: help is
 * free on our own channel and never two rows to the same place. Off, the
 * lists pass through untouched.
 */
function withSupportChatEntry(
  items: readonly MeV2MenuItem[],
  enabled: boolean,
): readonly MeV2MenuItem[] {
  if (!enabled) return items;
  return [
    ME_V2_SUPPORT_CHAT_ITEM,
    ...items.filter((item) => !(isExternal(item) && item.label === "Help Center")),
  ];
}

function toRow(item: MeV2MenuItem, placement: Placement): MeV2Row {
  return {
    key: `${item.href}|${item.label}`,
    href: item.href,
    label: item.label,
    tone: placement.tone,
    icon: placement.icon,
    external: isExternal(item),
  };
}

/**
 * Place every legacy-visible item. `subNavItems` is the Profile accordion
 * (Personal Information, My Rating Score, Withdraw Methods, Account Setting);
 * `menuItems` is the hub list, both already filtered exactly as legacy does.
 *
 * `membershipCardNavigable`: the GoGoPass card on the page opens /membership
 * (active or promo, or holding its place while it loads). When it does not,
 * the GoGoPass row stays in the Money group so the destination never vanishes.
 *
 * `supportChatEnabled`: in-app support chat is on for this member (flag and
 * market slot); adds "Help & chat" and retargets Help Center to it.
 */
export function resolveMeV2Menu(input: {
  readonly subNavItems: readonly MeV2MenuItem[];
  readonly menuItems: readonly MeV2MenuItem[];
  readonly membershipCardNavigable: boolean;
  readonly supportChatEnabled?: boolean;
}): MeV2Menu {
  let invite: MeV2Row | null = null;
  let favorite: MeV2Row | null = null;
  const seen = new Set<string>();
  const buckets = new Map<MeV2GroupId, { row: MeV2Row; order: number }[]>(
    ME_V2_GROUP_ORDER.map((id) => [id, []]),
  );

  const items = [
    ...input.subNavItems,
    ...withSupportChatEntry(input.menuItems, input.supportChatEnabled === true),
  ];
  for (let inputIndex = 0; inputIndex < items.length; inputIndex += 1) {
    const item = items[inputIndex];
    if (seen.has(item.href)) continue;
    seen.add(item.href);
    if (ME_V2_SURFACE_COVERED_HREFS.includes(item.href)) continue;
    if (item.href === ME_V2_TILE_HREFS.invite) {
      invite = toRow(item, { group: "account", tone: "referral", icon: "person" });
      continue;
    }
    if (item.href === ME_V2_TILE_HREFS.favorite) {
      favorite = toRow(item, { group: "account", tone: "favorite", icon: "person" });
      continue;
    }
    if (item.href === ME_V2_FIXED_DESTINATIONS.membership && input.membershipCardNavigable) {
      continue;
    }
    const known = PLACEMENT_BY_HREF.get(item.href);
    // Unknown rows (a newly published legal document, an external link) are
    // never dropped: they join Help & privacy after the known rows.
    const placement: Placement = known ?? {
      group: "help",
      tone: "more",
      icon: EXTERNAL_ICONS[item.label] ?? "legal",
    };
    const order = PLACEMENT_ORDER.get(item.href) ?? PLACEMENTS.length + inputIndex;
    buckets.get(placement.group)?.push({ row: toRow(item, placement), order });
  }

  const groups = ME_V2_GROUP_ORDER.map((id) => ({
    id,
    rows: (buckets.get(id) ?? [])
      .slice()
      .sort((a, b) => a.order - b.order)
      .map((entry) => entry.row),
  })).filter((group) => group.rows.length > 0);

  return { invite, favorite, groups };
}

/**
 * Every destination the v2 page can reach for a resolved menu: rows, tiles,
 * the fixed controls (edit, strip, withdraw, deletion) and, when the card is
 * navigable, /membership. Used by tests to prove FE-080.
 */
export function listMeV2Destinations(
  menu: MeV2Menu,
  options: { readonly membershipCardNavigable: boolean },
): string[] {
  const hrefs = new Set<string>([
    ME_V2_FIXED_DESTINATIONS.editProfile,
    ME_V2_FIXED_DESTINATIONS.wallet,
    ME_V2_FIXED_DESTINATIONS.withdraw,
    ME_V2_FIXED_DESTINATIONS.accountDeletion,
    "/profile",
  ]);
  if (options.membershipCardNavigable) hrefs.add(ME_V2_FIXED_DESTINATIONS.membership);
  if (menu.invite) hrefs.add(menu.invite.href);
  if (menu.favorite) hrefs.add(menu.favorite.href);
  for (const group of menu.groups) for (const row of group.rows) hrefs.add(row.href);
  return [...hrefs];
}

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

const MASK = "••••";

/** Last four digits only; the full number stays on Personal Information. */
export function maskPhoneForDisplay(phone: string | null | undefined): string {
  const digits = typeof phone === "string" ? phone.replace(/\D/g, "") : "";
  if (digits.length < 4) return "";
  return `${MASK} ${digits.slice(-4)}`;
}

/** `so••••@gmail.com`; anything that is not an address renders nothing. */
export function maskEmailForDisplay(email: string | null | undefined): string {
  const value = typeof email === "string" ? email.trim() : "";
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return "";
  const local = value.slice(0, at);
  const keep = local.length > 2 ? 2 : 1;
  return `${local.slice(0, keep)}${MASK}${value.slice(at)}`;
}

/** Phone first (the sign-in identity for most members), then email. */
export function resolveMeSecondaryIdentity(input: {
  readonly phone: string | null | undefined;
  readonly email: string | null | undefined;
}): string {
  return maskPhoneForDisplay(input.phone) || maskEmailForDisplay(input.email);
}

/** Endonyms: each language is named in itself, so they bypass tc(). */
export const ME_LOCALE_ENDONYMS: Record<"en" | "th" | "vi", string> = {
  en: "English",
  th: "ไทย",
  vi: "Tiếng Việt",
};

export function formatMeDate(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const dateLocale = locale === "th" ? "th-TH" : locale === "vi" ? "vi-VN" : "en-GB";
  try {
    return parsed.toLocaleDateString(dateLocale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

/* ------------------------------------------------------------------ */
/* GoGoPass card                                                       */
/* ------------------------------------------------------------------ */

/** An English catalog template plus the numbers the API returned for it. */
export type MeBenefitLine = {
  readonly template: string;
  readonly values: Readonly<Record<string, string>>;
};

/** Stores the card can name in "Fix payment in {store}". */
export type MeGoGoPassManageStore = "app_store" | "play_store" | "web";

export type MeGoGoPassView =
  | { readonly kind: "hidden" }
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "promo"; readonly benefits: readonly MeBenefitLine[] }
  | {
      readonly kind: "active";
      readonly benefits: readonly MeBenefitLine[];
      /** Next renewal; null when the API does not say it renews or gives no date. */
      readonly renewsIso: string | null;
      /** A store-deferred plan change (a downgrade at renewal). */
      readonly pendingChangeIso: string | null;
    }
  | { readonly kind: "trial"; readonly endsIso: string | null }
  | {
      readonly kind: "billingIssue";
      readonly store: MeGoGoPassManageStore | null;
      /** The store's own page, only when this client may open it directly. */
      readonly manageUrl: string | null;
    }
  | { readonly kind: "cancelled"; readonly endsIso: string | null }
  | {
      readonly kind: "winback";
      readonly endedIso: string;
      readonly benefits: readonly MeBenefitLine[];
    };

export type MeGoGoPassQueryState = "idle" | "loading" | "error" | "ready";

/** Where pressing the card goes. */
export type MeGoGoPassTarget =
  | { readonly kind: "route"; readonly href: typeof ME_V2_FIXED_DESTINATIONS.membership }
  | { readonly kind: "external"; readonly url: string };

type Benefits = NonNullable<GoGoPassSubscriptionStatusResponse["benefits"]>;

/** A lapsed member sees the win-back card for this long after expiry (brief section 2). */
const WINBACK_WINDOW_MS = 30 * 86_400_000;

/*
 * Benefit lines come ONLY from the numbers the billing API returned, through
 * the membership screen's existing catalog templates (#1867). A zero is a
 * benefit the plan does not grant, so it is skipped rather than rendered as
 * "0% boost". The ฿ sits inside the existing translated template because the
 * field itself is THB by contract (`withdrawFeeWaiverCapThb`).
 */
export function buildMeBenefitLines(benefits: Benefits | undefined): MeBenefitLine[] {
  if (!benefits) return [];
  const lines: MeBenefitLine[] = [];
  if (benefits.withdrawFeeWaiversPerMonth > 0 && benefits.withdrawFeeWaiverCapThb > 0) {
    lines.push({
      template: "Up to ฿{cap} off {count} withdrawals each membership month",
      values: {
        cap: String(benefits.withdrawFeeWaiverCapThb),
        count: String(benefits.withdrawFeeWaiversPerMonth),
      },
    });
  }
  if (benefits.questBoostPercent > 0) {
    lines.push({
      template: "{percent}% boost for GoGoQuest",
      values: { percent: String(benefits.questBoostPercent) },
    });
  }
  if (benefits.ratingBoostPercent > 0) {
    lines.push({
      template: "{percent}% boost for My Rating Score",
      values: { percent: String(benefits.ratingBoostPercent) },
    });
  }
  return lines;
}

function isValidDate(value: string | undefined): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** Runtime OS to billing platform; anything else never gets a direct store link. */
export function toGoGoPassClientPlatform(os: string): GoGoPassClientPlatform | null {
  return os === "ios" || os === "android" || os === "web" ? os : null;
}

/*
 * A purchase can start from the card only when the server admits it. The
 * real reason is `admissionReason`; an older server sends only the frozen
 * legacy `purchaseBlockedReason`, which is still a block. With no reason the
 * enrollment must be explicitly open, so a missing field fails closed.
 * `terms_required` is the one blocker the paywall itself resolves (terms
 * re-acceptance), so it still leads there. Everything else, including
 * `not_in_region`, hides the card rather than open a dead end.
 */
function canOfferGoGoPass(status: GoGoPassSubscriptionStatusResponse): boolean {
  const reason = status.admissionReason ?? status.purchaseBlockedReason;
  if (reason === undefined) return status.enrollment?.enrollmentOpen === true;
  return reason === "terms_required";
}

/*
 * "Fix payment" goes straight to the store's page only when this client is
 * on that store: an App Store subscription from iOS, a Play subscription from
 * Android, a Web Billing subscription from the web. A native app never links
 * out to the web page (no steering); every other case uses the manage view,
 * which explains where the subscription lives.
 */
function directManageUrl(
  status: GoGoPassSubscriptionStatusResponse,
  platform: GoGoPassClientPlatform | null,
): string | null {
  if (!platform || !isSafeGoGoPassManagementUrl(status.managementUrl)) return null;
  const scope = resolveGoGoPassPlanChangeScope(status.store, platform);
  const direct = scope === "this_store" || (scope === "web" && platform === "web");
  return direct ? status.managementUrl.trim() : null;
}

function manageStore(store: string | undefined): MeGoGoPassManageStore | null {
  const kind = normalizeGoGoPassStore(store);
  return kind === "app_store" || kind === "play_store" || kind === "web" ? kind : null;
}

function resolveMemberView(
  status: GoGoPassSubscriptionStatusResponse,
  platform: GoGoPassClientPlatform | null,
): MeGoGoPassView {
  const periodEnd = isValidDate(status.currentPeriodEnd) ? status.currentPeriodEnd : null;
  if (status.billingIssue === true) {
    return {
      kind: "billingIssue",
      store: manageStore(status.store),
      manageUrl: directManageUrl(status, platform),
    };
  }
  if (status.willRenew === false) return { kind: "cancelled", endsIso: periodEnd };
  // Trial benefits follow the server's trial policy, which the generic
  // benefits summary does not describe, so the trial card lists none.
  if (status.periodType === "trial") return { kind: "trial", endsIso: periodEnd };
  const pendingChangeIso =
    status.planChange?.pendingProductId && isValidDate(status.planChange.effectiveAt)
      ? status.planChange.effectiveAt
      : null;
  return {
    kind: "active",
    benefits:
      status.benefits?.active === true ? buildMeBenefitLines(status.benefits).slice(0, 2) : [],
    renewsIso: status.willRenew === true ? periodEnd : null,
    pendingChangeIso,
  };
}

/**
 * Card state from the GET /customer-billing/gogopass response (brief section 2).
 * Members: billing issue, then cancelled-still-active, then trial, then active.
 * Non-members, only when the server admits a purchase: win-back for 30 days
 * after an expiry, otherwise the promo. Anything else is hidden: flag or
 * visibility off, fixtures mode, billing disabled, not in region, or closed.
 * Never a price (the store owns it), a trial promise (the store decides
 * eligibility), a tier or an XP bar.
 *
 * `visible`: the build may show GoGoPass at all (flag on, outside LINE).
 * `offerVisible` (default true): the market's app-chrome gate lets the OFFER
 * show. A rollback turns it off (brief section 10); that hides the promo and
 * win-back only, never a paying member's card or its billing-issue warning.
 * While it is off, loading and error hide too: the reader may not be a
 * member, so no skeleton or retry card flashes for nothing.
 */
export function resolveMeGoGoPassView(input: {
  readonly visible: boolean;
  readonly offerVisible?: boolean;
  readonly state: MeGoGoPassQueryState;
  readonly data: GoGoPassSubscriptionStatusResponse | null;
  readonly platform: GoGoPassClientPlatform | null;
  readonly now: number;
}): MeGoGoPassView {
  const offerVisible = input.offerVisible !== false;
  if (!input.visible || input.state === "idle") return { kind: "hidden" };
  if (input.state === "loading") return offerVisible ? { kind: "loading" } : { kind: "hidden" };
  if (input.state === "error") return offerVisible ? { kind: "error" } : { kind: "hidden" };
  const status = input.data;
  if (!status || !status.enabled) return { kind: "hidden" };
  if (status.isActive === true) return resolveMemberView(status, input.platform);
  if (!offerVisible || !canOfferGoGoPass(status)) return { kind: "hidden" };
  const endedIso =
    status.status === "expired" && isValidDate(status.currentPeriodEnd)
      ? status.currentPeriodEnd
      : null;
  const sinceEnd = endedIso ? input.now - Date.parse(endedIso) : Number.NaN;
  if (endedIso && sinceEnd >= 0 && sinceEnd <= WINBACK_WINDOW_MS) {
    return {
      kind: "winback",
      endedIso,
      benefits: buildMeBenefitLines(status.benefits).slice(0, 1),
    };
  }
  return { kind: "promo", benefits: buildMeBenefitLines(status.benefits).slice(0, 1) };
}

/**
 * Where the card goes: the store's own page for a billing issue this client
 * can fix directly, otherwise /membership (paywall for non-members, manage
 * view for members). Loading holds the card's place. Hidden and error: none.
 */
export function resolveMeGoGoPassTarget(view: MeGoGoPassView): MeGoGoPassTarget | null {
  if (view.kind === "hidden" || view.kind === "error") return null;
  if (view.kind === "billingIssue" && view.manageUrl) {
    return { kind: "external", url: view.manageUrl };
  }
  return { kind: "route", href: ME_V2_FIXED_DESTINATIONS.membership };
}

/**
 * Whether the card itself opens /membership (or holds its place loading).
 * When it does not, the GoGoPass row stays so the destination never vanishes.
 */
export function isMeGoGoPassCardNavigable(view: MeGoGoPassView): boolean {
  return resolveMeGoGoPassTarget(view)?.kind === "route";
}

/*
 * Premium membership surface: deep brand green with a gold status pill
 * (research: Gojek PLUS + Grab VIP). White text on the light start stop
 * measures ~7.9:1; me-v2-model.test.ts checks every pair.
 */
export function meGoGoPassSurface(colors: Pick<ThemeColors, "isDark">) {
  return {
    gradient: colors.isDark
      ? ([
          ["0", "#0D3D32"],
          ["1", "#06221B"],
        ] as const)
      : ([
          ["0", "#005D46"],
          ["1", "#003D2E"],
        ] as const),
    text: "#FFFFFF",
    textSoft: "rgba(255, 255, 255, 0.8)",
    gold: "#F5C542",
    onGold: "#3A2A00",
    bubble: "rgba(255, 255, 255, 0.1)",
    sheen: "rgba(255, 255, 255, 0.14)",
  };
}
