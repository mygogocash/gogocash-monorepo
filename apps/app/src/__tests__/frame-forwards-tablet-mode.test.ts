import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * One screen, one tablet layout — whichever frame it happens to render.
 *
 * CustomerQuestScreen renders AccountPageShell at /quest and
 * ProfileSubPageFrame at /quest/history. The shell branch asks for
 * `tabletContentMode="fluid"`; the frame branch could not ask at all, because
 * the frame neither accepted the prop nor forwarded it to the shell it wraps.
 * So the same screen was fluid on tablet at one route and capped at the other,
 * falling back to the shell's default, and nobody chose that.
 *
 * Read from source: the two branches are selected by route and viewport, which
 * a render test would have to reproduce twice over to say anything a direct
 * reading does not.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const frameFile = read("src/components/ProfileSubPageFrame.tsx");
const questFile = read("src/screens/CustomerQuestScreen.tsx");

describe("the sub-page frame", () => {
  it("accepts the tablet content mode its shell understands", () => {
    expect(frameFile).toMatch(/tabletContentMode\?:\s*"capped"\s*\|\s*"fluid"/);
  });

  it("forwards it rather than letting the shell fall back to its default", () => {
    expect(frameFile).toMatch(/tabletContentMode=\{tabletContentMode\}/);
  });
});

describe("the quest screen", () => {
  it("asks for the same tablet layout on both of its frames", () => {
    // `fluid` twice: once on the shell branch (/quest), once on the frame
    // branch (/quest/history). If a future edit changes one, this fails rather
    // than the two silently drifting apart again.
    const asks = [...questFile.matchAll(/tabletContentMode="(\w+)"/g)].map(
      (match) => match[1],
    );
    expect(asks).toEqual(["fluid", "fluid"]);
  });
});
