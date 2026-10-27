/**
 * Spreadsheet apps evaluate a cell that begins with =, +, -, @, tab or CR as a
 * formula. A plain signed number (`-3.25`) computes nothing and stays numeric.
 */
const CSV_FORMULA_TRIGGER = /^[=+\-@\t\r]/;
const CSV_PLAIN_NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * One CSV cell: a would-be formula is prefixed with a single quote so it opens
 * as text, then a delimiter, quote or line break is quoted per RFC 4180. It is
 * shared by the transactions export and the Platform activity export (#3960).
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (CSV_FORMULA_TRIGGER.test(text) && !CSV_PLAIN_NUMBER.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
