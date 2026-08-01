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
 *   node scripts/verify-firebase-oauth-redirects.mjs            # gate production
 *   node scripts/verify-firebase-oauth-redirects.mjs --gate=all # gate every lane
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

export const OAUTH_LANES = Object.freeze([
  Object.freeze({
    name: "production",
    firebaseProject: "gogocash-7518f",
    clientId: "347313539448-cvrkb4uqvlrsnttru3sfb58v5sf0cq8l.apps.googleusercontent.com",
    sameOriginHosts: Object.freeze(["app.gogocash.co"]),
    controlHost: "gogocash-7518f.firebaseapp.com",
  }),
  Object.freeze({
    name: "staging",
    firebaseProject: "gogocash-staging",
    clientId: "729804769570-jlg4fpajbbvur587dcv9qpocfhn6aots.apps.googleusercontent.com",
    sameOriginHosts: Object.freeze(["app-staging.gogocash.co", "preview.gogocash.co"]),
    controlHost: "gogocash-staging.firebaseapp.com",
  }),
]);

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
 * Default gate is production only. Staging and preview redirect URIs are not
 * registered yet, so gating every lane today would wedge every deploy rather
 * than protect the money surface. Flip to `--gate=all` once they are added.
 */
export function parseGateArg(argv = []) {
  const known = OAUTH_LANES.map((lane) => lane.name);
  const flag = argv.find((arg) => arg.startsWith("--gate="));
  if (!flag) {
    return new Set(["production"]);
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

async function probe(clientId, host) {
  const response = await fetch(buildAuthorizeUrl(clientId, handlerUrl(host)), {
    headers: { "User-Agent": PROBE_USER_AGENT },
    redirect: "follow",
  });
  return classifyGoogleResponse(await response.text());
}

async function main(argv) {
  const gatedLanes = parseGateArg(argv);
  const results = [];

  for (const lane of OAUTH_LANES) {
    const gated = gatedLanes.has(lane.name) ? "gated" : "warn-only";
    console.log(`\n=== ${lane.name} (${lane.firebaseProject}, ${gated}) ===`);

    // Control first: the *.firebaseapp.com helper is auto-registered, so a
    // failure there means the probe itself is wrong, not the console entry.
    const controlVerdict = await probe(lane.clientId, lane.controlHost);
    console.log(
      `  ${controlVerdict === "registered" ? "ok  " : "BAD "} ${lane.controlHost} (control) -> ${controlVerdict}`,
    );
    if (controlVerdict !== "registered") {
      throw new Error(
        `control host ${lane.controlHost} failed (${controlVerdict}) — probe is unreliable, not diagnosing`,
      );
    }

    for (const host of lane.sameOriginHosts) {
      const verdict = await probe(lane.clientId, host);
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
