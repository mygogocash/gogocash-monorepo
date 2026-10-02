/**
 * Build-time guard for the web export.
 *
 * envDefaults exists so a local `expo start` works with no env file. On a hosted
 * build it is a trap: Railway injects EXPO_PUBLIC_* as Docker build args, and if
 * one is missing the export silently falls back to the STAGING defaults and
 * ships. That is exactly what happened to beta.gogocash.co — it went live with
 * `apiUrl: https://api-staging.gogocash.co`, so every request was cross-origin
 * and the home page rendered empty.
 *
 * A hosted build must therefore state its own URLs. Missing or staging-pointing
 * values fail the build instead of producing a broken bundle.
 */
/** Set by the Railway/Docker web build; absent for a local export. */
export const HOSTED_BUILD_ENV_NAME = "EXPO_PUBLIC_WEB_BUILD_HOSTED";

const STAGING_DEFAULT_API_URL = "https://api-staging.gogocash.co";
const STAGING_DEFAULT_FRONTEND_URL = "https://app-staging.gogocash.co";
const LEGACY_PRODUCTION_OUTPUT_HOSTS = new Set([
  "beta.gogocash.co",
  "api-beta.gogocash.co",
  "admin-beta.gogocash.co",
]);

/**
 * The one place that says which API host belongs to which front-end host.
 *
 * The original guard only asked "is the frontend non-staging while the API is
 * staging?". That misses the promote-time failure it was written for: if BOTH
 * URLs carry staging values on the PRODUCTION service, the frontend reads as
 * staging, the check short-circuits, and a staging-wired bundle ships to
 * beta.gogocash.co. Pairing every known front-end with its required API makes
 * the check symmetric — any mismatch fails, in either direction.
 */
const ENVIRONMENT_PAIRS = [
  {
    appEnv: "staging",
    frontendHost: "preview.gogocash.co",
    apiHost: "api-preview.gogocash.co",
  },
  {
    appEnv: "staging",
    frontendHost: "app-staging.gogocash.co",
    apiHost: "api-staging.gogocash.co",
  },
  {
    appEnv: "production",
    frontendHost: "app.gogocash.co",
    apiHost: "api.gogocash.co",
  },
  // Path B readiness: Expo on apex (only after marketing landing relocates)
  {
    appEnv: "production",
    frontendHost: "gogocash.co",
    apiHost: "api.gogocash.co",
  },
];

function host(value) {
  try {
    return new URL(value).host;
  } catch {
    return "";
  }
}

/** The pairing row for a front-end host, or null when the host is unknown. */
function environmentPairForFrontend(frontendUrl) {
  const h = host(frontendUrl);
  return ENVIRONMENT_PAIRS.find((pair) => pair.frontendHost === h) ?? null;
}

/**
 * Which committed Digital Asset Links file this export publishes (#2994):
 * "production" or "staging". Anything else THROWS, unlike the APP_ENV label
 * check below, which only warns.
 *
 * Wallets and Android App Links trust whatever certificate this file lists, so
 * a wrong choice is a security fault rather than a cosmetic one: the staging
 * file also trusts the Play upload key, which can sign APKs from CI. Neither
 * input is trusted alone. env.ts records a deploy that forgot
 * EXPO_PUBLIC_APP_ENV, and a FRONTEND_URL typo is just as easy. So both must be
 * set, and both must name the same environment through ENVIRONMENT_PAIRS (the
 * same host table the hosted-build guard uses). The table includes the
 * gogocash.co apex, which is the FRONTEND_URL the live production build uses.
 * Unknown hosts (www, beta, localhost, a port, plain http) fail.
 */
export function resolveAssetLinksEnvironment({ appEnv, frontendUrl } = {}) {
  const env = String(appEnv ?? "")
    .trim()
    .toLowerCase();
  const url = String(frontendUrl ?? "").trim();
  const fail = (reason) => {
    throw new Error(
      `Refusing to choose /.well-known/assetlinks.json: ${reason} ` +
        `(EXPO_PUBLIC_APP_ENV=${JSON.stringify(appEnv ?? null)}, ` +
        `EXPO_PUBLIC_FRONTEND_URL=${JSON.stringify(frontendUrl ?? null)}). ` +
        `A production host gets only the production file; set both vars to a known pair.`,
    );
  };

  if (env !== "production" && env !== "staging") {
    fail('EXPO_PUBLIC_APP_ENV must be "production" or "staging"');
  }
  let protocol = "";
  try {
    protocol = new URL(url).protocol;
  } catch {
    fail("EXPO_PUBLIC_FRONTEND_URL is missing or not a URL");
  }
  if (protocol !== "https:") {
    fail("EXPO_PUBLIC_FRONTEND_URL must be an https URL");
  }
  const pair = environmentPairForFrontend(url);
  if (!pair) {
    fail(`${host(url)} is not a known web front-end host`);
  }
  if (pair.appEnv !== env) {
    fail(
      `${pair.frontendHost} is a ${pair.appEnv} host but APP_ENV says ${env}`,
    );
  }
  return pair.appEnv;
}

/**
 * Returns the reasons this env would produce a broken hosted bundle. Empty means
 * it is safe to export.
 */
