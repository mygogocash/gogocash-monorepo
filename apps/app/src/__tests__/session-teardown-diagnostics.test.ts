import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  MobileSessionTeardownError,
  summarizeTeardownCauses,
} from "../auth/session";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(srcRoot, rel), "utf8");

/** Every non-test `.ts`/`.tsx` under `apps/app/src`, as `src`-relative paths. */
function listSourceFiles(dir = srcRoot, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      out.push(...listSourceFiles(join(dir, entry.name), rel));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
    out.push(rel);
  }
  return out;
}

/** The module that declares teardown; every other mention is a call site. */
const TEARDOWN_MODULE = "auth/session.ts";

/*
 * #1444 — a partial-logout alert reached us reading only "The app session was
 * cleared, but provider cleanup was incomplete." Teardown touches four
 * providers, so that sentence names none of the four candidates.
 *
 * The cause is structural rather than local. `AggregateError.errors` is a
 * non-enumerable own property, so neither Sentry nor PostHog serialises it;
 * every report site has to flatten the causes by hand. A previous fix did that
 * in explicit logout only, leaving the two credential-scoped paths — the 401
 * teardown in the shared API client and the auth guard's stale-session sweep —
 * still reporting the bare parent message.
 *
 * Those two paths are exactly the ones that produce `sessionCleared: true`:
 * a credential-scoped teardown whose store CAS fails throws early with
 * `false`, so anything they report past that point carries the same message
 * #1444 arrived with. Fixing the three known sites is not enough — a fourth
 * caller added later would silently reintroduce the blind spot, which is how
 * this happened the first time. Enforce it on the caller set instead.
 */
describe("session teardown telemetry stays diagnosable", () => {
  const teardownCallers = listSourceFiles()
    .filter((rel) => rel !== TEARDOWN_MODULE)
    .filter((rel) => read(rel).includes("clearMobileAppSession("))
    .sort();

  it("finds the known teardown call sites", () => {
    // Guards the fence itself: if the walker or the needle silently stops
    // matching, the loop below would pass over an empty set.
    expect(teardownCallers).toEqual([
      "api/sharedClient.ts",
      "auth/useAuthGuardSession.ts",
      "auth/useMobileLogout.ts",
    ]);
  });

  it.each(teardownCallers)(
    "%s reports teardown failures with their causes",
    (rel) => {
      const source = read(rel);
      if (!source.includes("captureHandledException(")) {
        return;
      }
      expect(source).toContain("summarizeTeardownCauses");
      expect(source).toContain("causes");
    },
  );
});

describe("summarizeTeardownCauses", () => {
  it("names each provider that failed, in order", () => {
    const error = new MobileSessionTeardownError(
      [
        Object.assign(new Error("liff logout timed out"), {
          name: "LineTeardownError",
        }),
        new TypeError("gototrackDetector is not a function"),
      ],
      true,
    );

    expect(summarizeTeardownCauses(error)).toEqual([
      "LineTeardownError: liff logout timed out",
      "TypeError: gototrackDetector is not a function",
    ]);
  });

  it("survives a non-Error cause rather than losing the whole report", () => {
    // Native SDK rejections are not always Errors; a throw here would take out
    // the diagnostics for every other cause alongside it.
    const error = new MobileSessionTeardownError(["plain string", 42], true);

    expect(summarizeTeardownCauses(error)).toEqual(["plain string", "42"]);
  });

  it("returns undefined for a non-aggregate error", () => {
    // Keeps the existing context shape exactly for callers that also report
    // ordinary failures through the same catch.
    expect(summarizeTeardownCauses(new Error("secure store unavailable"))).toBe(
      undefined,
    );
    expect(summarizeTeardownCauses("not an error")).toBe(undefined);
    expect(summarizeTeardownCauses(undefined)).toBe(undefined);
  });

  it("returns undefined rather than an empty causes array", () => {
    // An empty `causes: []` in PostHog reads as "we looked and found nothing",
    // which is a different and misleading claim from "not an aggregate".
    expect(summarizeTeardownCauses(new MobileSessionTeardownError([], true))).toBe(
      undefined,
    );
  });

  it("still flattens a hard failure that kept the session", () => {
    // sessionCleared: false is the more serious outcome — the member is still
    // logged in — so it must not be the case that loses its causes.
    const error = new MobileSessionTeardownError(
      [new Error("SecureStore.deleteItemAsync failed")],
      false,
    );

    expect(error.sessionCleared).toBe(false);
    expect(summarizeTeardownCauses(error)).toEqual([
      "Error: SecureStore.deleteItemAsync failed",
    ]);
  });
});
