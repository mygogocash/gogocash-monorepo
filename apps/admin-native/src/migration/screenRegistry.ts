/**
 * Single source of truth for the admin migration.
 *
 * Every screen in the web admin, its risk band, and whether the native app has
 * parity sufficient for runtime serving. Three separate mechanisms read this
 * rather than each keeping its own list, because three drifting lists is how a
 * money-path screen gets cut over by accident:
 *
 *   Phase 3  progress is countable instead of asserted
 *   Phase 4  resolveScreenTarget() decides native vs web per screen, which is
 *            what makes "both apps addressable" enforceable rather than a note
 *   Phase 5  canDecommissionWebAdmin() refuses until parity AND every
 *            money-path parallel run are complete
 */

import { approvedRoutes } from "./parallelRunApprovals";

export type RiskBand = "read-only" | "catalog" | "money-path";

/**
 * `blocked` is NOT a slower `pending`.
 *
 * Pending means nobody has completed the work yet. Blocked means a known
 * contract, workflow, or evidence dependency prevents honest parity today.
 * Collapsing the two would let effort estimates and the Phase 5 gate treat
 * "someone needs a day" and "the active workflow is not represented" as the
 * same thing.
 */
export type PortStatus = "ported" | "pending" | "blocked";

export type ScreenEntry = {
  /** Web admin route path, the identity used by the fallback proxy. */
  route: string;
  band: RiskBand;
  /**
   * Parity readiness, not mere file existence. A router entrypoint can exist
   * and still be blocked here so the central runtime gate renders web fallback.
   */
  status: PortStatus;
  /** Required when status is `blocked`: what has to change first. */
  blockedReason?: string;
};

/**
 * Route inventory enumerated from apps/admin/src/app/(admin) on 2026-08-09:
 * 55 product screens, excluding `403` and the (admin) index.
 *
 * The migration plan says 56. That figure was derived by subtraction
 * (76 total - 13 template - 5 auth - 2 error) rather than by counting, and it
 * is one too many. This list is the enumerated truth; a test pins the count so
 * the two cannot drift again silently.
 */
