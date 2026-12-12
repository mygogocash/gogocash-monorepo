import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  emptyUniversalSearchResult,
  type UniversalSearchResult,
} from "./api/universalSearchApi";
import {
  claimSearchHref,
  conversionSearchHref,
  createSearchGenerationGate,
  memberSearchHref,
  opsSearchHref,
  opsSearchIdHref,
  resolveGlobalSearchHref,
  searchGlobalAdminCatalog,
} from "./globalDashboardSearch";
import { readLinkedSearch, readMemberListSearch } from "./linkedSearchHandoff";

function linkedResult(query: string): UniversalSearchResult {
  return {
    ...emptyUniversalSearchResult(query),
    searched_as: ["order_number"],
    chains: [
      {
        member: { _id: "652a3ed1d92d82000b8b5035", email: "s***@example.com" },
        member_missing: false,
        matched_by: ["order_number"],
        conversions: [{ conversion_id: "1001", order_number: query }],
        claims: [{ _id: "652a3ed1d92d82000b8b5036", order_id: query }],
        taps: [],
        payouts: [],
        compensations: [],
      },
    ],
  };
}

describe("searchGlobalAdminCatalog", () => {
  it("given a MyCashback-only email > then returns that wallet even when GoGoCash users are empty", async () => {
    const listMyCashbackUsers = vi.fn().mockResolvedValue({
      data: [
        {
          _id: "652a3ed1d92d82000b8b5035",
          email: "mcb.member@example.com",
          firstName: "C",
          lastName: "P",
        },
      ],
    });

    const result = await searchGlobalAdminCatalog("mcb.member@example.com", {
      getUsers: vi.fn().mockResolvedValue({ data: [] }),
      getOffers: vi.fn().mockResolvedValue({ data: [] }),
      getWithdraws: vi.fn().mockResolvedValue({ data: [] }),
      listMyCashbackUsers,
      universalSearch: vi
        .fn()
        .mockResolvedValue(
          emptyUniversalSearchResult("mcb.member@example.com"),
        ),
    });

    expect(listMyCashbackUsers).toHaveBeenCalledWith({
      page: 1,
      limit: 5,
      search: "mcb.member@example.com",
    });
    expect(result.users).toEqual([]);
    expect(result.mycashbackUsers).toHaveLength(1);
    expect(result.mycashbackUsers[0]?.email).toBe("mcb.member@example.com");
  });

  it("given MyCashback list fails > then still returns GoGoCash users and brands", async () => {
    const result = await searchGlobalAdminCatalog("shopee", {
      getUsers: vi.fn().mockResolvedValue({
        data: [{ _id: "u1", email: "a@b.co", username: "a" }],
      }),
      getOffers: vi.fn().mockResolvedValue({
        data: [{ _id: "o1", offer_name: "Shopee" }],
      }),
      getWithdraws: vi.fn().mockRejectedValue(new Error("withdraws down")),
      listMyCashbackUsers: vi.fn().mockRejectedValue(new Error("mcb down")),
      universalSearch: vi.fn().mockRejectedValue(new Error("universal down")),
    });

    expect(result.users).toHaveLength(1);
    expect(result.offers).toHaveLength(1);
    expect(result.withdraws).toEqual([]);
    expect(result.mycashbackUsers).toEqual([]);
    expect(result.universal).toBeNull();
  });

  it("given the linked search fails > then the other groups still answer", async () => {
    const universalSearch = vi
      .fn()
      .mockRejectedValue(new Error("universal down"));
    const result = await searchGlobalAdminCatalog("ORDER-9", {
      getUsers: vi.fn().mockResolvedValue({ data: [] }),
      getOffers: vi.fn().mockResolvedValue({
        data: [{ _id: "o1", offer_name: "Shopee" }],
      }),
      getWithdraws: vi.fn().mockResolvedValue({ data: [] }),
      listMyCashbackUsers: vi.fn().mockResolvedValue({ data: [] }),
      universalSearch,
    });

    expect(universalSearch).toHaveBeenCalledWith("ORDER-9", { limit: 5 });
    expect(result.offers).toHaveLength(1);
    // A failed or refused linked search leaves the other groups usable.
    expect(result.universal).toBeNull();
  });

  it("given a brand name > then never calls the linked search (#3132)", async () => {
    const universalSearch = vi.fn();
    await searchGlobalAdminCatalog("shopee", {
      getUsers: vi.fn().mockResolvedValue({ data: [] }),
      getOffers: vi.fn().mockResolvedValue({ data: [] }),
      getWithdraws: vi.fn().mockResolvedValue({ data: [] }),
      listMyCashbackUsers: vi.fn().mockResolvedValue({ data: [] }),
      universalSearch,
    });

    expect(universalSearch).not.toHaveBeenCalled();
  });

  it("given a universal order hit > then includes it in the catalog result", async () => {
    const universalSearch = vi.fn().mockResolvedValue(linkedResult("LZD-1"));

    const result = await searchGlobalAdminCatalog("LZD-1", {
      getUsers: vi.fn().mockResolvedValue({ data: [] }),
      getOffers: vi.fn().mockResolvedValue({ data: [] }),
      getWithdraws: vi.fn().mockResolvedValue({ data: [] }),
      listMyCashbackUsers: vi.fn().mockResolvedValue({ data: [] }),
      universalSearch,
    });

    expect(universalSearch).toHaveBeenCalledWith("LZD-1", { limit: 5 });
    expect(result.universal?.chains[0]?.claims[0]?.order_id).toBe("LZD-1");
  });
});

