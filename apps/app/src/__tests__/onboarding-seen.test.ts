import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COUNTRY_PAYOUT_RAILS } from "@gogocash/contracts";
import { translateCopy } from "@mobile/i18n/messages";
import {
  HOW_IT_WORKS_STEPS,
  ONBOARDING_BRANDS_COPY,
  ONBOARDING_GOLINK_COPY,
  ONBOARDING_PAYOUTS_TITLE,
  ONBOARDING_UNTRANSLATED_NAMES,
  PAYOUT_RAIL_LABELS,
  PAYOUT_RAIL_LINES,
  WELCOME_FREE_NOTE,
  WELCOME_HOOK_COPY,
  WELCOME_HOW_IT_WORKS_TITLE,
} from "@mobile/onboarding/onboardingCopy";
import {
  markOnboardingSeen,
  ONBOARDING_FLAG_DEFAULT,
  ONBOARDING_FLAG_KEY,
  ONBOARDING_FLAG_VARIANTS,
  ONBOARDING_COPY,
  ONBOARDING_SEEN_STORAGE_KEY,
  readOnboardingSeen,
  resolveOnboardingExperience,
  setOnboardingSeenStoreForTests,
  shouldShowOnboarding,
  type OnboardingSeenStore,
} from "@mobile/onboarding/onboardingSeen";

/*
 * First-launch onboarding (Option A of the 2026-09-13 plan), slice 1: the
 * seen flag, the decision, the gate and the route registration. No UI yet —
 * the route body is a placeholder until slice 2 lands the three cards.
 *
 * The seen flag mirrors `spendIntro.ts` exactly: on the DEVICE, not the
 * account (a member who changes phone meets the intro again — the accepted
 * trade), behind the same injectable store seam, failing open so an
 * unreadable store shows the intro one extra time rather than breaking the
 * home screen.
 */

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
function read(rel: string): string {
  return readFileSync(resolve(appRoot, rel), "utf8");
}

