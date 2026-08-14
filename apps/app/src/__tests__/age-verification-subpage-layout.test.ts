import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";

/*
 * Founder call 2026-08-14: Age Verification joins the locked sub-page layout.
 *
 * It hand-rolled the same shape the frame replaced everywhere else — shell + a back bar
 * INSIDE a floating card + its own padding — which is exactly the duplication that lets a
 * spacing fix land on six pages and quietly miss the seventh.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerAgeVerificationScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
// Line comments first — a `/*` inside one would otherwise open a fake block comment and
// swallow the code behind it.
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

function styleBody(name: string): string {
  const match = source.match(new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`));
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2];
}

describe("Age Verification — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame instead of its own shell and bar", () => {
    expect(code).toContain("<ProfileSubPageFrame");
    expect(code).not.toContain("<AccountPageShell");
    // The hand-rolled back link and the card it lived in.
    expect(code).not.toContain('href="/profile"');
    expect(code).not.toContain("styles.topBar");
  });

  it("frame > drops the surface card it used to draw around itself", () => {
    // A bordered, shadowed card INSIDE the frame's sheet would be a card within a card,
    // and `marginTop: 18` left a strip of page background above a sheet meant to meet
    // the back bar.
    expect(code).not.toContain("styles.surface");
    expect(code).not.toContain("marginTop: 18");
  });

  it("keyboard > keeps the on-screen keyboard off the birth-date field", () => {
    // This page has a text input, so the frame must mount KeyboardAwareScreen for it —
    // the page used to wrap itself in one, and adopting the layout must not cost that.
    expect(code).toContain("keyboardAware");
    expect(code).not.toContain("<KeyboardAwareScreen");
  });

  it("nav > keeps the Profile tab lit without restating it", () => {
    // The frame defaults activeRouteId to "profile", which is what this page passed by
    // hand. Restating it is the drift the default removes.
    expect(code).not.toContain("activeRouteId");
  });

  it("rhythm > takes the locked 24/16 rather than its own padding", () => {
    // `card` carried `padding: spacing.lg` (24) inside a sheet that already gutters 16.
    expect(code).not.toMatch(/padding: spacing\.lg/);
  });

  /*
   * Founder call 2026-08-14: the shield sits UNDER the description, not above the title.
   *
   * Order is asserted rather than eyeballed because all three blocks are plain siblings in
   * one column — nothing but their sequence puts them where they are, so a later edit can
   * reorder them without any style changing.
   */
  it("order > title and description lead, then the shield, then the status", () => {
    // Scoped to the SCREEN's own markup. The mark is its own component defined above the
    // screen, so a whole-file index finds its definition rather than where it renders —
    // which would pass or fail on where the function happens to sit in the file.
    const screen = code.slice(code.indexOf("export function CustomerAgeVerificationScreen("));
    const title = screen.indexOf("styles.copy");
    const mark = screen.indexOf("<AgeVerificationSecurityMark");
    const status = screen.indexOf("isVerified ?");

    expect(title).toBeGreaterThan(-1);
    expect(mark).toBeGreaterThan(title);
    expect(status).toBeGreaterThan(mark);
  });

  /*
   * Founder call 2026-08-14, option 3: the mark becomes a shield SILHOUETTE with a keyhole
   * and the law it satisfies, replacing a mint rounded square that read as decorative
   * header chrome — the same square would have looked at home on any page in the app.
   */
  it("emblem > the mark is a shield SHAPE, not an icon in a box", () => {
    expect(code).toContain('from "react-native-svg"');
    expect(code).toContain("<Path");
    // The rounded-square frame it replaces.
    expect(code).not.toContain("styles.iconFrame");
  });

  it("emblem > the gradient id is a module constant, not a bare literal", () => {
    // react-native-svg resolves url(#id) against a document-wide table, so two mounts of
    // the same literal collide and the second paints with the first one's stops.
    expect(code).toContain("AGE_SHIELD_GRADIENT_ID");
    expect(code).toMatch(/const AGE_SHIELD_GRADIENT_ID\s*=/);
  });

  it("emblem > a keyhole sits over the shield", () => {
    expect(code).toContain("LockKeyholeIcon");
  });

  it("emblem > the PDPA tag is translated, not a hardcoded literal", () => {
    // A bare string here would render English to Thai members with nothing failing.
    expect(code).toMatch(/tc\((pdpaAgeVerifyProtectedTag|"PDPA protected")\)/);
  });

  it("emblem > the PDPA tag actually reaches Thai", () => {
    // `tc()` resolves Thai by looking the ENGLISH string up, so a missing entry is silent:
    // Thai members would simply read the English tag with nothing failing.
    const key = EN_VALUE_TO_KEY.get("PDPA protected");

    expect(key, '"PDPA protected" is not in the catalog').toBeDefined();
    expect(MESSAGES.th[key!]).toBe("คุ้มครองตาม PDPA");
  });

  /*
   * Founder call 2026-08-14: the two confirmation lines drop to regular weight, and the
   * birth date goes gray.
   *
   * `colors.muted` is the system's secondary-text colour — the description directly above
   * uses it — so this line now matches the rest of the app rather than shouting in bold ink.
   */
  it("confirmation > the birth date is regular weight, in the system gray", () => {
    const body = styleBody("storedBirthdate");

    expect(body).toContain("color: colors.muted");
    expect(body).not.toContain('fontWeight: "700"');
    expect(body).not.toContain('fontWeight: "600"');
  });

  it("confirmation > the success line is regular weight too", () => {
    expect(styleBody("hintSuccess")).not.toContain('fontWeight: "700"');
  });

  it("confirmation > the ERROR line keeps its weight", () => {
    // Deliberate asymmetry: a failure has to interrupt, a confirmation does not. Only the
    // success tone was asked for, and quietening the error alongside it would have been a
    // change nobody requested.
    expect(styleBody("hintError")).toContain('fontWeight: "700"');
  });

  /*
   * Founder call 2026-08-14: the mark and the verification status become ONE two-column
   * row — shield on the left; the PDPA tag and the confirmation stacked on the right. The
   * green tick goes: the shield badge above the words already says "verified", and a
   * second confirmation glyph beside it was saying it twice.
   */
  it("layout > the confirmation sits in the mark's second column, under the tag", () => {
    const mark = code.slice(
      code.indexOf("function AgeVerificationSecurityMark("),
      code.indexOf("export function CustomerAgeVerificationScreen("),
    );
    const tag = mark.indexOf("styles.securityTag");
    const slot = mark.indexOf("{children}");

    expect(mark).toContain("styles.securityColumn");
    expect(tag).toBeGreaterThan(-1);
    // The confirmation is passed in and renders BELOW the tag.
    expect(slot).toBeGreaterThan(tag);
  });

  it("layout > the shield is the first column, the stack the second", () => {
    const mark = code.slice(
      code.indexOf("function AgeVerificationSecurityMark("),
      code.indexOf("export function CustomerAgeVerificationScreen("),
    );

    expect(mark.indexOf("styles.securityShield")).toBeGreaterThan(
      mark.indexOf("styles.securityMark"),
    );
    expect(mark.indexOf("styles.securityColumn")).toBeGreaterThan(
      mark.indexOf("styles.securityShield"),
    );
    expect(styleBody("securityMark")).toContain('flexDirection: "row"');
  });

  it("layout > the green tick and its row are gone", () => {
    expect(code).not.toContain("CheckIcon");
    expect(code).not.toContain("styles.verifiedStatus");
  });

  it("layout > the confirmation is still announced as a summary", () => {
    // It moved, so its accessibility role has to move with it — otherwise the change
    // quietly costs screen-reader users the grouping.
    expect(code).toContain('accessibilityRole="summary"');
  });

  it("form > still renders for a member who has NOT verified", () => {
    // The confirmation moved out of the ternary it shared with the form; the form must
    // still be the other branch, or an unverified member gets no way to verify.
    expect(code).toMatch(/isVerified \? null : \(/);
    expect(code).toContain("styles.formRow");
  });

  it("content > keeps everything the page actually does", () => {
    for (const kept of [
      // The shield survives as an svg silhouette, not the boxed ShieldCheck icon.
      "AgeVerificationSecurityMark",
      "pdpaAgeVerifyTitle",
      "pdpaAgeVerifyBody",
      // #1425 — verified members get a status row, not a disabled form.
      "isVerified",
      "pdpaAgeVerifySuccess",
    ]) {
      expect(code).toContain(kept);
    }
  });
});