describe("admin header wiring", () => {
  it("AppHeader > then searches MyCashback through the shared catalog helper", () => {
    const header = readFileSync(
      resolve(process.cwd(), "src/layout/AppHeader.tsx"),
      "utf8",
    );
    // The search state lives in the shared hook, so a second header reuses it.
    expect(header).toContain("useGlobalAdminSearch");
    const search = readFileSync(
      resolve(process.cwd(), "src/hooks/useGlobalAdminSearch.ts"),
      "utf8",
    );
    expect(search).toContain("searchGlobalAdminCatalog");
    expect(search).toContain("listMyCashbackUsers");
    expect(search).toContain("universalSearch");
    expect(search).toContain("createSearchGenerationGate");
    expect(search).not.toContain("searchCancelledRef");
  });
});

describe("createSearchGenerationGate", () => {
  it("given a newer search starts > then the older generation is ignored", () => {
    const gate = createSearchGenerationGate();
    const first = gate.begin();
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });
});

describe("resolveGlobalSearchHref", () => {
  it("given only a MyCashback hit > then opens the MyCashback users table with that search, kept out of the address (#5862 P-L4)", () => {
    vi.stubGlobal("window", {});
    try {
      const href = resolveGlobalSearchHref("nok.s@example.com", {
        users: [],
        mycashbackUsers: [
          { _id: "652a3ed1d92d82000b8b5035", email: "nok.s@example.com" },
        ],
        offers: [],
        withdraws: [],
        universal: emptyUniversalSearchResult("nok.s@example.com"),
      });
      expect(href).toMatch(/^\/users\/mycashback\?ref=[0-9a-f]{16}$/);
      expect(href).not.toContain("nok");
      expect(
        readMemberListSearch(new URL(href, "http://admin.test").searchParams),
      ).toEqual({ search: "nok.s@example.com", lost: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("given nothing matched > then keeps the member search fallback, the search kept out of the address (#5862 P-L4)", () => {
    vi.stubGlobal("window", {});
    try {
      const href = resolveGlobalSearchHref("0812345678", {
        users: [],
        mycashbackUsers: [],
        offers: [],
        withdraws: [],
        universal: null,
      });
      expect(href).toMatch(/^\/users\?ref=[0-9a-f]{16}$/);
      expect(
        readMemberListSearch(new URL(href, "http://admin.test").searchParams),
      ).toEqual({ search: "0812345678", lost: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("given nothing matched for an exact member ID > then the ID stays in the address", () => {
    expect(
      resolveGlobalSearchHref("652a3ed1d92d82000b8b5035", {
        users: [],
        mycashbackUsers: [],
        offers: [],
        withdraws: [],
        universal: null,
      }),
    ).toBe("/users?search=652a3ed1d92d82000b8b5035");
  });

  it("given a universal order hit > then opens the linked ops-search page, the search kept in memory (#5796 L4)", () => {
    vi.stubGlobal("window", {});
    try {
      const href = resolveGlobalSearchHref("LZD-1", {
        users: [],
        mycashbackUsers: [],
        offers: [],
        withdraws: [],
        universal: linkedResult("LZD-1"),
      });
      expect(href).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
      expect(
        readLinkedSearch(new URL(href, "http://admin.test").searchParams),
      ).toEqual({ q: "LZD-1", lost: false });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Find linked records addresses (#5796 L4)", () => {
  it("opsSearchIdHref keeps a known record ID in the address, digits included", () => {
    expect(opsSearchIdHref(" 763322654 ")).toBe("/ops-search?q=763322654");
    expect(opsSearchIdHref("66f1c2a9e4b07d3a1c5e8f20")).toBe(
      "/ops-search?q=66f1c2a9e4b07d3a1c5e8f20",
    );
  });

  it("opsSearchHref keeps an exact ID in the address and parks anything else", () => {
    vi.stubGlobal("window", {});
    try {
      expect(opsSearchHref("66f1c2a9e4b07d3a1c5e8f20")).toBe(
        "/ops-search?q=66f1c2a9e4b07d3a1c5e8f20",
      );
      expect(opsSearchHref("nok@example.com")).toMatch(
        /^\/ops-search\?ref=[0-9a-f]{16}$/,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("linked result hrefs (#3132)", () => {
  it("open each record on the screen that already shows it", () => {
    const chain = linkedResult("LZD-1").chains[0];
    expect(conversionSearchHref(chain.conversions[0])).toBe(
      "/conversion?key=conversion_id&search=1001",
    );
    expect(claimSearchHref(chain.claims[0])).toBe(
      "/missing-orders?claim=652a3ed1d92d82000b8b5036",
    );
    expect(memberSearchHref(chain.member!)).toBe(
      "/users?search=652a3ed1d92d82000b8b5035",
    );
  });
});
