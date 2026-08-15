/**
 * Shared CSV export for admin tables.
 *
 * The hand-rolled exporters this replaces built rows by string interpolation and
 * "escaped" by stripping commas out of one field, which silently corrupted every
 * other field: a quote, a newline, or a comma anywhere else shifted the remaining
 * columns of that record. Escaping here follows RFC 4180 so values survive a round
 * trip instead of being mangled to fit.
 */

/** One output column: `key` reads the row, `header` labels it. */
export type CsvColumn = { key: string; header: string };

/** RFC 4180 record separator. Excel and Google Sheets both expect CRLF. */
const RECORD_SEPARATOR = "\r\n";

/** A field must be quoted if it holds a delimiter, a quote, or a line break. */
const NEEDS_QUOTING = /[",\r\n]/;

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  // Dates stringify to a locale- and timezone-dependent form by default, which
  // makes exports differ between machines. ISO 8601 keeps them comparable.
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function escapeField(value: string): string {
  if (!NEEDS_QUOTING.test(value)) return value;
  return `"${value.replace(/"/g, '""')}"`;
}

/** Render rows as an RFC 4180 CSV document. Returns the header row alone when `rows` is empty. */
export function toCsv(
  rows: readonly Record<string, unknown>[],
  columns: readonly CsvColumn[],
): string {
  const header = columns.map((column) => escapeField(column.header)).join(",");
  const records = rows.map((row) =>
    columns
      .map((column) => escapeField(formatValue(row[column.key])))
      .join(","),
  );
  return [header, ...records].join(RECORD_SEPARATOR);
}

/**
 * Trigger a browser download of `csv`.
 *
 * No-ops without a `document`: this is a Next.js app, so module-level and
 * server-component code paths run in Node where the DOM does not exist.
 */
export function downloadCsv(filename: string, csv: string): void {
  if (typeof document === "undefined") return;

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