/** Every v2 (Gojek story-intro) onboarding component, as repo-relative paths. */
function onboardingV2Files(): string[] {
  return readdirSync(resolve(appRoot, "src/onboarding/v2"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `src/onboarding/v2/${name}`);
}

function fakeStore(): OnboardingSeenStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

describe("onboarding seen flag", () => {
  beforeEach(() => setOnboardingSeenStoreForTests(fakeStore()));
  afterEach(() => setOnboardingSeenStoreForTests(null));

  it("uses a versioned device key so a redesign can re-show the intro without a migration", () => {
    expect(ONBOARDING_SEEN_STORAGE_KEY).toBe("gogocash.onboarding.seen.v1");
  });

  it("given a fresh install > then it is unseen", async () => {
    await expect(readOnboardingSeen()).resolves.toBe(false);
  });

  it("given the intro was finished or skipped > then it stays seen", async () => {
    await markOnboardingSeen();
    await expect(readOnboardingSeen()).resolves.toBe(true);
  });

  it("given storage that throws on read > then it reports unseen rather than crashing home", async () => {
    setOnboardingSeenStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
    });
    await expect(readOnboardingSeen()).resolves.toBe(false);
  });

  it("given storage that throws on write > then dismissing still resolves", async () => {
    setOnboardingSeenStoreForTests({
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await expect(markOnboardingSeen()).resolves.toBeUndefined();
  });

  it("given storage that throws on write > then this session still reads as seen, so Home cannot bounce back into the intro", async () => {
    /*
     * Home remounts on `router.replace("/")` and re-reads the store. If that
     * read could come back "unseen" after the member dismissed the intro, an
     * unwritable store would loop Home → intro → Home forever. The in-memory
     * latch inside markOnboardingSeen is what breaks the loop.
     */
    setOnboardingSeenStoreForTests({
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    await markOnboardingSeen();
    await expect(readOnboardingSeen()).resolves.toBe(true);
  });

  it("given a fresh store seam > then the session latch is reset with it", async () => {
    setOnboardingSeenStoreForTests(fakeStore());
    await markOnboardingSeen();
    setOnboardingSeenStoreForTests(fakeStore());
    await expect(readOnboardingSeen()).resolves.toBe(false);
  });
});

/*
 * The decision is pure so every rule below is a one-line table row, and so the
 * gate hook has nothing to test but wiring.
 */
describe("shouldShowOnboarding", () => {
  const happy = {
    platform: "ios" as const,
    seen: false as boolean | null,
    flag: "on" as const,
    pathname: "/",
    referralId: undefined as string | undefined,
    signedIn: false as boolean | null,
    marketEnabled: true as boolean | null,
  };

  it("given a first native launch to Home with the flag on > then it shows", () => {
    expect(shouldShowOnboarding(happy)).toBe(true);
  });

  it("given web > then it never shows — first web visits are SEO and shared links", () => {
    expect(shouldShowOnboarding({ ...happy, platform: "web" })).toBe(false);
  });

  it("given the flag off > then it never shows (kill switch)", () => {
    expect(shouldShowOnboarding({ ...happy, flag: "off" })).toBe(false);
  });

  it("given it was already seen > then it does not show again", () => {
    expect(shouldShowOnboarding({ ...happy, seen: true })).toBe(false);
  });

  it("given a referral launch > then it bypasses — the friend came for the invite, not a tour", () => {
    // `buildReferralInviteUrl` lands on `/?referral_id=…`, so the path alone
    // cannot tell an invite from a plain open; the param must be checked.
    expect(
      shouldShowOnboarding({
        ...happy,
        referralId: "5f1a2b3c4d5e6f7a8b9c0d1e",
      }),
    ).toBe(false);
  });

  it("given a deep link to any other route > then it bypasses", () => {
    expect(shouldShowOnboarding({ ...happy, pathname: "/wallet" })).toBe(false);
    expect(
      shouldShowOnboarding({ ...happy, pathname: "/gototrack/onboarding" }),
    ).toBe(false);
  });

  it("given the seen flag is still loading > then it holds rather than guessing", () => {
    expect(shouldShowOnboarding({ ...happy, seen: null })).toBe(null);
  });

  it("given a signed-in member > then it never shows — the tour is for people without an account", () => {
    // The seen key is brand new, so without this rule flipping the flag on
    // would greet every existing member with "Welcome to GoGoCash" once.
    expect(shouldShowOnboarding({ ...happy, signedIn: true })).toBe(false);
    expect(shouldShowOnboarding({ ...happy, signedIn: true, seen: null })).toBe(
      false,
    );
  });

  it("given the session is still being read > then it holds, but only once the cheap rules have not already decided", () => {
    expect(shouldShowOnboarding({ ...happy, signedIn: null })).toBe(null);
    expect(
      shouldShowOnboarding({ ...happy, signedIn: null, flag: "off" }),
    ).toBe(false);
    expect(
      shouldShowOnboarding({ ...happy, signedIn: null, pathname: "/quest" }),
    ).toBe(false);
  });

  it("given the market toggle is off > then it never shows, whatever the device flag says", () => {
    // The admin panel owns this: Markets → App menu → First-launch onboarding,
    // stored as the `feature.onboarding` chrome slot.
    expect(shouldShowOnboarding({ ...happy, marketEnabled: false })).toBe(
      false,
    );
    expect(
      shouldShowOnboarding({ ...happy, marketEnabled: false, seen: null }),
    ).toBe(false);
  });

  it("given app-chrome has not answered yet > then it holds rather than guessing the market", () => {
    /*
     * The compiled default for an unfetched market is "hidden", so treating
     * "not asked yet" as a real answer would mean a first launch never sees the
     * intro — the one launch it exists for. Holding costs a loading frame.
     */
    expect(shouldShowOnboarding({ ...happy, marketEnabled: null })).toBe(null);
    expect(
      shouldShowOnboarding({ ...happy, marketEnabled: null, flag: "off" }),
    ).toBe(false);
    expect(
      shouldShowOnboarding({ ...happy, marketEnabled: null, signedIn: true }),
    ).toBe(false);
  });

  it("declares the flag as a PostHog UI flag with on/off variants, defaulting ON because it is only a kill switch", () => {
    /*
     * The launch control is the per-market admin toggle (`feature.onboarding`,
     * compiled default "hidden"), so nothing shows until a superadmin turns a
     * market on. This flag exists to stop the surface everywhere at once
     * without a deploy. Defaulting it "off" would mean a device whose PostHog
     * flags have not loaded ignores a market its admin has switched on.
     */
    expect(ONBOARDING_FLAG_KEY).toBe("onboarding-v1");
    expect([...ONBOARDING_FLAG_VARIANTS]).toEqual(["off", "on"]);
    expect(ONBOARDING_FLAG_DEFAULT).toBe("on");
  });
});

/*
 * Which Welcome a shown intro is (brief §10). `feature.onboarding` stays the
 * master switch (shouldShowOnboarding above); `feature.welcome_v2` only picks
 * the experience, so with it Off every market keeps today's intro.
 */
describe("resolveOnboardingExperience", () => {
  it("given Welcome 2.0 off > then the intro is today's, in the member's shell", () => {
    expect(resolveOnboardingExperience({ welcomeV2: "hidden", shell: "legacy" })).toBe("legacy");
    expect(resolveOnboardingExperience({ welcomeV2: "hidden", shell: "v2" })).toBe("story_v2");
  });

  it("given Welcome 2.0 live > then it is the new Welcome, whichever shell the launch resolved", () => {
    /*
     * Launch 1 cannot rely on the shell: until `customer.shell` is read from
     * app-chrome, the PostHog shell flag answers "legacy" before consent. The
     * Welcome is a self-contained root screen, so it does not wait on it.
     */
    expect(resolveOnboardingExperience({ welcomeV2: "live", shell: "legacy" })).toBe("welcome_v2");
    expect(resolveOnboardingExperience({ welcomeV2: "live", shell: "v2" })).toBe("welcome_v2");
  });

  it("given an unknown chrome value > then it fails closed to today's intro", () => {
    expect(
      resolveOnboardingExperience({ welcomeV2: "beta" as never, shell: "v2" }),
    ).toBe("story_v2");
  });
});

/*
 * Translation is keyed by the English string itself (see the gogocash-i18n
 * skill): a line with no overlay entry silently falls back to English for a
 * Thai or Vietnamese member, and nothing fails. Pin every line the placeholder
 * renders, the way `spend-intro` does.
 */
describe("onboarding copy", () => {
  it("pins every tc() literal the surface renders, so a new line cannot slip past the th/vi check", () => {
    /*
     * The card titles and bodies reach tc() as `tc(card.title)`, so they are
     * covered by ONBOARDING_COPY deriving from the same array. Only the chrome
     * is written as literals in JSX, and that is what this walks.
     */
    const rendered = [
      ...read("src/onboarding/OnboardingScreen.tsx").matchAll(
        /tc\(\s*"((?:[^"\\]|\\.)*)"/g,
      ),
    ].map((match) => match[1]);
    expect(rendered.length).toBeGreaterThan(0);
    for (const line of rendered) {
      expect([...ONBOARDING_COPY]).toContain(line);
    }
  });

  it("pins every tc() literal the v2 story intro renders to the same catalogue", () => {
    /*
     * The v2 screen reuses the legacy copy word for word. A new literal there
     * would reach tc() without ever entering ONBOARDING_COPY, so the th/vi
     * check below could not see it and a Thai member would read English.
     */
    const files = onboardingV2Files();
    expect(files).toEqual(
      expect.arrayContaining([
        "src/onboarding/v2/OnboardingV2Screen.tsx",
        "src/onboarding/v2/OnboardingSlideArt.tsx",
      ]),
    );
    const rendered = files.flatMap((file) =>
      [...read(file).matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)].map(
        (match) => `${file}: ${match[1]}`,
      ),
    );
    expect(rendered.length).toBeGreaterThan(0);
    for (const entry of rendered) {
      const line = entry.slice(entry.indexOf(": ") + 2);
      expect([...ONBOARDING_COPY], entry).toContain(line);
    }
  });

  it("covers every card, slide, step, rail and note line", () => {
    // Catches the reverse drift: a line added to a card but never reaching the
    // catalogue, which would ship English to a Thai member.
    const lines = [
      ONBOARDING_BRANDS_COPY.title,
      ONBOARDING_BRANDS_COPY.body,
      ONBOARDING_PAYOUTS_TITLE,
      ONBOARDING_GOLINK_COPY.title,
      ONBOARDING_GOLINK_COPY.body,
      WELCOME_HOOK_COPY.title,
      WELCOME_HOOK_COPY.body,
      WELCOME_HOW_IT_WORKS_TITLE,
      ...HOW_IT_WORKS_STEPS,
      WELCOME_FREE_NOTE.title,
      WELCOME_FREE_NOTE.body,
      ...PAYOUT_RAIL_LINES.map((entry) => entry.line),
      ...Object.values(PAYOUT_RAIL_LABELS),
    ];
    for (const line of lines) {
      expect([...ONBOARDING_COPY]).toContain(line);
    }
    expect(ONBOARDING_COPY).not.toContain("");
  });

  it.each(["th", "vi"] as const)(
    "given a %s member > then no onboarding line falls back to English",
    (locale) => {
      // A brand name reads the same in every language; nothing else may.
      const fallbacks = ONBOARDING_COPY.filter(
        (line) =>
          translateCopy(line, locale) === line &&
          !ONBOARDING_UNTRANSLATED_NAMES.includes(line),
      );
      expect(fallbacks).toEqual([]);
      expect(ONBOARDING_UNTRANSLATED_NAMES).toEqual(["PromptPay"]);
    },
  );

  it("given Thai > then the Welcome keeps the app's own words for cashback and shop", () => {
    const title = translateCopy(WELCOME_HOOK_COPY.title, "th");
    expect(title).toContain("เงินคืน");
    expect(title).toContain("ช้อป");
    // "Shop Now" is the button the member will look for in step 1.
    expect(translateCopy(HOW_IT_WORKS_STEPS[0], "th")).toContain(
      translateCopy("Shop Now", "th"),
    );
  });

  /*
   * Product truth (brief §1 facts 1-2, D4, D5): the payouts card promised LINE
   * Pay, which no market pays out to, and the brands card carried a
   * hard-coded "220+". Both applied to today's intro too, so they are pinned
   * in every language, not only for Welcome 2.0.
   */
  it.each(["en", "th", "vi"] as const)(
    "given %s > then no onboarding line claims a count or a payout rail the registry does not have",
    (locale) => {
      for (const line of ONBOARDING_COPY) {
        const rendered = translateCopy(line, locale);
        expect(rendered, line).not.toMatch(/\d+\+/);
        expect(rendered, line).not.toMatch(/LINE Pay|MetaMask|Telegram|GCash|MoMo/i);
      }
    },
  );

  it("promises confirmation, never a tracking time or a reward", () => {
    for (const line of ONBOARDING_COPY) {
      expect(line).not.toMatch(/\b(minutes?|hours?|days?|instantly|bonus|reward|free money)\b/i);
    }
  });

  it("ships a bundled asset for every logo, and never a remote URL", () => {
    /*
     * The intro can run before the member has a network path to our CDN — the
     * chrome toggle may be cached from a previous launch. A remote logo would
     * leave holes in the collage on exactly the launch this exists for.
     */
    const cards = read("src/onboarding/onboardingCards.ts");
    expect(cards).not.toMatch(/uri:\s*["'`]https?:/);
    const requires = [
      ...cards.matchAll(
        /require\("\.\.\/\.\.\/assets\/onboarding\/([\w-]+\.webp)"\)/g,
      ),
    ].map((match) => match[1]);
    expect(requires.length).toBeGreaterThanOrEqual(9);
    for (const file of requires) {
      expect(existsSync(resolve(appRoot, "assets/onboarding", file))).toBe(
        true,
      );
    }
  });

  it("draws the official partner marks from the Merchant Brands Figma set, not redrawn look-alikes", () => {
    /*
     * The welcome wall shipped redrawn approximations of these six marks. Each
     * file is now generated from the named Merchant Brands Figma export (the
     * art the shop cards use): un-mixed from its flat brand background onto
     * transparent for the white tile, white parts taking the brand colour and
     * coloured parts keeping theirs, encoded lossless. The three `-mark` files
     * are icon-only cuts for the cashback slide's bubbles: pixel-exact crops of
     * their lockup above, split at the mark/wordmark gap, so they share its
     * source. A pinned hash cannot tell real art from a look-alike; it makes
     * replacing one a deliberate, reviewed change to this table.
     */
    const official: Record<string, { source: string; sha256: string }> = {
      klook: { source: "klook_travel/default-shop-card/logo.png", sha256: "40a0b915daab8fb089dc85c744c5242f008eb56813b88c021da4740ad58d2ecd" },
      lazada: { source: "lazada/default-shop-card/logo.png", sha256: "9725de5ff5d778775d97c38e10877c4691104989887f8cef52ef7e3a26afdc5a" },
      shopee: { source: "shopee_th/shop-page-banner/logo.png", sha256: "87ec6b721363567dc8fa4e22f74229cedf3cb430eb72d9797f892fc297f6b448" },
      nike: { source: "nike/shop-page-banner/logo.png", sha256: "8321c298a74337fa5c6dfcb0401ad059d2eacf033638387a151028ccab321b64" },
      agoda: { source: "agoda/shop-page-banner/logo.png", sha256: "1d9aeace1075763b4a3bae336f76538bfd410ed375c729414e6244e300449c70" },
      ktc: { source: "ktc_credit_card_th/logo-circle/logo.png", sha256: "4f5000ce525baa806b9355fa3086e55cbc3656a77f4046d71e6556a0b118ba0f" },
      "klook-mark": { source: "klook_travel/default-shop-card/logo.png", sha256: "228e3a539595104aad39e9d0b32c239bfe1e45019523bd019c976bc5d98777a5" },
      "lazada-mark": { source: "lazada/default-shop-card/logo.png", sha256: "c5a7f11e609e1a652fef1dc0148ee658c8c93196f2dfda888b35a72fdf62cedb" },
      "shopee-mark": { source: "shopee_th/shop-page-banner/logo.png", sha256: "132290aca6552154b531834e087ba0a7ef4af3e7e25ec50d970389616007f6c5" },
    };
    for (const [id, { source, sha256 }] of Object.entries(official)) {
      const file = resolve(appRoot, "assets/onboarding", `brand-${id}.webp`);
      expect(createHash("sha256").update(readFileSync(file)).digest("hex"), id).toBe(sha256);
      expect(existsSync(resolve(appRoot, "../../docs/assets/brand-logos", source)), source).toBe(true);
    }
  });

  it("bundles partner brand marks only: no wallet, chain or messenger mark stands in for a payout rail", () => {
    /*
     * The payouts card used to draw LINE Pay, Base, MetaMask, World and
     * Telegram. None is a payout rail (the registry has bank, PromptPay and
     * crypto). Rails are drawn as generic icons with a text label instead, and
     * the marks are gone from the bundle so they cannot drift back in.
     */
    const assets = readdirSync(resolve(appRoot, "assets/onboarding"));
    expect(assets.filter((name) => !name.startsWith("brand-"))).toEqual([]);
    for (const file of [
      "src/onboarding/onboardingCards.ts",
      "src/onboarding/OnboardingScreen.tsx",
      ...onboardingV2Files(),
    ]) {
      expect(read(file), file).not.toMatch(/payout-[\w-]+\.webp|LINE Pay|MetaMask/);
    }
  });

  /*
   * From #2863: the payouts copy is a promise about money, so it may name only
   * the rails the country registry can settle (TH bank + PromptPay + crypto,
   * VN/PH/LA crypto), and no line in any locale may promise LINE Pay.
   */
  it("names only the country registry's payout rails", () => {
    // A rail added to or dropped from the registry must revisit PAYOUT_RAIL_LINES.
    expect([...COUNTRY_PAYOUT_RAILS]).toEqual(["bank", "promptpay", "crypto"]);
    for (const { rails } of PAYOUT_RAIL_LINES) {
      for (const rail of rails) expect(COUNTRY_PAYOUT_RAILS).toContain(rail);
    }
  });

  it.each(["en", "th", "vi"] as const)(
    "given a %s member > then no onboarding line promises LINE Pay",
    (locale) => {
      const lines = ONBOARDING_COPY.map((line) =>
        locale === "en" ? line : translateCopy(line, locale),
      );
      for (const line of lines) {
        expect(line).not.toMatch(/line\s*pay|ไลน์\s*เพย์/i);
      }
    },
  );
});

describe("onboarding route wiring", () => {
  it("is a declared route, reachable without auth", () => {
    const routes = read("src/navigation/routes.ts");
    expect(routes).toMatch(/\| "onboarding"/);
    expect(routes).toMatch(
      /id: "onboarding",\s*webPath: "\/onboarding",\s*nativePath: "\/onboarding",[^}]*?requiresAuth: false/,
    );
  });

  it("is a root Stack screen OUTSIDE Stack.Protected, so a logged-out first launch can reach it", () => {
    const layout = read("app/_layout.tsx");
    const protectedList =
      layout.match(/PROTECTED_SCREEN_NAMES = \[([\s\S]*?)\] as const;/)?.[1] ??
      "";
    expect(protectedList).not.toContain('"onboarding"');
    // Both guarded blocks (logged-out and logged-in) must leave it alone: a
    // screen inside either is removed from the navigator for half the members.
    const protectedBlocks =
      layout.match(/<Stack\.Protected[\s\S]*?<\/Stack\.Protected>/g) ?? [];
    expect(protectedBlocks.length).toBeGreaterThan(0);
    for (const block of protectedBlocks) {
      expect(block).not.toMatch(/name="onboarding"/);
    }
    expect(layout).toMatch(/<Stack\.Screen name="onboarding"/);
  });

  it("gates ONLY the Home tab, so deep links to every other route never meet it", () => {
    const routeFiles = readdirSync(resolve(appRoot, "app"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx"))
      .map((entry) => resolve(entry.parentPath, entry.name));
    expect(routeFiles.length).toBeGreaterThan(40);
    // Match the import, not the word: app/_layout.tsx names the hook in a
    // comment to explain why the screen sits outside Stack.Protected.
    const gated = routeFiles.filter((file) =>
      /from "@mobile\/onboarding\/useOnboardingGate"/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(gated).toEqual([resolve(appRoot, "app/(tabs)/index.tsx")]);
  });

  it("reads the flag once at mount and never subscribes — a late flip must not unmount Home or yank a member into the intro", () => {
    /*
     * `useUiFlag` starts at its safe default and re-reads after PostHog
     * reports. Subscribed, that meant Home mounting on "off", being torn down
     * for the loading state when the flag flipped to "on", and mounting again
     * once the device flag resolved — on every launch, for every returning
     * member — and a first install whose flags loaded after consent being
     * pulled off Home into the intro mid-session. The behavioural proof is
     * onboarding-gate.render.test.tsx; this pins the shape.
     */
    const gate = read("src/onboarding/useOnboardingGate.ts");
    expect(gate).toMatch(/getUiFlag\(/);
    expect(gate).not.toMatch(/useUiFlag\(/);
  });

  it("reads the market toggle from app-chrome, and only once it has settled", () => {
    /*
     * `useSessionAppChrome` answers instantly with the compiled default, which
     * for onboarding is "hidden" — a gate that latched on that would never show
     * the intro on the launch it is for. The status variant carries `settled`.
     */
    const gate = read("src/onboarding/useOnboardingGate.ts");
    expect(gate).toMatch(/useSessionAppChromeStatus\(\)/);
    expect(gate).toMatch(/chrome\.features\.onboarding === "live"/);
    expect(gate).toMatch(/chromeSettled\s*\?/);
  });

  it("redirects imperatively, the way /profile does — <Redirect> cannot reach the root stack from inside (tabs)", () => {
    const home = read("app/(tabs)/index.tsx");
    expect(home).toMatch(/router\.replace\("\/onboarding"/);
    // Match the JSX shape, not the word: the comment above the effect names
    // <Redirect> on purpose to explain why it is not used.
    expect(home).not.toMatch(/<Redirect\s+href/);
    // The deferral is the load-bearing half: replacing during the tab scene's
    // mount leaves a blank tab. Both redirects share one helper.
    expect(home).toMatch(/deferRootNavigation\(/);
  });

  it("defers root navigation with the shared helper, never the deprecated InteractionManager", () => {
    /*
     * React Native 0.86 deprecates InteractionManager ("refactor long tasks
     * into smaller ones, and use `requestIdleCallback` instead"). Idle time is
     * the wrong scheduler for a redirect — it can be starved on a busy screen,
     * stranding the member on a tab that should have moved on — so both sites
     * use two animation frames instead. This walks every route file so the
     * next one cannot quietly reintroduce it.
     */
    const routeFiles = readdirSync(resolve(appRoot, "app"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx"))
      .map((entry) => resolve(entry.parentPath, entry.name));
    expect(routeFiles.length).toBeGreaterThan(40);
    const offenders = routeFiles.filter((file) =>
      /InteractionManager/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);

    // And the helper both sites reach for actually defers past a frame.
    const helper = read("src/navigation/deferRootNavigation.ts");
    expect(helper).toMatch(/requestAnimationFrame\(/);
    expect(helper).toMatch(/cancelAnimationFrame\(/);
    // The CALL, not the word: the helper's docblock names the deprecation's
    // suggested replacement on purpose, to explain why it is not used.
    expect(helper).not.toMatch(/requestIdleCallback\(/);
  });

  it("kicks the entrance springs from an effect, never during render", () => {
    /*
     * Caught on the device, not by a test: Metro logged "[Reanimated] Reading
     * from `value` during component render" dozens of times per launch. The
     * warning was pointing at something real. LogoChip and PayoutPill each read
     * AND wrote a shared value straight in the component body, behind a
     * `=== 0` guard that was trying to make a render idempotent. A render-phase
     * write is a side effect React is free to run twice or discard, so the
     * spring could restart on a re-render or never start at all. Both cards now
     * share one hook whose writes live in its effect, which is idempotent for
     * free.
     */
    const screen = read("src/onboarding/OnboardingScreen.tsx");

    expect(screen).toMatch(/^function useEntranceProgress\(/m);
    expect(
      screen.match(/useEntranceProgress\(index, reducedMotion\)/g),
    ).toHaveLength(2);

    /*
     * Every write to the shared value belongs to that hook's effect. Anchored
     * at a line start so the docblock above it, which quotes the old guard in
     * order to explain why it is gone, cannot be mistaken for live code.
     */
    const hook =
      /function useEntranceProgress\([\s\S]*?\n}\n/.exec(screen)?.[0] ?? "";
    expect(hook).toMatch(/useEffect\(\(\) => \{/);
    expect(screen.match(/^\s+progress\.value =/gm) ?? []).toHaveLength(2);
    expect(hook.match(/^\s+progress\.value =/gm) ?? []).toHaveLength(2);

    // The render-phase guard must not come back here or in a sibling.
    for (const file of [
      "src/onboarding/OnboardingScreen.tsx",
      "src/onboarding/OnboardingBackdrop.tsx",
    ]) {
      expect(read(file)).not.toMatch(/^\s+if \([^)]*\.value ===/m);
    }
  });

  it("keeps the v2 story intro on the same rule: no render-phase `.value ===` guard", () => {
    /*
     * The v2 screen, its progress bars and its slide art all drive shared
     * values (entrance, fill, crossfade). The same device-caught defect would
     * return the moment one of them guarded a write with a render-time read.
     */
    const files = onboardingV2Files();
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const file of files) {
      expect(read(file), file).not.toMatch(/^\s+if \([^)]*\.value ===/m);
    }
  });
});
