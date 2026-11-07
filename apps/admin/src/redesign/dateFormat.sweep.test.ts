import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * One date and time format across the redesign (#5705, UX review item 11).
 *
 * A redesign page prints a timestamp through the kit `DateTimeCell` or
 * `format.ts` (`formatDateTimeParts`, `formatDateTimeLine`,
 * `formatBangkokTime`, `formatBangkokDateTimeLine`), so a list never shows
 * seconds on one page and not on the next. This sweep fails on a raw
 * `toLocaleDateString`, `toLocaleTimeString`, `Intl.DateTimeFormat` or a date
 * `toLocaleString` in a redesign file, and on `formatDateTime` / `formatTime`
 * taken straight from `lib/dateFormat` by any path, named or as a namespace
 * (their seconds default to on).
 *
 * A `toLocaleString` counts as a date's when its options name a date part,
 * its receiver reads as a date (`createdAt`, `row.updated`, `new Date(…)`),
 * its locale is not "en-US" (every number in the redesign groups with
 * "en-US" or no locale), or its options are a variable the sweep cannot read.
 *
 * The allowlist is the files that work on the Bangkok clock itself (day keys,
 * month windows, a prize's schedule), plus the viewer-clock reader. Each
 * date-formatting entry pins `timeZone` to Asia/Bangkok (`lint:ci` checks
 * that); none prints a list timestamp. A file leaves the list the day it
 * stops needing the raw API: the last test fails on a stale entry.
 */

const REDESIGN_DIR = __dirname;

const ALLOWED: Record<string, string> = {
  "format.ts": "the one formatter",
  "dashboard/dashboardModel.ts": "Bangkok day windows of the range picker",
  "executive-overview/executiveModel.ts":
    "Bangkok day, month and Updated clock of the scorecard",
  "membership/membershipModel.ts": "Bangkok month of the expiry window",
  "platform-activity/activityModel.ts":
    "the weekday heading of a Bangkok day group",
  "quest-home/questHomeModel.ts": "Bangkok day of the quest windows",
  "rank-prizes/rankPrizesModel.ts": "a prize's Bangkok schedule line",
  "viewerClock.ts":
    "reads the viewer's zone name for the header note; formats no date",
};

const RAW_CALL =
  /\.toLocale(Date|Time)?String\s*\(|\bIntl\.DateTimeFormat\s*\(/g;
const DATE_OPTION =
  /\b(?:weekday|era|year|month|day|hour|minute|second|dateStyle|timeStyle|timeZone|hour12)\s*:/;
const DATE_RECEIVER =
  /(?:new\s+Date\s*\([^)]*\)|(?:^|[^A-Za-z])(?:date|time|created|updated|stamp|when)\w*|\w*(?:Date|Time|At|Stamp))$/;
/** The call's first argument is a locale other than "en-US". */
const DATE_LOCALE = /^\s*["'`](?!en-US["'`])[^"'`]*["'`]/;
/** A second argument that is not an object literal: options the sweep cannot read. */
const OPAQUE_OPTIONS = /^[^,]*,\s*(?!\{)\S/;
const DATE_FORMAT_PATH = String.raw`["'](?:@\/|(?:\.\.?\/)+)lib\/dateFormat["']`;
const SECONDS_IMPORT = new RegExp(
  String.raw`(?:import|export)\s*(?:type\s*)?\{[^}]*\b(?:formatDateTime|formatTime)\b[^}]*\}\s*from\s*` +
    DATE_FORMAT_PATH,
);
const NAMESPACE_IMPORT = new RegExp(
  String.raw`import\s*\*\s*as\s+(\w+)\s+from\s*` + DATE_FORMAT_PATH,
);

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      sourceFiles(full, found);
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      found.push(full);
    }
  }
  return found;
}

/** The text of the call's parentheses, from the `(` at `open`. */
function argsFrom(code: string, open: number): string {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "(") depth++;
    else if (code[i] === ")" && --depth === 0) return code.slice(open + 1, i);
  }
  return code.slice(open + 1);
}

