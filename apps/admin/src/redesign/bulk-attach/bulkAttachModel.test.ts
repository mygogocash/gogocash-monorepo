/**
 * Page 43 · Bulk attach Impact links (#4231): the file read, the dry-run
 * view and the words on the Apply button.
 */
import { describe, expect, it } from "vitest";

import type { BulkAttachTrackingRow } from "@/lib/api";

import {
  FILE_RULE,
  NUMBER_RULE,
  appliedView,
  applyLabel,
  buildPreviewView,
  fileRate,
  fileReadLine,
  liveTickCaption,
  nothingToApplyLine,
  readImpactFile,
} from "./bulkAttachModel";
import {
  FIXTURE_ALL_INVALID_PREVIEW,
  FIXTURE_ALL_UNMATCHED_PREVIEW,
  FIXTURE_APPLIED,
  FIXTURE_FILE_ROWS,
  FIXTURE_LINKED_LIVE_PREVIEW,
  FIXTURE_LIVE_ADDRESS_PREVIEW,
  FIXTURE_LIVE_ONLY_PREVIEW,
  FIXTURE_NOTHING_PREVIEW,
  FIXTURE_PREVIEW,
  FIXTURE_RATE_AND_LIVE_PREVIEW,
  FIXTURE_SKIP_REASONS_PREVIEW,
} from "./bulkAttachFixtures";

const IMPACT = "https://nike.sjv.io/c/6999675/1001/5001";

describe("readImpactFile: 1D names the missing column before anything is sent", () => {
  it("reads brand_name with tracking_link, and lists the columns it knows", () => {
    const file = readImpactFile(
      "impact-campaigns-oct.csv",
      `brand_name,campaign_id,tracking_link,match_confidence\nNike TH,5001,${IMPACT},high\n`,
    );
    expect(file.kind).toBe("read");
    if (file.kind !== "read") return;
    expect(file.rows).toEqual([
      {
        brand_name: "Nike TH",
        campaign_id: 5001,
        tracking_link: IMPACT,
        match_confidence: "high",
      },
    ]);
    expect(fileReadLine(file)).toBe(
      "1 row read · columns brand_name, campaign_id, tracking_link, match_confidence",
    );
  });

  it("accepts slug alone or default_rate alone beside brand_name", () => {
    expect(
      readImpactFile("a.csv", "brand_name,slug\nNike TH,nike\n").kind,
    ).toBe("read");
    const rate = readImpactFile(
      "b.csv",
      "brand_name,commission_type,default_rate,currency\nNike TH,Flat,50,thb\n",
    );
    expect(rate.kind).toBe("read");
    if (rate.kind !== "read") return;
    expect(rate.rows[0]).toEqual({
      brand_name: "Nike TH",
      commission_type: "flat",
      default_rate: 50,
      currency: "thb",
    });
  });

  it("names brand_name when the file has no brand_name column", () => {
    const file = readImpactFile(
      "impact-campaigns-oct.csv",
      `name,tracking_link\nNike TH,${IMPACT}\n`,
    );
    expect(file).toEqual({
      kind: "problem",
      name: "impact-campaigns-oct.csv",
      problem: `impact-campaigns-oct.csv has no column "brand_name". ${FILE_RULE}`,
    });
  });

  it("names tracking_link, slug and default_rate when none of them is there", () => {
    const file = readImpactFile(
      "impact-campaigns-oct.csv",
      "brand_name,campaign_id\nNike TH,5001\n",
    );
    expect(file.kind).toBe("problem");
    if (file.kind !== "problem") return;
    expect(file.problem).toBe(
      `impact-campaigns-oct.csv has no column "tracking_link", "slug" or "default_rate". ${FILE_RULE}`,
    );
  });

  it("names both when both are missing", () => {
    const file = readImpactFile("x.csv", "name,campaign_id\nNike TH,5001\n");
    expect(file.kind === "problem" && file.problem).toBe(
      `x.csv has no column "brand_name" and no column "tracking_link", "slug" or "default_rate". ${FILE_RULE}`,
    );
  });

  it("an empty file and a header with no rows are problems, not empty reads", () => {
    expect(readImpactFile("e.csv", "")).toEqual({
      kind: "problem",
      name: "e.csv",
      problem: `e.csv has no header row. ${FILE_RULE}`,
    });
    expect(readImpactFile("h.csv", "brand_name,slug\n")).toEqual({
      kind: "problem",
      name: "h.csv",
      problem: "h.csv has no rows under its header.",
    });
  });

  it("handles a BOM, upper-case headers, quoted commas and CRLF", () => {
    const file = readImpactFile(
      "q.csv",
      '﻿Brand_Name,Slug\r\n"Ray-Ban, Inc",ray-ban\r\n',
    );
    expect(file.kind === "read" && file.rows).toEqual([
      { brand_name: "Ray-Ban, Inc", slug: "ray-ban" },
    ]);
  });

  it("skips rows with no brand name, and keeps Thai names whole", () => {
    const file = readImpactFile(
      "t.csv",
      "brand_name,slug\n,orphan\nร้านค้าไทย,thai-shop\n",
    );
    expect(file.kind === "read" && file.rows).toEqual([
      { brand_name: "ร้านค้าไทย", slug: "thai-shop" },
    ]);
  });
});

