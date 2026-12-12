#!/usr/bin/env node

/**
 * Firebase same-origin OAuth redirect contract.
 *
 * `resolveFirebaseAuthDomain` (apps/app/src/auth/firebaseClient.ts) rewrites
 * `authDomain` to the current hostname on hosted GoGoCash origins, so Safari
 * keeps Firebase redirect state first-party (#990 / #1118). That rewrite moves
 * the OAuth callback off the auto-registered `*.firebaseapp.com` helper and
 * onto `https://<host>/__/auth/handler`, which Google only accepts once it is
 * registered on the lane's OAuth **web** client.
 *
 * Shipping the rewrite without that console entry returns
 * `Error 400: redirect_uri_mismatch` and blocks Google sign-in outright — with
 * nothing in the app logs, because Google rejects before any user interaction.
 *
 * This script replays the real browser handoff. It is value-free: client IDs
 * are public identifiers (already committed in apps/app/eas.json) and no API
 * key or secret is involved — Google validates `redirect_uri` before anything
 * else, so the bare authorize URL is enough to prove registration.
 *
 * Usage:
 *   node scripts/verify-firebase-oauth-redirects.mjs                   # gate every lane
 *   node scripts/verify-firebase-oauth-redirects.mjs --gate=production # prod only
 */

import { pathToFileURL } from "node:url";

/** Parsed by the drift guard in the sibling test — keep repo-relative. */
export const SAME_ORIGIN_SOURCE_PATH = "apps/app/src/auth/firebaseClient.ts";

const AUTHORIZE_ENDPOINT = "https://accounts.google.com/o/oauth2/auth";

/**
 * iOS UA on purpose: `shouldPreferFirebaseRedirect` forces the redirect path
 * there, which is the surface that broke in production.
 */
const PROBE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

export const REDIRECT_PROBE_LANES = Object.freeze([
  Object.freeze({
    name: "production",
    firebaseProject: "gogocash-7518f",
    sameOriginHosts: Object.freeze(["app.gogocash.co"]),
    controlHost: "gogocash-7518f.firebaseapp.com",
  }),
  Object.freeze({
    name: "staging",
    firebaseProject: "gogocash-staging",
    sameOriginHosts: Object.freeze(["app-staging.gogocash.co", "preview.gogocash.co"]),
    controlHost: "gogocash-staging.firebaseapp.com",
  }),
]);

/**
 * Public Google OAuth web client ids per lane. Kept apart from
 * REDIRECT_PROBE_LANES so the lane names and hosts the probe prints never
 * share an object with an identifier (the ids are public, but nothing here
 * should print them).
 */
const OAUTH_CLIENT_IDS = Object.freeze({
  production:
    "347313539448-cvrkb4uqvlrsnttru3sfb58v5sf0cq8l.apps.googleusercontent.com",
  staging:
    "729804769570-jlg4fpajbbvur587dcv9qpocfhn6aots.apps.googleusercontent.com",
});

export function handlerUrl(host) {
  return `https://${host}/__/auth/handler`;
}

export function buildAuthorizeUrl(clientId, redirectUri) {
  const url = new URL(AUTHORIZE_ENDPOINT);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "email");
  url.searchParams.set("state", "gogocash-redirect-preflight");
  return url.toString();
}

/** Classify Google's authorize-endpoint HTML. Pure — no network. */
export function classifyGoogleResponse(html) {
  if (html.includes("redirect_uri_mismatch")) {
    return "redirect_uri_mismatch";
  }
  const explicit = html.match(/Error 400: ([a-z_]+)/);
  if (explicit) {
    return explicit[1];
  }
  if (/Access blocked/i.test(html)) {
    return "blocked";
  }
  return "registered";
}

/**
 * Every lane blocks by default. The original production-only default existed
 * only because staging and preview were unregistered and would have failed
 * every deploy; all three URIs were registered on 2026-08-01 and production
 * confirmed a clean 20/20, so there is no longer a lane worth exempting.
 *
 * `--gate=production` remains the escape hatch for shipping a production fix
 * while a non-customer lane is knowingly broken.
 */
export function parseGateArg(argv = []) {
  const known = REDIRECT_PROBE_LANES.map((lane) => lane.name);
  const flag = argv.find((arg) => arg.startsWith("--gate="));
  if (!flag) {
    return new Set(known);
  }

  const requested = flag.slice("--gate=".length).split(",").filter(Boolean);
  if (requested.includes("all")) {
    return new Set(known);
  }

  for (const lane of requested) {
    if (!known.includes(lane)) {
      throw new Error(`unknown lane "${lane}" — expected one of: ${known.join(", ")}, all`);
    }
  }
  return new Set(requested);
}

