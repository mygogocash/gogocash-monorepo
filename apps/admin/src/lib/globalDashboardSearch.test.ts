import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  createSearchGenerationGate,
  resolveGlobalSearchHref,
  searchGlobalAdminCatalog,
} from "./globalDashboardSearch";

describe("searchGlobalAdminCatalog", () => {
  it("given a MyCashback-only email > then returns that wallet even when GoGoCash users are empty", async () => {
    const listMyCashbackUsers = vi.fn().mockResolvedValue({
      data: [
        {
          _id: "652a3ed1d92d82000b8b5035",
          email: "prajuabmon@gmail.com",
          firstName: "C",
          lastName: "P",
        },
      ],
    });

    const result = await searchGlobalAdminCatalog("prajuabmon@gmail.com", {
      getUsers: vi.fn().mockResolvedValue({ data: [] }),
      getOffers: vi.fn().mockResolvedValue({ data: [] }),
      getWithdraws: vi.fn().mockResolvedValue({ data: [] }),
      listMyCashbackUsers,
    });

    expect(listMyCashbackUsers).toHaveBeenCalledWith({
      page: 1,
      limit: 5,
      search: "prajuabmon@gmail.com",
    });
    expect(result.users).toEqual([]);
    expect(result.mycashbackUsers).toHaveLength(1);
    expect(result.mycashbackUsers[0]?.email).toBe("prajuabmon@gmail.com");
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
    });

    expect(result.users).toHaveLength(1);
    expect(result.offers).toHaveLength(1);
    expect(result.withdraws).toEqual([]);
    expect(result.mycashbackUsers).toEqual([]);
  });
});

describe("admin header wiring", () => {
  it("AppHeader > then searches MyCashback through the shared catalog helper", () => {
    const header = readFileSync(
      resolve(process.cwd(), "src/layout/AppHeader.tsx"),
      "utf8",
    );
    expect(header).toContain("searchGlobalAdminCatalog");
    expect(header).toContain("listMyCashbackUsers");
    expect(header).toContain("createSearchGenerationGate");
    expect(header).not.toContain("searchCancelledRef");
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
  it("given only a MyCashback hit > then opens the MyCashback users table with that search", () => {
    expect(
      resolveGlobalSearchHref("prajuabmon@gmail.com", {
        users: [],
        mycashbackUsers: [
          { _id: "652a3ed1d92d82000b8b5035", email: "prajuabmon@gmail.com" },
        ],
        offers: [],
        withdraws: [],
      }),
    ).toBe("/users/mycashback?search=prajuabmon%40gmail.com");
  });
});