export function findWebExportEnvProblems(env) {
  const problems = [];
  const apiUrl = env.EXPO_PUBLIC_API_URL?.trim() ?? "";
  const frontendUrl = env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "";
  const appEnv = env.EXPO_PUBLIC_APP_ENV?.trim().toLowerCase() ?? "";
  const destinationPair = environmentPairForFrontend(frontendUrl);
  const legacyOutputHosts = [host(apiUrl), host(frontendUrl)].filter((value) =>
    LEGACY_PRODUCTION_OUTPUT_HOSTS.has(value),
  );

  if (legacyOutputHosts.length > 0) {
    problems.push(
      `Legacy beta hosts are inbound compatibility aliases only and cannot be emitted by a hosted build: ` +
        `${[...new Set(legacyOutputHosts)].join(", ")}. Use api.gogocash.co and app.gogocash.co.`,
    );
  }

  if (!apiUrl) {
    problems.push(
      "EXPO_PUBLIC_API_URL is not set — the export would fall back to the built-in default.",
    );
  }

  if (!frontendUrl) {
    problems.push(
      "EXPO_PUBLIC_FRONTEND_URL is not set — the export would fall back to the built-in default.",
    );
  }

  // A frontend that is not staging must not talk to the staging API. This is the
  // exact shape of the beta outage: frontendUrl beta, apiUrl staging.
  const frontendIsStaging =
    !frontendUrl || host(frontendUrl) === host(STAGING_DEFAULT_FRONTEND_URL);

  if (
    apiUrl &&
    !frontendIsStaging &&
    host(apiUrl) === host(STAGING_DEFAULT_API_URL)
  ) {
    problems.push(
      `EXPO_PUBLIC_FRONTEND_URL is ${frontendUrl} but EXPO_PUBLIC_API_URL is the staging API ` +
        `(${apiUrl}) — every request would be cross-origin and the app would render empty.`,
    );
  }

  // Symmetric pairing check. Catches the case the rule above cannot see: a
  // PRODUCTION service carrying staging values in BOTH URLs, which is how a
  // promote can keep shipping a staging-wired bundle to beta.gogocash.co.
  const pair = environmentPairForFrontend(frontendUrl);
  if (pair && apiUrl && host(apiUrl) !== pair.apiHost) {
    problems.push(
      `EXPO_PUBLIC_FRONTEND_URL is ${frontendUrl} (${pair.appEnv}), so EXPO_PUBLIC_API_URL must be ` +
        `https://${pair.apiHost} — got ${apiUrl}. A promote must rebuild with the target ` +
        `environment's own values; these URLs are inlined at build time.`,
    );
  }

  // Without this the export silently ships `accountDataSource: "fixtures"`
  // (the envDefaults value), so the app never calls the backend at all and the
  // home page renders empty even when the URLs are correct.
  const dataSource = env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE?.trim() ?? "";
  if (dataSource !== "backend") {
    problems.push(
      `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE must be "backend" for a hosted build — got ` +
        `${dataSource ? `"${dataSource}"` : "(unset)"}. Anything else falls back to the ` +
        `"fixtures" default and the app ships without ever calling the API.`,
    );
  }

  // The app's rollout contract is deliberately exact: only the literal "0"
  // hides GoGoPass. Validate the billing key whenever any other value would
  // expose the purchase UI in the exported bundle.
  if (env.EXPO_PUBLIC_ENABLE_GOGOPASS !== "0") {
    const revenueCatWebKey =
      env.EXPO_PUBLIC_REVENUECAT_WEB_API_KEY?.trim() ?? "";
    const isProductionDestination =
      appEnv === "production" || destinationPair?.appEnv === "production";

    if (!revenueCatWebKey) {
      problems.push(
        "EXPO_PUBLIC_REVENUECAT_WEB_API_KEY is required when hosted GoGoPass is enabled.",
      );
    } else if (revenueCatWebKey.startsWith("test_")) {
      if (isProductionDestination) {
        problems.push(
          "EXPO_PUBLIC_REVENUECAT_WEB_API_KEY must not use a test_ key for a production build.",
        );
      }
    } else if (!revenueCatWebKey.startsWith("rcb_")) {
      problems.push(
        'EXPO_PUBLIC_REVENUECAT_WEB_API_KEY must start with "rcb_" (or "test_" outside production).',
      );
    }
  }

  return problems;
}

/**
 * Non-fatal mismatches worth printing in the build log. EXPO_PUBLIC_APP_ENV only
 * labels the build (analytics/environment tagging) — it does not change which API
 * is called — so a wrong value must not block an outage recovery rebuild. It is
 * still reported, because a production service labelled "staging" is exactly the
 * drift that makes these incidents hard to spot.
 */
function findWebExportEnvWarnings(env) {
  const warnings = [];
  const frontendUrl = env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "";
  const appEnv = env.EXPO_PUBLIC_APP_ENV?.trim() ?? "";
  const pair = environmentPairForFrontend(frontendUrl);

  if (pair && appEnv && appEnv !== pair.appEnv) {
    warnings.push(
      `EXPO_PUBLIC_APP_ENV is "${appEnv}" but ${pair.frontendHost} is the ${pair.appEnv} ` +
        `front-end — set it to "${pair.appEnv}" so this build is labelled correctly.`,
    );
  }

  return warnings;
}

export function assertWebExportEnv(env, log = console.warn) {
  if (!env[HOSTED_BUILD_ENV_NAME]) {
    return;
  }

  for (const warning of findWebExportEnvWarnings(env)) {
    log(`[web-export-env] WARNING: ${warning}`);
  }

  const problems = findWebExportEnvProblems(env);
  if (problems.length === 0) {
    return;
  }

  throw new Error(
    [
      "Refusing to build the web export with an unsafe environment:",
      ...problems.map((problem) => `  - ${problem}`),
      "",
      `Set these on the Railway service (they must reach the build as Docker ARGs), or unset ${HOSTED_BUILD_ENV_NAME} for a local export.`,
    ].join("\n"),
  );
}