export const SCREEN_REGISTRY: readonly ScreenEntry[] = [
  // ── read-only (13) ────────────────────────────────────────────────────────
  { route: "/partners", band: "read-only", status: "ported" },
  { route: "/activity", band: "read-only", status: "ported" },
  { route: "/users/mycashback", band: "read-only", status: "ported" },
  { route: "/support", band: "read-only", status: "ported" },
  { route: "/gogopass", band: "read-only", status: "ported" },
  { route: "/dashboard", band: "read-only", status: "ported" },
  {
    route: "/executive",
    band: "read-only",
    status: "ported",
    // Ported from REAL endpoints, not from the web screen's 284-line fixture
    // file. The native screen shows only KPIs an endpoint can answer and names
    // the ones that have no source rather than inventing them.
  },
  { route: "/users", band: "read-only", status: "ported" },
  { route: "/admin-users", band: "read-only", status: "ported" },
  // /users-admin was REMOVED from the registry on 2026-08-09, not ported. It
  // was a TailAdmin template leftover — metadata title "Next.js Basic Table |
  // TailAdmin", rendering <ComponentCard> over fixture rows, no product data.
  // It survived the Phase 0.5 template purge only because it sat under
  // (tables)/ rather than (ui-elements)/. Deleted from apps/admin along with
  // ComponentCard, BasicTableOne and SearchTable, which had no other consumers.
  { route: "/roles", band: "read-only", status: "ported" },
  { route: "/profile", band: "read-only", status: "ported" },
  { route: "/partners/[key]", band: "read-only", status: "ported" },
  { route: "/referral", band: "read-only", status: "ported" },
  { route: "/credit-score", band: "read-only", status: "ported" },

  // ── catalog / content (Phase 3) ───────────────────────────────────────────
  { route: "/category", band: "catalog", status: "ported" },
  { route: "/brands", band: "catalog", status: "ported" },
  { route: "/brands/[id]", band: "catalog", status: "ported" },
  {
    route: "/brands/create-brand",
    band: "catalog",
    status: "ported",
    // Was blocked on the media-picker decision; founder approved 2026-08-09.
    // expo-image-picker is now a dependency (native module — the app needs an
    // EAS build, no more OTA-only delivery).
  },
  { route: "/brands/pending/[id]", band: "catalog", status: "ported" },
  { route: "/catalog", band: "catalog", status: "ported" },
  { route: "/catalog/banners", band: "catalog", status: "ported" },
  { route: "/catalog/inventory", band: "catalog", status: "ported" },
  { route: "/catalog/orders", band: "catalog", status: "ported" },
  { route: "/catalog/products", band: "catalog", status: "ported" },
  { route: "/catalog/shops", band: "catalog", status: "ported" },
  { route: "/coupon", band: "catalog", status: "ported" },
  // /coupon/history was REMOVED from the registry on 2026-08-09, not ported:
  // its page.tsx is a bare redirect("/coupon") with no UI. Fourth such entry
  // after /users-admin, /deeplink and /policy.
  { route: "/coupon/[couponId]/insight", band: "catalog", status: "ported" },
  { route: "/banner", band: "catalog", status: "ported" },
  { route: "/banner/all-brand-page", band: "catalog", status: "ported" },
  { route: "/banner/modal-popups", band: "catalog", status: "ported" },
  {
    route: "/banner/popup-history",
    band: "catalog",
    status: "ported",
    // WAS blocked, with the slot-keyed-editor reason copied from the rest of
    // the /banner group. That reason was false here: this page renders status
    // sections, its only buttons refetch, and its only navigation points at a
    // different route. Found by auditing the classifications rather than
    // trusting them.
    //
    // The inactive-slots section is ported too, against the shared derivation
    // in @gogocash/contracts (banner-slot-status.ts) — moved out of the web
    // admin precisely so the two apps cannot disagree about whether a slot is
    // live. It covers the two natively-ported surfaces (home, all-brands);
    // all-shops and product-discovery review stays on the web admin until
    // those surfaces are ported.
  },
  { route: "/quest", band: "catalog", status: "ported" },
  {
    route: "/quest/create",
    band: "catalog",
    status: "blocked",
    blockedReason:
      "The current environment authors quests through the revision workflow, but this native entrypoint only supports direct create and renders an explanation when that path is disabled. It has no revision draft-to-publish flow. Unblock by porting revision creation and publish parity, then completing operator acceptance against the web workflow.",
  },
  {
    route: "/quest/[questId]/edit",
    band: "catalog",
    status: "blocked",
    blockedReason:
      "The native entrypoint updates campaign fields only; the active revision workflow also stages quest tasks and rewards through separate revision steps before publish. That is not parity. Unblock by porting the complete revision edit and publish workflow, then completing operator acceptance against the web workflow.",
  },
  { route: "/discover", band: "catalog", status: "ported" },
  { route: "/search-config", band: "catalog", status: "ported" },
  // /deeplink and /policy were REMOVED from the registry on 2026-08-09, not
  // ported. Neither is a screen: both page.tsx files call redirect() into a
  // /brands tab and render nothing —
  //     /deeplink -> /brands?tab=deeplink
  //     /policy   -> /brands?tab=policy
  // Their UI already ships inside the ported /brands screen, so counting them
  // as separate ports would have inflated progress by two and produced two
  // native screens with nothing to render.
  { route: "/legal", band: "catalog", status: "ported" },

  // ── money path (Phase 4) — migrate last, never without parallel run ───────
  { route: "/withdraw", band: "money-path", status: "ported" },
  {
    route: "/withdraw/[id]",
    band: "money-path",
    status: "blocked",
    blockedReason:
      "The contract now exists — POST /admin/wallets/cashback-request/:conversionId, superadmin-only, scoped to pending Extra cashback rows — and this client already calls it. What still blocks the screen is server-side: AuthAdminGuard refuses every write from a native session with ADMIN_NATIVE_WRITE_NOT_APPROVED until that handler's capability is reviewed into ADMIN_NATIVE_WRITE_APPROVALS and enabled for the environment, so a native approve returns 403 rather than crediting. Unblock by completing a money-path parallel run against the web screen and then recording that approval — the run is the precondition for it, not paperwork afterwards.",
  },
  { route: "/coupon/withdraw-fee", band: "money-path", status: "ported" },
  { route: "/transactions", band: "money-path", status: "ported" },
  // /commission-management was REMOVED on 2026-08-09, not ported: its page.tsx
  // is a bare redirect("/brands?tab=commission"). Fifth redirect stub found in
  // this inventory, after /users-admin, /deeplink, /policy and /coupon/history.
  { route: "/conversion", band: "money-path", status: "ported" },
  {
    route: "/conversion/add",
    band: "money-path",
    status: "ported",
    // Was blocked because the WEB screen posted to a Next.js mock and reported
    // success while creating nothing. POST /admin/add-conversion now exists —
    // superadmin-only, forced `pending`, order-id deduped — so this is a port
    // against a working contract rather than a replica of a broken one.
  },
  {
    route: "/points",
    band: "money-path",
    status: "blocked",
    blockedReason:
      "The contract now exists — POST /point/admin-create-point, superadmin-only, whole-unit amounts, deduped on the grant's own effect — and this client already posts to it. What still blocks the screen is server-side: AuthAdminGuard refuses every write from a native session with ADMIN_NATIVE_WRITE_NOT_APPROVED until that handler's capability is reviewed into ADMIN_NATIVE_WRITE_APPROVALS and enabled for the environment, so a native grant returns 403 rather than crediting points. Unblock by completing a money-path parallel run against the web form and then recording that approval; note the run must cover a REPEAT grant, because an identical second grant is refused with 409 rather than credited unless the client sends a distinct Idempotency-Key.",
  },
  { route: "/reward", band: "money-path", status: "ported" },
  { route: "/fee", band: "money-path", status: "ported" },
  { route: "/membership", band: "money-path", status: "ported" },
  { route: "/subscription", band: "money-path", status: "ported" },
  { route: "/missing-orders", band: "money-path", status: "ported" },
  { route: "/stuck-reservations", band: "money-path", status: "ported" },
];