/** Calls in `code` that format a date without the kit. */
function rawDateFormats(code: string): string[] {
  const hits: string[] = [];
  for (const m of code.matchAll(RAW_CALL)) {
    const open = m.index + m[0].length - 1;
    if (m[0].startsWith(".") && !m[1]) {
      // `.toLocaleString(`: a number's grouping is fine, a date's is not.
      const before = code.slice(Math.max(0, m.index - 80), m.index);
      const line = before.slice(before.lastIndexOf("\n") + 1);
      const args = argsFrom(code, open);
      const datelike =
        DATE_OPTION.test(args) ||
        DATE_RECEIVER.test(line) ||
        DATE_LOCALE.test(args) ||
        OPAQUE_OPTIONS.test(args);
      if (!datelike) continue;
    }
    hits.push(`${m[0].trim()}${argsFrom(code, open).slice(0, 40)}`);
  }
  if (SECONDS_IMPORT.test(code))
    hits.push("formatDateTime or formatTime import");
  const namespace = NAMESPACE_IMPORT.exec(code)?.[1];
  if (
    namespace &&
    new RegExp(
      String.raw`\b${namespace}\.(?:formatDateTime|formatTime)\b`,
    ).test(code)
  )
    hits.push(`${namespace}.formatDateTime or ${namespace}.formatTime`);
  return hits;
}

const files = sourceFiles(REDESIGN_DIR).map((file) => ({
  name: relative(REDESIGN_DIR, file).split(sep).join("/"),
  code: readFileSync(file, "utf8"),
}));

describe("one date and time format in the redesign (#5705)", () => {
  it("finds the redesign's files", () => {
    expect(files.length).toBeGreaterThan(300);
  });

  it("no redesign file formats a date with a raw call, outside the Bangkok-clock allowlist", () => {
    const offenders = files
      .filter(({ name }) => !(name in ALLOWED))
      .map(({ name, code }) => ({ name, hits: rawDateFormats(code) }))
      .filter(({ hits }) => hits.length > 0);
    expect(offenders).toEqual([]);
  });

  it("the sweep sees a raw date call and ignores a number's grouping", () => {
    expect(rawDateFormats("row.createdAt.toLocaleString()")).toHaveLength(1);
    expect(rawDateFormats("new Date(x).toLocaleString('en-GB')")).toHaveLength(
      1,
    );
    expect(
      rawDateFormats("x.toLocaleString('en-GB', { hour: '2-digit' })"),
    ).toHaveLength(1);
    expect(rawDateFormats("d.toLocaleDateString()")).toHaveLength(1);
    expect(rawDateFormats("d.toLocaleTimeString()")).toHaveLength(1);
    expect(rawDateFormats("new Intl.DateTimeFormat('en-GB')")).toHaveLength(1);
    expect(
      rawDateFormats('import { formatDateTime } from "@/lib/dateFormat";'),
    ).toHaveLength(1);
    expect(rawDateFormats("count.toLocaleString('en-US')")).toEqual([]);
    expect(rawDateFormats("points.toLocaleString()")).toEqual([]);
    expect(rawDateFormats("counts.update.toLocaleString()")).toEqual([]);
    expect(
      rawDateFormats('import { formatDate } from "@/lib/dateFormat";'),
    ).toEqual([]);
  });

  it("the sweep sees the forms review L4 on #5806 found it blind to", () => {
    // Options in a variable, a non-en-US locale, a created or updated stamp.
    expect(rawDateFormats("d.toLocaleString(undefined, opts)")).toHaveLength(1);
    expect(rawDateFormats("row.value.toLocaleString('th-TH')")).toHaveLength(1);
    expect(rawDateFormats("row.created.toLocaleString()")).toHaveLength(1);
    expect(rawDateFormats("row.updated.toLocaleString()")).toHaveLength(1);
    // A relative path, a namespace import and a re-export.
    expect(
      rawDateFormats('import { formatDateTime } from "../../lib/dateFormat";'),
    ).toHaveLength(1);
    expect(
      rawDateFormats(
        'import * as df from "@/lib/dateFormat";\nconst s = df.formatDateTime(x);',
      ),
    ).toHaveLength(1);
    expect(
      rawDateFormats('export { formatTime } from "@/lib/dateFormat";'),
    ).toHaveLength(1);
    // A number's grouping, with en-US and inline number options, stays fine.
    expect(rawDateFormats('value.toLocaleString("en-US")')).toEqual([]);
    expect(
      rawDateFormats(
        'n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })',
      ),
    ).toEqual([]);
    expect(rawDateFormats("preview.counts.create.toLocaleString()")).toEqual(
      [],
    );
    expect(
      rawDateFormats(
        'import * as df from "@/lib/dateFormat";\nconst s = df.formatDate(x);',
      ),
    ).toEqual([]);
  });

  it("every allowlisted file still needs its entry", () => {
    const stale = Object.keys(ALLOWED).filter((name) => {
      const file = files.find((f) => f.name === name);
      return !file || rawDateFormats(file.code).length === 0;
    });
    expect(stale).toEqual([]);
  });
});
