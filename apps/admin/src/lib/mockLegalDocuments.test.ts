import { beforeEach, describe, expect, it } from "vitest";

import {
  __resetMockLegalDocumentsForTest,
  tryMockLegalDocumentsRequest,
} from "./mockLegalDocuments";

const request = (method: string, path: string[], body?: unknown) =>
  tryMockLegalDocumentsRequest({ method, path, body });

describe("fixture-only legal document handlers", () => {
  beforeEach(() => __resetMockLegalDocumentsForTest());

  it("lists seeded bilingual documents in the real admin response shape", () => {
    const list = request("GET", ["admin", "legal-documents"]);
    expect(list?.status).toBe(200);
    expect(list?.body).toMatchObject({
      documents: expect.arrayContaining([
        expect.objectContaining({ slug: "terms-of-service" }),
      ]),
      revisions: expect.arrayContaining([
        expect.objectContaining({
          slug: "terms-of-service",
          markdown: expect.stringContaining("ข้อกำหนดการให้บริการ"),
        }),
      ]),
    });
  });

  it("rejects stale expectedRevision before mutating the fixture", () => {
    const result = request(
      "PATCH",
      [
        "admin",
        "legal-documents",
        "terms-of-service",
        "drafts",
        "legal-terms-draft",
      ],
      { expectedRevision: 99, markdown: "changed" },
    );
    expect(result).toMatchObject({
      status: 409,
      body: { message: expect.stringContaining("another session") },
    });
    const detail = request("GET", [
      "admin",
      "legal-documents",
      "terms-of-service",
    ]);
    expect(JSON.stringify(detail?.body)).not.toContain('"markdown":"changed"');
  });
});
