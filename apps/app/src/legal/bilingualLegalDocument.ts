/**
 * Split a legal document that carries two languages end to end.
 *
 * The Terms of Service is one document: the English body, a horizontal rule, then
 * the same terms again in Thai. That is deliberate — section 19 states the Terms
 * are "published in English and Thai", with the Thai text prevailing for members
 * resident in Thailand — and it is also what the API serves and hashes, so the
 * split happens at DISPLAY time only. The markdown that gets accepted, hashed and
 * compared against `contentSha256` is never touched.
 *
 * Halves are told apart by what they contain, not by which came first: the English
 * body still names the operating partnership in Thai script, so the test is which
 * half is *mostly* Thai rather than which contains any Thai at all.
 *
 * Anything that is not cleanly two top-level headings returns the whole document as
 * `en` with no Thai half. Showing a member everything is the safe failure for a
 * legal text; hiding part of one because the shape changed is not.
 */

import type { LegalMarkdownBlock } from "@gogocash/contracts";

const THAI_CHARACTER = /[฀-๿]/g;

/** A top-level `# ` heading at the start of a line. */
const TOP_HEADING = /^# .+$/gm;

export type BilingualLegalDocument = {
  /** The English body, or the whole document when it is not bilingual. */
  readonly en: string;
  /** The Thai body, or null when the document carries only one language. */
  readonly th: string | null;
};

function thaiShare(text: string): number {
  if (text.length === 0) return 0;
  return (text.match(THAI_CHARACTER)?.length ?? 0) / text.length;
}

/** Drop the rule and blank lines that separate the two halves. */
function trimSeparator(section: string): string {
  return section.replace(/\s*\n-{3,}\s*$/, "").trimEnd();
}

export function splitBilingualLegalDocument(markdown: string): BilingualLegalDocument {
  const headingStarts = [...markdown.matchAll(TOP_HEADING)].map((match) => match.index);

  if (headingStarts.length !== 2) {
    return { en: markdown, th: null };
  }

  const [firstStart, secondStart] = headingStarts as [number, number];
  const sections = [
    trimSeparator(markdown.slice(firstStart, secondStart)),
    trimSeparator(markdown.slice(secondStart)),
  ];

  const [thai, english] = [...sections].sort((a, b) => thaiShare(b) - thaiShare(a));

  return { en: english, th: thai };
}

/**
 * Split a parsed legal document into its opening block and the rest.
 *
 * The preamble is the document's own title plus the metadata lines under it —
 * "Effective Date", "Version" — everything before the first numbered section. The
 * language picker sits between the two (owner call 2026-08-15): above the sections
 * it switches, but below the heading and version that identify the document, so a
 * member sees WHICH document they are on before being offered a language for it.
 *
 * A document with no section headings keeps only its title in the preamble, so the
 * picker still lands near the top rather than after the whole text.
 */
export function splitLegalPreambleBlocks(blocks: readonly LegalMarkdownBlock[]): {
  readonly preamble: LegalMarkdownBlock[];
  readonly body: LegalMarkdownBlock[];
} {
  const firstSection = blocks.findIndex(
    (block, index) => index > 0 && block.kind === "heading",
  );
  const cut = firstSection === -1 ? Math.min(1, blocks.length) : firstSection;
  return { preamble: blocks.slice(0, cut), body: blocks.slice(cut) };
}
