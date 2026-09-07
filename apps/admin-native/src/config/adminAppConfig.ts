import { PRODUCTION_ORIGINS } from "@gogocash/contracts";

/**
 * Runtime config. Staging is the default on purpose: this app is dark, and a
 * build that silently pointed at production would be the worst kind of default.
 */
/*
 * THERE IS NO `dev` LANE, AND THAT IS DELIBERATE.
 *
 * Railway hosts exactly two deployments: preview and production. `dev` was a
 * naming fiction on top of them. It pointed `api` at api-beta.gogocash.co,
 * which packages/contracts lists in LEGACY_PRODUCTION_ORIGINS and which
 * fingerprints identically to api.gogocash.co on /offer/deployment-proof — so
 * the lane whose whole purpose was "not production" resolved to production.
 * Its `admin` host, admin.dev.gogocash.co, was a dangling CNAME serving
 * nothing. Deleting the lane is the fix; re-adding it re-adds the collision.
 */
const ENVIRONMENT_ORIGINS = {
  staging: {
    api: "https://api-staging.gogocash.co",
    admin: "https://admin-staging.gogocash.co",
  },
  // The lane `promote.sh` actually walks: main -> preview -> production. It is
  // NOT a rename of staging; both exist, on different hosts. Omitting it left
  // no admissible value for a hosted preview build — `preview` threw as an
  // unsupported environment and `staging` threw on the origin mismatch — and
  // because this table is read lazily, that surfaced only after sign-in rather
  // than at boot.
  preview: {
    api: "https://api-preview.gogocash.co",
    admin: "https://admin-preview.gogocash.co",
  },
  production: {
    api: PRODUCTION_ORIGINS.api,
    admin: PRODUCTION_ORIGINS.admin,
  },
} as const;

type AdminAppEnvironment = keyof typeof ENVIRONMENT_ORIGINS;
type PublicEnvironment = Record<string, string | undefined>;

// Expo's production transform only inlines direct process.env.EXPO_PUBLIC_*
// member expressions. Keep this object literal static; passing process.env
// itself would leave the reads unresolved in a native bundle.
const DEFAULT_PUBLIC_ENVIRONMENT: PublicEnvironment = {
  EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
  EXPO_PUBLIC_ADMIN_WEB_URL: process.env.EXPO_PUBLIC_ADMIN_WEB_URL,
};

const ALLOWED_ADMIN_ORIGINS: ReadonlySet<string> = new Set(
  Object.values(ENVIRONMENT_ORIGINS).map(({ admin }) => admin),
);

/*
 * EXPO_PUBLIC_ADMIN_NATIVE_ENABLED USED TO LIVE HERE, AND WAS REMOVED.
 *
 * It read like a second kill switch beside the API's
 * ADMIN_NATIVE_SESSION_ENABLED, and it was never called by anything. Wiring it
 * up would not have helped: EXPO_PUBLIC_* is inlined by Metro at BUILD time, so
 * on a native binary the value cannot be changed without shipping a new build.
 * A switch that needs an EAS build and a store review is not a switch you can
 * throw during an incident.
 *
 * The API flag is the real one — server-side, exact-string "true", and it 404s
 * both native session routes the moment it is unset. Keeping a decorative
 * second layer is worse than having one, because it reads as defence in depth
 * in a security review.
 */

export function resolveApiBaseUrl(
  env: PublicEnvironment = DEFAULT_PUBLIC_ENVIRONMENT,
): string {
  return resolvePairedOrigin(env, "api", "EXPO_PUBLIC_API_URL");
}

/**
 * The still-live Next.js admin used for deliberate per-screen fallback.
 * Kept separate from the API URL so a profile cannot accidentally cross
 * environments (for example, staging data with the production admin UI).
 */
export function resolveAdminWebBaseUrl(
  env: PublicEnvironment = DEFAULT_PUBLIC_ENVIRONMENT,
): string {
  return resolvePairedOrigin(env, "admin", "EXPO_PUBLIC_ADMIN_WEB_URL");
}

export function resolveAdminWebRouteUrl(
  pathname: string,
  baseUrl: string = resolveAdminWebBaseUrl(),
): string {
  const base = normalizeHttpsOrigin(baseUrl, "web admin origin");
  if (!ALLOWED_ADMIN_ORIGINS.has(base)) {
    throw new Error("The web admin origin is not an approved GoGoCash origin.");
  }

  // Remove every leading slash before joining. `new URL("//evil", base)` would
  // treat the route as a protocol-relative host and escape the configured
  // environment; string joining keeps it an internal admin path.
  const internalPath = pathname.trim().replace(/^\/+/, "");
  return internalPath ? `${base}/${internalPath}` : base;
}

function resolvePairedOrigin(
  env: PublicEnvironment,
  kind: "api" | "admin",
  variableName: "EXPO_PUBLIC_API_URL" | "EXPO_PUBLIC_ADMIN_WEB_URL",
): string {
  const environment = resolveEnvironment(env.EXPO_PUBLIC_APP_ENV);
  const expected = ENVIRONMENT_ORIGINS[environment][kind];
  const configured = env[variableName]?.trim();
  if (!configured) return expected;

  const normalized = normalizeHttpsOrigin(configured, variableName);
  if (normalized !== expected) {
    throw new Error(
      `${variableName} must match EXPO_PUBLIC_APP_ENV=${environment}.`,
    );
  }
  return normalized;
}

function resolveEnvironment(raw: string | undefined): AdminAppEnvironment {
  const environment = raw?.trim() || "staging";
  if (!Object.hasOwn(ENVIRONMENT_ORIGINS, environment)) {
    throw new Error(`Unsupported EXPO_PUBLIC_APP_ENV: ${environment}.`);
  }
  return environment as AdminAppEnvironment;
}

function normalizeHttpsOrigin(raw: string, label: string): string {
  const withoutRootSlashes = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(withoutRootSlashes);
  } catch {
    throw new Error(`${label} must be an absolute HTTPS origin.`);
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error(`${label} must be an exact HTTPS origin.`);
  }
  return parsed.origin;
}
