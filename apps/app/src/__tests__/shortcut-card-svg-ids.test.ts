import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const rawSource = readFileSync(
  resolve(mobileRoot, "src/components/ShortcutCard.tsx"),
  "utf8",
);
/**
 * Comments stripped before matching: the fix's own comment quotes `url(#scAccent)`
 * to explain what went wrong, and a source-signal assertion must not read prose as
 * if it were code.
 */
const source = rawSource
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

/**
 * Owner-reported 2026-08-15: "this design usually invisible on preview".
 *
 * The card is one svg carrying its own gradients and filters, and every id was a
 * fixed string — `scWash`, `scAccent`, `scCardShadow`, `scObjShadow`, `scSoftShadow`.
 * Three cards on Missing Orders meant each id appeared three times in one document,
 * so `url(#scAccent)` was ambiguous and every card painted from whichever definition
 * came first.
 *
 * Proven in the browser: recolouring ONLY the first card's gradient turned all three
 * accent lines red. When the card that happens to own the first definition re-renders
 * or detaches — a tab switch, a scroll, a hot reload — the reference resolves to
 * nothing and every accent line goes blank at once.
 *
 * Ids must therefore be per-instance. React's useId is the source of uniqueness, but
 * its output contains characters that are not safe inside an svg `url(#…)` reference,
 * so it has to be sanitised before use.
 */
describe("ShortcutCard svg ids", () => {
  const SHARED_IDS = ["scWash", "scAccent", "scCardShadow"] as const;

  /*
   * scObjShadow and scSoftShadow were on this list until 2026-08-16, made per-instance
   * alongside the other three. They were declared and applied nowhere — leftovers from the
   * reference svg, which drew its artwork inline; this card takes a PNG through its `art`
   * slot, so neither filter ever touched a pixel. Deleting them beats making them unique:
   * an id that does not exist cannot collide.
   */
  it.each(["scObjShadow", "scSoftShadow"])(
    "%s > given it filtered nothing > then it is gone, not merely unique",
    (id) => {
      expect(source).not.toContain(id);
    },
  );

  it.each(SHARED_IDS)(
    "%s > given several cards render together > then the id is not a fixed string",
    (id) => {
      // A literal id="scAccent" collides the moment a second card mounts.
      expect(source).not.toMatch(new RegExp(`id="${id}"`));
      expect(source).not.toMatch(new RegExp(`url\\(#${id}\\)`));
    },
  );

  it("uniqueness > given the component > then ids come from useId, sanitised", () => {
    expect(source).toContain("useId");
    // useId output is not safe verbatim inside url(#…): React emits delimiters
    // («/» in 19, ':' in 18) that are not valid in an svg fragment reference.
    expect(source).toMatch(/replace\(\s*\/\[\^a-zA-Z0-9\]\/g/);
  });

  it("wiring > given every id is per-instance > then each derives from the instance id", () => {
    // Each id is a named variable built from `instanceId`, so the definition and every
    // reference move together and a rename cannot leave a dangling url().
    const VARIABLES = [
      ["washId", "scWash"],
      ["accentId", "scAccent"],
      ["cardShadowId", "scCardShadow"],
    ] as const;

    for (const [variable, id] of VARIABLES) {
      expect(
        source,
        `${variable} is built from the instance id`,
      ).toContain(`const ${variable} = \`${id}-\${instanceId}\``);
      expect(source, `${id} is applied via ${variable}`).toContain(`id={${variable}}`);
    }
  });

  it("references > given a painted element > then it points at the per-instance id", () => {
    // All three that remain are referenced; the two that were not are deleted above.
    for (const variable of ["washId", "accentId", "cardShadowId"]) {
      expect(source, `url(#…) uses ${variable}`).toContain(`url(#\${${variable}})`);
    }
  });
});
