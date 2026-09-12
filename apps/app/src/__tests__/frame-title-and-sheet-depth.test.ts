import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { styleBlocks } from "../test-support/spendFigureStyles";

/*
 * Two founder calls, 2026-09-13, settling divergences the frame survey found.
 *
 * 01 — THE PAGE NAME LIVES IN THE BACK ROW, AND IT IS MONOCHROME.
 * One name rendered three ways: the frame's back row at 18/600/accent, the
 * shell's standalone 24/600/ink, and a third hand-rolled on MoneyAction's
 * desktop branch. The back row wins on prevalence — 21 screens already read
 * that way — and the colour comes off it.
 *
 * Asked for as "white text". Literal white is only half possible: the bar is
 * `backgroundColor: "transparent"`, so the title sits on the page wash, where
 * white measures 18.95:1 on dark but 1.13:1 on light. `colors.ink` is the
 * monochrome text token and resolves near-white (#E8ECEA, 15.90:1) on dark and
 * readable (#3B3B3B, 9.92:1) on light — white where white can be white.
 *
 * 02 — THE SHEET HAS NO DEPTH OF ITS OWN.
 * The frame's sheet is raised by its 34pt radius against the wash and carries
 * no shadow. The shell's equivalent mobile surface did. Flat wins: the sheet is
 * the ground, and only things ON it lift, which keeps every rung of the
 * elevation ladder spent on content.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const read = (relative: string) =>
  fs.readFileSync(path.join(mobileRoot, relative), "utf8");

const frame = read("src/components/ProfileSubPageFrame.tsx");
const shell = read("src/components/AccountPageShell.tsx");

/** These bodies carry prose that names tokens it is not using. */
const withoutComments = (body: string) =>
  body.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

describe("the page name", () => {
  it("is monochrome, not painted with the brand accent", () => {
    const title = styleBlocks(frame).get("topBarTitle");
    expect(title).toBeDefined();
    const declarations = withoutComments(title as string);
    expect(declarations).toContain("color: colors.ink");
    expect(declarations).not.toContain("colors.accent");
  });

  it("keeps its size and weight — only the colour was the question", () => {
    const title = styleBlocks(frame).get("topBarTitle") as string;
    expect(title).toContain("fontSize: 18");
    expect(title).toContain('fontWeight: "600"');
  });
});

describe("the content sheet", () => {
  it("carries no shadow in the frame", () => {
    const sheet = styleBlocks(frame).get("sheet");
    expect(sheet).toBeDefined();
    expect(withoutComments(sheet as string)).not.toMatch(/boxShadow/);
  });

  it("carries no shadow in the shell either", () => {
    // The two frames' equivalent surfaces now agree. This one was a hand-typed
    // literal, then `elevationCss(colors, "raised")` once #2673 tokenised it,
    // and is now flat because the sheet it matches is flat.
    const surface = styleBlocks(shell).get("profileSurfaceMobile");
    expect(surface).toBeDefined();
    expect(withoutComments(surface as string)).not.toMatch(/boxShadow/);
  });
});
