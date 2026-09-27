import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { COUNTRY_PAYOUT_RAILS } from "@gogocash/contracts";
import { translateCopy } from "@mobile/i18n/messages";
import { ONBOARDING_CARD_COPY } from "@mobile/onboarding/onboardingCopy";
import {
  markOnboardingSeen,
  ONBOARDING_FLAG_DEFAULT,
  ONBOARDING_FLAG_KEY,
  ONBOARDING_FLAG_VARIANTS,
  ONBOARDING_COPY,
  ONBOARDING_SEEN_STORAGE_KEY,
  readOnboardingSeen,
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

  it("covers all three cards, title and body", () => {
    // Catches the reverse drift: a card added to the array but its copy never
    // reaching the catalogue, which would ship English to a Thai member.
    expect(ONBOARDING_CARD_COPY).toHaveLength(3);
    for (const card of ONBOARDING_CARD_COPY) {
      expect([...ONBOARDING_COPY]).toContain(card.title);
      expect([...ONBOARDING_COPY]).toContain(card.body);
    }
  });

  it.each(["th", "vi"] as const)(
    "given a %s member > then no onboarding line falls back to English",
    (locale) => {
      const fallbacks = ONBOARDING_COPY.filter(
        (line) => translateCopy(line, locale) === line,
      );
      expect(fallbacks).toEqual([]);
    },
  );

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
    for (const file of requires) {
      expect(existsSync(resolve(appRoot, "assets/onboarding", file))).toBe(
        true,
      );
    }
    // The reverse: a logo dropped from the cards takes its asset with it, so
    // the bundle never carries a mark nothing draws.
    const bundled = readdirSync(resolve(appRoot, "assets/onboarding")).filter(
      (name) => name.endsWith(".webp"),
    );
    expect([...requires].sort()).toEqual([...bundled].sort());
  });
});

/*
 * The payouts card is a promise about money, so it may name only the rails the
 * country registry can settle (packages/contracts country-registry.ts):
 * TH bank + PromptPay + crypto, VN/PH/LA crypto only, crypto being a USDT/USDC
 * send to an EVM address. LINE Pay was never a rail in any market, and Base,
 * World and Telegram were never payout networks.
 */
describe("onboarding payouts card", () => {
  const PAYOUTS_BODY =
    "Withdraw by bank transfer, PromptPay or a crypto wallet, depending on your country.";

  function payoutTiles(): { ids: string[]; labels: string[]; assets: string[] } {
    const cards = read("src/onboarding/onboardingCards.ts");
    const block = cards.slice(
      cards.indexOf("const PAYOUT_LOGOS"),
      cards.indexOf("const ART_BY_CARD"),
    );
    expect(block.length).toBeGreaterThan(0);
    const all = (pattern: RegExp) =>
      [...block.matchAll(pattern)].map((match) => match[1]);
    return {
      ids: all(/id:\s*"([\w-]+)"/g),
      labels: all(/label:\s*"([^"]+)"/g),
      assets: all(/require\("\.\.\/\.\.\/assets\/onboarding\/([\w-]+\.webp)"\)/g),
    };
  }

  it("given the payouts card > then its body names the registry's rails and hedges by country", () => {
    const payouts = ONBOARDING_CARD_COPY.find((card) => card.id === "payouts");
    expect(payouts?.body).toBe(PAYOUTS_BODY);
    // A rail added to or dropped from the registry must revisit this line.
    expect([...COUNTRY_PAYOUT_RAILS]).toEqual(["bank", "promptpay", "crypto"]);
  });

  it.each([
    [
      "th",
      "ถอนเงินผ่านบัญชีธนาคาร พร้อมเพย์ หรือกระเป๋าคริปโต ตามที่ประเทศของคุณรองรับ",
    ],
    [
      "vi",
      "Rút tiền qua chuyển khoản ngân hàng, PromptPay hoặc ví crypto, tùy theo quốc gia của bạn.",
    ],
  ] as const)(
    "given a %s member > then the payouts body is the reviewed translation",
    (locale, expected) => {
      expect(translateCopy(PAYOUTS_BODY, locale)).toBe(expected);
    },
  );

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

  it("given the payout tiles > then only a wallet that receives on a payout chain is drawn", () => {
    // MetaMask holds a plain EVM address on Polygon, BNB Chain and Celo — the
    // chains withdraw-chain.ts settles on. LINE Pay, Base, World and Telegram
    // are not payout destinations.
    const tiles = payoutTiles();
    expect(tiles.ids).toEqual(["metamask"]);
    expect(tiles.labels).toEqual(["MetaMask"]);
    expect(tiles.assets).toEqual(["payout-metamask.webp"]);
  });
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
