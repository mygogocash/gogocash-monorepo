import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { shortcutCardCatalog } from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_ROUTE } from "@mobile/features/orderIdClaim";
import { translateCopy } from "@mobile/i18n/messages";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/**
 * The missing-invite claim as a sub-page (owner call 2026-09-16).
 *
 * It began as a form in the middle of the Referral page and came off it for the
 * reason the missing-orders claim is not on the Wallet page: that page is
 * share-and-earn, and the very large majority have nothing to report.
 */
describe("the missing-invite sub-page", () => {
  it("given the Referral page > then the claim form is no longer inline on it", () => {
    const source = read("src/screens/CustomerReferralScreen.tsx");

    expect(source).not.toContain("MissingInviterClaimCard");
  });

  it("given the Referral page > then it offers the claim as a shortcut card", () => {
    const source = read("src/screens/CustomerReferralScreen.tsx");

    expect(source).toContain('cards={["withdraw", "missingInvite"]}');
  });

  it("given the card > then it opens the sub-page that holds the form", () => {
    const group = read("src/components/ShortcutCardGroup.tsx");
    const route = read("app/missing-invite.tsx");

    expect(group).toContain('missingInvite: "/missing-invite"');
    expect(route).toContain("CustomerMissingInviteScreen");
  });

  it("given the sub-page > then it is the only place the form now lives", () => {
    const screen = read("src/screens/CustomerMissingInviteScreen.tsx");

    expect(screen).toContain("MissingInviterClaimCard");
  });

  /*
   * The house rule every shortcut card follows: the card's accent names the
   * page it opens. A card headed one thing that opens a page headed another is
   * the exact defect the terms card was corrected for.
   *
   * The same string is also the heading inside the page — the shape Missing
   * Orders set, which renders its own title in its back bar and above its
   * intro from one source.
   */
  it("given the card's accent > then it is the sub-page's own title", async () => {
    const { webReferralPage } = await import("@mobile/design/webDesignParity");

    expect(shortcutCardCatalog.missingInvite.accent).toBe(
      webReferralPage.claim.title,
    );
  });

  it("given Thai > then both the card and the page title are translated", () => {
    const untranslated = [
      shortcutCardCatalog.missingInvite.title,
      shortcutCardCatalog.missingInvite.accent,
    ].filter((line) => translateCopy(line, "th") === line);

    expect(untranslated).toEqual([]);
  });

  /*
   * ShortcutCardGroup states the invariant itself: "The pages that host these
   * are behind the auth guard, and so are the routed destinations, so a member
   * seeing a card can always reach it — no card ever bounces someone to the
   * sign-in screen."
   *
   * `/missing-invite` shipped breaking it (#2757): it mounts the session-bound
   * claim form, and it was in neither PROTECTED_SCREEN_NAMES nor routes.ts, so a
   * signed-out deep link reached the form instead of `/login`.
   *
   * Derived from the destination map rather than a list of names, so the next
   * card added cannot arrive unguarded. Public destinations are named here with
   * a reason instead of being silently skipped.
   */
  it("every shortcut-card destination is auth-guarded, or publicly reachable on purpose", () => {
    const group = read("src/components/ShortcutCardGroup.tsx");
    const layout = read("app/_layout.tsx");

    const mapBody =
      group.match(/SHORTCUT_CARD_ROUTES = \{([\s\S]*?)\} as const;/)?.[1] ?? "";
    expect(mapBody).not.toBe("");

    // `missingOrders` routes through ORDER_ID_CLAIM_ROUTE, so resolve the
    // constant rather than reading a literal that is not there.
    const destinations = [
      ...mapBody.matchAll(/^\s*\w+:\s*(?:"([^"]+)"|ORDER_ID_CLAIM_ROUTE)/gm),
    ].map(([, literal]) => literal ?? ORDER_ID_CLAIM_ROUTE);
    expect(destinations.length).toBeGreaterThan(0);

    // Legal pages are readable before sign-in by design — a member cannot be
    // asked to accept Terms they must authenticate to read.
    const DELIBERATELY_PUBLIC = new Set(["/terms-of-service"]);

    const protectedNames =
      layout.match(/PROTECTED_SCREEN_NAMES = \[([\s\S]*?)\] as const;/)?.[1] ?? "";
    expect(protectedNames).not.toBe("");

    const unguarded = destinations.filter((destination) => {
      if (DELIBERATELY_PUBLIC.has(destination)) return false;
      const screen = destination.replace(/^\//, "");
      // A directory route is listed as `<name>/index`; a leaf as `<name>`.
      if (
        protectedNames.includes(`"${screen}"`) ||
        protectedNames.includes(`"${screen}/index"`)
      ) {
        return false;
      }
      // Wallet/Favorites precedent: a screen may self-guard with a Redirect.
      const routeFile = (() => {
        for (const candidate of [`app/${screen}.tsx`, `app/${screen}/index.tsx`]) {
          try {
            return read(candidate);
          } catch {
            continue;
          }
        }
        return "";
      })();
      return !routeFile.includes("buildProtectedLoginRedirect");
    });

    expect(unguarded).toEqual([]);
  });
});
