import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The four Profile menu rows (Personal Information, My Rating Score, Withdraw Methods,
// Account Setting) open four pages that each hand-rolled the SAME frame: shell + back
// bar + white surface. `ProfileSubPageFrame` is the one implementation they now share,
// so the layout locked on /profile/info cannot drift page by page.
//
// Source-read suite — the repo idiom for layout parity. It is deliberately paired with
// browser verification: an earlier defect on this frame (a raw style array under
// `Link asChild`) rendered a blank error page while every source and mount test passed.
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

const FRAME_FILE = "src/components/ProfileSubPageFrame.tsx";

/** Every screen reached from the Profile menu's sub-nav. */
const SUB_PAGE_SCREENS = [
  "src/screens/CustomerProfileDetailScreen.tsx",
  "src/screens/CustomerCreditScoreScreen.tsx",
  "src/screens/CustomerWithdrawMethodScreen.tsx",
  "src/screens/CustomerAccountSettingsScreen.tsx",
  "src/screens/CustomerMissingOrdersScreen.tsx",
  "src/screens/CustomerFavoriteBrandsScreen.tsx",
];

describe("ProfileSubPageFrame (shared Profile sub-page layout)", () => {
  it("frame > given the locked layout > then it carries Home's sheet radius and the edge-to-edge shell", () => {
    const frameFile = readMobileFile(FRAME_FILE);
    const homeStyles = readMobileFile("src/screens/home/customerHomeStyles.ts");

    // Pinned to Home so the two surfaces stay one system.
    expect(homeStyles).toContain("borderTopLeftRadius: 34");
    expect(frameFile).toMatch(/const CONTENT_SHEET_RADIUS\s*=\s*34/);
    expect(frameFile).toMatch(
      /sheet:\s*\{[^}]*borderTopLeftRadius:\s*CONTENT_SHEET_RADIUS/,
    );
    expect(frameFile).toContain("contentEdgeToEdge");
    // Keeps the Profile tab lit in the bottom nav on all four sub-pages. Set once here
    // now, so `account-hub-parity` no longer asserts it per screen.
    //
    // It became a DEFAULT rather than a hardcoded value when My Wallet — which owns its
    // own tab — adopted the frame. The guarantee is unchanged for a page that passes
    // nothing, which is all four of them: the parameter default is "profile".
    expect(frameFile).toContain('activeRouteId = "profile"');
    expect(frameFile).toContain("activeRouteId={activeRouteId}");
    const screensThatKeepTheProfileTab = SUB_PAGE_SCREENS.filter(
      (screen) => !screen.endsWith("CustomerFavoriteBrandsScreen.tsx"),
    );
    for (const screen of screensThatKeepTheProfileTab) {
      expect(readMobileFile(screen)).not.toContain("activeRouteId");
    }
  });

  it("frame > given the shell's flex gap > then one wrapper holds the bar and the sheet", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    // The shell spaces its children with `gap: spacing.lg`; handing it a single child is
    // what keeps 24px from reappearing between the back bar and the sheet.
    // #2526 added a second TopBar mount in the sticky slot (before the stack);
    // the default path still keeps bar + sheet in one wrapper.
    const stackIndex = frameFile.indexOf("style={styles.stack}");
    const barIndex = frameFile.indexOf("<ProfileSubPageTopBar", stackIndex);
    const sheetIndex = frameFile.indexOf("styles.sheet", stackIndex);

    expect(stackIndex).toBeGreaterThan(-1);
    expect(barIndex).toBeGreaterThan(stackIndex);
    expect(sheetIndex).toBeGreaterThan(stackIndex);
  });

  it("frame > given a page with its own extras > then bottom clearance is still applied last", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    // `contentEdgeToEdge` strips the shell's bottom-nav clearance, so the frame re-adds
    // it — appended AFTER `contentStyle` so no page can drop it and bury its last rows
    // under the nav pill.
    //
    // The rhythm moved in FRONT of `contentStyle` on 2026-08-14. It used to be
    // `contentStyle ?? styles.defaultContent`, an either/or that let every page restate
    // its own gap and padding, and six pages drifted to five different answers.
    // `subpage-content-rhythm` owns that rule; this assertion only pins the ordering.
    expect(frameFile).toMatch(
      /const PROFILE_CONTENT_BOTTOM_GAP\s*=\s*mobileShellLayout\.bottomNavClearance\s*\+\s*18/,
    );
    // The clearance is room for the bottom nav, and the nav is phone-only, so
    // it is now gated on width — it was applied on desktop too, where it put
    // 126pt of dead space inside every card. Still LAST, so no page can drop
    // it; only the width decides. `subpage-content-rhythm` owns the rule.
    expect(frameFile).toMatch(
      /\[\s*styles\.defaultContent\s*,\s*contentStyle\s*,\s*isDesktop \? null : styles\.contentBottomClearance\s*,?\s*\]/,
    );
  });

  it("frame > given the back bar > then it clears the notch and never passes a raw style array", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    expect(frameFile).toMatch(/const PROFILE_TOP_BAR_TOP_GAP\s*=\s*32/);
    expect(frameFile).toMatch(
      /paddingTop:\s*insets\.top\s*\+\s*PROFILE_TOP_BAR_TOP_GAP/,
    );
    // The way back to the Profile menu, for all four sub-pages. `account-hub-parity`
    // used to assert this per screen, where an unrelated "/profile" string elsewhere in
    // the file could satisfy it.
    expect(frameFile).toContain('href="/profile"');
    // expo-router throws on an array style under `Link asChild` — it shipped a blank
    // error page once already.
    const linkBlocks = frameFile.match(/<Link\b[\s\S]*?<\/Link>/g) ?? [];
    expect(linkBlocks.length).toBeGreaterThan(0);
    for (const block of linkBlocks) {
      expect(block).not.toMatch(/style=\{\[/);
    }
  });

  it("short pages > given content shorter than the screen > then the sheet still fills the height", () => {
    const frameFile = readMobileFile(FRAME_FILE);
    const shellFile = readMobileFile("src/components/AccountPageShell.tsx");

    // Withdraw Method has two cards and stops halfway down, which left grey below the
    // sheet and read as the page having failed to finish rendering. The shell already
    // gives the scroll area `minHeight: 100%`; every level between it and the sheet has
    // to grow into that, or the fill stops at the first one that does not.
    expect(shellFile).toMatch(/pageMinFill:\s*\{[^}]*minHeight:\s*"100%"/);
    expect(shellFile).toMatch(/questContentFill:\s*\{[^}]*flexGrow:\s*1/);
    // Scoped to the opt-in, so the other 20 shell screens keep their current height
    // behaviour.
    expect(shellFile).toMatch(
      /contentEdgeToEdge\s*\?\s*styles\.questContentFill\s*:\s*null/,
    );
    expect(frameFile).toMatch(/stack:\s*\{[^}]*flexGrow:\s*1/);
    expect(frameFile).toMatch(/sheet:\s*\{[^}]*flexGrow:\s*1/);
  });

  /*
   * Money pages (Withdraw, MyCashback Withdraw, Add/Edit Withdrawal Method) adopt this
   * frame too, and for them "/profile" is the wrong way back — a member reaches Withdraw
   * from the Wallet. `onBackPress` lets a page hand the back row its own action while the
   * four Profile pages keep the plain link, so the locked layout does not fork.
   */
  it("back row > given a page that supplies onBackPress > then the row runs it instead of linking to /profile", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    // Optional prop, so the four existing pages are untouched.
    expect(frameFile).toMatch(/onBackPress\?: \(\) => void;/);
    // The link is the DEFAULT, not the only path: a supplied handler must bypass it,
    // otherwise a money page's back arrow silently lands on Profile.
    expect(frameFile).toContain("if (onBackPress) {");
    expect(frameFile).toContain("onPress={onBackPress}");
    // The handler branch must NOT sit inside Link — expo-router would navigate too.
    expect(frameFile).toMatch(
      /if \(onBackPress\) \{[\s\S]*?<Pressable[\s\S]*?\}\s*return \(\s*<Link asChild href="\/profile">/,
    );
    // ...and the four Profile pages keep the plain link.
    expect(frameFile).toContain('href="/profile"');
  });

  /*
   * My Wallet is a bottom-nav TAB, not a page reached from the Profile menu, and it
   * carries behaviour the four original pages never needed. Each of these is optional so
   * the pages already on the frame are untouched — adopting the layout must never cost a
   * page a feature it already had.
   */
  it("nav > given a page that owns a tab > then it can keep that tab highlighted", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    // Without this the frame hardcodes "profile", so the Wallet tab would render with
    // Profile lit up — a wrong answer, not a cosmetic one.
    expect(frameFile).toMatch(/activeRouteId\?: AccountRouteId;/);
    expect(frameFile).toContain('activeRouteId = "profile"');
    expect(frameFile).toContain("activeRouteId={activeRouteId}");
  });

  it("refresh > given a page with pull-to-refresh > then the frame forwards it", () => {
    const frameFile = readMobileFile(FRAME_FILE);

    expect(frameFile).toMatch(
      /onRefresh\?: \(\) => Promise<unknown> \| unknown;/,
    );
    expect(frameFile).toContain("onRefresh={onRefresh}");
  });

  it("scroll > given a page that moves its own scroll position > then the frame forwards the ref", () => {
    // The wallet returns a paging shopper to the top of the transaction list; on native
    // there is no DOM to scrollIntoView, so the handle has to come from the shell.
    const frameFile = readMobileFile(FRAME_FILE);

    expect(frameFile).toMatch(/scrollRef\?: RefObject<ScrollView \| null>;/);
    expect(frameFile).toContain("scrollRef={scrollRef}");
  });

  it("stickyHeader > given a page that pins chrome above the list > then the frame forwards it", () => {
    // #2526 — spend/all needs the month/direction block to sit outside the
    // shell scroller. Optional so the other ~30 frame pages stay untouched.
    const frameFile = readMobileFile(FRAME_FILE);

    expect(frameFile).toMatch(/stickyHeader\?: ReactNode;/);
    expect(frameFile).toContain("stickyHeader={");
    // Phone only: pinning above the whole desktop ScrollView would sit the
    // block on top of the profile rail.
    expect(frameFile).toContain(
      "const pinSticky = Boolean(stickyHeader) && !isDesktop;",
    );
    expect(frameFile).toContain("{isDesktop ? stickyHeader : null}");
  });

  it("screens > given all four Profile sub-pages > then each renders the shared frame", () => {
    for (const relativePath of SUB_PAGE_SCREENS) {
      expect(readMobileFile(relativePath)).toContain("<ProfileSubPageFrame");
    }
  });

  it("screens > given the shared frame > then none keeps a hand-rolled back bar or shell", () => {
    for (const relativePath of SUB_PAGE_SCREENS) {
      const screenFile = readMobileFile(relativePath);

      // The duplicates this extraction exists to remove. A new page copying one of them
      // back in is the drift the frame is meant to prevent.
      expect(screenFile).not.toMatch(/function \w*TopBar\(/);
      expect(screenFile).not.toContain("<AccountPageShell");
    }
  });
});

