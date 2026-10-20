// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrandListRow } from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | string[],
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: { getBrandPages: mocks.getBrandPages },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: mocks.countrySet,
    apiRole: mocks.apiRole,
    isHq: mocks.countrySet === "all",
    canMutateGlobal: mocks.countrySet === "all",
  }),
}));

import BrandsByCountry from "./BrandsByCountry";

const SHOPEE: BrandListRow = {
  kind: "brand",
  brand_id: "brand-shopee",
  offer_id: null,
  name: "Shopee",
  category: "Marketplace",
  logo: "",
  programmes: [
    {
      offer_id: "o-cps",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
      state: "live",
    },
    {
      offer_id: "o-kol",
      name: "Shopee TH (KOL) - CPS",
      partner: "Involve Asia",
      state: "inactive",
    },
  ],
  main_link: { offer_id: "o-cps", name: "Shopee TH - CPS" },
  customer_rate: 0.29,
  status: "live",
  worldwide: false,
};

const LAZADA: BrandListRow = {
  ...SHOPEE,
  brand_id: "brand-lazada",
  name: "Lazada",
  programmes: [
    {
      offer_id: "o-inv",
      name: "Lazada",
      partner: "Involve Asia",
      state: "live",
    },
    {
      offer_id: "o-at",
      name: "Lazada TH",
      partner: "AccessTrade",
      state: "live",
    },
  ],
  main_link: null,
  customer_rate: null,
};

const AGODA: BrandListRow = {
  kind: "programme",
  brand_id: null,
  offer_id: "o-agoda",
  name: "Agoda",
  category: "Travel",
  logo: "",
  programmes: [
    {
      offer_id: "o-agoda",
      name: "Agoda",
      partner: "Involve Asia",
      state: "live",
    },
  ],
  main_link: { offer_id: "o-agoda", name: "Agoda" },
  customer_rate: 3.5,
  status: "live",
  worldwide: false,
};

const TAOBAO: BrandListRow = {
  ...AGODA,
  offer_id: "o-taobao",
  name: "Taobao",
  worldwide: true,
};

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(BrandsByCountry),
    ),
  );
}

const rowFor = async (name: string) =>
  (await screen.findByText(name, { selector: "[data-brand-name]" })).closest(
    "tr",
  ) as HTMLElement;

describe("BrandsByCountry", () => {
  beforeEach(() => {
    mocks.getBrandPages.mockReset().mockResolvedValue({
      data: [AGODA, LAZADA, SHOPEE, TAOBAO],
      page: 1,
      limit: 20,
      total: 4,
      totalPages: 1,
    });
    mocks.replace.mockReset();
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
    mocks.apiRole = "superadmin";
  });

  it("given a superadmin > then Group links opens the grouping tool (#2875)", async () => {
    renderList();

    expect(screen.getByRole("link", { name: "Group links" })).toHaveAttribute(
      "href",
      "/brands/grouping",
    );
  });

  it("given an admin who is not a superadmin > then Group links is not offered", async () => {
    mocks.apiRole = "approver";
    renderList();

    expect(screen.queryByRole("link", { name: "Group links" })).toBeNull();
  });

  afterEach(() => cleanup());

  it("given an HQ admin > then every country tab shows, Thailand is picked, and Thailand's brands load", async () => {
    renderList();

    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["TH", "SG", "MY", "ID", "PH", "VN", "Global"]);
    expect(screen.getByRole("tab", { name: "TH" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() =>
      expect(mocks.getBrandPages).toHaveBeenCalledWith(
        expect.objectContaining({ country: "TH", page: 1 }),
      ),
    );
    expect(await screen.findByText("Thailand: 4 brands")).toBeInTheDocument();
  });

  it("given a brand with several programmes > then the row shows the count, each partner, the main link and what customers see", async () => {
    renderList();
    const row = within(await rowFor("Shopee"));

    expect(row.getByText("2")).toBeInTheDocument();
    expect(row.getAllByText("Involve Asia")).toHaveLength(2);
    expect(row.getByText("Shopee TH - CPS")).toBeInTheDocument();
    expect(row.getByText("0.29%")).toBeInTheDocument();
    expect(row.getByRole("link", { name: "Open Shopee" })).toHaveAttribute(
      "href",
      "/brands/brand/brand-shopee/TH",
    );
  });

  it("given two live programmes and no choice yet > then the main link says so", async () => {
    renderList();
    const row = within(await rowFor("Lazada"));

    expect(row.getByText("Not chosen yet")).toBeInTheDocument();
  });

  it("given a link not grouped into a brand > then Open goes straight to its own page", async () => {
    renderList();
    const row = within(await rowFor("Agoda"));

    expect(row.getByRole("link", { name: "Open Agoda" })).toHaveAttribute(
      "href",
      "/brands/o-agoda",
    );
  });

  it("given the SG tab > then Singapore's brands load and the tab is kept in the address", async () => {
    renderList();
    await userEvent.click(screen.getByRole("tab", { name: "SG" }));

    await waitFor(() =>
      expect(mocks.getBrandPages).toHaveBeenLastCalledWith(
        expect.objectContaining({ country: "SG", page: 1 }),
      ),
    );
    expect(mocks.replace).toHaveBeenCalledWith("/brands?country=SG", {
      scroll: false,
    });
  });

  it("given an admin who only covers Thailand > then only the TH tab shows", () => {
    mocks.countrySet = ["TH"];
    renderList();

    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "TH",
    ]);
  });

  it("given 'More than one programme' > then single links are filtered out on the server", async () => {
    renderList();
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Programmes" }),
      "multi",
    );

    await waitFor(() =>
      expect(mocks.getBrandPages).toHaveBeenLastCalledWith(
        expect.objectContaining({ country: "TH", multi: "true" }),
      ),
    );
  });

  it("given a worldwide brand in a country tab > then its row says Worldwide", async () => {
    renderList();

    expect(
      within(await rowFor("Taobao")).getByText("Worldwide"),
    ).toBeInTheDocument();
    expect(within(await rowFor("Agoda")).queryByText("Worldwide")).toBeNull();
  });

  it("links to the full list of every tracking link", () => {
    renderList();

    expect(
      screen.getByRole("link", { name: "All tracking links" }),
    ).toHaveAttribute("href", "/brands?view=links");
  });
});
