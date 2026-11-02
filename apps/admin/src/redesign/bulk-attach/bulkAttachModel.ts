/**
 * Page 43 · Bulk attach Impact links (#4231): pure rules for the page.
 *
 * - `readImpactFile` reads Impact's CSV in the browser and names a missing
 *   column before anything is sent (board 1D). Today's rule, as the classic
 *   page and the server read it: `brand_name`, plus at least one of
 *   `tracking_link`, `slug` or `default_rate`; `tracking_link` comes with
 *   `campaign_id` and `default_rate` with `commission_type`, or the server
 *   refuses every row. A number it cannot read exactly ("1,290", "5,5",
 *   "12abc"), a value longer than the server's DTO takes, or more rows than
 *   it takes at once, is named too: the server would refuse the whole file,
 *   and a lenient read would send a different rate.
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
  "The file needs brand_name, and tracking_link, slug or default_rate. tracking_link needs campaign_id, and default_rate needs commission_type.";

/** The rule 1D states after naming a number it cannot read. */
export const NUMBER_RULE =
  "Write rates as plain numbers with a dot for decimals (5.5 or 1290), and campaign_id as a whole number.";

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

/** A number cell: empty, read, or a value the reader cannot take exactly. */
type NumberCell = { value?: number; bad?: true };

/** A rate. "5%" is 5 on a percent row; on any other row the sign is a mistake. */
function readRate(raw: string, percent: boolean): NumberCell {
  if (!raw) return {};
  const text = percent && raw.endsWith("%") ? raw.slice(0, -1).trim() : raw;
  return DECIMAL.test(text) ? { value: Number(text) } : { bad: true };
}

function readCampaignId(raw: string): NumberCell {
  if (!raw) return {};
  const value = Number(raw);
  return WHOLE.test(raw) && Number.isSafeInteger(value) && value >= 1
    ? { value }
    : { bad: true };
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
  /** Set when the cell is longer than the server takes, not a bad number. */
  tooLong?: true;
};

function toRow(
  record: CsvRecord,
  at: Map<KnownColumn, number>,
): { row: ImpactFileRow; bad: BadCell[] } | null {
  const cell = (column: KnownColumn) => {
    const index = at.get(column);
    return index === undefined ? "" : (record.cells[index]?.trim() ?? "");
  };
  const brandName = cell("brand_name");
  if (!brandName) return null;
  // The server lowercases it too; "Percent" from a spreadsheet still counts.
  const type = cell("commission_type").toLowerCase();
  const percent = type === "percent";
  const numbers: [KnownColumn, NumberCell][] = [
    ["campaign_id", readCampaignId(cell("campaign_id"))],
    ["default_rate", readRate(cell("default_rate"), percent)],
    ["max_rate", readRate(cell("max_rate"), percent)],
  ];
  const badNumbers: BadCell[] = numbers
    .filter(([, read]) => read.bad)
    .map(([column]) => ({
      row: record.row,
      name: brandName,
      column,
      raw: cell(column),
    }));
  const tooLong: BadCell[] = (
    Object.entries(MAX_LENGTH) as [KnownColumn, number][]
  )
    .filter(([column, max]) => cell(column).length > max)
    .map(([column]) => ({
      row: record.row,
      name: brandName,
      column,
      raw: cell(column),
      tooLong: true,
    }));
  const bad = [...badNumbers, ...tooLong];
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

/** 1D's sentences for the cells it cannot send: numbers first, then lengths. */
function badCellsProblem(name: string, bad: readonly BadCell[]): string {
  const numbers = bad.filter((cell) => !cell.tooLong);
  const long = bad.filter((cell) => cell.tooLong);
  const sentences: string[] = [];
  if (numbers.length > 0) {
    const what =
      numbers.length === 1
        ? "a value that is not a number"
        : "values that are not numbers";
    const listed = listCells(numbers, (cell) => `"${cell.raw}"`);
    sentences.push(`${name} has ${what}: ${listed}. ${NUMBER_RULE}`);
  }
  if (long.length > 0) {
    const what =
      long.length === 1
        ? "a value that is too long"
        : "values that are too long";
    const listed = listCells(long, (cell) => `(${cell.raw.length} characters)`);
    sentences.push(`${name} has ${what}: ${listed}. ${LENGTH_RULE}`);
  }
  return sentences.join(" ");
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
  // The server checks a link against its campaign_id, and a rate needs its
  // type: without the partner column every such row is refused.
  const pairs: [KnownColumn, KnownColumn][] = [
    ["tracking_link", "campaign_id"],
    ["default_rate", "commission_type"],
  ];
  for (const [column, partner] of pairs) {
    if (at.has(column) && !at.has(partner)) {
      missing.push(`no column "${partner}" beside "${column}"`);
    }
  }
  if (missing.length > 0) {
    return {
      kind: "problem",
      name,
      problem: `${name} has ${missing.join(" and ")}. ${FILE_RULE}`,
    };
  }

  const read = parsed
    .slice(1)
    .map((record) => toRow(record, at))
    .filter((entry) => entry !== null);
  if (read.length === 0) {
    return {
      kind: "problem",
      name,
      problem: `${name} has no rows under its header.`,
    };
  }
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
  return { kind: "read", name, rows: read.map((entry) => entry.row), columns };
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
  no_existing_impact_for_commission_update:
    "The brand has no Impact link to put the rate on",
};

const reasonWords = (reason: string | undefined) =>
  (reason && REASON_WORDS[reason]) || reason || "This row cannot be used";

const NO_LINK_FOR_RATE = "no_existing_impact_for_commission_update";

type Kind = keyof SkippedCounts;

function skipLine(
  row: BulkAttachTrackingPreviewRow,
  live: boolean,
): { words: string; tone: LineTone; kind: Exclude<Kind, "total"> } {
  if (live) {
    return {
      words: "Live address: changes only with your tick",
      tone: "attention",
      kind: "live",
    };
  }
  // The brand was found; only its Impact link is missing.
  if (row.reason === NO_LINK_FOR_RATE || rateWithoutLink(row)) {
    return {
      words: reasonWords(NO_LINK_FOR_RATE),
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
      return {
        words: "Live address: changes only with your tick",
        tone: "attention",
        kind: "live",
      };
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
            ? "The rate is not saved: the brand has no Impact link"
            : "",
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
      const skip = skipLine(row, live);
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
  const { lines } = linesFrom(result.preview, fileRows);
  return {
    linked: result.attached.length,
    ratesUpdated: result.commission_updated.length,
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