/*
 * Regression, found by the render suite the day Withdraw joined the frame (2026-08-13).
 *
 * The back row is a chevron plus the page title inside ONE Pressable, so with no explicit
 * label a screen reader names the control after the page. On every page converted before
 * Withdraw that read fine. On Withdraw it collided head-on with the button that moves the
 * money: two controls announcing "Withdraw, button", one of which goes back.
 */
describe("ProfileSubPageFrame back row — named as a back control, not as the page", () => {
  const frameFile = readMobileFile(FRAME_FILE);

  it("both branches carry the label, not just the handler one", () => {
    // The Link branch (no onBackPress) is the one four of the pages use; labelling only
    // the Pressable branch would have left the collision in place for most of them.
    expect(frameFile.match(/accessibilityLabel=\{backLabel\}/g)).toHaveLength(
      2,
    );
  });

  it("the label leads with the purpose and keeps the page name", () => {
    // Purpose first is what breaks the tie with a same-named action button; the title is
    // kept so a screen-reader user still hears which page they are on.
    expect(frameFile).toMatch(
      /const backLabel = `\$\{tc\("Back"\)\}: \$\{title\}`;/,
    );
  });

  it("the word is translated, not hardcoded English", () => {
    expect(frameFile).toContain('from "@mobile/i18n/useCopy"');
  });
});

describe("ProfileSubPageFrame back row — the Thai side exists", () => {
  it('"Back" resolves to Thai rather than falling back to English', async () => {
    // tc() resolves by looking the ENGLISH string up in the catalog, so a missing entry is
    // silent: Thai members would simply hear the English word with no test failing.
    const { EN_VALUE_TO_KEY, MESSAGES } = await import("@mobile/i18n/messages");
    const key = EN_VALUE_TO_KEY.get("Back");

    expect(key).toBeDefined();
    expect(MESSAGES.th[key!]).toBe("ย้อนกลับ");
  });
});
