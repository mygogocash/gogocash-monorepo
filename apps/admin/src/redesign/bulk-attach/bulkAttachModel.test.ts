/**
 * Page 43 · Bulk attach Impact links (#4231): the file read, the dry-run
 * view and the words on the Apply button.
 */
import { describe, expect, it } from "vitest";

import type { BulkAttachTrackingRow } from "@/lib/api";

import {
  FILE_RULE,
  LENGTH_RULE,
  NUMBER_RULE,
  appliedView,
  applyLabel,
  buildPreviewView,
  fileRate,
  fileReadLine,
  liveTickCaption,
  nothingToApplyLine,
  readImpactFile,
  tickedOutcome,
} from "./bulkAttachModel";
import {
  FIXTURE_ADDRESS_AND_LIVE_PREVIEW,
  FIXTURE_ADDRESS_PREVIEW,
  FIXTURE_ALL_INVALID_PREVIEW,
  FIXTURE_ALL_UNMATCHED_PREVIEW,
  FIXTURE_APPLIED,
  FIXTURE_CLASH_PREVIEW,
  FIXTURE_CLASH_TICKED_PREVIEW,
  FIXTURE_FILE_ROWS,
  FIXTURE_LINKED_LIVE_PREVIEW,
  FIXTURE_LIVE_ADDRESS_PREVIEW,
  FIXTURE_LIVE_ONLY_PREVIEW,
  FIXTURE_NOTHING_PREVIEW,
  FIXTURE_PREVIEW,
  FIXTURE_RATE_AND_LIVE_PREVIEW,
  FIXTURE_RATE_WITHOUT_LINK_PREVIEW,
  FIXTURE_SKIP_REASONS_PREVIEW,
  tickedOn,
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
      `name,campaign_id,tracking_link\nNike TH,5001,${IMPACT}\n`,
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

  it("names campaign_id beside tracking_link, and commission_type beside default_rate", () => {
    // Without campaign_id every link fails the server's campaign check, and
    // without commission_type every rate is refused.
    const link = readImpactFile(
      "l.csv",
      `brand_name,tracking_link\nNike TH,${IMPACT}\n`,
    );
    expect(link.kind === "problem" && link.problem).toBe(
      `l.csv has no column "campaign_id" beside "tracking_link". ${FILE_RULE}`,
    );
    const rate = readImpactFile(
      "r.csv",
      "brand_name,default_rate\nNike TH,6\n",
    );
    expect(rate.kind === "problem" && rate.problem).toBe(
      `r.csv has no column "commission_type" beside "default_rate". ${FILE_RULE}`,
    );
    const both = readImpactFile(
      "b.csv",
      `brand_name,tracking_link,default_rate\nNike TH,${IMPACT},6\n`,
    );
    expect(both.kind === "problem" && both.problem).toBe(
      `b.csv has no column "campaign_id" beside "tracking_link" and no column "commission_type" beside "default_rate". ${FILE_RULE}`,
    );
  });

  it("reads the first of two columns with the same name", () => {
    const file = readImpactFile(
      "d.csv",
      "brand_name,slug,Slug\nNike TH,nike,nike-other\n",
    );
    expect(file.kind === "read" && file.rows).toEqual([
      { brand_name: "Nike TH", slug: "nike" },
    ]);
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

  it("reads a whole campaign_id written with .0, as a spreadsheet saves it", () => {
    const file = readImpactFile(
      "z.csv",
      `brand_name,campaign_id,tracking_link\nNike TH,5001.0,${IMPACT}\nAdidas TH,7001.00,${IMPACT}\n`,
    );
    expect(
      file.kind === "read" && file.rows.map((row) => row.campaign_id),
    ).toEqual([5001, 7001]);
  });

  it("names a campaign_id past the largest exact whole number", () => {
    const file = readImpactFile(
      "big.csv",
      "brand_name,campaign_id,slug\nNike TH,99999999999999999999,nike\n",
    );
    expect(file.kind === "problem" && file.problem).toBe(
      `big.csv has a value that is not a number: row 2 (Nike TH) campaign_id "99999999999999999999". ${NUMBER_RULE}`,
    );
  });

  it("cuts commission_type to the server's 20 characters", () => {
    const file = readImpactFile(
      "t.csv",
      `brand_name,commission_type,default_rate\nNike TH,${"x".repeat(25)},10\n`,
    );
    expect(file.kind === "read" && file.rows[0]?.commission_type).toBe(
      "x".repeat(20),
    );
  });

  it("names a value longer than the server takes, so the whole file is not refused", () => {
    const long = (count: number) => "a".repeat(count);
    const file = readImpactFile(
      "len.csv",
      [
        "brand_name,match_confidence,slug,currency",
        `Nike TH,${long(41)},nike,THB`,
        `Adidas TH,high,${long(121)},`,
        `Puma TH,high,puma,${long(9)}`,
        `${long(201)},high,long,`,
      ].join("\n"),
    );
    expect(file.kind === "problem" && file.problem).toBe(
      `len.csv has values that are too long: row 2 (Nike TH) match_confidence (41 characters), row 3 (Adidas TH) slug (121 characters), row 4 (Puma TH) currency (9 characters) and 1 more. ${LENGTH_RULE}`,
    );
    const name = readImpactFile(
      "name.csv",
      `brand_name,slug\n${long(201)},long\n`,
    );
    expect(name.kind === "problem" && name.problem).toBe(
      `name.csv has a value that is too long: row 2 (${long(40)}…) brand_name (201 characters). ${LENGTH_RULE}`,
    );
    const fits = readImpactFile(
      "fits.csv",
      `brand_name,match_confidence,slug,currency\n${long(200)},${long(40)},${long(120)},${long(8)}\n`,
    );
    expect(fits.kind).toBe("read");
  });

  it("names numbers and lengths together, numbers first", () => {
    const file = readImpactFile(
      "two.csv",
      `brand_name,campaign_id,slug\nNike TH,abc,${"s".repeat(121)}\n`,
    );
    expect(file.kind === "problem" && file.problem).toBe(
      `two.csv has a value that is not a number: row 2 (Nike TH) campaign_id "abc". ${NUMBER_RULE} two.csv has a value that is too long: row 2 (Nike TH) slug (121 characters). ${LENGTH_RULE}`,
    );
  });

  it("names a file of more than 2000 rows, the most the server takes at once", () => {
    const rows = (count: number) =>
      [
        "brand_name,slug",
        ...Array.from({ length: count }, (_, i) => `Brand ${i},b-${i}`),
      ].join("\n");
    expect(readImpactFile("ok.csv", rows(2000)).kind).toBe("read");
    expect(readImpactFile("big.csv", rows(2001))).toEqual({
      kind: "problem",
      name: "big.csv",
      problem:
        "big.csv has 2,001 rows; one file can have up to 2,000. Split it into smaller files.",
    });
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
      noLink: 0,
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
    // A found brand with no Impact link is not counted as "not found".
    expect(reasons.skipped).toMatchObject({
      noLink: 1,
      notFound: 0,
      clash: 1,
    });
    expect(reasons.skippedLine).toBe("1 with no Impact link, 1 address clash");
    expect(nothingToApplyLine(reasons)).toBe(
      "None of the 2 rows in the file would change anything: 1 with no Impact link, 1 address clash. Each row below says why.",
    );
  });

  it("a link reads in the link tone, a rate or an address in the write tone", () => {
    expect(view.lines.map((line) => [line.name, line.tone])).toEqual([
      ["Nike TH", "link"],
      ["Adidas TH", "write"],
      ["Sephora TH", "quiet"],
      ["Uniqlo", "attention"],
      ["Zalora", "attention"],
      ["Puma TH", "link"],
      ["Bad Link", "attention"],
    ]);
  });

  it("a row with a rate the server cannot read was never looked up", () => {
    const invalid = buildPreviewView(
      {
        ...FIXTURE_ALL_INVALID_PREVIEW,
        invalid: [
          {
            ...FIXTURE_ALL_INVALID_PREVIEW.invalid[0]!,
            status: "invalid_commission",
            reason: "commission_type_required_when_default_rate_set",
          },
        ],
      },
      FIXTURE_FILE_ROWS,
    );
    expect(invalid.lines[0]).toMatchObject({
      words: "A rate needs commission_type",
      brandFound: null,
      createBrand: false,
    });
  });

  it("says the address is already set for a row the server marks slug_unchanged", () => {
    const same = buildPreviewView(
      {
        ...FIXTURE_NOTHING_PREVIEW,
        unmatched: [],
        already_has_link: [
          {
            ...FIXTURE_NOTHING_PREVIEW.already_has_link[0]!,
            reason: "slug_unchanged",
          },
        ],
      },
      FIXTURE_FILE_ROWS,
    );
    expect(same.lines.map((line) => line.words)).toEqual([
      "Address already set",
    ]);
    expect(same.skipped).toMatchObject({ total: 1, already: 1 });
  });

  it("counts a shop address that is not live, and names it on the button", () => {
    const address = buildPreviewView(
      FIXTURE_ADDRESS_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(address).toMatchObject({
      linkCount: 0,
      rateCount: 0,
      addressCount: 1,
      liveAddresses: [],
      nothingToApply: false,
    });
    expect(address.lines[0]).toMatchObject({
      words: "Will change the address to nike-th",
      tone: "write",
      writes: true,
    });
    expect(
      applyLabel({
        link: address.linkCount,
        rate: address.rateCount,
        address: address.addressCount,
      }),
    ).toBe("Change 1 shop address");
  });

  it("does not count a rate the apply has no Impact link to write on", () => {
    // The server's apply writes a rate only onto the link the row attaches or
    // the link the brand has; this row has neither.
    const orphan = buildPreviewView(
      FIXTURE_RATE_WITHOUT_LINK_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    expect(orphan.rateCount).toBe(0);
    expect(orphan.addressCount).toBe(1);
    expect(orphan.lines[0]).toMatchObject({
      words: "Will change the address to nike-th",
      note: "The rate is not saved: the brand has no Impact link",
      writes: true,
    });
    const rateOnly = buildPreviewView(
      {
        ...FIXTURE_RATE_WITHOUT_LINK_PREVIEW,
        matched: [
          {
            ...FIXTURE_RATE_WITHOUT_LINK_PREVIEW.matched[0]!,
            will_update_slug: false,
          },
        ],
      },
      FIXTURE_FILE_ROWS,
    );
    expect(rateOnly.rateCount).toBe(0);
    expect(rateOnly.nothingToApply).toBe(true);
    expect(rateOnly.lines[0]).toMatchObject({
      words: "The brand has no Impact link to put the rate on",
      writes: false,
    });
    expect(rateOnly.skipped).toMatchObject({ total: 1, noLink: 1 });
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
        buildPreviewView(FIXTURE_ADDRESS_AND_LIVE_PREVIEW, FIXTURE_FILE_ROWS),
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

describe("tickedOutcome: the 1B tick, from the dry run asked with it on", () => {
  it("names the links and the addresses the server would write with the tick on", () => {
    const off = buildPreviewView(
      FIXTURE_LIVE_ADDRESS_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    const on = buildPreviewView(
      tickedOn(FIXTURE_LIVE_ADDRESS_PREVIEW),
      FIXTURE_FILE_ROWS,
    );
    expect(tickedOutcome(off, on)).toEqual({
      label: "Link 1 brand and change 2 shop addresses",
      note: "",
    });
  });

  it("counts only what the server would write, and names the row the tick skips", () => {
    const off = buildPreviewView(FIXTURE_CLASH_PREVIEW, FIXTURE_FILE_ROWS);
    const on = buildPreviewView(
      FIXTURE_CLASH_TICKED_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    // Adding the live address to the tick-off count would promise two.
    expect(off.addressCount + off.liveAddresses.length).toBe(2);
    expect(tickedOutcome(off, on)).toEqual({
      label: "Change 1 shop address",
      note: "With the tick on, 1 row is skipped: Nike TH (Address clash: bags is in the file twice).",
    });
  });

  it("does not name a row the tick-off dry run already skipped", () => {
    // Already linked, not found, an address clash and a file error: each is
    // skipped with the tick off too, so the tick loses none of them.
    const off = buildPreviewView(FIXTURE_PREVIEW, FIXTURE_FILE_ROWS);
    const on = buildPreviewView(tickedOn(FIXTURE_PREVIEW), FIXTURE_FILE_ROWS);
    expect(on.lines.filter((line) => !line.writes)).toHaveLength(4);
    expect(tickedOutcome(off, on)).toEqual({
      label: "Link 2 brands and update 2 rates",
      note: "",
    });
  });

  it("names a live address the tick cannot change too, and lists three rows at most", () => {
    const off = buildPreviewView(FIXTURE_CLASH_PREVIEW, FIXTURE_FILE_ROWS);
    const on = buildPreviewView(
      FIXTURE_CLASH_TICKED_PREVIEW,
      FIXTURE_FILE_ROWS,
    );
    const lost = (rowIndex: number, name: string) => ({
      ...on.lines[1]!,
      rowIndex,
      name,
    });
    const many = {
      ...on,
      lines: [
        {
          ...on.lines[0]!,
          writes: false,
          words: "Address clash: bags is used",
        },
        lost(1, "Nike TH"),
        lost(2, "Puma TH"),
        lost(3, "Zalora"),
      ],
    };
    const wider = {
      ...off,
      lines: [
        ...off.lines,
        { ...off.lines[1]!, rowIndex: 2 },
        { ...off.lines[1]!, rowIndex: 3 },
      ],
    };
    expect(tickedOutcome(wider, many).note).toBe(
      "With the tick on, 4 rows are skipped: Samsonite (Address clash: bags is used), Nike TH (Address clash: bags is in the file twice), Puma TH (Address clash: bags is in the file twice) and 1 more.",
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
