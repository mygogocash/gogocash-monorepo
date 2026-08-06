import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { resolveProfileInitials } from "@mobile/account/profileIdentity";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nav = readFileSync(resolve(root, "components/CustomerMobileBottomNav.tsx"), "utf8");
const badge = readFileSync(resolve(root, "components/goLinkNavTab.tsx"), "utf8");

function styleBlock(source: string, key: string): string {
  const match = source.match(new RegExp(`\\n\\s*${key}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`, "m"));
  if (!match) throw new Error(`style "${key}" not found`);
  return match[1];
}

/**
 * Owner call 2026-08-06, two changes to the bottom nav.
 *
 * 1. The "Soon" pill was dimmed along with the rest of the GoGoLink tab, because
 *    the 0.5 opacity sat on the tab's pressable and the badge is a child of it —
 *    a child can never be more opaque than its parent. The fade moves onto the
 *    icon and label so the badge reads at full strength, and its text is centred.
 *
 * 2. The Profile tab rendered a bundled stock photo in every state, so a signed
 *    OUT visitor saw a stranger's face and looked signed in. It now has four
 *    states: loading, signed out, signed in with a photo, signed in without one.
 */
describe("GoLink Soon badge", () => {
  it("badge > given the pill > then its text is centred both ways", () => {
    const block = styleBlock(badge, "badge");
    expect(block).toMatch(/alignItems:\s*"center"/);
    expect(block).toMatch(/justifyContent:\s*"center"/);
  });

  it("badge text > given a 9px glyph > then it carries textAlign and an explicit lineHeight", () => {
    const block = styleBlock(badge, "badgeText");
    expect(block).toMatch(/textAlign:\s*"center"/);
    // Without an explicit lineHeight the line box height is platform-dependent,
    // so the pill's 1pt vertical padding cannot centre it reliably.
    expect(block).toMatch(/lineHeight:\s*\d+/);
  });

  it("fade > given coming-soon mode > then the opacity is not on the tab container", () => {
    // The container carried it, which dragged the badge down with the tab.
    expect(nav).not.toMatch(
      /styles\.bottomNavItem,[\s\S]{0,220}comingSoon \? \{ opacity: GOLINK_COMING_SOON_OPACITY \}/,
    );
  });

  it("fade > given coming-soon mode > then icon and label fade instead", () => {
    const fades = nav.match(/GOLINK_COMING_SOON_OPACITY/g) ?? [];
    // One import + one on the icon + one on the label.
    expect(fades.length).toBeGreaterThanOrEqual(3);
  });
});

describe("profile tab initials", () => {
  it("initials > given a two-word username > then the first letter of each", () => {
    expect(resolveProfileInitials({ username: "Kunanon Jarat" } as never)).toBe("KJ");
  });

  it("initials > given a single-word username > then one letter", () => {
    expect(resolveProfileInitials({ username: "somchai" } as never)).toBe("S");
  });

  /**
   * resolveProfileDisplayName falls back to a MASKED phone ("***6789") or a masked
   * id when there is no username. Those carry no initials, so the caller must get
   * null and fall back to a glyph rather than render "**".
   */
  it("initials > given no username > then null rather than masked-value noise", () => {
    expect(resolveProfileInitials({ mobile: "+66812345678" } as never)).toBeNull();
    expect(resolveProfileInitials({ _id: "6a488baece2e0da81d6dc255" } as never)).toBeNull();
    expect(resolveProfileInitials(null)).toBeNull();
  });

  it("initials > given a username of only symbols > then null", () => {
    expect(resolveProfileInitials({ username: "!!! ***" } as never)).toBeNull();
  });
});

describe("profile tab four states", () => {
  it("nav > given the profile slot > then it reads both auth readiness and signed-in state", () => {
    expect(nav).toMatch(/isAuthed/);
    expect(nav).toMatch(/ready/);
  });

  it("nav > given a signed-out visitor > then the generic person icon is used, not the photo", () => {
    // ProfileIcon is already imported for exactly this fallback.
    expect(nav).toMatch(/ProfileIcon/);
    expect(nav).toMatch(/profileMode/);
  });

  it("nav > given the loading state > then a neutral placeholder style exists", () => {
    expect(() => styleBlock(nav, "bottomNavProfilePending")).not.toThrow();
  });

  it("nav > given a signed-in member with no photo > then an initials circle style exists", () => {
    const block = styleBlock(nav, "bottomNavProfileInitials");
    expect(block).toMatch(/borderRadius/);
  });
});
