import { describe, expect, it } from "vitest";

import {
  mergeLegalFooterSections,
  mergeLegalProfileMenuItems,
} from "./legalNavigation";
import type { LegalDocumentSummary } from "./runtimeLegalDocuments";

function summary(
  slug: string,
  navigation: Partial<LegalDocumentSummary["navigation"]> = {},
): LegalDocumentSummary {
  return {
    contentSha256: "a".repeat(64),
    effectiveAt: "2026-08-02T00:00:00.000Z",
    navigation: {
      footer: true,
      labelEn: slug === "terms-of-service" ? "Terms from API" : "Program Rules",
      labelTh: slug === "terms-of-service" ? "เงื่อนไข" : "กฎของโปรแกรม",
      order: 10,
      profile: true,
      ...navigation,
    },
    publishedAt: "2026-08-02T00:00:00.000Z",
    slug,
    title: slug,
    type: slug === "terms-of-service" ? "terms_of_service" : "general",
    version: "1.0",
  };
}

describe("API-managed legal navigation", () => {
  it("adds profile-enabled general documents and deduplicates canonical Terms by href", () => {
    const items = mergeLegalProfileMenuItems(
      [
        {
          label: "Privacy Notice",
          href: "/privacy-notice",
          activePrefix: "/privacy-notice",
        },
        {
          label: "Terms of Service",
          href: "/terms-of-service",
          activePrefix: "/terms-of-service",
        },
        {
          label: "Help",
          href: "https://help.example",
          external: true as const,
        },
      ],
      [summary("terms-of-service"), summary("program-rules")],
      "en",
    );
    expect(
      items.filter((item) => item.href === "/terms-of-service"),
    ).toHaveLength(1);
    expect(items).toContainEqual({
      label: "Terms from API",
      href: "/terms-of-service",
      activePrefix: "/terms-of-service",
    });
    expect(items).toContainEqual({
      label: "Program Rules",
      href: "/legal/program-rules",
      activePrefix: "/legal/program-rules",
    });
  });

  it("lets API visibility remove bundled canonical profile and footer links", () => {
    const hiddenTerms = summary("terms-of-service", {
      footer: false,
      profile: false,
    });
    expect(
      mergeLegalProfileMenuItems(
        [{ label: "Terms of Service", href: "/terms-of-service" }],
        [hiddenTerms],
        "en",
      ),
    ).toEqual([]);
    expect(
      mergeLegalFooterSections(
        [
          {
            title: "Resources",
            items: [{ label: "Terms of Service", href: "/terms-of-service" }],
          },
        ],
        [hiddenTerms],
        "en",
      )[0]?.items,
    ).toEqual([]);
  });

  it("adds footer-enabled documents to Resources, honors Thai labels, and keeps static fallback", () => {
    const sections = mergeLegalFooterSections(
      [
        {
          title: "Resources",
          items: [{ label: "Terms of Service", href: "/terms-of-service" }],
        },
        { title: "Company", items: [{ label: "About", href: "/about" }] },
      ],
      [summary("terms-of-service"), summary("program-rules")],
      "th",
    );
    const resources = sections.find((section) => section.title === "Resources");
    expect(
      resources?.items.filter((item) => item.href === "/terms-of-service"),
    ).toHaveLength(1);
    expect(resources?.items).toContainEqual({
      label: "กฎของโปรแกรม",
      href: "/legal/program-rules",
    });
    expect(
      sections.find((section) => section.title === "Company")?.items,
    ).toEqual([{ label: "About", href: "/about" }]);
  });
});
