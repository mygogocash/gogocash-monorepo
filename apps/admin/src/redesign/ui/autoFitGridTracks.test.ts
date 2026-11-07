/**
 * An auto-fit grid never asks for a track wider than a phone gives it (#5707
 * review round 1, M2). `repeat(auto-fit,minmax(380px,1fr))` still makes one
 * 380px track when its column is 340px wide, and the frame's `main`
 * (`overflow-clip`) cuts the right edge off every card in it, while the page
 * itself never scrolls sideways, so a scrollWidth check stays at 0.
 *
 * The narrowest column a grid can sit in is a bordered `px-4` card on a 360px
 * phone: 360, minus `main`'s `m-2` and border (18), minus the shell's `px-4`
 * (32), minus the card's border and `px-4` (34), is 276px. A fixed minimum
 * wider than that is written `minmax(min(<n>px,100%),1fr)`: the same track
 * whenever it fits, and the whole column when it does not.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REDESIGN = join(__dirname, "..");
const PHONE_CARD_BODY = 276;
const AUTO_TRACK = /repeat\(auto-(?:fit|fill),\s*minmax\(([^,]+),/g;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** Each fixed track minimum wider than a phone card's body, by file. */
function tooWide(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(AUTO_TRACK)) {
    const min = match[1].trim();
    const px = /^(\d+)px$/.exec(min);
    if (px && Number(px[1]) > PHONE_CARD_BODY) found.push(match[0]);
  }
  return found;
}

describe("auto-fit grid tracks on a phone (#5707 review round 1, M2)", () => {
  it("finds the unclamped track and lets the clamped one through", () => {
    expect(
      tooWide("grid-cols-[repeat(auto-fit,minmax(380px,1fr))]"),
    ).toHaveLength(1);
    expect(
      tooWide("grid-cols-[repeat(auto-fill,minmax(300px,1fr))]"),
    ).toHaveLength(1);
    expect(
      tooWide("grid-cols-[repeat(auto-fit,minmax(min(380px,100%),1fr))]"),
    ).toEqual([]);
    expect(tooWide("grid-cols-[repeat(auto-fit,minmax(240px,1fr))]")).toEqual(
      [],
    );
  });

  it("no redesign grid asks for a fixed track wider than a 360px phone's card body", () => {
    const offenders = sources(REDESIGN).flatMap((file) =>
      tooWide(readFileSync(file, "utf8")).map(
        (track) => `${relative(REDESIGN, file)}: ${track}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
