// @vitest-environment happy-dom
/**
 * Add program panel (#3983): search → preview → add, move warning, blockers,
 * All-tab country gate, and API refusal words.
 */
import { createElement, type ComponentProps } from "react";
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

import type {
  BrandGroupingPreview,
  BrandGroupingSource,
} from "@/types/brandGrouping";
import type { BrandListRow } from "@/types/brandPages";

const api = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  previewBrandGrouping: vi.fn(),
  applyBrandGrouping: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPages: api.getBrandPages,
    previewBrandGrouping: api.previewBrandGrouping,
    applyBrandGrouping: api.applyBrandGrouping,
  },
}));

import AddProgramPanel from "./AddProgramPanel";

const LOOSE: BrandListRow = {
  kind: "programme",
  brand_id: null,
  offer_id: "o-kol",
  name: "Shopee TH (KOL) - CPS",
  category: "Marketplace",
  logo: "",
  programmes: [
    {
      offer_id: "o-kol",
      name: "Shopee TH (KOL) - CPS",
      partner: "Involve Asia",
      state: "live",
    },
  ],
  main_link: null,
  customer_rate: 0.42,
  status: "live",
  worldwide: false,
};

const MALL: BrandListRow = {
  kind: "brand",
  brand_id: "b-mall",
  offer_id: null,
  name: "Shopee Mall",
  category: "Marketplace",
  logo: "",
  programmes: [
    {
      offer_id: "o-mall",
      name: "Shopee Mall TH - CPS",
      partner: "Involve Asia",
      state: "live",
    },
  ],
  main_link: { offer_id: "o-mall", name: "Shopee Mall TH - CPS" },
  customer_rate: 2,
  status: "live",
  worldwide: false,
};

const PREVIEW: BrandGroupingPreview = {
  country: "TH",
  brand: {
    _id: "brand-1",
    is_new: false,
    name: "Shopee TH",
    slug: "shopee-th",
    logo: "",
    cover: "",
    logo_offer_id: null,
    cover_offer_id: null,
  },
  links: [
    {
      offer_id: "o-kol",
      name: "Shopee TH (KOL) - CPS",
      partner: "Involve Asia",
      state: "live",
      highest_rate: 0.42,
      is_worldwide: false,
      countries: ["TH"],
      top_brands: false,
      already_in_brand: false,
      move_from: null,
      before: {
        name: "Shopee TH (KOL) - CPS",
        logo: "",
        cover: "",
        brand_id: null,
        brand_name: null,
      },
      after: { name: "Shopee TH", logo: "", cover: "" },
    },
  ],
  markets: { before: ["TH"], after: ["TH"] },
  main_links: [],
  logo_choices: [],
  cover_choices: [],
  unchanged: [],
  warnings: [],
  blockers: [],
  sources: [],
  join_brand: null,
  plan_hash: "a".repeat(64),
};

const MALL_SOURCE: BrandGroupingSource = {
  brand_id: "b-mall",
  name: "Shopee Mall",
  moving: [{ offer_id: "o-mall", name: "Shopee Mall TH - CPS" }],
  links_left: 0,
  becomes_empty: true,
  markets: { before: ["TH"], after: [] },
  main_links: [
    {
      country: "TH",
      before: { offer_id: "o-mall", name: "Shopee Mall TH - CPS" },
      after: null,
      country_left: true,
    },
  ],
  consequences: ["Shopee Mall loses its main link in Thailand."],
};

const MOVE_PREVIEW: BrandGroupingPreview = {
  ...PREVIEW,
  links: [
    {
      ...PREVIEW.links[0],
      offer_id: "o-mall",
      name: "Shopee Mall TH - CPS",
      move_from: { brand_id: "b-mall", brand_name: "Shopee Mall" },
      before: {
        name: "Shopee Mall",
        logo: "",
        cover: "",
        brand_id: "b-mall",
        brand_name: "Shopee Mall",
      },
    },
  ],
  sources: [MALL_SOURCE],
};

function renderPanel(
  props: Partial<ComponentProps<typeof AddProgramPanel>> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onClose = vi.fn();
  const onAdded = vi.fn();
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(AddProgramPanel, {
        open: true,
        brandId: "brand-1",
        brandName: "Shopee TH",
        pageView: "TH",
        onClose,
        onAdded,
        ...props,
      }),
    ),
  );
  return { onClose, onAdded };
}