describe("readImpactFile: a number is read exactly, or the cell is named", () => {
  it("names a rate with a thousands comma or a decimal comma, by row and brand", () => {
    const file = readImpactFile(
      "r.csv",
      'brand_name,commission_type,default_rate,currency\nNike TH,flat,"1,290",THB\nAdidas TH,percent,"5,5",\n',
    );
    expect(file).toEqual({
      kind: "problem",
      name: "r.csv",
      problem: `r.csv has values that are not numbers: row 2 (Nike TH) default_rate "1,290", row 3 (Adidas TH) default_rate "5,5". ${NUMBER_RULE}`,
    });
  });

  it("names a campaign_id that is not a whole number from 1", () => {
    for (const bad of ["12abc", "0", "12.5", "-4"]) {
      const file = readImpactFile(
        "c.csv",
        `brand_name,campaign_id,slug\nNike TH,${bad},nike\n`,
      );
      expect(file.kind === "problem" && file.problem).toBe(
        `c.csv has a value that is not a number: row 2 (Nike TH) campaign_id "${bad}". ${NUMBER_RULE}`,
      );
    }
  });

  it("names max_rate too, counts rows as a spreadsheet does, and lists three", () => {
    const file = readImpactFile(
      "m.csv",
      [
        "brand_name,commission_type,default_rate,max_rate",
        "A,percent,5,1O",
        "",
        "B,percent,abc,",
        "C,percent,5 5,",
        "D,percent,~5,",
      ].join("\n"),
    );
    expect(file.kind === "problem" && file.problem).toBe(
      `m.csv has values that are not numbers: row 2 (A) max_rate "1O", row 4 (B) default_rate "abc", row 5 (C) default_rate "5 5" and 1 more. ${NUMBER_RULE}`,
    );
  });

  it("reads plain decimals exactly, and a % sign only on a percent row", () => {
    const file = readImpactFile(
      "ok.csv",
      [
        "brand_name,campaign_id,commission_type,default_rate,max_rate",
        "A,5001,percent,5.5%,12%",
        "B,0042,flat,1290,",
        "C,,percent,.5,",
        "D,,percent,-2,",
      ].join("\n"),
    );
    expect(file.kind === "read" && file.rows).toEqual([
      {
        brand_name: "A",
        campaign_id: 5001,
        commission_type: "percent",
        default_rate: 5.5,
        max_rate: 12,
      },
      {
        brand_name: "B",
        campaign_id: 42,
        commission_type: "flat",
        default_rate: 1290,
      },
      { brand_name: "C", commission_type: "percent", default_rate: 0.5 },
      // The server words a rate below 0 for the row; the reader keeps it.
      { brand_name: "D", commission_type: "percent", default_rate: -2 },
    ]);
    const flat = readImpactFile(
      "f.csv",
      "brand_name,commission_type,default_rate\nNike TH,flat,5%\n",
    );
    expect(flat.kind === "problem" && flat.problem).toBe(
      `f.csv has a value that is not a number: row 2 (Nike TH) default_rate "5%". ${NUMBER_RULE}`,
    );
  });

  it("keeps a commission_type the server refuses, so the server's reason shows", () => {
    const file = readImpactFile(
      "t.csv",
      "brand_name,commission_type,default_rate\nNike TH,Fixed,10\n",
    );
    expect(file.kind === "read" && file.rows).toEqual([
      { brand_name: "Nike TH", commission_type: "fixed", default_rate: 10 },
    ]);
  });
});