export function screensInBand(band: RiskBand): readonly ScreenEntry[] {
  return SCREEN_REGISTRY.filter((entry) => entry.band === band);
}

export function migrationProgress(): Record<
  RiskBand,
  { ported: number; total: number }
> {
  const bands: RiskBand[] = ["read-only", "catalog", "money-path"];
  return Object.fromEntries(
    bands.map((band) => {
      const rows = screensInBand(band);
      return [
        band,
        {
          ported: rows.filter((r) => r.status === "ported").length,
          total: rows.length,
        },
      ];
    }),
  ) as Record<RiskBand, { ported: number; total: number }>;
}

// ── Phase 4: parallel run ───────────────────────────────────────────────────

export type ScreenTarget =
  { target: "native" } | { target: "web"; reason: string };

/**
 * Where a route should be served from.
 *
 * A money-path screen NEVER resolves to native on the strength of being ported
 * alone — it also needs its parallel-run acknowledgement. The plan's hard
 * requirement is that both apps stay addressable through Phases 2-4 so an
 * operator can fall back per screen; encoding that here makes it a check rather
 * than a paragraph someone has to remember.
 */
export function resolveScreenTarget(
  route: string,
  options: {
    parallelRunApproved?: ReadonlySet<string>;
    /**
     * Override the registry. Production never passes this; tests use it for
     * fail-closed status properties without mutating the canonical inventory.
     */
    registry?: readonly ScreenEntry[];
  } = {},
): ScreenTarget {
  const registry = options.registry ?? SCREEN_REGISTRY;
  const normalizedRoute = normalizeRoute(route);
  const entry =
    registry.find(
      (candidate) => normalizeRoute(candidate.route) === normalizedRoute,
    ) ??
    registry.find((candidate) =>
      routeMatches(candidate.route, normalizedRoute),
    );
  if (!entry) {
    return { target: "web", reason: "route is not in the migration registry" };
  }
  if (entry.status !== "ported") {
    return {
      target: "web",
      reason: "screen is not parity-ready for native serving",
    };
  }
  if (
    entry.band === "money-path" &&
    !options.parallelRunApproved?.has(entry.route)
  ) {
    return {
      target: "web",
      reason: "money-path screens require an explicit parallel-run approval",
    };
  }
  return { target: "native" };
}

function routeMatches(pattern: string, concreteRoute: string): boolean {
  const normalizedPattern = normalizeRoute(pattern);
  const normalizedConcrete = normalizeRoute(concreteRoute);
  const patternSegments = normalizedPattern.split("/").filter(Boolean);
  const concreteSegments = normalizedConcrete.split("/").filter(Boolean);
  if (patternSegments.length !== concreteSegments.length) return false;

  return patternSegments.every((segment, index) => {
    const dynamic = /^\[[^/]+\]$/.test(segment);
    return dynamic
      ? concreteSegments[index].length > 0
      : segment === concreteSegments[index];
  });
}

function normalizeRoute(route: string): string {
  const withoutQuery = route.split(/[?#]/, 1)[0] || "/";
  const withLeadingSlash = `/${withoutQuery.replace(/^\/+/, "")}`;
  return withLeadingSlash.length > 1
    ? withLeadingSlash.replace(/\/+$/, "")
    : withLeadingSlash;
}

// ── Phase 5: decommission ───────────────────────────────────────────────────

/**
 * A narrow inventory fact: every registered route has an Expo Router file.
 * It says nothing about parity, approvals, acceptance, or deleting the web app.
 */
export function allRoutesHaveNativeEntrypoints(
  registry: readonly ScreenEntry[],
  nativeEntrypoints: ReadonlySet<string>,
): boolean {
  return registry.every((entry) => nativeEntrypoints.has(entry.route));
}

export type DecommissionBlocker = {
  route: string;
  reason: "screen-not-parity-ready" | "money-path-approval-missing";
};

export type DecommissionVerdict =
  | { canDecommission: true }
  | { canDecommission: false; blockedBy: readonly DecommissionBlocker[] };

/**
 * Whether the Next.js admin may be retired.
 *
 * Fails closed and lists every blocker rather than returning a bare false, so
 * the answer to "what is left" is the same artifact as the gate itself.
 */
export function canDecommissionWebAdmin(
  registry: readonly ScreenEntry[] = SCREEN_REGISTRY,
  parallelRunApproved: ReadonlySet<string> = approvedRoutes(),
): DecommissionVerdict {
  const blockedBy: DecommissionBlocker[] = [];
  for (const entry of registry) {
    if (entry.status !== "ported") {
      blockedBy.push({
        route: entry.route,
        reason: "screen-not-parity-ready",
      });
    }
    if (entry.band === "money-path" && !parallelRunApproved.has(entry.route)) {
      blockedBy.push({
        route: entry.route,
        reason: "money-path-approval-missing",
      });
    }
  }
  return blockedBy.length === 0
    ? { canDecommission: true }
    : { canDecommission: false, blockedBy };
}
