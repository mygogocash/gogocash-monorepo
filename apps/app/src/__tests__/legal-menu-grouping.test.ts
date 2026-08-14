import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";
import { partitionLegalGroupChildren } from "@mobile/legal/legalNavigation";

/*
 * Founder call 2026-08-14, option 1 of three shown in preview: the legal menu splits into
 * "Your choices" and "Documents".
 *
 * WHY THE SPLIT IS BY ROUTE, NOT BY A LIST OF LABELS: the document rows are merged from a
 * backend index, so the menu can grow at any time. A hardcoded list of known documents
 * would drop every new one into the wrong group — silently, and only in production. The
 * predicate is therefore derived from where a row GOES, which is the one thing a new
 * document is guaranteed to have.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const screen = fs.readFileSync(
  path.join(mobileRoot, "src/screens/CustomerLegalTermsScreen.tsx"),
  "utf8",
);
const code = screen
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

const item = (label: string, href: string) => ({ href, label });

describe("partitionLegalGroupChildren", () => {
  it("given today's four rows > then the setting splits from the documents", () => {
    const { choices, documents } = partitionLegalGroupChildren([
      item("Consent Preferences", "/privacy-center"),
      item("Legal documents", "/legal"),
      item("Terms of Service", "/terms-of-service"),
      item("Privacy Notice", "/privacy-notice"),
    ]);

    expect(choices.map((row) => row.label)).toEqual(["Consent Preferences"]);
    expect(documents.map((row) => row.label)).toEqual([
      "Legal documents",
      "Terms of Service",
      "Privacy Notice",
    ]);
  });

  it("given a document the backend added > then it lands with the documents", () => {
    // The whole reason the predicate is route-based. A new legal document is published at
    // /legal/<slug>, and nothing in the app knows its label in advance.
    const { choices, documents } = partitionLegalGroupChildren([
      item("Consent Preferences", "/privacy-center"),
      item("Cookie Policy", "/legal/cookie-policy"),
    ]);

    expect(documents.map((row) => row.label)).toEqual(["Cookie Policy"]);
    expect(choices.map((row) => row.label)).toEqual(["Consent Preferences"]);
  });

  it("given an unknown non-document row > then it counts as a choice", () => {
    // Fails toward "choice", which is the safer half: a setting shown under Documents is
    // merely odd, whereas a document under Your choices implies it is something you change.
    const { choices } = partitionLegalGroupChildren([
      item("Data download", "/privacy-center/export"),
    ]);

    expect(choices.map((row) => row.label)).toEqual(["Data download"]);
  });

  it("order is preserved inside each group", () => {
    const { documents } = partitionLegalGroupChildren([
      item("Privacy Notice", "/privacy-notice"),
      item("Terms of Service", "/terms-of-service"),
    ]);

    expect(documents.map((row) => row.label)).toEqual([
      "Privacy Notice",
      "Terms of Service",
    ]);
  });

  it("an empty group is empty, not a heading over nothing", () => {
    const { choices, documents } = partitionLegalGroupChildren([]);

    expect(choices).toEqual([]);
    expect(documents).toEqual([]);
  });
});

describe("the screen renders the two groups", () => {
  it("uses the partition rather than mapping one flat list", () => {
    expect(code).toContain("partitionLegalGroupChildren");
    expect(code).toContain("LEGAL_CHOICES_HEADING");
    expect(code).toContain("LEGAL_DOCUMENTS_HEADING");
  });

  it("a group with no rows renders no heading", () => {
    // The document list is dynamic; an empty one must not leave "DOCUMENTS" floating over
    // blank space. Guarded on the group component's own early return.
    expect(code).toMatch(/items\.length === 0\) return null/);
  });

  it("the setting gets its own icon, not the shield it shared with Privacy Notice", () => {
    // The icon comes from the SHARED map, which is where the change had to land — the
    // screen only calls getProfileMenuIcon(label).
    const icons = fs.readFileSync(
      path.join(mobileRoot, "src/components/profileMenuIcons.ts"),
      "utf8",
    );

    expect(icons).toMatch(/"Consent Preferences": SlidersHorizontalIcon/);
    // Privacy Notice keeps the shield, so the two no longer look alike.
    expect(icons).toMatch(/"Privacy Notice": ShieldCheckIcon/);
  });
});

describe("both headings reach Thai", () => {
  it.each([
    ["Your choices", "ตัวเลือกของคุณ"],
    ["Documents", "เอกสาร"],
  ])("%s", (english, thai) => {
    // `tc()` resolves Thai by looking the ENGLISH string up, so a missing entry is silent.
    const key = EN_VALUE_TO_KEY.get(english);

    expect(key, `"${english}" is not in the catalog`).toBeDefined();
    expect(MESSAGES.th[key!]).toBe(thai);
  });
});
