import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Only the kit draws at the body (#5210). A page pop-up puts its form inside
 * the kit Dialog (`redesign/ui/Dialog.tsx`) and never writes its own portal,
 * Tab trap or Escape listener again: six pages did, and each copy drifted
 * (focus dropped to the page while saving, Cmd/Ctrl+K left the pop-up). This
 * is the card's gate, `rg -l createPortal apps/admin/src/redesign`, as a test.
 * It also refuses a native dialog under `src/redesign`, which the
 * createPortal check cannot see (#5457). It lives outside `src/redesign` so
 * the gate does not list it.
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

/**
 * A native dialog, the other way round the kit (#5457). The legacy Modal
 * (`components/ui/modal`) opens one with `showModal()`, which makes the page
 * inert and draws the dialog over everything, so a kit Dialog or Toast opened
 * from inside it sits under it, and none of the kit's focus rules apply. The
 * member Referrals receipt was the last page pop-up drawn in it.
 */
const NATIVE_DIALOG: readonly RegExp[] = [
  // The element itself. The kit's own is `<Dialog`, capitalised.
  /<dialog\b/,
  // Opened as a modal by script.
  /\.showModal\s*\(/,
  // The legacy Modal, which draws one: an import of its path, or a mock.
  /["'][^"'\n]*\bcomponents\/ui\/modal(?:\/index(?:\.tsx?)?)?["']/,
];

function drawsNativeDialog(source: string): boolean {
  return NATIVE_DIALOG.some((pattern) => pattern.test(source));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function redesignFiles(where: (source: string) => boolean): string[] {
  return sourceFiles(REDESIGN)
    .filter((file) => where(readFileSync(file, "utf8")))
    .map((file) => relative(REDESIGN, file).split(sep).join("/"))
    .sort();
}

describe("only the kit draws at the body (#5210)", () => {
  it("given every file under src/redesign > then only the listed ones call createPortal", () => {
    const drawing = redesignFiles((source) => source.includes("createPortal"));
    expect(drawing).toEqual(Object.keys(DRAWS_AT_THE_BODY).sort());
  });

  it("given the list > then each entry says why it draws at the body", () => {
    for (const reason of Object.values(DRAWS_AT_THE_BODY)) {
      expect(reason.split(" ").length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("no native dialog under src/redesign (#5457)", () => {
  it("given every file under src/redesign > then none draws a native dialog or the legacy Modal", () => {
    expect(redesignFiles(drawsNativeDialog)).toEqual([]);
  });

  it("given each way a page draws one > then the gate sees it, and leaves the kit's Dialog alone", () => {
    for (const source of [
      '<dialog ref={dialogRef} closedby="any">',
      "dialogRef.current?.showModal();",
      'import { Modal } from "@/components/ui/modal";',
      "import { Modal } from '../../components/ui/modal/index';",
      'vi.mock("@/components/ui/modal", () => ({ Modal: () => null }));',
    ]) {
      expect(drawsNativeDialog(source), source).toBe(true);
    }
    for (const source of [
      '<Dialog title="Referral receipt" onClose={close}>',
      'import Dialog from "../ui/Dialog";',
      '<div role="dialog" aria-modal="true">',
      'import ConfirmDialog from "../ui/ConfirmDialog";',
      'import { modalTitle } from "@/components/ui/modalTitle";',
    ]) {
      expect(drawsNativeDialog(source), source).toBe(false);
    }
  });
});
