import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";
import { paginateWalletTransactions } from "@mobile/wallet/transactionPagination";

/*
 * Founder call 2026-08-14: the Invitation list gets a search bar and page selection.
 *
 * ADOPTED, NOT BUILT: `ListFilterBar` and `ListPagination` are the shared controls the wallet
 * and Missing Orders already use, and `paginateWalletTransactions` already solves the part
 * that is easy to get wrong — a page number outliving the rows it referred to.
 *
 * NO FILTER PILLS: the tabs above the list already filter by category, so a pill row would
 * be a second control doing the same job. `ListFilterBar` renders none when handed [].
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerReferralScreen.tsx";
const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
const code = source
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("the Invitation list gets a search bar", () => {
  it("uses the shared filter bar", () => {
    expect(code).toContain("<ListFilterBar");
  });

  it("shows no filter pills, because the tabs already filter", () => {
    expect(code).toMatch(/filters=\{\[\]\}/);
  });

  it("matches on every field a member can see in a row", () => {
    // Searching a date should work as readily as searching a name. The list
    // shrank on 2026-09-10: quest points and the status word left the row, and
    // matching text nobody can see is how a member gets a result they cannot
    // explain.
    for (const field of ["user", "date"]) {
      expect(code, `search should cover row.${field}`).toMatch(
        new RegExp(`row\\.${field}[\\s\\S]{0,120}toLowerCase`),
      );
    }
  });
});

describe("the Invitation list gets page selection", () => {
  it("uses the shared pagination control and the shared page maths", () => {
    expect(code).toContain("<ListPagination");
    expect(code).toContain("paginateWalletTransactions");
  });

  it("hides the toolbar when there is only one page", () => {
    // A "Page 1 of 1" toolbar is noise, and the empty state already explains no results.
    expect(code).toMatch(/pageCount > 1 \?/);
  });

  it("returns to page 1 when the search or the tab changes", () => {
    /*
     * Without this a member on page 3 who types a search sees an empty page until something
     * corrects it. `paginateWalletTransactions` clamps as a backstop, but landing them back
     * at the top is what they actually expect.
     */
    expect(code).toMatch(/setPage\(1\)/);
  });
});

describe("the new copy reaches Thai", () => {
  it.each([
    ["Invite pages", "หน้ารายการเชิญเพื่อน"],
    [
      "Page {page} of {pageCount} · {total} invites",
      "หน้า {page} จาก {pageCount} · {total} รายการ",
    ],
  ])("%s", (english, thai) => {
    // `tc()` resolves Thai by looking the ENGLISH string up, so a missing entry is silent —
    // the screen renders English to a Thai member and nothing fails.
    const key = EN_VALUE_TO_KEY.get(english);

    expect(key, `"${english}" is not in the catalog`).toBeDefined();
    expect(MESSAGES.th[key!]).toBe(thai);
  });
});

describe("the shared page maths still behaves", () => {
  it("clamps a page that outlived its rows", () => {
    // The case this exists for: on page 3, then a search narrows the list to four rows.
    const { pageCount, pageRows, safePage } = paginateWalletTransactions(
      Array.from({ length: 4 }, (_, index) => index),
      3,
    );

    expect(pageCount).toBe(1);
    expect(safePage).toBe(1);
    expect(pageRows).toHaveLength(4);
  });
});