describe("fileRate: the rate from the file, cut to 2 decimals", () => {
  it("shows the dash when the row writes no rate", () => {
    expect(fileRate({ brand_name: "a", default_rate: 10 })).toBe("—");
    expect(
      fileRate({ brand_name: "a", commission_type: "fixed", default_rate: 10 }),
    ).toBe("—");
    expect(
      fileRate({
        brand_name: "a",
        commission_type: "percent",
        default_rate: 0,
      }),
    ).toBe("—");
  });

  it("percent, flat with currency, flat without, and no rate", () => {
    expect(
      fileRate({
        brand_name: "a",
        commission_type: "percent",
        default_rate: 6,
      }),
    ).toBe("6.00%");
    expect(
      fileRate({
        brand_name: "a",
        commission_type: "percent",
        default_rate: 6.129,
      }),
    ).toBe("6.12%");
    expect(
      fileRate({
        brand_name: "a",
        commission_type: "flat",
        default_rate: 1290,
        currency: "thb",
      }),
    ).toBe("1,290.00 THB");
    expect(
      fileRate({ brand_name: "a", commission_type: "flat", default_rate: 50 }),
    ).toBe("50.00");
    expect(fileRate({ brand_name: "a" })).toBe("—");
    expect(fileRate(undefined)).toBe("—");
  });
});

