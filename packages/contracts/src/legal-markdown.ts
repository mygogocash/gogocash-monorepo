export type LegalMarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "hr" }
  | { kind: "list"; items: string[] }
  | { kind: "orderedList"; items: string[]; startNumber: number }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "paragraph"; text: string };

function isWhitespaceChar(ch: string): boolean {
  return ch.length === 1 && ch.trim() === "";
}

function isSeparatorCell(rawCell: string): boolean {
  const cell = rawCell.trim();
  if (cell.length === 0) return false;
  let start = 0;
  let end = cell.length;
  if (cell.charCodeAt(start) === 58 /* ':' */) start += 1;
  if (end > start && cell.charCodeAt(end - 1) === 58 /* ':' */) end -= 1;
  if (end <= start) return false;
  for (let i = start; i < end; i += 1) {
    if (cell.charCodeAt(i) !== 45 /* '-' */) return false;
  }
  return true;
}

/**
 * Linear-time replacement for `/^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/`
 * so pathological pipe/dash/space inputs cannot trigger polynomial backtracking.
 */
function isTableSeparatorLine(line: string): boolean {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  if (inner.length === 0) return false;

  const cells = inner.split("|");
  if (cells.length < 2) return false;
  return cells.every(isSeparatorCell);
}

/**
 * Linear-time replacement for `/^(#{1,3})\s+(.+)$/` on a trimmed single line.
 */
function parseHeadingLine(
  trimmed: string,
): { level: 1 | 2 | 3; text: string } | null {
  let hashes = 0;
  while (
    hashes < trimmed.length &&
    trimmed.charCodeAt(hashes) === 35 /* '#' */
  ) {
    hashes += 1;
    if (hashes > 3) return null;
  }
  if (hashes === 0) return null;

  let textStart = hashes;
  while (textStart < trimmed.length && isWhitespaceChar(trimmed[textStart])) {
    textStart += 1;
  }
  if (textStart === hashes || textStart >= trimmed.length) return null;

  return {
    level: hashes as 1 | 2 | 3,
    text: trimmed.slice(textStart),
  };
}

/**
 * Linear-time replacement for `/^(\d+)\.\s+(.+)$/` on a trimmed single line.
 */
function parseOrderedListLine(
  trimmed: string,
): { startNumber: number; text: string } | null {
  let digitEnd = 0;
  while (digitEnd < trimmed.length) {
    const code = trimmed.charCodeAt(digitEnd);
    if (code < 48 || code > 57) break;
    digitEnd += 1;
  }
  if (digitEnd === 0 || trimmed.charCodeAt(digitEnd) !== 46 /* '.' */) {
    return null;
  }

  let textStart = digitEnd + 1;
  while (textStart < trimmed.length && isWhitespaceChar(trimmed[textStart])) {
    textStart += 1;
  }
  if (textStart === digitEnd + 1 || textStart >= trimmed.length) {
    return null;
  }

  return {
    startNumber: Number(trimmed.slice(0, digitEnd)),
    text: trimmed.slice(textStart),
  };
}

function hasTrailingHardBreak(line: string): boolean {
  return (
    line.length >= 2 &&
    isWhitespaceChar(line[line.length - 1]) &&
    isWhitespaceChar(line[line.length - 2])
  );
}

function splitTableRow(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  return inner.split("|").map((cell) => cell.trim());
}

export function parseLegalMarkdown(markdown: string): LegalMarkdownBlock[] {
  const blocks: LegalMarkdownBlock[] = [];
  const paragraphLines: string[] = [];
  const lines = markdown.split(/\r?\n/);

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push({ kind: "paragraph", text: paragraphLines.join("").trim() });
    paragraphLines.length = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (trimmed === "---") {
      flushParagraph();
      blocks.push({ kind: "hr" });
      continue;
    }
    if (
      trimmed.startsWith("|") &&
      index + 1 < lines.length &&
      isTableSeparatorLine(lines[index + 1] ?? "")
    ) {
      flushParagraph();
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index].trim();
        if (!rowLine.startsWith("|") || isTableSeparatorLine(rowLine)) {
          index -= 1;
          break;
        }
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }
    const heading = parseHeadingLine(trimmed);
    if (heading) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: heading.level,
        text: heading.text,
      });
      continue;
    }
    if (trimmed.startsWith("- ")) {
      const items: string[] = [];
      flushParagraph();
      while (index < lines.length) {
        const itemLine = lines[index].trim();
        if (!itemLine.startsWith("- ")) {
          index -= 1;
          break;
        }
        items.push(itemLine.slice(2));
        index += 1;
      }
      blocks.push({ kind: "list", items });
      continue;
    }
    const orderedStart = parseOrderedListLine(trimmed);
    if (orderedStart) {
      flushParagraph();
      const items = [orderedStart.text];
      const startNumber = orderedStart.startNumber;
      index += 1;
      while (index < lines.length) {
        const itemMatch = parseOrderedListLine(lines[index].trim());
        if (!itemMatch) {
          index -= 1;
          break;
        }
        items.push(itemMatch.text);
        index += 1;
      }
      blocks.push({ kind: "orderedList", items, startNumber });
      continue;
    }
    paragraphLines.push(
      line.trimEnd(),
      hasTrailingHardBreak(line) ? "\n" : " ",
    );
  }
  flushParagraph();
  return blocks;
}