export function readSameOriginHostsFromSource(source) {
  const block = source.match(
    /SAME_ORIGIN_FIREBASE_AUTH_HOSTS\s*=\s*new Set\(\[([\s\S]*?)\]\)/,
  );
  if (!block) {
    return [];
  }
  return [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

/**
 * Google replicates OAuth client changes across regions over minutes-to-hours,
 * so a freshly registered URI intermittently returns `redirect_uri_mismatch`
 * from stale replicas (measured 2/15 on production, 4/15 on preview roughly ten
 * minutes after the console save). A single sample therefore produces false
 * reds, and a flaky gate is a broken gate.
 *
 * Only mismatches are retried. Google never serves a sign-in page for an
 * unregistered URI, so "registered" is always trustworthy; other 400s are real
 * configuration errors that retrying would only mask.
 */
export function shouldRetryVerdict(verdict) {
  return verdict === "redirect_uri_mismatch";
}

/** First trustworthy pass wins; otherwise report what Google last said. */
export function resolveVerdict(verdicts) {
  if (verdicts.includes("registered")) {
    return "registered";
  }
  return verdicts.at(-1) ?? "unknown";
}

export function summarize(results, gatedLanes) {
  const failures = [];
  const warnings = [];

  for (const result of results) {
    if (result.verdict === "registered") {
      continue;
    }
    const line = `${result.lane}: ${result.host} -> ${result.verdict} (add ${handlerUrl(result.host)})`;
    if (gatedLanes.has(result.lane)) {
      failures.push(line);
    } else {
      warnings.push(line);
    }
  }

  return { exitCode: failures.length > 0 ? 1 : 0, failures, warnings };
}

/**
 * Four attempts puts a false red at roughly 0.5% even at the worst per-sample
 * mismatch rate observed during propagation (27%), while a genuinely missing
 * URI still fails every attempt and reports in ~10s.
 */
export const PROBE_ATTEMPTS = 4;
export const PROBE_RETRY_DELAY_MS = 3000;

async function probeOnce(clientId, host) {
  const response = await fetch(buildAuthorizeUrl(clientId, handlerUrl(host)), {
    headers: { "User-Agent": PROBE_USER_AGENT },
    redirect: "follow",
  });
  return classifyGoogleResponse(await response.text());
}

async function probe(clientId, host) {
  const verdicts = [];

  for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt += 1) {
    const verdict = await probeOnce(clientId, host);
    verdicts.push(verdict);
    if (!shouldRetryVerdict(verdict)) {
      break;
    }
    if (attempt < PROBE_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, PROBE_RETRY_DELAY_MS));
    }
  }

  return resolveVerdict(verdicts);
}

async function main(argv) {
  const gatedLanes = parseGateArg(argv);
  const results = [];

  for (const lane of REDIRECT_PROBE_LANES) {
    const gated = gatedLanes.has(lane.name) ? "gated" : "warn-only";
    console.log(`\n=== ${lane.name} (${lane.firebaseProject}, ${gated}) ===`);

    // Control first: the *.firebaseapp.com helper is auto-registered, so a
    // failure there means the probe itself is wrong, not the console entry.
    const controlVerdict = await probe(OAUTH_CLIENT_IDS[lane.name], lane.controlHost);
    console.log(
      `  ${controlVerdict === "registered" ? "ok  " : "BAD "} ${lane.controlHost} (control) -> ${controlVerdict}`,
    );
    if (controlVerdict !== "registered") {
      throw new Error(
        `control host ${lane.controlHost} failed (${controlVerdict}) — probe is unreliable, not diagnosing`,
      );
    }

    for (const host of lane.sameOriginHosts) {
      const verdict = await probe(OAUTH_CLIENT_IDS[lane.name], host);
      results.push({ lane: lane.name, host, verdict });
      console.log(`  ${verdict === "registered" ? "PASS" : "FAIL"} ${host} -> ${verdict}`);
    }
  }

  const { exitCode, failures, warnings } = summarize(results, gatedLanes);

  for (const warning of warnings) {
    console.log(`\nWARN  ${warning}`);
  }
  for (const failure of failures) {
    console.log(`\nFAIL  ${failure}`);
  }
  console.log(
    exitCode === 0 && warnings.length === 0
      ? "\nAll same-origin redirect URIs are registered."
      : `\n${failures.length} gated failure(s), ${warnings.length} warning(s).`,
  );

  process.exitCode = exitCode;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
