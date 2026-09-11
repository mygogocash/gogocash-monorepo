import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// `sharedClient` reaches the real, Flow-typed react-native through the analytics
// bus, which the node env cannot parse ("Unexpected token 'typeof'"). Mocked
// before the resource is imported, the same way missing-order-resource.test.ts
// does — these assertions are about the cache key and the page size, not HTTP.
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

import {
  NOTIFICATION_ACTIVITY_EVENT_KEYS,
  NOTIFICATION_ACTIVITY_PATHS,
  resolveNotificationActivityPath,
} from "@gogocash/contracts";
import {
  ACTIVITY_PAGE_SIZE,
  ACTIVITY_PAGE_SUMMARY_TEMPLATE,
  resolveActivityQueryKey,
} from "@mobile/account/activityResource";
import { profileHubMenuItems } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import { isProfileSectionPath } from "@mobile/navigation/profileSectionNav";
import { mobileParityRoutes } from "@mobile/navigation/routes";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (rel: string) =>
  fs.readFileSync(path.join(mobileRoot, rel), "utf8");

const IDENTITY = {
  accountId: "64b7f0c2a1b2c3d4e5f60718",
  accessToken: "token",
} as never;

/**
 * #2302 — the Activity screen.
 *
 * Half of these assert REGISTRATION rather than behaviour. That is deliberate:
 * a screen in this app is reachable only if six separate lists mention it, and
 * five of those fail silently — an unregistered route is reachable signed out,
 * loses the desktop rail, unlights the Profile tab, and gets a fallback icon,
 * all without an error anywhere.
 */
