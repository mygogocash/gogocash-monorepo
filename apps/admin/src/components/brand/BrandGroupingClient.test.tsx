// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrandListRow } from "@/types/brandPages";
import type {
  BrandGroupingPreview,
  BrandGroupingRecord,
} from "@/types/brandGrouping";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  previewBrandGrouping: vi.fn(),
  applyBrandGrouping: vi.fn(),
  undoBrandGrouping: vi.fn(),
  listBrandGroupings: vi.fn(),
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPages: mocks.getBrandPages,
    previewBrandGrouping: mocks.previewBrandGrouping,
    applyBrandGrouping: mocks.applyBrandGrouping,
    undoBrandGrouping: mocks.undoBrandGrouping,
    listBrandGroupings: mocks.listBrandGroupings,
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    countrySet: "all",
    can: () => true,
  }),
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: ({ alt }: { alt: string }) =>
    createElement("span", { "data-testid": "img" }, alt),
}));

import BrandGroupingClient from "./BrandGroupingClient";

const loose = (offer_id: string, name: string): BrandListRow => ({
  kind: "programme",
  brand_id: null,
  offer_id,
  name,
  category: "Marketplace",
  logo: "",
  programmes: [{ offer_id, name, partner: "Involve Asia", state: "live" }],
  main_link: { offer_id, name },
  customer_rate: 1.4,
  status: "live",
  worldwide: false,
});

const LIST = {
  data: [
    loose("o-cps", "Shopee TH - CPS"),
    loose("o-kol", "Shopee TH (KOL) - CPS"),
    {
      ...loose("o-laz", "Lazada"),
      kind: "brand" as const,
      brand_id: "b-laz",
      offer_id: null,
      name: "Lazada",
    },
  ],
  page: 1,
  limit: 100,
  total: 3,
  totalPages: 1,
};

const PREVIEW: BrandGroupingPreview = {
  country: "TH",
  brand: {
    _id: null,
    is_new: true,
    name: "Shopee",
    slug: "shopee",
    logo: "https://media.gogocash.co/offers/shopee-cps.png",
    cover: "https://media.gogocash.co/banners/shopee-cps.jpg",
    logo_offer_id: "o-cps",
    cover_offer_id: "o-cps",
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
      before: {
        name: "Shopee TH (KOL) - CPS",
        logo: "",
        cover: "",
        brand_id: null,
        brand_name: null,
      },
      after: {
        name: "Shopee",
        logo: "https://media.gogocash.co/offers/shopee-cps.png",
        cover: "https://media.gogocash.co/banners/shopee-cps.jpg",
      },
    },
  ],
  markets: { before: [], after: ["TH"] },
  main_links: [
    {
      country: "TH",
      offer_id: null,
      name: null,
      customer_rate: null,
      live_links: 2,
      needs_choice: true,
    },
  ],
  logo_choices: [
    {
      offer_id: "o-cps",
      name: "Shopee TH - CPS",
      url: "https://media.gogocash.co/offers/shopee-cps.png",
    },
    {
      offer_id: "o-kol",
      name: "Shopee TH (KOL) - CPS",
      url: "https://media.gogocash.co/offers/shopee-kol.png",
    },
  ],
  cover_choices: [
    {
      offer_id: "o-cps",
      name: "Shopee TH - CPS",
      url: "https://media.gogocash.co/banners/shopee-cps.jpg",
    },
  ],
  unchanged: [
    "Each link keeps its own countries, rates, Max cap and tracking; grouping only records which brand it belongs to.",
  ],
  warnings: [
    "Some countries have two or more live links and no main link yet. Pick one on the brand page after grouping.",
  ],
  blockers: [],
  plan_hash: "a".repeat(64),
};

const RECORD: BrandGroupingRecord = {
  _id: "g-1",
  request_id: "req",
  country: "TH",
  brand_id: "b-shopee",
  brand_name: "Shopee",
  brand_created: true,
  links: [
    { offer_id: "o-cps", before_brand_id: null },
    { offer_id: "o-kol", before_brand_id: null },
  ],
  status: "applied",
  applied_by: { id: "admin-1", label: "ops@gogocash.co" },
  applied_at: "2026-09-28T03:00:00.000Z",
  undone_by: null,
  undone_at: null,
  undo_result: null,
};

function renderClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(BrandGroupingClient),
    ),
  );
}

async function chooseTwoAndPreview() {
  renderClient();
  await userEvent.click(
    await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /Shopee TH \(KOL\) - CPS/ }),
  );
  await userEvent.type(screen.getByLabelText("New brand name"), "Shopee");
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
}

