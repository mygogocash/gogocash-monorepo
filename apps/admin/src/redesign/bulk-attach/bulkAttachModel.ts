/**
 * Page 43 · Bulk attach Impact links (#4231): pure rules for the page.
 *
 * - `readImpactFile` reads Impact's CSV in the browser and names a missing
 *   column before anything is sent (board 1D). Today's rule, as the classic
 *   page and the server read it: `brand_name`, plus at least one of
 *   `tracking_link`, `slug` or `default_rate`; `tracking_link` comes with
 *   `campaign_id`, and `default_rate` with `commission_type` and
 *   `campaign_id` (the server finds the brand's Impact link for a rate only
 *   by it), or the server refuses every row. A number it cannot read exactly
 *   ("1,290", "5,5", "12abc", more than 15 digits), a tracking_link that is
 *   not a web address ("#N/A"), a value longer than the server's DTO takes,
 *   or more rows than it takes at once, is named too: the server would
 *   refuse the whole file, and a lenient read would send a different rate.
 *   Rows with a blank brand_name are left out and named in step 1.
 * - `buildPreviewView` turns the server's dry run into the three frames and
 *   one line per file row, in words (board 1A), and lists the live shop
 *   addresses the 1B tick would change.
 * - `appliedView` reads the server's answer to the apply (board 1C).
 *
 * The server owns every decision; this file only counts and words what the
 * server answered. No money arithmetic: rates are cut to two decimals as text.
 */
import type {
  BulkAttachTrackingCommitResponse,
  BulkAttachTrackingPreviewResponse,
  BulkAttachTrackingPreviewRow,
  BulkAttachTrackingRow,
} from "@/lib/api";

import { EMPTY_VALUE } from "../format";

/** The columns the server reads, in the order the caption lists them. */
const KNOWN_COLUMNS = [
  "brand_name",
  "campaign_id",
  "tracking_link",
  "match_confidence",
  "slug",
  "commission_type",
  "default_rate",
  "currency",
  "max_rate",
] as const;

type KnownColumn = (typeof KNOWN_COLUMNS)[number];

/** The rule 1D states after naming what is missing. */
export const FILE_RULE =
  "The file needs brand_name, and tracking_link, slug or default_rate. tracking_link needs campaign_id, and default_rate needs commission_type and campaign_id.";

/**
 * The columns each column needs beside it. Without campaign_id every link
 * fails the server's campaign check, and every rate finds no Impact link
 * (`classifyBulkImpactRows` looks the link up by campaign_id); without
 * commission_type every rate is refused.
 */
const NEEDS: [KnownColumn, KnownColumn[]][] = [
  ["tracking_link", ["campaign_id"]],
  ["default_rate", ["campaign_id", "commission_type"]],
];

/** The rule 1D states after naming a number it cannot read. */
export const NUMBER_RULE =
  "Write rates as plain numbers with a dot for decimals (5.5 or 1290), and campaign_id as a whole number.";

/** The rule 1D states after naming a rate with too many digits. */
export const PRECISION_RULE =
  "Write rates with up to 15 digits; the server keeps 2 decimals.";

/** The rule 1D states after naming a tracking_link that is not a web address. */
export const LINK_RULE =
  "Write tracking_link as a full address that starts with https://, or leave the cell blank.";

/**
 * The server's `@MaxLength` on each text column it checks
 * (`BulkAttachTrackingRowDto`); one longer cell refuses the whole file.
 */
const MAX_LENGTH = {
  brand_name: 200,
  match_confidence: 40,
  slug: 120,
  currency: 8,
} as const satisfies Partial<Record<KnownColumn, number>>;

/** The rule 1D states after naming a value that is too long. */
export const LENGTH_RULE =
  "brand_name takes up to 200 characters, match_confidence 40, slug 120 and currency 8.";

/** The server's `@ArrayMaxSize(2000)`: the most rows one file can send. */
const MAX_ROWS = 2000;

/**
 * One row as the page sends it. `commission_type` is the file's own word,
 * lowercased: the server checks it per row and words a wrong one
 * (`commission_type_must_be_percent_or_flat`), so it is never dropped here.
 */
export type ImpactFileRow = Omit<BulkAttachTrackingRow, "commission_type"> & {
  commission_type?: string;
};

export type ImpactFile =
  | {
      kind: "read";
      name: string;
      rows: ImpactFileRow[];
      /** The known columns the file has, in the file's order. */
      columns: string[];
      /** Rows left out for a blank brand_name, as a spreadsheet numbers them. */
      noName: number[];
    }
  | { kind: "problem"; name: string; problem: string };

