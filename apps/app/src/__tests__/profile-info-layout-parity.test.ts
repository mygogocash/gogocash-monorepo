import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors } from "@mobile/theme/colorPalettes";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(mobileRoot, rel), "utf8");

/** Assertions about which colours a style USES must ignore ones it merely documents. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

function styleBlock(src: string, name: string): string {
  const start = src.indexOf(`${name}: {`);
  if (start < 0) return "";
  const end = src.indexOf("},", start);
  return end < 0 ? src.slice(start) : src.slice(start, end);
}

const panel = read("src/components/ProfileInfoPanel.tsx");
const auth = readCustomerAuthSources(mobileRoot);

/**
 * Owner call 2026-08-12. Two changes to the Personal Information layout:
 *
 * 1. Its fields were 56px tall with a 1px border while the sign-in page used
 *    44 (mobile) / 48 (desktop) with 1.5px — the two screens read as different
 *    apps. The profile now copies sign-in exactly.
 * 2. The "Country & region" group sat in its own bordered card INSIDE the
 *    panel card, which itself contained bordered fields — three nested frames.
 *    The group card is replaced by a hairline above and below the section, so
 *    only the fields keep a border.
 */
describe("Personal Information fields match the sign-in page", () => {
  it("sign-in remains the reference: 48 desktop / 44 mobile at 1.5px", () => {
    // Guards the assumption the rest of this file is pinned to. If sign-in
    // changes, this fails first and points at the real source of truth.
    expect(styleBlock(auth, "phoneInput")).toContain("height: 48");
    expect(styleBlock(auth, "phoneInput")).toContain("borderWidth: 1.5");
    expect(styleBlock(auth, "phoneInputMobile")).toContain(
      "height: CONTROL_HEIGHT",
    );
    expect(auth).toContain("const CONTROL_HEIGHT = 44");
  });

  it("text inputs adopt the 44 mobile height and 1.5px border", () => {
    const box = styleBlock(panel, "inputBox");
    expect(box).toContain("minHeight: 44");
    expect(box).toContain("borderWidth: 1.5");
    expect(box).not.toContain("minHeight: 56");
  });

  it("dropdowns match the text inputs so a row never looks ragged", () => {
    const box = styleBlock(panel, "dropdownBox");
    expect(box).toContain("minHeight: 44");
    expect(box).toContain("borderWidth: 1.5");
  });

  it("both field kinds grow to 48 on desktop, as sign-in does", () => {
    expect(styleBlock(panel, "inputBoxDesktop")).toContain("minHeight: 48");
    expect(styleBlock(panel, "dropdownBoxDesktop")).toContain("minHeight: 48");
    expect(panel).toContain("styles.inputBoxDesktop");
    expect(panel).toContain("styles.dropdownBoxDesktop");
  });

  it("the inner TextInput fits inside the shorter shell", () => {
    // 52 was taller than the new 44 shell and would force it open again.
    const inner = styleBlock(panel, "textInput");
    expect(inner).not.toContain("minHeight: 52");
    expect(inner).toContain("minHeight: 40");
  });
});

describe("Country & region is delimited by lines, not a frame", () => {
  it("the group no longer paints its own card", () => {
    const box = styleBlock(panel, "regionBox");
    expect(box).not.toContain("borderWidth: 1");
    expect(box).not.toContain("backgroundColor: colors.fieldMuted");
  });

  it("a hairline is rendered above and below the section", () => {
    expect(styleBlock(panel, "regionRule")).toContain("backgroundColor");
    // Rendered twice — one rule opens the section, one closes it.
    const uses = panel.match(/styles\.regionRule/g) ?? [];
    expect(uses.length).toBe(2);
  });

  it("the heading and the fields themselves are unchanged", () => {
    expect(panel).toContain('tc("Country & region")');
    expect(panel).toContain("styles.regionGrid");
    expect(panel).toContain('tc("Zip Code")');
  });
});

/**
 * Owner call 2026-08-12: the visible label above each region field repeated
 * the field's own placeholder ("Country" over a box reading "Country"), so it
 * was deleted. The name is NOT lost — it moves to accessibilityLabel, because
 * a placeholder disappears the moment a value is chosen and would otherwise
 * leave the control nameless for assistive tech (WCAG 3.3.2).
 */
