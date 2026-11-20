/**
 * Profile/account section navigation helpers — the Expo port of the web's
 * `src/lib/navigation/profileIntegratedShell.ts` + `src/components/layouts/profileSectionSubNav.ts`.
 *
 * These drive the desktop profile sidebar (`DesktopProfileRail`): which routes
 * render it, and which menu item / accordion sub-item is highlighted as active.
 * Pure functions so they can be unit-tested and reused by the shell + the rail.
 */

type ProfileMenuItemLike = {
  href: string;
  activePrefix?: string;
  // #1344 — a grouped row (GoGoCash Terms and Conditions) must highlight while
  // the user is on ANY of its children, which one prefix cannot express.
  activePrefixes?: readonly string[];
  external?: boolean;
};

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Authenticated profile-section routes that should render the desktop sidebar.
 * Mirrors the web `isIntegratedProfileShellPath` set — note it deliberately
 * EXCLUDES the public `/privacy-notice` page and external links (those are
 * destinations in the menu, not members of the section).
 */
const PROFILE_SECTION_PREFIXES = [
  "/profile",
  "/referral",
  "/wallet",
  "/gototrack",
  "/withdraw",
  "/method",
  "/membership",
  "/missing-orders",
  "/activity",
  "/favorite",
  "/quest/history",
  "/age-verification",
  "/privacy-center",
  "/credit-score",
  "/language",
  "/subscription",
  "/pricing",
  "/billing",
  // FAQs renders the desktop rail so its accordion submenu is visible where
  // the answers are — a submenu that only exists on other pages is a launcher,
  // not navigation.
  "/faqs",
] as const;

export function isProfileSectionPath(pathname: string | null | undefined): boolean {
  if (!pathname) {
    return false;
  }

  return PROFILE_SECTION_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix));
}

/**
 * True anywhere inside the profile settings hub — used to keep the parent
 * "Profile" row highlighted (and its accordion open) across its sub-routes.
 */
export function isProfileSectionHubActive(pathname: string | null | undefined): boolean {
  if (!pathname) {
    return false;
  }

  return (
    matchesPrefix(pathname, "/profile") ||
    matchesPrefix(pathname, "/credit-score") ||
    matchesPrefix(pathname, "/method") ||
    matchesPrefix(pathname, "/language")
  );
}

/**
 * Active state for a single Profile-accordion sub-item. "Personal Information"
 * (`/profile/info`) covers the profile hub EXCEPT the routes that have their own
 * sub-item (My Rating Score / Withdraw Methods / Account Setting).
 */
export function isProfileSubNavItemActive(pathname: string, href: string): boolean {
  if (href === "/profile/info") {
    if (
      matchesPrefix(pathname, "/method") ||
      matchesPrefix(pathname, "/language") ||
      matchesPrefix(pathname, "/credit-score") ||
      matchesPrefix(pathname, "/profile/mycashback")
    ) {
      return false;
    }

    return matchesPrefix(pathname, "/profile");
  }

  if (href === "/profile/mycashback") {
    return matchesPrefix(pathname, "/profile/mycashback");
  }

  if (href === "/credit-score") {
    return matchesPrefix(pathname, "/credit-score");
  }

  if (href === "/method") {
    return matchesPrefix(pathname, "/method");
  }

  if (href === "/language") {
    return matchesPrefix(pathname, "/language");
  }

  return false;
}

/** Keep the Profile accordion expanded whenever the user is inside the hub. */
export function shouldAutoExpandProfileSubNav(pathname: string | null | undefined): boolean {
  return isProfileSectionHubActive(pathname);
}

/** True anywhere inside GoGoTrack — keeps the accordion open and parent row highlighted. */
export function isGoGoTrackSectionHubActive(pathname: string | null | undefined): boolean {
  if (!pathname) {
    return false;
  }

  return matchesPrefix(pathname, "/gototrack");
}

/** Active state for a GoGoTrack accordion sub-item. Overview matches only the hub route. */
export function isGoGoTrackSubNavItemActive(pathname: string, href: string): boolean {
  if (href === "/gototrack") {
    return pathname === "/gototrack" || pathname === "/gototrack/";
  }

  return matchesPrefix(pathname, href);
}

/** Keep the GoGoTrack accordion expanded whenever the user is on a GoGoTrack route. */
export function shouldAutoExpandGoGoTrackSubNav(pathname: string | null | undefined): boolean {
  return isGoGoTrackSectionHubActive(pathname);
}

/**
 * FAQs rail accordion (same submenu pattern as Profile): one sub-item per
 * FAQ group, addressed by ?section=. The page drops unknown sections to its
 * top rather than stranding the member, so parsing is total but nullable.
 */
export type FaqsSectionId = "cashback" | "referral" | "membership";

const FAQS_SECTION_IDS: readonly FaqsSectionId[] = [
  "cashback",
  "referral",
  "membership",
];

export function parseFaqsSectionParam(param: unknown): FaqsSectionId | null {
  const first = Array.isArray(param) ? param[0] : param;
  if (typeof first !== "string") {
    return null;
  }
  return (FAQS_SECTION_IDS as readonly string[]).includes(first)
    ? (first as FaqsSectionId)
    : null;
}

export function buildFaqsSectionHref(section: FaqsSectionId): string {
  return `/faqs?section=${section}`;
}

/** Keep the FAQs accordion expanded whenever the user is on /faqs. */
export function shouldAutoExpandFaqsSubNav(
  pathname: string | null | undefined,
): boolean {
  if (!pathname) {
    return false;
  }
  return matchesPrefix(pathname.split("?")[0]!, "/faqs");
}

/**
 * Active state for an FAQs sub-item: on /faqs AND the selected section.
 * A bare /faqs (no section) highlights nothing — the page top belongs to no
 * single group.
 */
export function isFaqsSubNavItemActive(
  pathname: string | null | undefined,
  section: FaqsSectionId | null,
  href: string,
): boolean {
  if (!pathname || !section) {
    return false;
  }
  return (
    matchesPrefix(pathname.split("?")[0]!, "/faqs") &&
    href === buildFaqsSectionHref(section)
  );
}

/** Active state for a top-level rail menu item (Profile row uses the hub check). */
export function isProfileMenuItemActive(
  item: ProfileMenuItemLike,
  pathname: string | null | undefined
): boolean {
  if (item.external || !pathname) {
    return false;
  }

  if (item.activePrefixes?.length) {
    return item.activePrefixes.some((prefix) => matchesPrefix(pathname, prefix));
  }

  const prefix = item.activePrefix ?? item.href;

  if (prefix === "/profile") {
    return isProfileSectionHubActive(pathname);
  }

  return matchesPrefix(pathname, prefix);
}