/** One CSV record and its row number as a spreadsheet counts it (header = 1). */
type CsvRecord = { cells: string[]; row: number };

/** RFC 4180 cells: quoted fields, doubled quotes, CRLF or LF. */
function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let count = 0;
  const endRow = () => {
    row.push(field.trim());
    field = "";
    count += 1;
    // A blank line is skipped but still counted, as a spreadsheet shows it.
    if (row.some((cell) => cell !== "")) {
      records.push({ cells: row, row: count });
    }
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && inQuotes && next === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(field.trim());
      field = "";
    } else if ((char === "\r" || char === "\n") && !inQuotes) {
      if (char === "\r" && next === "\n") i++;
      endRow();
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) endRow();
  return records;
}

/**
 * A decimal exactly as written: "5", "5.5", ".5", "-2". No thousands comma,
 * no decimal comma and nothing after the number, so "1,290" is never read as 1.
 */
const DECIMAL = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
/**
 * A campaign ID: a whole number from 1 (the server's `@IsInt() @Min(1)`).
 * "5001.0", as a spreadsheet saves a whole number, is still 5001.
 */
const WHOLE = /^\d+(?:\.0+)?$/;
/** The server's `@MaxLength(20)` on commission_type; a longer one refuses the file. */
const TYPE_MAX = 20;

/**
 * The most significant digits a rate can have and still be read exactly:
 * past 15, `Number("5.999999999999999999")` is 6, a rounded rate.
 */
const MAX_DIGITS = 15;

/**
 * A tracking link the server's `@IsUrl` takes: a web address with a host and
 * no space. One cell it refuses ("#N/A", "-") refuses the whole file.
 */
