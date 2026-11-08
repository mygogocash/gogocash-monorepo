/**
 * Every amount column in a redesign DataTable is a `money` column (#5707 UX
 * review, P2-9): its header and cell sit at the right in tabular digits, so
 * amounts line up by their last digit instead of drifting left.
 *
 * A column counts as an amount by its header: Amount, Payout, Commission,
 * Balance, Price, Bonus, Prize, Sales, Total and the like. The few headers
 * that share a word but hold a rate, a share or a count are listed below
 * with the reason, and an editor's input box keeps its field layout.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REDESIGN = join(__dirname, "..");

const AMOUNT =
  /\b(amount|payout|commission|balance|price|bonus|prize|earn(?:ed|ing)?|sales|waived|transfer|owed|received|total|withdrawal fee|minimum withdrawal|monthly cap|cashback)\b/i;

/** `file: header` → why it is not money. */
const NOT_MONEY: Record<string, string> = {
  "membership/TiersTable.tsx: Extra cashback": "a percentage",
  "marketplace-shops/MarketplaceShopsPage.tsx: Cashback": "a cashback rate",
  "member/MemberReferralReceipt.tsx: Bonus %": "a percentage",
  "executive-overview/ExecutiveSections.tsx: Share of sales": "a percentage",
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (name.endsWith(".tsx") && !name.endsWith(".test.tsx")) {
      out.push(full);
    }
  }
  return out;
}

type Column = { header: string; money: boolean; editor: boolean };

/**
 * Each DataTable column object in `text`: from its `key:` to its `cell:`
 * (the options a column states before drawing), plus whether the cell draws
 * an editor's input box (`FormField`).
 */
function columnsIn(text: string): Column[] {
  const found: Column[] = [];
  const keyAt = /(^|[{,]\s*)key:\s*"[^"]*"/gm;
  for (const match of text.matchAll(keyAt)) {
    const start = match.index ?? 0;
    const rest = text.slice(start);
    const cellAt = rest.search(/\bcell:/);
    const nextKey = rest.slice(1).search(/(^|[{,]\s*)key:\s*"/m);
    if (cellAt < 0 || (nextKey >= 0 && nextKey + 1 < cellAt)) continue;
    const options = rest.slice(0, cellAt);
    const header = /\bheader:\s*"([^"]*)"/.exec(options)?.[1];
    if (header === undefined) continue;
    const end = nextKey >= 0 ? nextKey + 1 : rest.length;
    found.push({
      header,
      money: /\btype:\s*"money"/.test(options),
      editor: /<FormField\b/.test(rest.slice(cellAt, end)),
    });
  }
  return found;
}

describe("money columns (#5707 UX review, P2-9)", () => {
  it("reads a column's header, its money type and an editor cell", () => {
    expect(
      columnsIn(`[
        { key: "a", header: "Sale amount", width: "110px", type: "money", cell: (r) => r.a },
        {
          key: "b",
          header: "Payout",
          width: "130px",
          cell: (r) => <TextCell>{r.b}</TextCell>,
        },
        {
          key: "c",
          header: "Withdrawal fee",
          width: "160px",
          cell: (r) => <FormField label="Fee" />,
        },
      ]`),
    ).toEqual([
      { header: "Sale amount", money: true, editor: false },
      { header: "Payout", money: false, editor: false },
      { header: "Withdrawal fee", money: false, editor: true },
    ]);
  });

  it("every redesign table's amount column is a money column", () => {
    const missing: string[] = [];
    const exempted = new Set<string>();
    for (const file of sources(REDESIGN)) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("DataTableColumn")) continue;
      const rel = relative(REDESIGN, file);
      for (const column of columnsIn(text)) {
        if (!AMOUNT.test(column.header) || column.money || column.editor) {
          continue;
        }
        const id = `${rel}: ${column.header}`;
        if (id in NOT_MONEY) exempted.add(id);
        else missing.push(id);
      }
    }
    expect(missing).toEqual([]);
    // An exemption that no longer matches anything is stale: drop it.
    expect([...exempted].sort()).toEqual(Object.keys(NOT_MONEY).sort());
  });
});