beforeEach(() => {
  api.getBrandPages.mockReset().mockResolvedValue({
    data: [LOOSE, MALL],
    page: 1,
    limit: 50,
    total: 2,
    totalPages: 1,
  });
  api.previewBrandGrouping.mockReset().mockResolvedValue(PREVIEW);
  api.applyBrandGrouping.mockReset().mockResolvedValue({
    grouping: {
      _id: "g-1",
      request_id: "req",
      country: "TH",
      brand_id: "brand-1",
      brand_name: "Shopee TH",
      brand_created: false,
      links: [{ offer_id: "o-kol", before_brand_id: null }],
      status: "applied",
      applied_by: { id: "a1", label: "ops@gogocash.co" },
      applied_at: "2026-11-01T07:00:00.000Z",
      undone_by: null,
      undone_at: null,
      undo_result: null,
    },
  });
});

afterEach(() => cleanup());

describe("AddProgramPanel (#3983)", () => {
  it("search → preview → Add joins a loose link into this brand", async () => {
    const user = userEvent.setup();
    const { onAdded, onClose } = renderPanel();
    const panel = screen.getByRole("dialog", { name: "Add program" });
    expect(within(panel).getByText("Thailand")).toBeTruthy();

    await user.type(within(panel).getByLabelText("Find a link"), "KOL");
    await waitFor(() => {
      expect(api.getBrandPages).toHaveBeenCalledWith(
        expect.objectContaining({ country: "TH", search: "KOL" }),
      );
    });
    await user.click(
      await screen.findByRole("button", { name: /Shopee TH \(KOL\) - CPS/ }),
    );
    await waitFor(() => {
      expect(api.previewBrandGrouping).toHaveBeenCalledWith({
        country: "TH",
        offer_ids: ["o-kol"],
        brand_id: "brand-1",
      });
    });
    expect(screen.getByText(/No brand yet → Shopee TH/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add program" }));
    await waitFor(() => {
      expect(api.applyBrandGrouping).toHaveBeenCalled();
    });
    const [input, requestId, planHash] = api.applyBrandGrouping.mock.calls[0];
    expect(input).toEqual({
      country: "TH",
      offer_ids: ["o-kol"],
      brand_id: "brand-1",
    });
    expect(requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(planHash).toBe("a".repeat(64));
    expect(onAdded).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("preview shows when the old brand loses a main link", async () => {
    const user = userEvent.setup();
    api.previewBrandGrouping.mockResolvedValue(MOVE_PREVIEW);
    renderPanel();
    await user.type(screen.getByLabelText("Find a link"), "Mall");
    await user.click(
      await screen.findByRole("button", { name: /Shopee Mall TH - CPS/ }),
    );
    await waitFor(() => {
      expect(screen.getByText(/Moves from Shopee Mall/)).toBeTruthy();
    });
    expect(
      screen.getByText("Shopee Mall loses its main link in Thailand."),
    ).toBeTruthy();
  });

  it("blockers keep Add off and show the server's words", async () => {
    const user = userEvent.setup();
    api.previewBrandGrouping.mockResolvedValue({
      ...PREVIEW,
      blockers: ["Every chosen link is already in this brand."],
    });
    renderPanel();
    await user.type(screen.getByLabelText("Find a link"), "KOL");
    await user.click(
      await screen.findByRole("button", { name: /Shopee TH \(KOL\) - CPS/ }),
    );
    await waitFor(() => {
      expect(
        screen.getByText("Every chosen link is already in this brand."),
      ).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Add program" })).toBeDisabled();
  });

  it("All tab asks for a country before searching", async () => {
    const user = userEvent.setup();
    renderPanel({ pageView: "ALL" });
    const country = screen.getByLabelText("Country");
    expect(country).toHaveValue("TH");
    await user.selectOptions(country, "VN");
    await user.type(screen.getByLabelText("Find a link"), "Shopee");
    await waitFor(() => {
      expect(api.getBrandPages).toHaveBeenCalledWith(
        expect.objectContaining({ country: "VN", search: "Shopee" }),
      );
    });
  });

  it("a refused Apply shows the API's words", async () => {
    const user = userEvent.setup();
    api.applyBrandGrouping.mockRejectedValue({
      response: { data: { message: "This brand is switched off." } },
    });
    renderPanel();
    await user.type(screen.getByLabelText("Find a link"), "KOL");
    await user.click(
      await screen.findByRole("button", { name: /Shopee TH \(KOL\) - CPS/ }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add program" }),
      ).not.toBeDisabled();
    });
    await user.click(screen.getByRole("button", { name: "Add program" }));
    await waitFor(() => {
      expect(screen.getByText("This brand is switched off.")).toBeTruthy();
    });
  });
});
