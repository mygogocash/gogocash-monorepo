import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { readFormOfferSource } from "./__tests__/formOfferSource";

/**
 * Source-inspection guards for where MintabilityBadge is mounted, following the
 * same pattern as FormOffer.trackingPeriod.source.test.ts.
 *
 * A render test would need OffersTable's full prop surface — grouped brands,
 * variants, country filters — none of which relates to this badge, and
 * re-rendering the badge inside a bare <td> would assert nothing about the table.
 * These checks target the failure that is actually plausible: mounting the badge
 * in one of the table's two row templates and forgetting the other, which
 * misaligns every column to its right.
 */
const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(resolve(here, name), "utf8");

const tableSource = read("OffersTable.tsx");
const formSource = readFormOfferSource();

describe("OffersTable — mintability column", () => {
  it("imports the badge", () => {
    expect(tableSource).toContain("MintabilityBadge");
    expect(tableSource).toMatch(
      /import MintabilityBadge from "\.\/MintabilityBadge"/,
    );
  });

  it("adds a Mintable header cell", () => {
    // Prettier puts JSX text on its own line, so match across whitespace rather
    // than expecting a literal `>Mintable<`.
    expect(tableSource).toMatch(/<th[^>]*>\s*Mintable\s*<\/th>/);
  });

  it("mounts the badge in the per-column row", () => {
    expect(tableSource).toContain("<MintabilityBadge");
  });

  /**
   * The table has two body rows of different shapes: a grouped-brand row that is
   * one full-width `<td colSpan={n}>`, and a variant row with one `<td>` per
   * column. Adding a column therefore has two obligations, and the colSpan one is
   * easy to miss because nothing about it mentions the new column — the grouped
   * row simply stops spanning the full width and every header drifts.
   */
  it("gives each per-column row exactly as many cells as there are headers", () => {
    const headCount = (tableSource.match(/<th\b/g) ?? []).length;
    const perColumnRowCellCounts = [...tableSource.matchAll(/<tr\b/g)]
      .map((match) => match.index ?? 0)
      .map((start) =>
        tableSource.slice(start, tableSource.indexOf("</tr>", start)),
      )
      .filter((row) => !row.includes("colSpan"))
      .map((row) => (row.match(/<td\b/g) ?? []).length)
      .filter((count) => count > 0);
    expect(perColumnRowCellCounts.length).toBeGreaterThan(0);
    for (const count of perColumnRowCellCounts) {
      expect(count).toBe(headCount);
    }
  });

  it("spans the grouped-brand row across every column", () => {
    const headCount = (tableSource.match(/<th\b/g) ?? []).length;
    const spans = [...tableSource.matchAll(/colSpan=\{(\d+)\}/g)].map((match) =>
      Number(match[1]),
    );
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(span).toBe(headCount);
    }
  });
});

describe("FormOffer — mintability warning", () => {
  it("mounts the badge in the partner info section", () => {
    // The partner info section lives in form-offer/, one directory down.
    expect(formSource).toMatch(
      /import MintabilityBadge from "\.\.\/MintabilityBadge"/,
    );
    expect(formSource).toContain("<MintabilityBadge");
  });

  /**
   * "Affiliate tracking URL" is the most prominent editable field on the partner
   * card and, on a managed integration, the least load-bearing one — the network
   * mints the destination from the campaign identity and never reads this value.
   * That mismatch is what made a dead Lazada click-out expensive to diagnose:
   * the field validates, shows a green "Recognized as Involve Asia", and sits
   * exactly where an operator looks. The badge names the symptom; this note is
   * what stops the next person reaching for the wrong lever.
   */
  it("warns that the tracking URL is not the destination on a managed integration", () => {
    const label = formSource.indexOf('label="Affiliate tracking URL"');
    expect(label).toBeGreaterThan(-1);
    const fieldBlock = formSource.slice(label, label + 1200);
    expect(fieldBlock).toMatch(/not the click-out destination/i);
    expect(fieldBlock).toMatch(/manual pasted-link integration/i);
  });
});
