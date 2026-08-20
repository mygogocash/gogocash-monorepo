import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import {
  listDiscoverSections,
  listLegalRevisions,
  listSearchRules,
} from "@admin/api/contentApi";

function clientReturning(body: unknown) {
  const request = vi.fn().mockResolvedValue(body);
  return {
    request,
    login: vi.fn(),
    logout: vi.fn(),
  } as unknown as AdminApiClient & {
    request: ReturnType<typeof vi.fn>;
  };
}

describe("three endpoints, three envelopes", () => {
  it("unwraps discover from `sections`, not `data`", async () => {
    // Fifth distinct shape in this app. Reading `.data` here yields undefined.
    const client = clientReturning({
      sections: [{ id: "s1", type: "featured", items: [1, 2, 3] }],
    });
    const result = await listDiscoverSections(client);
    expect(client.request).toHaveBeenCalledWith("/admin/discover/sections");
    expect(result).toEqual({
      rows: [{ id: "s1", type: "featured", itemCount: 3 }],
      total: 1,
    });
  });

  it("unwraps search rules from `data`", async () => {
    const rules = [{ id: "r1", offer_name: "Shopee", is_active: true }];
    const client = clientReturning({ data: rules });
    await expect(listSearchRules(client)).resolves.toEqual({
      rows: rules,
      total: 1,
    });
    expect(client.request).toHaveBeenCalledWith("/admin/search/rules");
  });

  it("reads legal documents as a bare array", async () => {
    const docs = [
      { id: "l1", title: "Terms", version: "3", status: "published" },
    ];
    const client = clientReturning(docs);
    await expect(listLegalRevisions(client)).resolves.toEqual({
      rows: docs,
      total: 1,
    });
    expect(client.request).toHaveBeenCalledWith("/admin/legal-documents");
  });
});

describe("discover item counts", () => {
  it("counts items rather than rendering the nested list", async () => {
    const result = await listDiscoverSections(
      clientReturning({
        sections: [
          { id: "a", items: [1, 2] },
          { id: "b", items: [] },
          { id: "c" },
        ],
      }),
    );
    expect(result.rows.map((r) => r.itemCount)).toEqual([2, 0, 0]);
  });

  it("treats a non-array items field as zero rather than crashing", async () => {
    const result = await listDiscoverSections(
      clientReturning({ sections: [{ id: "a", items: "nope" }] }),
    );
    expect(result.rows[0].itemCount).toBe(0);
  });
});

describe("degenerate responses", () => {
  it("returns empty rather than throwing", async () => {
    await expect(listDiscoverSections(clientReturning({}))).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listSearchRules(clientReturning({}))).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listLegalRevisions(clientReturning(null))).resolves.toEqual({
      rows: [],
      total: 0,
    });
  });

  it("propagates auth failure on each", async () => {
    const failing = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(listDiscoverSections(failing)).rejects.toThrow(
      /not signed in/i,
    );
    await expect(listSearchRules(failing)).rejects.toThrow(/not signed in/i);
    await expect(listLegalRevisions(failing)).rejects.toThrow(/not signed in/i);
  });

  it("does not fetch worldwide CMS lists when the country assignment is empty", async () => {
    const client = clientReturning({
      sections: [{ id: "s1", items: [1] }],
    });
    await expect(listDiscoverSections(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listSearchRules(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listLegalRevisions(client, [])).resolves.toEqual({
      rows: [],
      total: 0,
    });
    expect(client.request).not.toHaveBeenCalled();
  });
});
