import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { goLinkFailureRemedy } from "@mobile/features/goLinkFailureRemedy";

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

/**
 * A real click-out site IMPORTS `openGoLinkTracked`.
 *
 * A bare `includes("openGoLinkTracked")` also matched files that only name it
 * in prose — `api/safeHttpUrl.ts` and this fix's own `goLinkFailureRemedy.ts`
 * both discuss it in doc comments — which would have made every assertion below
 * fail against modules that never call anything.
 */
const IMPORTS_CLICK_OUT =
  /import\s*\{[^}]*\bopenGoLinkTracked\b[^}]*\}\s*from\s*["']@mobile\/features\/useGoLinkResolution["']/;

/** `src`-relative paths of every screen that performs a GoGoLink click-out. */
function goLinkClickOutSites(): string[] {
  return listSourceFiles()
    .filter((rel) => IMPORTS_CLICK_OUT.test(read(rel)))
    .sort();
}

/** Every `<ShopRedirectOverlay … />` element in a file, as raw JSX. */
function shopRedirectOverlayElements(source: string): string[] {
  return source.match(/<ShopRedirectOverlay[\s\S]*?\/>/g) ?? [];
}

describe("goLinkFailureRemedy", () => {
  it("goLinkFailureRemedy > given an attributed click-out > then no remedy is owed", () => {
    expect(goLinkFailureRemedy({ attributed: true })).toBe("none");
  });

  it("goLinkFailureRemedy > given a 428 terms gate > then the consent wall is owed", () => {
    expect(goLinkFailureRemedy({ attributed: false, reason: "terms_required" })).toBe(
      "consent",
    );
  });

  it("goLinkFailureRemedy > given any other lost attribution > then the existing notice is owed", () => {
    for (const reason of [
      "invalid_url",
      "open_failed",
      "open_url_failed",
      "unknown",
      "server_error",
      undefined,
    ]) {
      expect(goLinkFailureRemedy({ attributed: false, reason })).toBe("notice");
    }
  });

  /*
   * #1410 — a click target that expanded to a Shopee product on an offer that
   * cannot preserve it. Not retryable: the generic "Please try again" toast
   * would be false, so this owes the member the coverage explanation instead.
   */
  it("goLinkFailureRemedy > given a product coverage refusal > then the coverage notice is owed", () => {
    expect(
      goLinkFailureRemedy({ attributed: false, reason: "product_not_covered" }),
    ).toBe("coverage");
  });

  /*
   * #2254 — the server backstop for the same fact: AFFILIATE_DESTINATION_UNVERIFIED
   * surfaces as `destination_mismatch` after #2269 split it out of
   * `offer_unavailable` for counting. It must keep the coverage explanation,
   * not the generic retry notice — a static allowlist reproduces identically.
   */
  it("goLinkFailureRemedy > given an unverified product destination > then the coverage notice is owed", () => {
    expect(
      goLinkFailureRemedy({ attributed: false, reason: "destination_mismatch" }),
    ).toBe("coverage");
  });

  /*
   * #3041 — a maintenance window refuses the mint for minutes. The generic
   * notice reads "could not be activated. Please try again", and an immediate
   * retry reproduces the refusal, so the member is owed the maintenance
   * sentence Shop Now shows: a short break, try again in a few minutes.
   */
  it("goLinkFailureRemedy > given a maintenance refusal > then the maintenance notice is owed", () => {
    expect(
      goLinkFailureRemedy({ attributed: false, reason: "maintenance" }),
    ).toBe("maintenance");
    // Attribution still wins: the merchant opened, so there is nothing to say.
    expect(
      goLinkFailureRemedy({ attributed: true, reason: "maintenance" }),
    ).toBe("none");
  });

  /*
   * A thrown/aborted click-out resolves to no outcome at all. It must not be
   * read as consent — the member has not been shown a Terms gate, so silently
   * routing it to the wall would name a cause that never happened.
   */
  it("goLinkFailureRemedy > given no outcome at all > then the existing notice is owed", () => {
    expect(goLinkFailureRemedy(null)).toBe("notice");
    expect(goLinkFailureRemedy(undefined)).toBe("notice");
  });

  /*
   * `attributed: true` wins outright. A future outcome that carries a
   * diagnostic `reason` alongside a successful open must stay silent rather
   * than throwing a consent wall over a merchant page that already opened.
   */
  it("goLinkFailureRemedy > given attribution alongside a reason > then attribution wins", () => {
    expect(
      goLinkFailureRemedy({ attributed: true, reason: "terms_required" }),
    ).toBe("none");
  });
});

describe("GoGoLink consent dead end (#1390)", () => {
  /*
   * Pins the caller set. #1402 fixed Shop Detail and left these two untouched
   * precisely because nothing enumerated them; a third click-out added later
   * must fail here rather than ship its own silent 428.
   */
  it("GoGoLink click-out sites > given the current app > then only the known screens click out", () => {
    expect(goLinkClickOutSites()).toEqual([
      "screens/CustomerGoLinkScreen.tsx",
      "screens/CustomerHomeScreen.tsx",
    ]);
  });

  it("GoGoLink click-out sites > given a 428 > then none of them suppresses the member's only feedback", () => {
    for (const rel of goLinkClickOutSites()) {
      expect(
        read(rel),
        `${rel} still hides the 428 behind a bare terms_required exclusion, which leaves a member who dismissed the notice with no toast, no notice and no remedy`,
      ).not.toMatch(/reason\s*!==\s*"terms_required"/);
    }
  });

  it("GoGoLink click-out sites > given a click-out outcome > then each routes it through the shared verdict", () => {
    for (const rel of goLinkClickOutSites()) {
      expect(
        read(rel),
        `${rel} must decide its remedy with goLinkFailureRemedy so the two sites cannot drift apart again`,
      ).toContain("goLinkFailureRemedy");
    }
  });

  it("GoGoLink click-out sites > given the consent remedy > then each can re-open the Terms prompt", () => {
    for (const rel of goLinkClickOutSites()) {
      expect(
        read(rel),
        `${rel} offers a consent wall but nothing that clears the #1361 dismissal, so its remedy button cannot deliver the prompt`,
      ).toContain("requestLegalAcceptancePrompt");
    }
  });

  /*
   * Parity with Shop Detail is the whole point of the chosen fix: the member
   * sees the same wall, in the same words, in both places. Reusing the
   * component is also what keeps this free of new copy — every string it
   * renders is already in `mobile-overlay.th.json`.
   */
  it("GoGoLink click-out sites > given the consent wall > then it is the Shop Detail overlay, not a lookalike", () => {
    for (const rel of goLinkClickOutSites()) {
      expect(read(rel)).toContain("ShopRedirectOverlay");
    }
  });

  /*
   * #1359 established that retrying a 428 reproduces it exactly. Shop Detail
   * therefore passes `onReviewTerms` and never `onRetry` for a consent wall.
   * `isRetryableMintFailureKind("consent")` is already false; this pins the
   * call sites so neither screen re-offers the retry button #1359 removed.
   */
  it("GoGoLink click-out sites > given a consent wall > then it never offers a retry", () => {
    for (const rel of goLinkClickOutSites()) {
      const walls = shopRedirectOverlayElements(read(rel));
      expect(walls.length, `${rel} mounts no consent wall`).toBeGreaterThan(0);
      for (const wall of walls) {
        expect(
          wall,
          `${rel} offers a retry on a consent wall — a 428 reproduces identically, so the button cannot succeed`,
        ).not.toContain("onRetry");
      }
    }
  });

  /*
   * `CustomerHomeScreen` returns from two places (desktop and mobile) and its
   * own comment records that a dialog mounted in only one branch is state
   * nothing renders. A wall with that bug is indistinguishable, to the member,
   * from the silence this fix removes — so pin the count rather than presence.
   */
  it("GoGoLink click-out sites > given a screen with two return branches > then the wall is mounted in both", () => {
    const home = read("screens/CustomerHomeScreen.tsx");
    expect(shopRedirectOverlayElements(home)).toHaveLength(2);
  });
});