/**
 * Owner call 2026-08-12: Cancel is an outline button, not an underlined text
 * link. It pairs with the filled Save, so it matches that control's height and
 * radius and carries a neutral outline — a green one would read as a second
 * primary action sitting beside the real one.
 */
/**
 * Owner call 2026-08-12, after measuring: in edit mode this panel is 1,093px
 * against an 804px viewport, and Save sat 520px ABOVE the viewport when the
 * last field was in view — you had to scroll up to commit what you had just
 * finished typing. Commit actions move to the end of the section; Edit, a
 * mode switch that must be findable without scrolling, stays in the header.
 * This also matches ChangePasswordSection, which already puts its commit
 * button after its fields.
 */
describe("commit actions sit at the end of the section", () => {
  const source = stripComments(panel);
  const headerIndex = source.indexOf("styles.headerRow");
  const disclaimerIndex = source.indexOf("styles.privacyDisclaimer");
  const actionsIndex = source.indexOf("styles.editActionsRow");

  it("renders a dedicated action row after the fields", () => {
    expect(actionsIndex).toBeGreaterThan(-1);
    expect(actionsIndex).toBeGreaterThan(headerIndex);
    // after the last field group, at the foot of the card
    expect(actionsIndex).toBeGreaterThan(disclaimerIndex);
  });

  it("Edit stays in the header, above everything", () => {
    const editIndex = source.indexOf('tc("Edit")');
    expect(editIndex).toBeGreaterThan(headerIndex);
    expect(editIndex).toBeLessThan(disclaimerIndex);
  });

  it("Save and Cancel live only in the bottom row", () => {
    const afterActions = source.slice(actionsIndex);
    expect(afterActions).toContain('tc("Cancel")');
    expect(afterActions).toContain('tc("Save")');
    // and not left behind in the header
    const header = source.slice(headerIndex, disclaimerIndex);
    expect(header).not.toContain('tc("Cancel")');
  });
});

describe("Cancel is an outline button", () => {
  const cancel = stripComments(styleBlock(panel, "cancelBtn"));
  const editBtn = stripComments(styleBlock(panel, "editBtn"));

  it("is outlined, not filled", () => {
    expect(cancel).toContain("borderWidth:");
    expect(cancel).toContain('backgroundColor: "transparent"');
  });

  it("matches the paired Save control's height and radius", () => {
    const height = /height: (\d+)/.exec(editBtn)?.[1];
    expect(height).toBeDefined();
    expect(cancel).toContain(`height: ${height}`);
    expect(cancel).toContain("borderRadius: radii.chip");
  });

  it("stays neutral so it does not compete with the primary action", () => {
    expect(cancel).not.toContain("colors.primary");
    expect(cancel).not.toContain("colors.primaryDark");
  });

  it("drops the underline it had as a text button", () => {
    expect(stripComments(styleBlock(panel, "cancelBtnText"))).not.toContain(
      "textDecorationLine",
    );
  });
});

describe("Country & region fields label themselves", () => {
  it("the duplicated visible labels are gone", () => {
    expect(panel).not.toContain("styles.regionLabel");
  });

  it("every region control keeps an accessible name", () => {
    for (const field of ["Country", "State", "City", "Zip Code"]) {
      expect(panel).toContain(`accessibilityLabel={tc("${field}")}`);
    }
  });

  it("the dropdown component accepts and forwards that name", () => {
    expect(panel).toMatch(/accessibilityLabel[^}]*}:\s*{[^}]*placeholder/s);
  });
});

/**
 * Owner-approved "Set A" (2026-08-12 preview). Measured on the live app, an
 * editable field and a locked one were pixel-identical — same fill #121615,
 * same border #2A302E — and that border was also the section frame and the
 * divider colour, so field edges dissolved into the card. Set A separates all
 * three by brightness alone: available lifts, locked recedes, frame darkens.
 */
