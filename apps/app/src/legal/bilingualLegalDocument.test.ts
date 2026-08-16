import { describe, expect, it } from "vitest";

import { parseLegalMarkdown } from "@gogocash/contracts";

import {
  splitBilingualLegalDocument,
  splitLegalPreambleBlocks,
} from "./bilingualLegalDocument";
import { currentTermsOfServiceMarkdown } from "./currentTermsOfServiceMarkdown";
import { currentPrivacyNoticeMarkdown } from "./currentPrivacyNoticeMarkdown";

const THAI_CHARACTER = /[฀-๿]/g;

function thaiCount(text: string): number {
  return text.match(THAI_CHARACTER)?.length ?? 0;
}

/**
 * The Terms of Service is ONE document holding both languages end to end: the
 * English body, a rule, then the whole thing again in Thai. Section 19 of the
 * document itself says so — "published in English and Thai", with the Thai text
 * prevailing for members resident in Thailand.
 *
 * Rendered whole, a Thai member scrolls past roughly twelve thousand characters
 * of English to reach the version that actually governs them. Splitting it lets
 * the page show one language at a time.
 */
describe("splitBilingualLegalDocument", () => {
  it("terms of service > given the shipped document > then it yields an English and a Thai half", () => {
    const { en, th } = splitBilingualLegalDocument(currentTermsOfServiceMarkdown);

    expect(en.startsWith("# Terms of Service")).toBe(true);
    expect(th).not.toBeNull();
    expect((th as string).startsWith("# เงื่อนไขการใช้งาน")).toBe(true);
  });

  it("terms of service > given the two halves > then each is genuinely in its own language", () => {
    const { en, th } = splitBilingualLegalDocument(currentTermsOfServiceMarkdown);

    // The English half still names the operating partnership in Thai script, so it is
    // never zero — but it must be a rounding error beside the Thai half.
    expect(thaiCount(en)).toBeLessThan(thaiCount(th as string) / 10);
    expect(thaiCount(th as string)).toBeGreaterThan(5_000);
  });

  it("terms of service > given a split > then no clause is dropped on the floor", () => {
    const whole = currentTermsOfServiceMarkdown;
    const { en, th } = splitBilingualLegalDocument(whole);

    // Only the separating rule and surrounding blank lines may be lost.
    const combined = en.length + (th as string).length;
    expect(combined).toBeGreaterThan(whole.length - 20);
    expect(combined).toBeLessThanOrEqual(whole.length);
  });

  it("language order > given Thai came first > then halves are keyed by content, not position", () => {
    const swapped = ["# เงื่อนไขการใช้งาน", "ข้อกำหนดภาษาไทยทั้งหมด", "", "---", "", "# Terms of Service", "All the English terms."].join("\n");

    const { en, th } = splitBilingualLegalDocument(swapped);

    expect(en.startsWith("# Terms of Service")).toBe(true);
    expect((th as string).startsWith("# เงื่อนไขการใช้งาน")).toBe(true);
  });

  it("privacy notice > given the shipped document > then it splits too", () => {
    // The Privacy Notice is built the same way — and is longer, so a Thai member
    // scrolls past roughly twenty-six thousand characters of English to reach the
    // half they can read.
    const { en, th } = splitBilingualLegalDocument(currentPrivacyNoticeMarkdown);

    expect(en.startsWith("# Privacy Notice")).toBe(true);
    expect(th).not.toBeNull();
    expect((th as string).startsWith("# ประกาศความเป็นส่วนตัว")).toBe(true);
    expect(thaiCount(en)).toBeLessThan(thaiCount(th as string) / 10);
  });

  it("single language > given a document with one heading > then there is nothing to switch to", () => {
    const { en, th } = splitBilingualLegalDocument("# Privacy Notice\n\nOnly English here.");

    expect(en).toBe("# Privacy Notice\n\nOnly English here.");
    expect(th).toBeNull();
  });

  it("unexpected shape > given three top headings > then it declines to guess and keeps the whole text", () => {
    // Better to show a member everything than to hide two thirds of a legal document
    // because the shape changed.
    const three = "# One\n\na\n\n# สอง\n\nข\n\n# Three\n\nc";

    const { en, th } = splitBilingualLegalDocument(three);

    expect(en).toBe(three);
    expect(th).toBeNull();
  });
});

describe("splitLegalPreambleBlocks", () => {
  it("terms of service > given the parsed English half > then the picker lands after the version line", () => {
    const { en } = splitBilingualLegalDocument(currentTermsOfServiceMarkdown);
    const { preamble, body } = splitLegalPreambleBlocks(parseLegalMarkdown(en));

    // Title, then the metadata lines a member reads to know WHICH document this is.
    expect(preamble[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(preamble.map((b) => ("text" in b ? b.text : b.kind)).join(" | ")).toMatch(
      /Version/,
    );
    // The picker then sits directly above the first numbered section.
    expect(body[0]).toMatchObject({ kind: "heading", level: 2 });
    expect(preamble.length + body.length).toBe(parseLegalMarkdown(en).length);
  });

  it("privacy notice > given its parsed half > then it splits the same way", () => {
    const { en } = splitBilingualLegalDocument(currentPrivacyNoticeMarkdown);
    const { preamble, body } = splitLegalPreambleBlocks(parseLegalMarkdown(en));

    expect(preamble[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(body[0]).toMatchObject({ kind: "heading" });
    expect(body[0]).not.toMatchObject({ level: 1 });
  });

  it("no sections > given a document that is only a title and prose > then the picker stays near the top", () => {
    const blocks = parseLegalMarkdown("# Only a title\n\nSome prose.\n\nMore prose.");
    const { preamble, body } = splitLegalPreambleBlocks(blocks);

    expect(preamble).toHaveLength(1);
    expect(body).toHaveLength(2);
  });

  it("empty > given nothing to render > then it does not throw", () => {
    expect(splitLegalPreambleBlocks([])).toEqual({ preamble: [], body: [] });
  });
});
