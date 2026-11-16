/**
 * The physical form of a rows file (#6667): one JSON object per line, an empty
 * line between rows, rows in the order the caller gives (the callers sort by
 * module name). Two pull requests that change two different modules change two
 * different lines with an unchanged line between them, so git merges them
 * without a conflict. A row holds only numbers that depend on its own module:
 * nothing is computed across modules.
 */
export function serializeRows(rows: readonly object[]): string {
  return `${rows.map((row) => JSON.stringify(row)).join('\n\n')}\n`;
}

/** The rows of a rows file, in file order. Empty lines are the separators. */
export function parseRows<T>(text: string): T[] {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);
}
