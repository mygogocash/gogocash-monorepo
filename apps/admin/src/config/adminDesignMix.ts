// Admin design mix: the per-page flag for the October 2026 admin redesign
// (epic #3506; Page 1, the new frame, is #3508). Same shape as the customer
// app's design mix (apps/app/src/design/designMix.ts): the old admin is the
// base and the redesign is borrowed piece by piece. NEXT_PUBLIC_ADMIN_DESIGN_MIX
// is "all" or a comma list of pieces; whitespace and case are tolerated and
// unknown names are ignored.
//
// Unlike the app, the mix FAILS CLOSED, like NEXT_PUBLIC_ENABLE_WEBMCP: unset,
// empty or "none" turns nothing on, and "none" wins over anything listed with
// it. Every lane stays on the old design until the owner turns a piece on.
//
// NEXT_PUBLIC_* is inlined at build time, so the accessor below reads the env
// as a DIRECT static property (see the note in ./featureFlags.ts). The
// Dockerfile declares the ARG, or Railway's value never reaches the build.

// One piece per redesigned page, registered together so the page builds never
// collide on this list. A page piece is meant to run inside the frame; turning
// one on without "frame" works, but mixes the two designs.
export const ADMIN_DESIGN_MIX_PIECES = [
  "frame", // Page 1, #3508
  "withdraw", // Page 2, #3509
  "member", // Page 3, #3510
  "rewards", // Page 4, #3511
  "missing", // Page 5, #3512
  "brands", // Page 6, #3513
  // Page 6's Create brand, Group links and Pending review (#3513), on their
  // own piece so the Brands production switch keeps them classic (#5485).
  "create-brand",
  "dashboard", // tab 7, Platform dashboard
  "fee", // tab 8, Fee structure
  // Admin redesign v2 (#4393): every other page of the 28 Oct canvas,
  // registered once by #4357 so page tickets never edit this list. Each page
  // ticket wires its own piece in its route; an unwired piece does nothing.
  // The menu (page 9) folds into "frame" (#4354).
  "merge",
  "executive-overview",
  "platform-activity",
  "customer-inbox",
  "referral-payouts",
  "contested",
  "cash-flow",
  "transactions",
  "held",
  "untagged",
  "rejection-notes",
  "conversions",
  "created-conversions",
  "refresh",
  "linked-records",
  // Conversions pages with no canvas board (#3108 slice 3), built from the
  // guide so the Conversions section can switch on whole (Dec 2026).
  "unclaimed",
  "coupon-insight",
  // Conversions pages drawn on the leftover-pages review canvas (approved
  // 3 Dec 2026), so the Conversions section can switch on whole.
  "shop-orders-watch",
  "test-orders",
  "add-conversion",
  "mycashback-users",
  "credit-score",
  "membership",
  "subscription",
  "gogopass",
  "product-access",
  "no-offer-brands",
  "top-brands",
  "landing-rails",
  "category",
  "discover",
  "search-rules",
  "commission",
  "program-rules",
  "terms",
  "marketplace-shops",
  "tracking-links",
  "stuck-links",
  "tracking-liveness",
  "bulk-attach",
  "referral-program",
  "referral-offer",
  "invite-funnel",
  "invite-claims",
  "coupons",
  "fee-coupons",
  "campaigns",
  "flash-sale",
  "home-banner",
  "page-banners",
  "popups",
  "popup-status",
  "floating-widget",
  "quest-home",
  "quest-list",
  "create-quest",
  "edit-quest",
  "quest-tasks",
  "quest-winners",
  "rank-prizes",
  "give-points",
  "sponsors",
  "store-overview",
  "store-banners",
  "store-shops",
  "store-products",
  "store-inventory",
  "store-orders",
  "markets",
  "sign-in-options",
  "legal",
  "feature-status",
  "partner-apps",
  "admin-users",
  "roles",
  "alert-routing",
  "transactional-emails",
  "admin-guide",
  "auth",
  "errors",
  "account",
  // Not a page: the customer app's motion the admin did not have yet (the owner's
  // review, 6 Dec 2026): totals that count up, summary frames that rise in
  // once, a done tick, a Live pulse, and page changes on the kit's timing.
  "motion-extras",
  // The founder's request (10 Dec 2026), that each big section open on its own
  // dashboard for a quick management review: the Money and Inbox overviews,
  // each the first line of its section, and a desktop rail pick that opens
  // the section's first page as well as its menu.
  "section-overview",
  // Not a page: classic pages inside the frame take the GoGoCash palette,
  // face and corners through a token bridge, so the frame and the page body
  // read as one product (src/redesign/classicSkin.ts). Needs "frame".
  "classic-skin",
  // Not a page: the Loopo look (Fronk, 12 Dec 2026). The frame and every
  // kit page take Loopo's neutrals, corners, card shadows and Geist face
  // through the ggc tokens, with GoGoCash green kept as the accent
  // (src/redesign/loopoTheme.ts). Needs "frame".
  "loopo",
] as const;

export type AdminDesignMixPiece = (typeof ADMIN_DESIGN_MIX_PIECES)[number];

const KNOWN_PIECES: ReadonlySet<string> = new Set(ADMIN_DESIGN_MIX_PIECES);

export function resolveAdminDesignMix(
  value: string | undefined,
): ReadonlySet<AdminDesignMixPiece> {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (names.length === 0 || names.includes("none")) return new Set();
  if (names.includes("all")) return new Set(ADMIN_DESIGN_MIX_PIECES);
  return new Set(
    names.filter((name): name is AdminDesignMixPiece => KNOWN_PIECES.has(name)),
  );
}

export function isAdminDesignMixOn(piece: AdminDesignMixPiece): boolean {
  return resolveAdminDesignMix(process.env.NEXT_PUBLIC_ADMIN_DESIGN_MIX).has(
    piece,
  );
}

/**
 * True only when the piece is listed by name, not through "all". For a page
 * whose redesign does not yet cover everything its classic page does (Edit
 * quest: no future revisions or backup-brand switching), so a build with
 * "all", such as preview, keeps the classic page (#7484 and #7489 reviews).
 */
export function isAdminDesignMixNamed(piece: AdminDesignMixPiece): boolean {
  const names = (process.env.NEXT_PUBLIC_ADMIN_DESIGN_MIX ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase());
  return !names.includes("none") && names.includes(piece);
}
