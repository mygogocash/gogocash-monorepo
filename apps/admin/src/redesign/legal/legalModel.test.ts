import { describe, expect, it } from "vitest";
import type {
  AdminV2LegalDocumentsResponse,
  AdminV2LegalRevision,
} from "@gogocash/contracts";

import {
  buildListRows,
  documentCountryLabel,
  documentHref,
  listStatusWord,
  preferredRevision,
  publisherLabel,
  revisionsForSlug,
  whereMembersSeeIt,
} from "./legalModel";

const nav = {
  profile: true,
  footer: false,
  labelEn: "Terms",
  labelTh: "ข้อกำหนด",
  order: 20,
};

function revision(
  overrides: Partial<AdminV2LegalRevision> &
    Pick<AdminV2LegalRevision, "id" | "slug" | "status" | "revision">,
): AdminV2LegalRevision {
  return {
    type: "terms_of_service",
    title: "Terms of Service",
    version: "2.0",
    effectiveAt: "2026-10-27T10:00:00.000Z",
    publishedAt: null,
    contentSha256: "sha",
    markdown: "# Terms",
    navigation: nav,
    updatedAt: "2026-10-27T10:00:00.000Z",
    updatedBy: "krit.s@gogocash.co",
    ...overrides,
  };
}

describe("legalModel", () => {
  it("maps API status to board list words", () => {
    expect(listStatusWord("published")).toBe("Live");
    expect(listStatusWord("scheduled")).toBe("Starts later");
    expect(listStatusWord("draft")).toBe("Draft");
    expect(listStatusWord("cancelled")).toBe("Cancelled");
  });

  it("labels base market as All countries and names a country code", () => {
    expect(documentCountryLabel(null)).toBe("All countries");
    expect(documentCountryLabel("VN")).toBe("Vietnam");
  });

  it("formats D4 publisher labels from email or bare name", () => {
    expect(publisherLabel("krit.s@gogocash.co")).toBe("Admin · krit.s");
    expect(publisherLabel("ploy.k")).toBe("Admin · ploy.k");
    expect(publisherLabel("Admin · krit.s")).toBe("Admin · krit.s");
  });

  it("prefers draft over scheduled over live for the list head", () => {
    const revisions = [
      revision({
        id: "live",
        slug: "terms-of-service",
        status: "published",
        revision: 1,
      }),
      revision({
        id: "draft",
        slug: "terms-of-service",
        status: "draft",
        revision: 2,
      }),
    ];
    expect(preferredRevision(revisions, "terms-of-service")?.id).toBe("draft");
  });

  it("builds list rows with href, where, country", () => {
    const library: AdminV2LegalDocumentsResponse = {
      documents: [
        {
          id: "doc-terms",
          slug: "terms-of-service",
          type: "terms_of_service",
          revision: 2,
          archivedAt: null,
          updatedAt: "2026-10-27T10:00:00.000Z",
          market: null,
        },
        {
          id: "doc-privacy-vn",
          slug: "privacy-notice-vn",
          type: "privacy_notice",
          revision: 1,
          archivedAt: null,
          updatedAt: "2026-10-27T10:00:00.000Z",
          market: "VN",
        },
      ],
      revisions: [
        revision({
          id: "r1",
          slug: "terms-of-service",
          status: "published",
          revision: 1,
        }),
        revision({
          id: "r2",
          slug: "privacy-notice-vn",
          type: "privacy_notice",
          title: "Privacy Notice VN",
          status: "scheduled",
          revision: 1,
          navigation: { ...nav, footer: true, profile: false },
        }),
      ],
    };
    const rows = buildListRows(library);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      slug: "terms-of-service",
      href: "/terms-of-service",
      where: "Profile menu",
      status: "Live",
      country: "All countries",
    });
    expect(rows[1]).toMatchObject({
      slug: "privacy-notice-vn",
      href: "/privacy-notice",
      where: "Footer",
      status: "Starts later",
      country: "Vietnam",
    });
  });

  it("documentHref and whereMembersSeeIt cover the drawn places", () => {
    expect(documentHref("general", "cookie-notice")).toBe(
      "/legal/cookie-notice",
    );
    expect(
      whereMembersSeeIt({
        profile: true,
        footer: true,
        labelEn: "a",
        labelTh: "b",
        order: 1,
      }),
    ).toBe("Profile menu · Footer");
    expect(
      whereMembersSeeIt({
        profile: false,
        footer: false,
        labelEn: "",
        labelTh: "",
        order: 0,
      }),
    ).toBe("Not shown");
  });

  it("sorts revisions newest first", () => {
    const list = revisionsForSlug(
      [
        revision({
          id: "old",
          slug: "terms-of-service",
          status: "published",
          revision: 1,
        }),
        revision({
          id: "new",
          slug: "terms-of-service",
          status: "draft",
          revision: 3,
        }),
      ],
      "terms-of-service",
    );
    expect(list.map((r) => r.id)).toEqual(["new", "old"]);
  });
});