describe("Set A field colours — available vs locked vs frame", () => {
  const AVAILABLE_BG = "#171E1C";
  const AVAILABLE_BORDER = darkColors.controlLine;
  const LOCKED_BG = "#141817";
  const LOCKED_BORDER = "#1E2422";
  // The shared card token, dark palette. Owner call 2026-08-12: every section
  // frame in the app uses this one value — Personal Information briefly had a
  // darker override and stood out from the cards around it. The original
  // field-edge collision does not return, because that was fixed by lifting
  // the fields (now `colors.controlLine`, #2524), not by sinking the frame.
  const FRAME = "#2A302E";
  const DIVIDER = "#3A433F";

  it("available fields lift: lighter fill, brighter edge", () => {
    const box = styleBlock(panel, "inputBox");
    expect(box).toContain(AVAILABLE_BG);
    expect(box).toContain("colors.controlLine");
  });

  it("dropdowns use the available treatment, same as any other field", () => {
    const box = styleBlock(panel, "dropdownBox");
    expect(box).toContain(AVAILABLE_BG);
    expect(box).toContain("colors.controlLine");
  });

  it("locked fields recede, and are visibly not the available colours", () => {
    const box = styleBlock(panel, "inputBoxLocked");
    expect(box).toContain(LOCKED_BG);
    expect(box).toContain(LOCKED_BORDER);
    expect(box).not.toContain(AVAILABLE_BG);
    expect(box).not.toContain("colors.controlLine");
  });

  it("only the two uneditable fields (Email, Phone) get the locked style", () => {
    const uses = panel.match(/styles\.inputBoxLocked/g) ?? [];
    expect(uses.length).toBe(2);
  });

  it("each locked field is labelled, not just dimmed", () => {
    // Colour alone fails for low-vision and colour-blind users; the chip is
    // the non-colour channel carrying the same meaning.
    expect(panel).toContain('tc("Locked")');
    const chips = panel.match(/styles\.lockedTag\b/g) ?? [];
    expect(chips.length).toBe(2);
  });

  it("every section card shares one frame token — no per-card override", () => {
    for (const card of [
      "personalInfoPanel",
      "profileCashbackCard",
      "linkSectionCard",
    ]) {
      const block = stripComments(styleBlock(panel, card));
      expect(block).toContain("borderColor: colors.border");
      expect(block).not.toContain("#202624");
    }
  });

  /**
   * Owner call 2026-08-12 (follow-up): at the frame value the dividers were
   * too faint to do their job. They now sit at their OWN value — brighter than
   * the frame so the grouping reads, still dimmer than a field edge so the
   * original collision (field outline indistinguishable from section line)
   * does not come back.
   */
  it("dividers are their own value: brighter than the frame, dimmer than a field edge", () => {
    // Comments stripped: the block documents the values it sits between, and
    // a mention is not a usage.
    const rule = stripComments(styleBlock(panel, "regionRule"));
    expect(rule).toContain(DIVIDER);
    expect(rule).not.toContain(FRAME);
    expect(rule).not.toContain(AVAILABLE_BORDER);

    const channels = (hex: string) =>
      [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const [fr, fg, fb] = channels(FRAME);
    const [dr, dg, db] = channels(DIVIDER);
    const [br, bg, bb] = channels(AVAILABLE_BORDER);
    // strictly between the two, on every channel
    expect(dr).toBeGreaterThan(fr);
    expect(dg).toBeGreaterThan(fg);
    expect(db).toBeGreaterThan(fb);
    expect(dr).toBeLessThan(br);
    expect(dg).toBeLessThan(bg);
    expect(db).toBeLessThan(bb);
  });

  it("dividers render at a full pixel, not a sub-pixel hairline", () => {
    // hairlineWidth resolves to 0.5 on retina, which is what made them vanish.
    const rule = stripComments(styleBlock(panel, "regionRule"));
    expect(rule).toContain("height: 1");
    expect(rule).not.toContain("hairlineWidth");
  });

  it("available field edges share controlLine; locked and dividers stay pickThemed", () => {
    // #2524 lifted the available field edge on both themes via `controlLine`.
    // Locked fill/edge and the section divider remain dark-only pickThemed
    // overrides. Comments are stripped first: the file documents hexes in
    // prose, and a mention is not a usage.
    expect(stripComments(styleBlock(panel, "inputBox"))).toContain(
      "colors.controlLine",
    );
    const code = stripComments(panel);
    for (const value of [LOCKED_BORDER, DIVIDER]) {
      const idx = code.indexOf(value);
      expect(idx, `${value} should appear in the source`).toBeGreaterThan(-1);
      expect(code.slice(Math.max(0, idx - 120), idx)).toContain("pickThemed");
    }
  });
});