describe("BrandGroupingClient (#2875)", () => {
  beforeEach(() => {
    mocks.getBrandPages.mockReset().mockResolvedValue(LIST);
    mocks.previewBrandGrouping.mockReset().mockResolvedValue(PREVIEW);
    mocks.applyBrandGrouping
      .mockReset()
      .mockResolvedValue({ grouping: RECORD });
    mocks.undoBrandGrouping.mockReset().mockResolvedValue({
      grouping: {
        ...RECORD,
        status: "undone",
        undo_result: {
          reverted: ["o-cps", "o-kol"],
          skipped: [],
          brand_removed: true,
          media_restored: false,
          notes: [],
        },
      },
    });
    mocks.listBrandGroupings.mockReset().mockResolvedValue({ data: [] });
    mocks.apiRole = "superadmin";
  });

  afterEach(() => cleanup());

  it("given Thailand > then only links with no brand can be chosen, and brands can be joined", async () => {
    renderClient();

    expect(
      await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Lazada/ })).toBeNull();
    expect(screen.getByRole("option", { name: "Lazada" })).toBeInTheDocument();
    expect(mocks.getBrandPages).toHaveBeenCalledWith(
      expect.objectContaining({ country: "TH" }),
    );
  });

  it("given two links and a new name > then Preview shows what customers will see, the main link per country, and the warnings", async () => {
    await chooseTwoAndPreview();

    expect(mocks.previewBrandGrouping).toHaveBeenCalledWith({
      country: "TH",
      offer_ids: ["o-cps", "o-kol"],
      brand_name: "Shopee",
    });
    expect(
      await screen.findByRole("heading", { name: "What customers will see" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Shopee TH \(KOL\) - CPS → Shopee/),
    ).toBeInTheDocument();
    expect(screen.getByText(/TH: no main link yet/)).toBeInTheDocument();
    expect(
      screen.getByText(/Each link keeps its own countries, rates/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/two or more live links and no main link yet/),
    ).toBeInTheDocument();
    expect(mocks.applyBrandGrouping).not.toHaveBeenCalled();
  });

  it("given another logo is picked > then the preview is asked again with that link's logo", async () => {
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("radio", {
        name: "Logo from Shopee TH (KOL) - CPS",
      }),
    );

    await waitFor(() =>
      expect(mocks.previewBrandGrouping).toHaveBeenLastCalledWith(
        expect.objectContaining({ logo_offer_id: "o-kol" }),
      ),
    );
  });

  it("given a blocked preview > then Apply is off and the reason is shown", async () => {
    mocks.previewBrandGrouping.mockResolvedValue({
      ...PREVIEW,
      blockers: ["Pick at least two links to make a brand."],
    });
    await chooseTwoAndPreview();

    expect(
      await screen.findByText("Pick at least two links to make a brand."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply grouping" }),
    ).toBeDisabled();
  });

  it("given Apply > then it sends the same choice with a request id, and offers Undo", async () => {
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );

    await waitFor(() => expect(mocks.applyBrandGrouping).toHaveBeenCalled());
    const [input, requestId, planHash] = mocks.applyBrandGrouping.mock.calls[0];
    expect(planHash).toBe("a".repeat(64));
    expect(input).toEqual({
      country: "TH",
      offer_ids: ["o-cps", "o-kol"],
      brand_name: "Shopee",
    });
    expect(requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(
      await screen.findByText(/Grouped 2 links into Shopee/),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(mocks.undoBrandGrouping).toHaveBeenCalledWith("g-1"),
    );
    expect(
      await screen.findByText(/Undone: 2 links put back/),
    ).toBeInTheDocument();
  });

  it("given Apply is refused > then the reason from the API is shown", async () => {
    mocks.applyBrandGrouping.mockRejectedValue(
      Object.assign(
        new Error(
          "Shopee TH (KOL) - CPS changed while you were grouping. Preview again.",
        ),
        { status: 409 },
      ),
    );
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );

    expect(
      await screen.findByText(/changed while you were grouping/),
    ).toBeInTheDocument();
  });

  it("given earlier groupings > then they are listed with Undo on the ones still applied", async () => {
    mocks.listBrandGroupings.mockResolvedValue({
      data: [
        RECORD,
        { ...RECORD, _id: "g-0", status: "undone", brand_name: "Lazada" },
      ],
    });
    renderClient();

    expect(await screen.findByText(/Shopee · 2 links/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  });

  it("given an admin who is not a superadmin > then the tool is not offered", async () => {
    mocks.apiRole = "approver";
    renderClient();

    expect(
      screen.getByText(/Only a superadmin can group links/),
    ).toBeInTheDocument();
    expect(mocks.getBrandPages).not.toHaveBeenCalled();
  });
});
