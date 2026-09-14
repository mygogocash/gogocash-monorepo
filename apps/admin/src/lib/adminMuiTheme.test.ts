import { describe, expect, it } from "vitest";

import { CONTROL_HEIGHT, CONTROL_TEXT } from "../../scripts/control-system.mjs";
import { createAdminMuiTheme } from "./adminMuiTheme";

/**
 * The `lint:control-system` gate reads Tailwind class strings. MUI is styled
 * through emotion objects, so the gate is blind to this file — nothing would
 * report it if the MUI controls drifted off the ladder the rest of the admin is
 * held to. These tests are that gate's stand-in: they pin the theme's pixels to
 * `scripts/control-system.mjs` itself, so retuning the ladder fails here rather
 * than leaving nine Autocomplete screens quietly the wrong height.
 */

/** Tailwind spacing: `h-11` is 11 × 4px. */
function pxFromHeightClass(classes: string, prefix = ""): number {
  const match = new RegExp(`(?:^| )${prefix}h-(\\d+)(?: |$)`).exec(classes);
  if (!match) throw new Error(`no ${prefix}h-* in "${classes}"`);
  return Number(match[1]) * 4;
}

const DESKTOP = "@media (min-width: 1024px)";

function autocompleteOverrides(mode: "light" | "dark") {
  const overrides = createAdminMuiTheme(mode).components?.MuiAutocomplete
    ?.styleOverrides as Record<string, Record<string, unknown>> | undefined;
  if (!overrides) throw new Error("MuiAutocomplete overrides missing");
  return overrides;
}

describe("createAdminMuiTheme", () => {
  it("sizes the Autocomplete to the control ladder's large rung", () => {
    const { inputRoot } = autocompleteOverrides("light");

    expect(inputRoot.minHeight).toBe(pxFromHeightClass(CONTROL_HEIGHT.L));
    expect((inputRoot[DESKTOP] as { minHeight: number }).minHeight).toBe(
      pxFromHeightClass(CONTROL_HEIGHT.L, "lg:"),
    );
  });

  it("gives menu options the same height as the control that opens them", () => {
    // Read the NESTED key, not an `option` slot: MUI's default option rule is
    // listbox-scoped and out-specifies the bare slot, so a theme that only sets
    // `option` type-checks, passes an object-shaped assertion, and still
    // renders 33px rows. Pinning the nested selector pins what actually wins.
    const { listbox } = autocompleteOverrides("light");
    const option = listbox["& .MuiAutocomplete-option"] as Record<
      string,
      unknown
    >;

    expect(option.minHeight).toBe(pxFromHeightClass(CONTROL_HEIGHT.L));
    expect((option[DESKTOP] as { minHeight: number }).minHeight).toBe(
      pxFromHeightClass(CONTROL_HEIGHT.L, "lg:"),
    );
  });

  it("uses the control system's text size, not MUI's 16px default", () => {
    // CONTROL_TEXT.L is `text-sm`, which globals.css pins at 14px.
    expect(CONTROL_TEXT.L).toBe("text-sm");
    expect(createAdminMuiTheme("light").typography.fontSize).toBe(14);
    expect(autocompleteOverrides("light").input.fontSize).toBe(14);
  });

  it("paints the dropdown surface from theme tokens in both modes", () => {
    const light = autocompleteOverrides("light").paper;
    const dark = autocompleteOverrides("dark").paper;

    // Not MUI's own grey paper, and not the same paint in both modes — a dark
    // popper painted with the page colour has no edge against the page.
    expect(light.backgroundColor).toBe("var(--color-white)");
    expect(dark.backgroundColor).toBe("var(--color-gray-dark)");
    expect(light.backgroundColor).not.toBe(dark.backgroundColor);
    // `backgroundImage: none` cancels MUI's dark-mode elevation overlay, which
    // would otherwise lighten the token we just chose.
    expect(dark.backgroundImage).toBe("none");
  });

  it("focuses with the brand, not MUI's default blue", () => {
    const theme = createAdminMuiTheme("light");

    expect(theme.palette.primary.main).toBe("#465fff");
    const root = theme.components?.MuiOutlinedInput?.styleOverrides
      ?.root as Record<string, Record<string, unknown>>;
    expect(root["&.Mui-focused"].boxShadow).toBe(
      "0 0 0 3px rgba(70, 95, 255, 0.2)",
    );
  });
});
