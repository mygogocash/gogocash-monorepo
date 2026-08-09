/**
 * Single source of truth for the admin migration.
 *
 * Every screen in the web admin, its risk band, and whether the native app has
 * a working port. Three separate mechanisms read this rather than each keeping
 * its own list, because three drifting lists is how a money-path screen gets
 * cut over by accident:
 *
 *   Phase 3  progress is countable instead of asserted
 *   Phase 4  resolveScreenTarget() decides native vs web per screen, which is
 *            what makes "both apps addressable" enforceable rather than a note
 *   Phase 5  canDecommissionWebAdmin() refuses while anything is unported
 */

export type RiskBand = "read-only" | "catalog" | "money-path";

/**
 * `blocked` is NOT a slower `pending`.
 *
 * Pending means nobody has done the work yet. Blocked means the work cannot
 * honestly be done — the web screen renders fabricated data, so a "port" would
 * ship fiction to a phone and count it as migration progress. Collapsing the
 * two would let effort estimates and the Phase 5 gate treat "someone needs a
 * day" and "this needs an API that does not exist" as the same thing.
 */
export type PortStatus = "ported" | "pending" | "blocked";

export type ScreenEntry = {
  /** Web admin route path, the identity used by the fallback proxy. */
  route: string;
  band: RiskBand;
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
    status: "blocked",
    blockedReason:
      "Hard-requires image upload, so a port without a media picker is a form that always fails its own validation. BrandFirstCreateForm refuses without a canonical square logo ('Upload the canonical square logo. It will be stored in R2.'); QuestTable refuses without all four Quest banner assets (QUEST_REVISION_MEDIA_REQUIRED). Both upload multipart to R2. This is NOT the mobile-mutation decision, which is settled — it is a separate call about adding expo-image-picker to the admin app: a native module, camera and photo-library permissions on an operator device, and a native-change boundary that ends OTA delivery for this app. Unblock by deciding whether the admin app may pick and upload media.",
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
    // Ported WITHOUT the inactive-slots section: that half derives from
    // apps/admin/src/lib/bannerSlotStatus.ts (221 lines, admin-local) and
    // copying it would fork the derivation that decides whether a slot is live.
    // Sharing it is a separate change.
  },
  { route: "/quest", band: "catalog", status: "ported" },
  {
    route: "/quest/create",
    band: "catalog",
    status: "blocked",
    blockedReason:
      "Hard-requires image upload, so a port without a media picker is a form that always fails its own validation. BrandFirstCreateForm refuses without a canonical square logo ('Upload the canonical square logo. It will be stored in R2.'); QuestTable refuses without all four Quest banner assets (QUEST_REVISION_MEDIA_REQUIRED). Both upload multipart to R2. This is NOT the mobile-mutation decision, which is settled — it is a separate call about adding expo-image-picker to the admin app: a native module, camera and photo-library permissions on an operator device, and a native-change boundary that ends OTA delivery for this app. Unblock by deciding whether the admin app may pick and upload media.",
  },
  {
    route: "/quest/[questId]/edit",
    band: "catalog",
    status: "blocked",
    blockedReason:
      "Hard-requires image upload, so a port without a media picker is a form that always fails its own validation. BrandFirstCreateForm refuses without a canonical square logo ('Upload the canonical square logo. It will be stored in R2.'); QuestTable refuses without all four Quest banner assets (QUEST_REVISION_MEDIA_REQUIRED). Both upload multipart to R2. This is NOT the mobile-mutation decision, which is settled — it is a separate call about adding expo-image-picker to the admin app: a native module, camera and photo-library permissions on an operator device, and a native-change boundary that ends OTA delivery for this app. Unblock by deciding whether the admin app may pick and upload media.",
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
    status: "ported",
    // Ported NARROWER than the web screen, on purpose. Cashback approve/reject
    // is here; manual mark-paid and profile editing are not. Mark-paid needs a
    // 66-character on-chain txHash, and a hand-transcribed hash is what someone
    // later reconciles against the chain. See cashbackRequestApi.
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
    status: "blocked",
    blockedReason:
      "The WEB screen is wired to a mock and reports success without creating anything. AddConversionForm POSTs to /api/mock/admin/add-conversion — the Next route handler in apps/admin/src/app/api/mock/[...path]/route.ts — which builds a fake conversion object and returns ok, after which the form alerts 'Conversion added successfully.' The path is hardcoded, not conditional on a mock-mode flag, and the handler has no environment gate, so this is the behaviour in production. There is no POST /admin/add-conversion on the API to port against; the nearest real routes are involve's conversion/:offer_id and conversion-all, which are a different operation. Porting this would replicate a money-path screen that lies. Unblock by deciding what the real endpoint is, or by deleting the screen.",
  },
  { route: "/points", band: "money-path", status: "ported" },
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
  options: { parallelRunApproved?: ReadonlySet<string> } = {},
): ScreenTarget {
  const entry = SCREEN_REGISTRY.find((candidate) => candidate.route === route);
  if (!entry) {
    return { target: "web", reason: "route is not in the migration registry" };
  }
  if (entry.status !== "ported") {
    return { target: "web", reason: "screen is not ported yet" };
  }
  if (entry.band === "money-path" && !options.parallelRunApproved?.has(route)) {
    return {
      target: "web",
      reason: "money-path screens require an explicit parallel-run approval",
    };
  }
  return { target: "native" };
}

// ── Phase 5: decommission ───────────────────────────────────────────────────

export type DecommissionVerdict =
  | { canDecommission: true }
  | { canDecommission: false; blockedBy: readonly string[] };

/**
 * Whether the Next.js admin may be retired.
 *
 * Fails closed and lists every blocker rather than returning a bare false, so
 * the answer to "what is left" is the same artifact as the gate itself.
 */
export function canDecommissionWebAdmin(
  registry: readonly ScreenEntry[] = SCREEN_REGISTRY,
): DecommissionVerdict {
  // `blocked` counts here exactly as `pending` does: the web admin cannot be
  // retired while a screen only exists there, whatever the reason.
  const blockedBy = registry
    .filter((entry) => entry.status !== "ported")
    .map((entry) => entry.route);
  return blockedBy.length === 0
    ? { canDecommission: true }
    : { canDecommission: false, blockedBy };
}
