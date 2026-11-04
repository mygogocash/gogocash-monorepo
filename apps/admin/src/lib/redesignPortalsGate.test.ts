import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Only the kit draws at the body (#5210). A page pop-up puts its form inside
 * the kit Dialog (`redesign/ui/Dialog.tsx`) and never writes its own portal,
 * Tab trap or Escape listener again: six pages did, and each copy drifted
 * (focus dropped to the page while saving, Cmd/Ctrl+K left the pop-up). This
 * is the card's gate, `rg -l createPortal apps/admin/src/redesign`, as a test.
 * It lives outside `src/redesign` so the gate does not list it.
 */
const REDESIGN = resolve(__dirname, "../redesign");

/** Each file under `src/redesign` that may draw at the body, and why. */
const DRAWS_AT_THE_BODY: Readonly<Record<string, string>> = {
  "ui/Dialog.tsx": "the kit's one modal shell",
  "ui/DetailPanelDock.tsx":
    "the kit's dock for the side panel, beside the page column",
  "ui/Toast.tsx": "the kit's message, with its live region",
  "markets/MarketSwitches.tsx":
    "its waiting line is no dialog: a polite live region with Cancel at the foot of the window while a question's read is out, with focus left on the switch. Toast is a short message that closes on its own after 6 seconds and holds no action, so it cannot carry the line",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("only the kit draws at the body (#5210)", () => {
  it("given every file under src/redesign > then only the listed ones call createPortal", () => {
    const drawing = sourceFiles(REDESIGN)
      .filter((file) => readFileSync(file, "utf8").includes("createPortal"))
      .map((file) => relative(REDESIGN, file).split(sep).join("/"))
      .sort();
    expect(drawing).toEqual(Object.keys(DRAWS_AT_THE_BODY).sort());
  });

  it("given the list > then each entry says why it draws at the body", () => {
    for (const reason of Object.values(DRAWS_AT_THE_BODY)) {
      expect(reason.split(" ").length).toBeGreaterThanOrEqual(3);
    }
  });
});