const WEB_ADDRESS = /^https?:\/\/[^\s/?#]+\S*$/i;

/** Why 1D names a cell; the sentences come in this order. */
type BadKind = "number" | "precision" | "link" | "length";

/** A number cell: empty, read, or a value the reader cannot take exactly. */
type NumberCell = { value?: number; bad?: "number" | "precision" };

/** Significant digits: no sign or dot, no leading zeros, no trailing fraction zeros. */
function significantDigits(text: string): number {
  const [whole = "", fraction = ""] = text.replace(/^-/, "").split(".");
  return `${whole}${fraction.replace(/0+$/, "")}`.replace(/^0+/, "").length;
}

/** A rate. "5%" is 5 on a percent row; on any other row the sign is a mistake. */
function readRate(raw: string, percent: boolean): NumberCell {
  if (!raw) return {};
  const text = percent && raw.endsWith("%") ? raw.slice(0, -1).trim() : raw;
  if (!DECIMAL.test(text)) return { bad: "number" };
  if (significantDigits(text) > MAX_DIGITS) return { bad: "precision" };
  return { value: Number(text) };
}

function readCampaignId(raw: string): NumberCell {
  if (!raw) return {};
  const value = Number(raw);
  return WHOLE.test(raw) && Number.isSafeInteger(value) && value >= 1
    ? { value }
    : { bad: "number" };
}

/**
 * A cell 1D names: row 2 (Nike TH) default_rate "1,290", or row 3 (Nike TH)
 * slug (121 characters).
 */
type BadCell = {
  row: number;
  name: string;
  column: KnownColumn;
  raw: string;
  kind: BadKind;
};

function toRow(
  record: CsvRecord,
  at: Map<KnownColumn, number>,
): { row: ImpactFileRow; bad: BadCell[] } {
  const cell = (column: KnownColumn) => {
    const index = at.get(column);
    return index === undefined ? "" : (record.cells[index]?.trim() ?? "");
  };
  const brandName = cell("brand_name");
  const named = (column: KnownColumn, kind: BadKind): BadCell => ({
    row: record.row,
    name: brandName,
    column,
    raw: cell(column),
    kind,
  });
  // The server lowercases it too; "Percent" from a spreadsheet still counts.
  const type = cell("commission_type").toLowerCase();
  const percent = type === "percent";
  const numbers: [KnownColumn, NumberCell][] = [
    ["campaign_id", readCampaignId(cell("campaign_id"))],
    ["default_rate", readRate(cell("default_rate"), percent)],
    ["max_rate", readRate(cell("max_rate"), percent)],
  ];
  const badNumbers: BadCell[] = numbers.flatMap(([column, read]) =>
    read.bad ? [named(column, read.bad)] : [],
  );
  const link = cell("tracking_link");
  const badLink: BadCell[] =
    link && !WEB_ADDRESS.test(link) ? [named("tracking_link", "link")] : [];
  const tooLong: BadCell[] = (
    Object.entries(MAX_LENGTH) as [KnownColumn, number][]
  )
    .filter(([column, max]) => cell(column).length > max)
    .map(([column]) => named(column, "length"));
  const bad = [...badNumbers, ...badLink, ...tooLong];
  const [campaignId, defaultRate, maxRate] = numbers.map(
    ([, read]) => read.value,
  );
  const out: ImpactFileRow = { brand_name: brandName };
  if (campaignId !== undefined) out.campaign_id = campaignId;
  if (cell("tracking_link")) out.tracking_link = cell("tracking_link");
  if (cell("match_confidence")) out.match_confidence = cell("match_confidence");
  if (cell("slug")) out.slug = cell("slug");
  // Sent as written (cut to the server's length), so a wrong type comes back
  // as the server's own reason, not "A rate needs commission_type".
  if (type) out.commission_type = type.slice(0, TYPE_MAX);
  if (defaultRate !== undefined) out.default_rate = defaultRate;
  if (cell("currency")) out.currency = cell("currency");
  if (maxRate !== undefined) out.max_rate = maxRate;
  return { row: out, bad };
}

const SHOWN_BAD_CELLS = 3;
/** A brand name in 1D's list is cut here, so a 200-character name stays readable. */
const SHOWN_NAME = 40;

const shownName = (name: string) =>
  name.length > SHOWN_NAME ? `${name.slice(0, SHOWN_NAME)}…` : name;

function listCells(
  bad: readonly BadCell[],
  value: (cell: BadCell) => string,
): string {
  const shown = bad
    .slice(0, SHOWN_BAD_CELLS)
    .map(
      (cell) =>
        `row ${cell.row} (${shownName(cell.name)}) ${cell.column} ${value(cell)}`,
    );
  return bad.length > SHOWN_BAD_CELLS
    ? `${shown.join(", ")} and ${bad.length - SHOWN_BAD_CELLS} more`
    : shown.join(", ");
}

/** How 1D words each kind of cell: one and many, the value, and the rule. */
const BAD_WORDS: Record<
  BadKind,
  { one: string; many: string; value: (cell: BadCell) => string; rule: string }
> = {
  number: {
    one: "a value that is not a number",
    many: "values that are not numbers",
    value: (cell) => `"${cell.raw}"`,
    rule: NUMBER_RULE,
  },
  precision: {
    one: "a rate with more digits than it can read exactly",
    many: "rates with more digits than it can read exactly",
    value: (cell) => `"${cell.raw}"`,
    rule: PRECISION_RULE,
  },
  link: {
    one: "a tracking_link that is not a web address",
    many: "tracking_link values that are not web addresses",
    value: (cell) => `"${cell.raw}"`,
    rule: LINK_RULE,
  },
  length: {
    one: "a value that is too long",
    many: "values that are too long",
    value: (cell) => `(${cell.raw.length} characters)`,
    rule: LENGTH_RULE,
  },
};

const BAD_ORDER: readonly BadKind[] = ["number", "precision", "link", "length"];

/** 1D's sentences for the cells it cannot send, one per kind, numbers first. */
function badCellsProblem(name: string, bad: readonly BadCell[]): string {
  return BAD_ORDER.flatMap((kind) => {
    const cells = bad.filter((cell) => cell.kind === kind);
    if (cells.length === 0) return [];
    const words = BAD_WORDS[kind];
    const what = cells.length === 1 ? words.one : words.many;
    return [
      `${name} has ${what}: ${listCells(cells, words.value)}. ${words.rule}`,
    ];
  }).join(" ");
}

const COUNT = new Intl.NumberFormat("en-US");

const quoted = (columns: readonly string[]) =>
  columns.map((column) => `"${column}"`);

function orList(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}

/**
 * Reads Impact's CSV. A file the server could not use comes back as a
 * `problem` that names the missing column, so nothing is sent (board 1D).
 */
export function readImpactFile(name: string, text: string): ImpactFile {
  const parsed = parseCsv(text.replace(/^﻿/, ""));
  const header = parsed[0]?.cells;
  if (!header) {
    return {
      kind: "problem",
      name,
      problem: `${name} has no header row. ${FILE_RULE}`,
    };
  }
  const at = new Map<KnownColumn, number>();
  const columns: string[] = [];
  header.forEach((raw, index) => {
    const column = raw.trim().toLowerCase() as KnownColumn;
    if (
      (KNOWN_COLUMNS as readonly string[]).includes(column) &&
      !at.has(column)
    ) {
      at.set(column, index);
      columns.push(column);
    }
  });

  const missing: string[] = [];
  if (!at.has("brand_name")) missing.push(`no column "brand_name"`);
  if (!at.has("tracking_link") && !at.has("slug") && !at.has("default_rate")) {
    missing.push(
      `no column ${orList(quoted(["tracking_link", "slug", "default_rate"]))}`,
    );
  }
  // Without the partner columns every such row is refused or finds nothing.
  for (const [column, partners] of NEEDS) {
    if (!at.has(column)) continue;
    const absent = partners.filter((partner) => !at.has(partner));
    if (absent.length === 1) {
      missing.push(`no column "${absent[0]}" beside "${column}"`);
    } else if (absent.length > 1) {
      missing.push(
        `no columns ${joinParts(quoted(absent))} beside "${column}"`,
      );
    }
  }
  if (missing.length > 0) {
    return {
      kind: "problem",
      name,
      problem: `${name} has ${missing.join(" and ")}. ${FILE_RULE}`,
    };
  }

  const brandAt = at.get("brand_name")!;
  const records = parsed.slice(1);
  const named = records.filter((record) => record.cells[brandAt]?.trim());
  if (records.length === 0) {
    return {
      kind: "problem",
      name,
      problem: `${name} has no rows under its header.`,
    };
  }
  if (named.length === 0) {
    return {
      kind: "problem",
      name,
      problem: `${name} has no brand_name in any row under its header.`,
    };
  }
  const read = named.map((record) => toRow(record, at));
  const noName = records
    .filter((record) => !named.includes(record))
    .map((record) => record.row);
  if (read.length > MAX_ROWS) {
    return {
      kind: "problem",
      name,
      problem: `${name} has ${COUNT.format(read.length)} rows; one file can have up to ${COUNT.format(MAX_ROWS)}. Split it into smaller files.`,
    };
  }
  const bad = read.flatMap((entry) => entry.bad);
  if (bad.length > 0) {
    return { kind: "problem", name, problem: badCellsProblem(name, bad) };
  }
  return {
    kind: "read",
    name,
    rows: read.map((entry) => entry.row),
    columns,
    noName,
  };
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Step 1's caption: "70 rows read · columns brand_name, tracking_link, slug". */
export function fileReadLine(file: {
  rows: readonly unknown[];
  columns: readonly string[];
}): string {
  return `${plural(file.rows.length, "row", "rows")} read · columns ${file.columns.join(", ")}`;
}

/**
 * Step 1's second caption, for rows left out for a blank brand_name:
 * "2 rows have no brand_name and are left out: rows 3 and 5". Empty when
 * every row has one.
 */
export function leftOutLine(file: { noName: readonly number[] }): string {
  const count = file.noName.length;
  if (count === 0) return "";
  if (count === 1) {
    return `1 row has no brand_name and is left out: row ${file.noName[0]}`;
  }
  const shown = file.noName.slice(0, SHOWN_BAD_CELLS).map(String);
  const listed =
    count > SHOWN_BAD_CELLS
      ? `${shown.join(", ")} and ${count - SHOWN_BAD_CELLS} more`
      : joinParts(shown);
  return `${count} rows have no brand_name and are left out: rows ${listed}`;
}

const GROUPED = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * A number cut (not rounded) to two decimals, with thousands commas, done on
 * the text so no binary float is rounded. Exponent forms print the dash.
 */
function cutTwo(value: number): string | null {
  const text = String(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const cut = `${whole}.${`${fraction}00`.slice(0, 2)}`;
  // Intl takes an exact decimal string (Intl.NumberFormat v3); its types do not say so.
  return GROUPED.format(cut as unknown as number);
}

/**
 * The rate from the file: "6.00%", or "1,290.00 THB" for a flat amount. The
 * dash when the row writes no rate: none, 0 (the server's "no change"), or no
 * percent or flat type (the server refuses the rate).
 */
export function fileRate(row: ImpactFileRow | undefined): string {
  if (!row || row.default_rate === undefined || row.default_rate === 0) {
    return EMPTY_VALUE;
  }
  if (row.commission_type !== "percent" && row.commission_type !== "flat") {
    return EMPTY_VALUE;
  }
  const cut = cutTwo(row.default_rate);
  if (cut === null) return EMPTY_VALUE;
  if (row.commission_type === "flat") {
    const currency = row.currency?.trim().toUpperCase();
    return currency ? `${cut} ${currency}` : cut;
  }
  return `${cut}%`;
}

/** What a row's words look like: a write, a quiet skip, or a skip to act on. */
export type LineTone = "link" | "write" | "quiet" | "attention";

export type PreviewLine = {
  rowIndex: number;
  /** The brand name as the file wrote it. */
  name: string;
  /**
   * The server matched the exact name to a brand; null when it never looked
   * (a row it could not read).
   */
  brandFound: boolean | null;
  /** 0 when the file gave none. */
  campaignId: number;
  rate: string;
  /** What happens, in words: "Will link", "No brand found". */
  words: string;
  /** A second line under the words. */
  note?: string;
  tone: LineTone;
  /** The apply writes this row without the tick. */
  writes: boolean;
  /** No brand has this exact name: the row links to Create brand. */
  createBrand: boolean;
};

export type LiveAddress = {
  rowIndex: number;
  name: string;
  from: string;
  to: string;
};

export type SkippedCounts = {
  total: number;
  already: number;
  notFound: number;
  /** The brand was found, but it has no Impact link to put the rate on. */
  noLink: number;
  /** A rate row with no campaign_id, the only key to the brand's Impact link. */
  noCampaignId: number;
  clash: number;
  live: number;
  invalid: number;
};

export type PreviewView = {
  lines: PreviewLine[];
  /** Rows that attach a new Impact link. */
  linkCount: number;
  /** Rows that write a new rate. */
  rateCount: number;
  /**
   * Of those, flat rates the server marks "flat – manual": the partner rate
   * is written, and the member rate stays as it was until set by hand.
   */
  manualRateCount: number;
  /** Rows that change a shop address that is not live. */
  addressCount: number;
  /** Live shop addresses the 1B tick would change. */
  liveAddresses: LiveAddress[];
  skipped: SkippedCounts;
  skippedLine: string;
  /** No row writes and no live address waits on the tick (board 1E). */
  nothingToApply: boolean;
};

/**
 * The apply writes a rate only onto an Impact link: the one the row attaches
 * or the one the brand already has (`commitBulkImpactAttach`). The dry run can
 * mark a rate on a row with neither (an address change for a brand with no
 * Impact link); that rate is not saved, so it is not counted.
 */
const writesRate = (row: BulkAttachTrackingPreviewRow) =>
  Boolean(
    row.will_update_commission &&
    (row.will_attach_tracking || row.existing_integration_id),
  );

/** A rate the dry run marks that the apply has no Impact link to write on. */
const rateWithoutLink = (row: BulkAttachTrackingPreviewRow) =>
  Boolean(row.will_update_commission) && !writesRate(row);

const willWrite = (row: BulkAttachTrackingPreviewRow) =>
  Boolean(row.will_attach_tracking || writesRate(row) || row.will_update_slug);

/** The server's word for a flat rate whose member rate is set by hand. */
const FLAT_MANUAL = "flat – manual";

/** A rate written as an amount: the member rate (commission_store) is not touched. */
const manualRate = (row: BulkAttachTrackingPreviewRow) =>
  writesRate(row) && row.commission_note === FLAT_MANUAL;

/** "30" for 30, "27.5" for 27.5: cut to 2 decimals, with no trailing zeros. */
function shortNumber(value: number): string | null {
  return cutTwo(value)?.replace(/\.?0+$/, "") ?? null;
}

/**
 * What the rate does to the member rate, from the server's own numbers: a
 * flat rate leaves it to be set by hand, a Manual program keeps the rate its
 * admin typed (#5466, `member_rate_kept`), and a percent rate names the
 * member rate after the fee. Nothing when the server sends none of them.
 */
function memberRateNote(row: BulkAttachTrackingPreviewRow): string {
  if (!writesRate(row)) return "";
  if (manualRate(row)) {
    return "Member rate not changed: set it by hand on the brand";
  }
  if (row.member_rate_kept) return "Member rate kept: the program is Manual";
  if (row.proposed_commission_store === undefined) return "";
  const member = cutTwo(row.proposed_commission_store);
  if (member === null) return "";
  const fee =
    row.fee_percent === undefined ? null : shortNumber(row.fee_percent);
  return fee === null
    ? `Members get ${member}%`
    : `Members get ${member}% after the ${fee}% fee`;
}

/** No campaign_id: the server cannot look the brand's Impact link up. */
const noCampaignId = (row: BulkAttachTrackingPreviewRow) =>
  !row.campaign_id && !row.tracking_link;

/**
 * The server looks the brand's Impact link up by the row's campaign_id, so
 * what it did not find is a link for that campaign; the brand may have one
 * for another.
 */
const noLinkFor = (row: BulkAttachTrackingPreviewRow) =>
  row.campaign_id
    ? `no Impact link for campaign ${row.campaign_id}`
    : "no Impact link";

function joinParts(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join("");
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function writeWords(row: BulkAttachTrackingPreviewRow): string {
  const parts: string[] = [];
  if (row.will_attach_tracking) parts.push("link");
  if (writesRate(row)) parts.push("update the rate");
  if (row.will_update_slug && row.proposed_shop_slug) {
    parts.push(`change the address to ${row.proposed_shop_slug}`);
  }
  return `Will ${joinParts(parts)}`;
}

/** The server's reason codes, in words. Unknown codes show as they came. */
const REASON_WORDS: Record<string, string> = {
  row_needs_tracking_link_or_slug:
    "Needs a tracking link, an address or a rate",
  untrusted_or_malformed_impact_url: "Not an Impact tracking link",
  campaign_id_mismatch_or_unparseable_path:
    "The campaign ID does not match the link",
  empty_or_invalid_slug: "The address cannot be used",
  commission_type_required_when_default_rate_set:
    "A rate needs commission_type",
  commission_type_must_be_percent_or_flat:
    "commission_type must be percent or flat",
  default_rate_must_be_non_negative: "The rate cannot be below 0",
  percent_default_rate_must_be_0_to_100: "A percent rate must be 0 to 100",
  percent_max_rate_must_be_0_to_100: "max_rate must be 0 to 100",
  flat_currency_must_be_3_letter_code:
    "A flat rate needs a 3-letter currency, such as THB",
  // no_existing_impact_for_commission_update is worded by `skipLine`, with
  // the row's campaign_id (or its absence).
};

const reasonWords = (reason: string | undefined) =>
  (reason && REASON_WORDS[reason]) || reason || "This row cannot be used";

const NO_LINK_FOR_RATE = "no_existing_impact_for_commission_update";

type Kind = keyof SkippedCounts;

/**
 * A live address the dry run holds for the tick; after the apply the pop-up
 * and its tick are gone, so the row says the address was kept.
 */
const liveWords = (applied: boolean) =>
  applied
    ? "Live address kept: not changed without the tick"
    : "Live address: changes only with your tick";

function skipLine(
  row: BulkAttachTrackingPreviewRow,
  live: boolean,
  applied: boolean,
): { words: string; tone: LineTone; kind: Exclude<Kind, "total"> } {
  if (live) {
    return { words: liveWords(applied), tone: "attention", kind: "live" };
  }
  // The brand was found; only its Impact link for the row's campaign is
  // missing, or the row has no campaign_id to find it by.
  if (row.reason === NO_LINK_FOR_RATE || rateWithoutLink(row)) {
    return noCampaignId(row)
      ? {
          words:
            "No campaign_id, so the rate cannot find the brand's Impact link",
          tone: "attention",
          kind: "noCampaignId",
        }
      : {
          words: `The brand has ${noLinkFor(row)}`,
          tone: "attention",
          kind: "noLink",
        };
  }
  switch (row.status) {
    case "already-has-link":
    case "matched":
    case "commission-update":
      return {
        words:
          row.reason === "slug_unchanged"
            ? "Address already set"
            : "Already linked",
        tone: "quiet",
        kind: "already",
      };
    case "slug_conflict":
      return {
        words:
          row.reason === "duplicate_slug_in_csv_batch"
            ? `Address clash: ${row.proposed_shop_slug ?? ""} is in the file twice`
            : `Address clash: ${row.proposed_shop_slug ?? ""} is used`,
        tone: "attention",
        kind: "clash",
      };
    case "unmatched":
      return row.reason
        ? {
            words: reasonWords(row.reason),
            tone: "attention",
            kind: "notFound",
          }
        : { words: "No brand found", tone: "attention", kind: "notFound" };
    case "slug_blocked_visible":
      return { words: liveWords(applied), tone: "attention", kind: "live" };
    default:
      return {
        words: reasonWords(row.reason),
        tone: "attention",
        kind: "invalid",
      };
  }
}

function brandFound(row: BulkAttachTrackingPreviewRow): boolean | null {
  if (row.status === "invalid_link" || row.status === "invalid_commission") {
    return null;
  }
  // The server found the brand before it saw there was no Impact link for
  // the rate, but leaves brand_id off that row.
  if (row.reason === NO_LINK_FOR_RATE) return true;
  return Boolean(row.brand_id);
}

function linesFrom(
  preview: BulkAttachTrackingPreviewResponse,
  fileRows: readonly ImpactFileRow[],
  /** The rows are 1C's, after the apply: the tick is gone. */
  applied = false,
): { lines: PreviewLine[]; kinds: Map<number, Kind | "write"> } {
  const liveIndexes = new Set(
    preview.slug_blocked_visible.map((row) => row.row_index),
  );
  // One entry per file row. A row can sit in two lists (a link that still
  // goes ahead while its live address waits), so the write wins.
  const byIndex = new Map<number, BulkAttachTrackingPreviewRow>();
  const order: BulkAttachTrackingPreviewRow[][] = [
    preview.matched,
    preview.commission_update,
    preview.already_has_link,
    preview.slug_blocked_visible,
    preview.slug_conflict,
    preview.unmatched,
    preview.invalid,
  ];
  for (const list of order) {
    for (const row of list) {
      if (!byIndex.has(row.row_index)) byIndex.set(row.row_index, row);
    }
  }

  const kinds = new Map<number, Kind | "write">();
  const lines = [...byIndex.values()]
    .sort((a, b) => a.row_index - b.row_index)
    .map((row): PreviewLine => {
      const writes =
        (row.status === "matched" || row.status === "commission-update") &&
        willWrite(row);
      const base = {
        rowIndex: row.row_index,
        name: row.brand_name,
        brandFound: brandFound(row),
        campaignId: row.campaign_id || 0,
        rate: fileRate(fileRows[row.row_index]),
      };
      if (writes) {
        kinds.set(row.row_index, "write");
        const notes = [
          liveIndexes.has(row.row_index)
            ? "Live address: asked before it changes"
            : "",
          rateWithoutLink(row)
            ? noCampaignId(row)
              ? "The rate is not saved: the row has no campaign_id"
              : `The rate is not saved: the brand has ${noLinkFor(row)}`
            : "",
          memberRateNote(row),
        ].filter(Boolean);
        return {
          ...base,
          words: writeWords(row),
          note: notes.length > 0 ? notes.join(". ") : undefined,
          tone: row.will_attach_tracking ? "link" : "write",
          writes: true,
          createBrand: false,
        };
      }
      const live =
        liveIndexes.has(row.row_index) &&
        (row.status === "slug_blocked_visible" ||
          row.status === "already-has-link");
      const skip = skipLine(row, live, applied);
      kinds.set(row.row_index, skip.kind);
      return {
        ...base,
        words: skip.words,
        tone: skip.tone,
        writes: false,
        createBrand: row.status === "unmatched" && !row.reason,
      };
    });
  return { lines, kinds };
}

function skippedWords(skipped: SkippedCounts): string {
  const parts: string[] = [];
  if (skipped.already) parts.push(`${skipped.already} already linked`);
  if (skipped.notFound) parts.push(`${skipped.notFound} not found`);
  if (skipped.noLink) parts.push(`${skipped.noLink} with no Impact link`);
  if (skipped.noCampaignId) {
    parts.push(`${skipped.noCampaignId} with no campaign_id`);
  }
  if (skipped.clash) {
    parts.push(plural(skipped.clash, "address clash", "address clashes"));
  }
  if (skipped.live) {
    parts.push(plural(skipped.live, "live address", "live addresses"));
  }
  if (skipped.invalid) parts.push(`${skipped.invalid} with errors in the file`);
  return parts.join(", ");
}

/** Board 1A from the server's dry run, one line per file row in file order. */
export function buildPreviewView(
  preview: BulkAttachTrackingPreviewResponse,
  fileRows: readonly ImpactFileRow[],
): PreviewView {
  const { lines, kinds } = linesFrom(preview, fileRows);
  const writing = [...preview.matched, ...preview.commission_update].filter(
    willWrite,
  );
  const skipped: SkippedCounts = {
    total: 0,
    already: 0,
    notFound: 0,
    noLink: 0,
    noCampaignId: 0,
    clash: 0,
    live: 0,
    invalid: 0,
  };
  for (const kind of kinds.values()) {
    if (kind === "write") continue;
    skipped.total += 1;
    skipped[kind] += 1;
  }
  const liveAddresses = preview.slug_blocked_visible.map((row) => ({
    rowIndex: row.row_index,
    name: row.brand_name,
    from: row.current_shop_slug || EMPTY_VALUE,
    to: row.proposed_shop_slug || EMPTY_VALUE,
  }));
  return {
    lines,
    linkCount: writing.filter((row) => row.will_attach_tracking).length,
    rateCount: writing.filter(writesRate).length,
    manualRateCount: writing.filter(manualRate).length,
    addressCount: writing.filter((row) => row.will_update_slug).length,
    liveAddresses,
    skipped,
    skippedLine: skippedWords(skipped),
    nothingToApply: writing.length === 0 && liveAddresses.length === 0,
  };
}

/**
 * Board 1E's sentence, from the skipped counts: why nothing would be saved.
 * It never says "already linked" about a file whose rows are broken.
 */
export function nothingToApplyLine(view: PreviewView): string {
  const { total } = view.skipped;
  if (total === 0 || !view.skippedLine) {
    return "No row in the file would change anything.";
  }
  if (total === 1) {
    return `The row in the file would change nothing: ${view.skippedLine}. The row below says why.`;
  }
  return `None of the ${total} rows in the file would change anything: ${view.skippedLine}. Each row below says why.`;
}

/** The 1B tick's caption: what the apply does with the tick off. */
export function liveTickCaption(view: PreviewView): string {
  if (view.linkCount > 0) {
    return "Leave it off to link them and keep the old addresses.";
  }
  if (view.rateCount > 0 || view.addressCount > 0) {
    return "Leave it off to save the other changes and keep the old addresses.";
  }
  return "Nothing else in the file would be saved, so with it off there is nothing to apply.";
}

/**
 * The apply button names the result: "Link 42 brands and update 8 rates".
 * Empty when nothing would be written.
 */
export function applyLabel(counts: {
  link: number;
  rate: number;
  address: number;
}): string {
  const parts: string[] = [];
  if (counts.link > 0)
    parts.push(`link ${plural(counts.link, "brand", "brands")}`);
  if (counts.rate > 0)
    parts.push(`update ${plural(counts.rate, "rate", "rates")}`);
  if (counts.address > 0) {
    parts.push(
      `change ${plural(counts.address, "shop address", "shop addresses")}`,
    );
  }
  const text = joinParts(parts);
  return text ? `${text[0]!.toUpperCase()}${text.slice(1)}` : "";
}

/**
 * The 1B tick, from a second dry run asked with it on. The server then gives
 * each live shop its new address in file order, so a later row asking for the
 * same address is skipped as a clash, its link and rate included. The button
 * and the note come from that answer, never from adding the live count to the
 * tick-off one.
 */
export function tickedOutcome(
  off: PreviewView,
  on: PreviewView,
): { label: string; note: string } {
  const label = applyLabel({
    link: on.linkCount,
    rate: on.rateCount,
    address: on.addressCount,
  });
  // Rows the tick-off answer writes or asks about, that the tick-on one skips.
  const counted = new Set([
    ...off.lines.filter((line) => line.writes).map((line) => line.rowIndex),
    ...off.liveAddresses.map((address) => address.rowIndex),
  ]);
  const lost = on.lines.filter(
    (line) => !line.writes && counted.has(line.rowIndex),
  );
  if (lost.length === 0) return { label, note: "" };
  const shown = lost
    .slice(0, SHOWN_BAD_CELLS)
    .map((line) => `${shownName(line.name)} (${line.words})`);
  const listed =
    lost.length > SHOWN_BAD_CELLS
      ? `${shown.join(", ")} and ${lost.length - SHOWN_BAD_CELLS} more`
      : joinParts(shown);
  return {
    label,
    note: `With the tick on, ${plural(lost.length, "row is", "rows are")} skipped: ${listed}.`,
  };
}

export type AppliedView = {
  linked: number;
  ratesUpdated: number;
  /**
   * Brands whose flat rate the server wrote as "flat – manual": the partner
   * rate changed, and the member rate is still the old one.
   */
  manualRates: string[];
  addressesChanged: number;
  /** The rows the server left, in file order, with the reason in words. */
  skipped: PreviewLine[];
  /** Rows the server tried and could not save, in its own words. */
  errors: { rowIndex: number; name: string; reason: string }[];
};

/** Board 1C from the server's answer to the apply. */
export function appliedView(
  result: BulkAttachTrackingCommitResponse,
  fileRows: readonly ImpactFileRow[],
): AppliedView {
  const skippedIndexes = new Set(result.skipped.map((row) => row.row_index));
  const { lines } = linesFrom(result.preview, fileRows, true);
  return {
    linked: result.attached.length,
    ratesUpdated: result.commission_updated.length,
    manualRates: result.commission_updated
      .filter((row) => row.note === FLAT_MANUAL)
      .map((row) => row.brand_name),
    addressesChanged: result.slug_updated.length,
    skipped: lines
      .filter((line) => skippedIndexes.has(line.rowIndex))
      .map((line) => ({ ...line, writes: false })),
    errors: result.errors.map((error) => ({
      rowIndex: error.row_index,
      name: error.brand_name,
      reason: error.reason,
    })),
  };
}
