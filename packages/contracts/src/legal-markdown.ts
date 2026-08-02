export type LegalMarkdownBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "hr" }
  | { kind: "list"; items: string[] }
  | { kind: "orderedList"; items: string[]; startNumber: number }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "paragraph"; text: string };

const ORDERED_LIST_RE = /^(\d+)\.\s+(.+)$/;
const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const TABLE_SEPARATOR_RE = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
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
      TABLE_SEPARATOR_RE.test(lines[index + 1]?.trim() ?? "")
    ) {
      flushParagraph();
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length) {
        const rowLine = lines[index].trim();
        if (!rowLine.startsWith("|") || TABLE_SEPARATOR_RE.test(rowLine)) {
          index -= 1;
          break;
        }
        rows.push(splitTableRow(rowLine));
        index += 1;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }
    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      flushParagraph();
      blocks.push({
        kind: "heading",
        level: heading[1].length as 1 | 2 | 3,
        text: heading[2],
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
    const orderedStart = ORDERED_LIST_RE.exec(trimmed);
    if (orderedStart) {
      flushParagraph();
      const items = [orderedStart[2]];
      const startNumber = Number(orderedStart[1]);
      index += 1;
      while (index < lines.length) {
        const itemMatch = ORDERED_LIST_RE.exec(lines[index].trim());
        if (!itemMatch) {
          index -= 1;
          break;
        }
        items.push(itemMatch[2]);
        index += 1;
      }
      blocks.push({ kind: "orderedList", items, startNumber });
      continue;
    }
    paragraphLines.push(line.trimEnd(), /\s{2,}$/.test(line) ? "\n" : " ");
  }
  flushParagraph();
  return blocks;
}
