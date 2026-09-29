import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

/*
 * Founder call 2026-08-13: every box on Withdraw takes the size of the boxes on Personal
 * Information — the page that owns the locked layout.
 *
 * Withdraw's controls were 56pt (both selects) and 52pt (the discount field) against
 * Personal Information's 44pt. This is the SAME drift ProfileInfoPanel already fixed on
 * its own side, and its comment names the symptom exactly: "56 at 1px here against 48/44
 * at 1.5 there — and read as different apps." Withdraw was the screen still at 56.
 *
 * Pinned by READING the reference file rather than by re-typing 44, so retuning Personal
 * Information fails here until Withdraw is retuned with it. A second literal is precisely
 * how the two came apart the first time.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const REFERENCE = "src/components/ProfileInfoPanel.tsx";

/** Pull one `StyleSheet.create` entry's body, comments stripped. */
function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n\\s{2,6}${name}: \\{([\\s\\S]*?)\\n\\s{2,6}\\},`),
  );
  if (!match) {
    throw new Error(`style "${name}" not found`);
  }
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .join(" ");
}

/** The one declaration under test, e.g. "minHeight: 44,". */
function declaration(body: string, property: string): string {
  const match = body.match(new RegExp(`${property}: ([^,]+),`));
  if (!match) {
    throw new Error(`"${property}" not declared in: ${body}`);
  }
  return match[1].trim();
}

const reference = read(REFERENCE);
// CustomerMoneyActionScreen plus its split-out styles (src/screens/customerMoneyAction/).
const withdraw = readCustomerMoneyActionSources(mobileRoot);

/** Personal Information's text field — the box every other box is measured against. */
const REFERENCE_HEIGHT = declaration(
  styleBody(reference, "inputBox"),
  "minHeight",
);

describe("Withdraw controls take Personal Information's box height", () => {
  it("the reference is the field box on the locked page, not a number I chose", () => {
    expect(REFERENCE_HEIGHT).toBe("44");
  });

  it("the two selects > match it", () => {
    // Bank Transfer and the bank picker. Both render through `selectBar`, so one edit
    // moves the pair — they sit directly above one another and any gap between them is
    // the most visible misalignment on the page.
    expect(declaration(styleBody(withdraw, "selectBar"), "minHeight")).toBe(
      REFERENCE_HEIGHT,
    );
  });

  it("the discount code field > matches it", () => {
    expect(
      declaration(styleBody(withdraw, "couponInputShell"), "minHeight"),
    ).toBe(REFERENCE_HEIGHT);
  });

  it("the open dropdown's rows > match Personal Information's dropdown rows", () => {
    // The reference sets its own dropdownOption to the same 44 as its field, for the
    // reason its dropdownBox comment gives: a dropdown and a text field share rows, so a
    // difference in either dimension reads as a misaligned form.
    const referenceOption = declaration(
      styleBody(reference, "dropdownOption"),
      "minHeight",
    );

    expect(referenceOption).toBe(REFERENCE_HEIGHT);
    expect(declaration(styleBody(withdraw, "selectOption"), "minHeight")).toBe(
      referenceOption,
    );
  });
});

describe("Withdraw controls — the rest of the box already agreed", () => {
  it("border weight matches the reference field", () => {
    // 1.5, not 1. The reference comment calls the 1px/1.5px split part of what made the
    // two screens read as different apps.
    const referenceBorder = declaration(
      styleBody(reference, "inputBox"),
      "borderWidth",
    );

    expect(referenceBorder).toBe("1.5");
    for (const name of ["selectBar", "couponInputShell"]) {
      expect(declaration(styleBody(withdraw, name), "borderWidth")).toBe(
        referenceBorder,
      );
    }
  });

  it("corner radius resolves to the same 16 through the token", () => {
    // The reference hardcodes 16; Withdraw reads radii.md. Same rendered corner, so this
    // pins the token rather than demanding Withdraw copy the literal.
    expect(declaration(styleBody(reference, "inputBox"), "borderRadius")).toBe(
      "16",
    );
    for (const name of ["selectBar", "couponInputShell"]) {
      expect(declaration(styleBody(withdraw, name), "borderRadius")).toBe(
        "radii.md",
      );
    }
  });
});

describe("Withdraw controls — the inner input cannot outgrow its box", () => {
  it("the discount input matches the reference's inner text input", () => {
    // `minHeight` on the shell is a FLOOR, so a taller child silently wins: the discount
    // box measured 51pt in the browser even with the shell set to 44, because the input
    // inside it asked for 48. The reference keeps its own input at 40 for exactly this
    // reason — below the box, so the box decides the height.
    const referenceInput = declaration(
      styleBody(reference, "textInput"),
      "minHeight",
    );

    expect(referenceInput).toBe("40");
    expect(declaration(styleBody(withdraw, "couponInput"), "minHeight")).toBe(
      referenceInput,
    );
  });

  it("and that input stays shorter than the box it sits in", () => {
    // The relationship the browser actually enforces, stated directly so a future retune
    // of either number cannot quietly re-inflate the box.
    const box = Number(
      declaration(styleBody(withdraw, "couponInputShell"), "minHeight"),
    );
    const inner = Number(
      declaration(styleBody(withdraw, "couponInput"), "minHeight"),
    );

    expect(inner).toBeLessThan(box);
  });
});

describe("Apply button takes Manage Method's height", () => {
  it("matches it, read from Manage Method rather than retyped", () => {
    // Founder call 2026-08-13. Both are secondary actions on this page and sat at 52 vs
    // 36. Pinned against the source so retuning one moves the other.
    const manage = declaration(styleBody(withdraw, "manageButton"), "minHeight");

    expect(manage).toBe("36");
    expect(
      declaration(styleBody(withdraw, "couponActionButton"), "minHeight"),
    ).toBe(manage);
  });

  it("keeps its own shape otherwise", () => {
    // Height and roundness now both match: the owner's 2026-08-15 rule makes
    // every action button fully round, so Apply joins Manage Method as a pill.
    // Fill stays Apply's own — solid primary vs the outlined Manage Method.
    const apply = styleBody(withdraw, "couponActionButton");

    expect(declaration(apply, "borderRadius")).toBe("radii.chip");
    expect(declaration(apply, "backgroundColor")).toBe("colors.primary");
  });
});