describe("buildPreviewView: 1A frames and rows from the server's dry run", () => {
  const view = buildPreviewView(FIXTURE_PREVIEW, FIXTURE_FILE_ROWS);

  it("counts links, rates and skipped rows from the server's lists", () => {
    expect(view.linkCount).toBe(2);
    expect(view.rateCount).toBe(2);
    expect(view.addressCount).toBe(0);
    expect(view.skipped).toEqual({
      total: 4,
      already: 1,
      notFound: 1,
      clash: 1,
      live: 0,
      invalid: 1,
    });
    expect(view.skippedLine).toBe(
      "1 already linked, 1 not found, 1 address clash, 1 with errors in the file",
    );
    expect(view.nothingToApply).toBe(false);
    expect(view.liveAddresses).toEqual([]);
  });

  it("keeps the file's order and says what happens in words", () => {
    expect(
      view.lines.map((line) => [line.name, line.words, line.writes]),
    ).toEqual([
      ["Nike TH", "Will link", true],
      ["Adidas TH", "Will update the rate", true],
      ["Sephora TH", "Already linked", false],
      ["Uniqlo", "Address clash: uniqlo is used", false],
      ["Zalora", "No brand found", false],
      ["Puma TH", "Will link and update the rate", true],
      ["Bad Link", "Not an Impact tracking link", false],
    ]);
    const zalora = view.lines.find((line) => line.name === "Zalora");
    expect(zalora?.brandFound).toBe(false);
    expect(zalora?.createBrand).toBe(true);
    const nike = view.lines.find((line) => line.name === "Nike TH");
    expect(nike?.brandFound).toBe(true);
    // The server never looks up a row it cannot read: unknown, not "None".
    const bad = view.lines.find((line) => line.name === "Bad Link");
    expect(bad?.brandFound).toBeNull();
    expect(nike?.campaignId).toBe(5001);
    expect(nike?.rate).toBe("—");
    const puma = view.lines.find((line) => line.name === "Puma TH");
    expect(puma?.rate).toBe("5.00%");
  });

  it("is nothing to apply when no row writes and no live address waits", () => {
    const nothing = buildPreviewView(
      FIXTURE_NOTHING_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(nothing.nothingToApply).toBe(true);
    expect(nothing.linkCount + nothing.rateCount + nothing.addressCount).toBe(
      0,
    );
    expect(nothingToApplyLine(nothing)).toBe(
      "None of the 2 rows in the file would change anything: 1 already linked, 1 not found. Each row below says why.",
    );
  });

  it("1E names errors in the file, not 'already linked', when every row is invalid", () => {
    const invalid = buildPreviewView(
      FIXTURE_ALL_INVALID_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(invalid.nothingToApply).toBe(true);
    expect(nothingToApplyLine(invalid)).toBe(
      "None of the 2 rows in the file would change anything: 2 with errors in the file. Each row below says why.",
    );
    expect(invalid.lines.map((line) => line.words)).toEqual([
      "The campaign ID does not match the link",
      "Not an Impact tracking link",
    ]);
  });

  it("1E keeps a Create brand link on every row with no brand found", () => {
    const unmatched = buildPreviewView(
      FIXTURE_ALL_UNMATCHED_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(nothingToApplyLine(unmatched)).toBe(
      "None of the 2 rows in the file would change anything: 2 not found. Each row below says why.",
    );
    expect(
      unmatched.lines.map((line) => [line.name, line.createBrand]),
    ).toEqual([
      ["Nike TH", true],
      ["Zalora", true],
    ]);
    const one = buildPreviewView(
      { ...FIXTURE_ALL_UNMATCHED_PREVIEW, unmatched: [] },
      FIXTURE_FILE_ROWS,
    );
    expect(nothingToApplyLine(one)).toBe(
      "No row in the file would change anything.",
    );
    const single = buildPreviewView(
      {
        ...FIXTURE_ALL_UNMATCHED_PREVIEW,
        unmatched: FIXTURE_ALL_UNMATCHED_PREVIEW.unmatched.slice(0, 1),
      },
      FIXTURE_FILE_ROWS,
    );
    expect(nothingToApplyLine(single)).toBe(
      "The row in the file would change nothing: 1 not found. The row below says why.",
    );
  });

  it("words a slug twice in the file, and a rate for a brand with no Impact link", () => {
    const reasons = buildPreviewView(
      FIXTURE_SKIP_REASONS_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    const adidas = reasons.lines.find((line) => line.name === "Adidas TH");
    expect(adidas?.words).toBe(
      "The brand has no Impact link to put the rate on",
    );
    // The server found the brand; there is nothing to create.
    expect(adidas?.brandFound).toBe(true);
    expect(adidas?.createBrand).toBe(false);
    const uniqlo = reasons.lines.find((line) => line.name === "Uniqlo");
    expect(uniqlo?.words).toBe("Address clash: uniqlo is in the file twice");
  });
});

describe("live shop addresses (1B)", () => {
  const view = buildPreviewView(
    FIXTURE_LIVE_ADDRESS_PREVIEW,
    FIXTURE_FILE_ROWS,
  );

  it("lists each live address the tick would change, from and to", () => {
    expect(view.liveAddresses).toEqual([
      { rowIndex: 0, name: "Samsonite", from: "samsonite", to: "samsonite-th" },
      { rowIndex: 1, name: "Ray-Ban", from: "rayban", to: "ray-ban" },
    ]);
    // Samsonite still links without the address; Ray-Ban is the address only.
    expect(view.linkCount).toBe(1);
    expect(view.skipped.live).toBe(1);
    expect(view.nothingToApply).toBe(false);
    const samsonite = view.lines.find((line) => line.name === "Samsonite");
    expect(samsonite?.words).toBe("Will link");
    expect(samsonite?.note).toBe("Live address: asked before it changes");
    const rayBan = view.lines.find((line) => line.name === "Ray-Ban");
    expect(rayBan?.words).toBe("Live address: changes only with your tick");
    expect(rayBan?.writes).toBe(false);
    expect(view.skippedLine).toBe("1 live address");
  });

  it("a file that only changes live addresses still has something to apply", () => {
    const live = buildPreviewView(FIXTURE_LIVE_ONLY_PREVIEW, FIXTURE_FILE_ROWS);
    expect(live.nothingToApply).toBe(false);
    expect(live.liveAddresses).toEqual([
      { rowIndex: 3, name: "Uniqlo", from: "uniqlo-th", to: "uniqlo" },
    ]);
  });

  it("an already-linked brand with a live address waits on the tick", () => {
    const linked = buildPreviewView(
      FIXTURE_LINKED_LIVE_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(linked.lines.map((line) => line.words)).toEqual([
      "Live address: changes only with your tick",
    ]);
    expect(linked.skipped).toMatchObject({ total: 1, live: 1, already: 0 });
  });

  it("the tick's caption says what happens with it off", () => {
    expect(liveTickCaption(view)).toBe(
      "Leave it off to link them and keep the old addresses.",
    );
    expect(
      liveTickCaption(
        buildPreviewView(FIXTURE_RATE_AND_LIVE_PREVIEW, FIXTURE_FILE_ROWS),
      ),
    ).toBe(
      "Leave it off to save the other changes and keep the old addresses.",
    );
    expect(
      liveTickCaption(
        buildPreviewView(FIXTURE_LIVE_ONLY_PREVIEW, FIXTURE_FILE_ROWS),
      ),
    ).toBe(
      "Nothing else in the file would be saved, so with it off there is nothing to apply.",
    );
  });
});

describe("applyLabel: the button names the result", () => {
  it("joins only the parts that happen", () => {
    expect(applyLabel({ link: 42, rate: 8, address: 0 })).toBe(
      "Link 42 brands and update 8 rates",
    );
    expect(applyLabel({ link: 1, rate: 0, address: 0 })).toBe("Link 1 brand");
    expect(applyLabel({ link: 0, rate: 1, address: 0 })).toBe("Update 1 rate");
    expect(applyLabel({ link: 4, rate: 2, address: 1 })).toBe(
      "Link 4 brands, update 2 rates and change 1 shop address",
    );
    expect(applyLabel({ link: 0, rate: 0, address: 2 })).toBe(
      "Change 2 shop addresses",
    );
    expect(applyLabel({ link: 0, rate: 0, address: 0 })).toBe("");
  });
});

describe("appliedView (1C): linked, rates updated and skipped from the answer", () => {
  it("reads the server's answer, and lists the skipped rows with reasons", () => {
    const applied = appliedView(FIXTURE_APPLIED, FIXTURE_FILE_ROWS);
    expect(applied.linked).toBe(2);
    // Puma TH linked, but its rate write failed and is listed under errors.
    expect(applied.ratesUpdated).toBe(1);
    expect(applied.addressesChanged).toBe(0);
    expect(applied.skipped.map((line) => line.name)).toEqual([
      "Sephora TH",
      "Uniqlo",
      "Zalora",
      "Bad Link",
    ]);
    expect(applied.errors).toEqual([
      { rowIndex: 5, name: "Puma TH", reason: "Impact integration not found." },
    ]);
  });

  it("lists the rows the server says it skipped, not the dry run's guess", () => {
    const applied = appliedView(
      {
        ...FIXTURE_APPLIED,
        skipped: [FIXTURE_PREVIEW.already_has_link[0]!],
      },
      FIXTURE_FILE_ROWS,
    );
    expect(applied.skipped.map((line) => line.name)).toEqual(["Sephora TH"]);
  });

  it("uses only the rows the file sent", () => {
    const rows: BulkAttachTrackingRow[] = [];
    expect(appliedView(FIXTURE_APPLIED, rows).skipped[0]?.rate).toBe("—");
  });
});
