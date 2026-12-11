import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { readHomeSources } from "../test-support/homeSource";
import { extractTcLiterals } from "../test-support/i18nSource";

// Source-of-truth coverage for the parallel-wrapped wave-2 render sites: extract every static string
// literal passed to tc("...") / tc('...') directly from each file's source, and assert it resolves to
// Thai. Because the literals come from the REAL files (not a hand-maintained list), this catches both
// missed strings and any overlay `en` value that does not match the render site verbatim — the failure
// mode that would otherwise show English silently in Thai mode.
const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Paths relative to `src`, not bare screen filenames. Member-facing copy is not a screens-only
// concern — `ShopRedirectOverlay` is a component and carries the entire Shop Now interstitial —
// and a screens-only list quietly had no place to put it (#1398).
const WAVE2_SOURCES = [
  "screens/CustomerProfileDetailScreen.tsx",
  "screens/CustomerAccountSetupScreen.tsx",
  "screens/CustomerQuestScreen.tsx",
  "screens/CustomerMoneyActionScreen.tsx",
  "screens/CustomerGoGoTrackScreen.tsx",
  "screens/CustomerGoLinkScreen.tsx",
  "screens/CustomerCategoryDetailScreen.tsx",
  // secondary-copy pass
  "screens/CustomerHomeScreen.tsx",
  "screens/CustomerDiscoveryScreen.tsx",
  // components
  "components/ShopRedirectOverlay.tsx",
  "components/layout/GoGoTrackDualPaneList.tsx",
  "components/layout/ShopDualPaneList.tsx",
];

// Literals intentionally left in English: brand/product proper-nouns, tier names, and embedded-data
// tokens. These render identically in both locales (like "LINE"); see the i18n plan doc.
const ENGLISH_ALLOWLIST = new Set<string>([
  "ภาษาไทย", // already-Thai placeholder wrapped for consistency; tc() returns it unchanged
  "GoGoTrack", // brand proper noun — renders identically in en/th (like GoGoPass)
  "GoGoQuest", // brand proper noun — the Home header quest badge's label (like GoGoTrack)
]);

describe("i18n wave-2 tc() literal coverage (source-of-truth)", () => {
  for (const file of WAVE2_SOURCES) {
    it(`every tc() literal in ${file} resolves to Thai`, () => {
      const source =
        file === "screens/CustomerHomeScreen.tsx"
          ? readHomeSources(mobileRoot)
          : readFileSync(resolve(srcRoot, file), "utf8");
      const literals = extractTcLiterals(source);
      // Note: prop/constant-wrapped screens (e.g. AccountSetup, GoGoTrack) expose few/no inline tc("...")
      // literals — their copy is bare string props rendered via tc(prop). Those are covered by the
      // overlay-integrity test below + visual spot-checks; here we only assert the inline literals resolve.
      const untranslated = literals.filter(
        (s) => !ENGLISH_ALLOWLIST.has(s) && translateCopy(s, "th") === s
      );
      expect(untranslated).toEqual([]);
    });
  }
});

describe("i18n mobile-overlay integrity", () => {
  // Two overlay access patterns:
  //  - Reverse-lookup entries (the bulk): consumed via tc(), resolved by English value -> key. A web-
  //    catalog collision shadows them (translateCopy returns the web Thai), so they MUST reverse-resolve
  //    to their own Thai or they render English silently.
  //  - Keyed-ICU entries (A6 route/resource states): consumed via formatMessage({ id }), resolved straight
  //    into MESSAGES.th[key]. The reverse-index is irrelevant, so an English collision with the web catalog
  //    is harmless — they only need a real (non-empty) Thai value present under their key.
  //  - Guide words read by id (guideKeyed*): a word the drawing spells differently from today's shared
  //    entry for the same English (Personal Information's country reads ไทย, the shared one ประเทศไทย).
  const KEYED_BY_ID_PREFIXES = ["mobileState", "mobileResource", "guideKeyed"];

  it("every overlay entry resolves to its own Thai (reverse-lookup) or has Thai by id (keyed-ICU)", async () => {
    const overlayEn = (await import("@mobile/messages/mobile-overlay.en.json")).default as Record<
      string,
      string
    >;
    const overlayTh = (await import("@mobile/messages/mobile-overlay.th.json")).default as Record<
      string,
      string
    >;
    const shadowed: string[] = [];
    const missingThai: string[] = [];
    for (const [key, en] of Object.entries(overlayEn)) {
      const th = overlayTh[key];
      if (KEYED_BY_ID_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        // Keyed-ICU: accessed by id via formatMessage, not by English value. Require a real Thai string.
        if (typeof th !== "string" || th.length === 0) missingThai.push(key);
        continue;
      }
      // Reverse-lookup: the overlay only helps when its English value isn't already claimed by the web
      // catalog; if it is, translateCopy returns the web translation and this entry is dead weight.
      if (translateCopy(en, "th") !== th) shadowed.push(`${key}: ${JSON.stringify(en)}`);
    }
    expect(shadowed).toEqual([]);
    expect(missingThai).toEqual([]);
  });
});
