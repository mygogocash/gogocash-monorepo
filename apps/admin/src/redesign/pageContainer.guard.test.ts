/**
 * #5707 S14: every redesign page takes its width from the one kit container
 * (`ui/PageContainer`), never from a `max-w-[...px]` of its own. A page that
 * wraps itself in `mx-auto w-full max-w-[1040px]` stops short on a wide
 * window and leaves empty space on the right.
 *
 * A "page wrapper" cap is any pixel maximum of 840px or more: dialogs top out
 * at 760px, and the narrower caps are for a paragraph, a field or a picture.
 * The frame's main panel may not cap its content either.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { frameContentShell } from "./frame/frameNav";

const REDESIGN = __dirname;
const PAGE_CAP = /max-w-\[(\d{3,4})px\]/g;
const MIN_PAGE_CAP = 840;
const KIT = "ui/PageContainer.tsx";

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

/** Each page-sized `max-w-[...px]` in the text. */
function pageCaps(text: string): string[] {
  return [...text.matchAll(PAGE_CAP)]
    .filter((match) => Number(match[1]) >= MIN_PAGE_CAP)
    .map((match) => match[0]);
}

describe("page container pin (#5707 S14)", () => {
  it("finds a page wrapper's cap and lets a small one through", () => {
    expect(
      pageCaps('<div className="mx-auto flex w-full max-w-[1040px]">'),
    ).toEqual(["max-w-[1040px]"]);
    expect(pageCaps('className="max-w-[1100px]"')).toHaveLength(1);
    expect(pageCaps('className="max-w-[760px]"')).toEqual([]);
    expect(pageCaps('className="max-w-[420px]"')).toEqual([]);
  });

  it("no redesign page wraps itself in a raw page-width max-w; PageContainer owns the one 1040px cap", () => {
    const offenders: string[] = [];
    for (const file of sources(REDESIGN)) {
      const name = relative(REDESIGN, file);
      if (name === KIT) continue;
      for (const cap of pageCaps(readFileSync(file, "utf8"))) {
        offenders.push(`${name}: ${cap}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(pageCaps(readFileSync(join(REDESIGN, KIT), "utf8"))).toEqual([
      "max-w-[1040px]",
    ]);
  });

  it("the frame's main panel puts no maximum width on a page", () => {
    for (const path of [
      "/dashboard",
      "/profile",
      "/withdraw",
      "/withdraw/66f1c2a9e4b07d3a1c5e8f20",
    ]) {
      expect(frameContentShell(path)).not.toMatch(/max-w-/);
    }
  });

  it("every PageContainer names its width as a word, wide or reading", () => {
    const bad: string[] = [];
    let uses = 0;
    for (const file of sources(REDESIGN)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/<PageContainer\b([^>]*)>/g)) {
        uses += 1;
        if (!/\bwidth=(?:"(?:wide|reading)"|\{[^}]*\})/.test(match[1])) {
          bad.push(relative(REDESIGN, file));
        }
      }
    }
    expect(bad).toEqual([]);
    expect(uses).toBeGreaterThan(40);
  });
});
