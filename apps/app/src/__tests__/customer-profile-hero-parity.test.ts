import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Wave 3 (Agent D) source-parity suite for the new profile hero. ProfileHeroCard is
// the Expo port of the web `CardProfile` (src/features/profile/component/CardProfile.tsx):
// avatar + name + GOGOPASS badge, a "User ID" row with a copy button, and a mint
// "invite link" chip with a copy button. The hero pulls its label/value/a11y strings
// from the shared `webProfileHeroCard` constant and copies via the cross-platform
// `copyToClipboard`, surfacing a toast on success/failure. This is a source-read suite
// (the repo idiom for parity coverage) — it asserts the component wires those pieces
// up, not pixel output (the render suite proves it mounts).
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("Customer profile hero parity (web CardProfile)", () => {
  it("hero constant > given the shared webProfileHeroCard mock > then it carries the User ID + invite-link labels, values, and copy a11y strings", () => {
    const designFile = readMobileFile("src/design/webDesignParity.ts");

    expect(designFile).toContain("export const webProfileHeroCard");
    // User ID row: label, the mock 9-digit display value, copy a11y label + success toast.
    expect(designFile).toContain('userIdLabel: "User ID"');
    expect(designFile).toContain('userId: "204815963"');
    expect(designFile).toContain('userIdCopyAria: "Copy User ID"');
    expect(designFile).toContain('userIdCopiedToast: "User ID copied"');
    // Invite-link chip: label, copy a11y label + success toast, and the value reuses
    // the referral page's displayLink so the hero and referral page can't drift.
    expect(designFile).toContain('inviteLinkLabel: "invite link"');
    expect(designFile).toContain("inviteLink: webReferralPage.earn.displayLink");
    expect(designFile).toContain('inviteLinkCopyAria: "Copy invite link"');
    expect(designFile).toContain('inviteLinkCopiedToast: "Invite link copied"');
    expect(designFile).toContain("toastErrorMessages.copyFailed");
  });

  it("hero card > given the User ID row > then it renders the id, a copy button, and copies via copyToClipboard", () => {
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");

    // Reuses the shared constant rather than re-declaring copy.
    expect(heroFile).toContain("webProfileHeroCard");
    expect(heroFile).toContain('from "@mobile/design/webDesignParity"');
    // User ID label from the constant; the VALUE comes from the identity
    // resolver — live sessions render the real account id, never the fixture
    // (field bug 2026-07-10: fixture "204815963" showed and copied on live).
    expect(heroFile).toContain("webProfileHeroCard.userIdLabel");
    expect(heroFile).toContain("resolveProfileUserId(session)");
    expect(heroFile).not.toContain("{webProfileHeroCard.userId}");
    expect(heroFile).toContain("copyValue(userId,");
    // Owner redesign 2026-08-12 (GoGoCash_E2E_Customer_Card_Shadow.svg): the row
    // went horizontal — icon badge, label over value, copy button pinned right —
    // so the old `userIdValueRow` is now `metaRow` + `rowText`.
    expect(heroFile).toContain("metaRow");
    expect(heroFile).toContain("rowText");
    // A copy button with the a11y label, calling the cross-platform clipboard helper.
    expect(heroFile).toContain("webProfileHeroCard.userIdCopyAria");
    expect(heroFile).toContain("webProfileHeroCard.userIdCopiedToast");
    expect(heroFile).toContain('from "@mobile/lib/clipboard"');
    expect(heroFile).toContain("copyToClipboard(");
    // Copy affordance is an accessible button.
    expect(heroFile).toContain('accessibilityRole="button"');
  });

  it("hero card > given the invite link > then it renders the link, a copy button, and surfaces a toast", () => {
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");

    expect(heroFile).toContain("webProfileHeroCard.inviteLinkLabel");
    // Invite link comes from the shared referral resolver (real referral URL in
    // backend mode, fixture in fixtures mode) — same seam as the referral page.
    expect(heroFile).toContain("resolveReferralInviteLink(");
    expect(heroFile).toContain("invite.displayLink");
    expect(heroFile).toContain("copyValue(invite.inviteUrl,");
    expect(heroFile).not.toContain("{webProfileHeroCard.inviteLink}");
    expect(heroFile).toContain("webProfileHeroCard.inviteLinkCopyAria");
    expect(heroFile).toContain("webProfileHeroCard.inviteLinkCopiedToast");
    // Both rows now share one `metaRow` / `rowText` / `iconButton` treatment
    // (owner redesign 2026-08-12) instead of a bespoke invite chip.
    expect(heroFile).toContain("iconButton");
    expect(heroFile).toContain('ellipsizeMode="middle"');
    expect(heroFile).toMatch(/rowLabel:[\s\S]*textTransform: "uppercase"/);
    // Copy feedback goes through the toast hook (success/failure message).
    expect(heroFile).toContain('from "@mobile/hooks/useToast"');
    expect(heroFile).toContain("useToast(");
    expect(heroFile).toContain(".show(");
    // Failure path uses the shared failure copy.
    expect(heroFile).toContain("webProfileHeroCard.copyFailedToast");
  });

  it("hero card > given the identity block > then renders upload wiring and ProfileAvatarImage", () => {
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");
    const badgeFile = readMobileFile("src/components/GoGoPassBadge.tsx");

    // Membership marker, gated on the live tier. Owner redesign 2026-08-12: the
    // hero's standalone GOGOPASS chip folded into the status pill, which shows
    // the product name INSTEAD of "GoGoCash User" for a paying member. The chip
    // itself still ships — CustomerProfileMenu and AccountPageShell use it — so
    // its own contract is still asserted below.
    expect(heroFile).toContain('from "@mobile/components/ProfileStatusPill"');
    expect(heroFile).toContain("<ProfileStatusPill");
    expect(heroFile).toContain('from "@mobile/lib/membershipTier"');
    expect(heroFile).toContain("readMembershipTier(session.membership_tier)");
    expect(heroFile).not.toContain("webProfileWalletSummary.membershipTier");
    expect(badgeFile).toContain("isGoGoPassSubscriber");
    // Pill must hug its label inside column flex parents (desktop profile hero).
    expect(badgeFile).toContain('alignSelf: "flex-start"');
    // Desktop/web: avatar uses ProfileAvatarImage + upload hook; GoGoPass ring wraps it.
    expect(heroFile).toContain('from "@mobile/components/ProfileAvatarImage"');
    expect(heroFile).toContain("<ProfileAvatarImage");
    expect(heroFile).toContain('from "@mobile/hooks/useProfileAvatarUpload"');
    expect(heroFile).toContain("useProfileAvatarUpload");
    expect(heroFile).toContain('from "@mobile/components/GoGoPassAvatar"');
    expect(heroFile).toContain("<GoGoPassAvatar");
    expect(heroFile).toContain("pickAndUpload");
    expect(heroFile).toContain("Change photo");
  });

  it("hero card > given narrow viewports > then stacks meta rows full-width for easier mobile scanning", () => {
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");

    expect(heroFile).toContain("useWindowDimensions");
    expect(heroFile).toContain("metaStack");
    expect(heroFile).toContain("metaRow");
    expect(heroFile).toContain("bannerCompact");
  });

  it("hero card > given dark mode > then banner skips light-only gradient and adapts surface tokens", () => {
    const heroFile = readMobileFile("src/components/ProfileHeroCard.tsx");

    // Light web SVG gradient must not apply unconditionally in dark mode.
    expect(heroFile).toContain("colors.isDark");
    expect(heroFile).not.toContain("<View style={[styles.banner, bannerGradient]}>");
    // Owner redesign 2026-08-12: dark no longer falls back to a bare surface —
    // it gets its own card gradient. Light keeps the web radial-sheen banner.
    expect(heroFile).toMatch(
      /colors\.isDark \? \(\s*<LinearGradientFill direction="diagonal135" stops=\{BANNER_DARK_STOPS\} \/>\s*\) : \(\s*<ProfileBannerLightArtwork \/>/,
    );
    // Every themed surface still resolves through pickThemed, so a light-mode
    // member never inherits the dark card's near-black text or vice versa.
    expect(heroFile).toContain("pickThemed(colors, colors.ink,");
    expect(heroFile).toContain("pickThemed(colors, colors.primarySoft,");
    // The card's flat native fallback. Owner call 2026-08-12 moved the light
    // banner to the svg.svg artwork, whose base is #00A148, not colors.primary.
    expect(heroFile).toContain('pickThemed(colors, "#00A148", "#07594B")');
  });

  it("shared panel > given the rich profile panel > then it composes the hero above the cashback + personal sections", () => {
    // The hero is mounted by the shared ProfileInfoPanel (used by both /profile desktop
    // and /profile/info), so a refactor that drops it from the panel is caught here.
    const panelFile = readMobileFile("src/components/ProfileInfoPanel.tsx");

    expect(panelFile).toContain('from "@mobile/components/ProfileHeroCard"');
    expect(panelFile).toContain("<ProfileHeroCard");
  });
});