describe("Activity screen (#2302)", () => {
  describe("navigation registration", () => {
    it("given the profile menu > then one entry serves phone, rail and popover", () => {
      // `useLegalProfileMenuItems` feeds CustomerProfileScreen (phone hub),
      // AccountPageShell (desktop rail) AND CustomerProfileMenu (header
      // popover) from this single list, which is why the ticket's "same route
      // in the desktop account sidebar" needs no second declaration.
      expect(profileHubMenuItems).toContainEqual({
        label: "Activity",
        href: "/activity",
        activePrefix: "/activity",
      });
    });

    it("given the menu label > then the icon map names it", () => {
      // Source-read, not imported: the icon module pulls phosphor-react-native,
      // which the node env cannot parse. getProfileMenuIcon falls back to
      // FileTextIcon for an unknown label, so a missing entry here ships a
      // document icon on a notifications row — silently.
      expect(read("src/components/profileMenuIcons.ts")).toMatch(
        /^\s*Activity: ActivityIcon,$/m,
      );
    });

    it("given the route catalog > then /activity requires auth", () => {
      const route = mobileParityRoutes.find((entry) => entry.id === "activity");
      expect(route).toMatchObject({
        id: "activity",
        webPath: "/activity",
        nativePath: "/activity",
        requiresAuth: true,
      });
    });

    it("given the expo layout > then the screen is inside Stack.Protected", () => {
      // Reading the source because the list is a module-private const: an
      // omission here makes the member's own money events reachable signed out.
      expect(read("app/_layout.tsx")).toMatch(/"activity",/);
    });

    it("given the profile-section prefixes > then the rail and tab stay lit", () => {
      expect(isProfileSectionPath("/activity")).toBe(true);
    });

    it("given robots.txt rules > then /activity is disallowed", () => {
      expect(read("scripts/webPublicContent.mjs")).toMatch(/"\/activity",/);
    });

    it("given the footer tab bar > then there is still no sixth tab", () => {
      // The ticket is explicit: Home / Search / GoGoLink / Wallet / Profile.
      // Adding a file under app/ does not add a tab, but a later change might.
      const layout = read("app/(tabs)/_layout.tsx");
      expect(layout).not.toMatch(/name="activity"/);
    });
  });

  describe("row destinations", () => {
    it("given every catalog event > then it opens a declared in-app path", () => {
      for (const key of NOTIFICATION_ACTIVITY_EVENT_KEYS) {
        expect(NOTIFICATION_ACTIVITY_PATHS).toContain(
          resolveNotificationActivityPath(key),
        );
      }
    });

    it("given every destination > then a route exists to receive it", () => {
      // A contract path with no route is a tap that goes nowhere. The helper
      // link's /missing-orders is checked too, since the screen hardcodes it.
      const webPaths = new Set(mobileParityRoutes.map((route) => route.webPath));
      for (const destination of [
        ...NOTIFICATION_ACTIVITY_PATHS,
        "/missing-orders",
      ]) {
        expect(webPaths.has(destination)).toBe(true);
      }
    });
  });

  describe("query cache", () => {
    it("given a member, a page and a locale > then all three are in the key", () => {
      const key = resolveActivityQueryKey("https://api.test", IDENTITY, {
        locale: "th",
        page: 3,
      });
      // The account scope keeps one member's withdrawals out of another's
      // cache on a shared device; the page keeps Next from serving page 1; the
      // locale keeps a language switch from re-serving the old language, since
      // the API renders the row copy.
      expect(key[2]).toBe("64b7f0c2a1b2c3d4e5f60718");
      expect(key[3]).toEqual({ locale: "th", page: 3 });
    });

    it("given a language switch > then the key changes", () => {
      expect(
        resolveActivityQueryKey("https://api.test", IDENTITY, { locale: "th" }),
      ).not.toEqual(
        resolveActivityQueryKey("https://api.test", IDENTITY, { locale: "en" }),
      );
    });

    it("given no page > then it normalises to page 1 rather than a second entry", () => {
      expect(resolveActivityQueryKey("https://api.test", IDENTITY)).toEqual(
        resolveActivityQueryKey("https://api.test", IDENTITY, { page: 1 }),
      );
    });

    it("given a page size > then it matches the API default", () => {
      // A mismatch makes `totalPages` describe a different pagination than the
      // one the buttons step through.
      expect(ACTIVITY_PAGE_SIZE).toBe(20);
    });
  });

  describe("copy", () => {
    it.each(["th", "vi"] as const)(
      "given %s > then the empty state is translated, not English",
      (locale) => {
        const title = translateCopy("Nothing yet.", locale);
        const body = translateCopy(
          "Shop with cashback on to see activity here.",
          locale,
        );
        expect(title).not.toBe("Nothing yet.");
        expect(body).not.toBe("Shop with cashback on to see activity here.");
      },
    );

    it("given the empty state > then it reads as the sentence the ticket specified", () => {
      expect(
        `${translateCopy("Nothing yet.", "en")} ${translateCopy(
          "Shop with cashback on to see activity here.",
          "en",
        )}`,
      ).toBe("Nothing yet. Shop with cashback on to see activity here.");
    });

    it.each(["th", "vi"] as const)(
      "given %s > then the page label reuses the shared web catalog",
      (locale) => {
        // "Activity" is already translated in packages/i18n; adding it to the
        // mobile overlay would shadow that entry for no benefit.
        expect(translateCopy("Activity", locale)).not.toBe("Activity");
      },
    );

    it.each(["th", "vi"] as const)(
      "given %s > then the helper link and error copy are translated",
      (locale) => {
        expect(translateCopy("Missing an order?", locale)).not.toBe(
          "Missing an order?",
        );
        expect(
          translateCopy("We could not load your activity.", locale),
        ).not.toBe("We could not load your activity.");
        expect(translateCopy("Activity pages", locale)).not.toBe(
          "Activity pages",
        );
      },
    );

    it.each(["en", "th", "vi"] as const)(
      "given %s > then the page summary keeps all three placeholders",
      (locale) => {
        const summary = translateCopy(ACTIVITY_PAGE_SUMMARY_TEMPLATE, locale);
        // A translation that drops a token renders a literal "{total}" at the
        // member; one that keeps them lets the translator move them.
        for (const token of ["{page}", "{pageCount}", "{total}"]) {
          expect(summary).toContain(token);
        }
      },
    );

    it("given the screen source > then server copy is never passed through tc()", () => {
      // The API already localized `title` and `body`. `tc()` looks up by
      // English text, so a server sentence colliding with a catalog entry would
      // render that entry's translation — fluent, and about something else.
      const source = read("src/screens/CustomerActivityScreen.tsx");
      expect(source).not.toMatch(/tc\(\s*item\.(title|body)/);
      expect(source).toMatch(/\{item\.title\}/);
      expect(source).toMatch(/\{item\.body\}/);
    });
  });
});
