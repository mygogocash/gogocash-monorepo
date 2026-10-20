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
  BrandGroupingSource,
} from "@/types/brandGrouping";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  listCanonicalBrands: vi.fn(),
  previewBrandGrouping: vi.fn(),
  applyBrandGrouping: vi.fn(),
  undoBrandGrouping: vi.fn(),
  listBrandGroupings: vi.fn(),
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPages: mocks.getBrandPages,
    listCanonicalBrands: mocks.listCanonicalBrands,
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

/** Brands from every market, as `GET /brand` lists them. */
const ALL_BRANDS = {
  data: [
    { _id: "b-laz", brand_name: "Lazada", brand_slug: "lazada" },
    { _id: "b-shopee", brand_name: "Shopee", brand_slug: "shopee" },
  ],
  page: 1,
  limit: 100,
  total: 2,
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
      move_from: null,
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
  sources: [],
  join_brand: null,
  plan_hash: "a".repeat(64),
};

/** Shopee Mall TH - CPS moves out of the Shopee Mall brand (slice B). */
const MALL_ROW: BrandListRow = {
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
    {
      offer_id: "o-mall-kol",
      name: "Shopee Mall TH (KOL)",
      partner: "Involve Asia",
      state: "live",
    },
  ],
  main_link: { offer_id: "o-mall", name: "Shopee Mall TH - CPS" },
  customer_rate: 2,
  status: "live",
  worldwide: false,
};

const MALL_SOURCE: BrandGroupingSource = {
  brand_id: "b-mall",
  name: "Shopee Mall",
  moving: [{ offer_id: "o-mall", name: "Shopee Mall TH - CPS" }],
  links_left: 1,
  becomes_empty: false,
  markets: { before: ["TH"], after: ["TH"] },
  main_links: [
    {
      country: "TH",
      before: { offer_id: "o-mall", name: "Shopee Mall TH - CPS" },
      after: { offer_id: "o-mall-kol", name: "Shopee Mall TH (KOL)" },
      country_left: false,
    },
  ],
  consequences: ["Shopee Mall TH (KOL) becomes Shopee Mall's main link in TH."],
};

const MOVE_PREVIEW: BrandGroupingPreview = {
  ...PREVIEW,
  links: [
    PREVIEW.links[0],
    {
      ...PREVIEW.links[0],
      offer_id: "o-mall",
      name: "Shopee Mall TH - CPS",
      highest_rate: 2,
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
    mocks.listCanonicalBrands.mockReset().mockResolvedValue(ALL_BRANDS);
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

  it("given Thailand > then links with no brand and links already in a brand can be chosen, and brands can be joined", async () => {
    renderClient();

    expect(
      await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
    ).toBeInTheDocument();
    // A link already in a brand is offered to move, and says which brand.
    expect(
      screen.getByRole("checkbox", { name: /Lazada.*in Lazada/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Lazada" })).toBeInTheDocument();
    expect(mocks.getBrandPages).toHaveBeenCalledWith(
      expect.objectContaining({ country: "TH" }),
    );
  });

  it("given the Malaysia tab and a Shopee brand with only Thai links > then Shopee can be chosen under Group into, and Preview sends brand_id=Shopee with country MY", async () => {
    mocks.getBrandPages.mockImplementation(({ country }: { country: string }) =>
      Promise.resolve(
        country === "MY"
          ? { ...LIST, data: [loose("o-my", "Shopee MY - CPS")], total: 1 }
          : LIST,
      ),
    );
    renderClient();
    await userEvent.click(await screen.findByRole("button", { name: "MY" }));
    await userEvent.click(
      await screen.findByRole("checkbox", { name: /Shopee MY - CPS/ }),
    );
    await userEvent.selectOptions(
      screen.getByLabelText("Group into"),
      await screen.findByRole("option", {
        name: "Shopee (no links in Malaysia yet)",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));

    await waitFor(() =>
      expect(mocks.previewBrandGrouping).toHaveBeenCalledWith({
        country: "MY",
        offer_ids: ["o-my"],
        brand_id: "b-shopee",
      }),
    );
    // Brands are looked up in every market, not only this one.
    for (const [query] of mocks.listCanonicalBrands.mock.calls) {
      expect(query).not.toHaveProperty("country");
    }
  });

  it("given a brand from another market is chosen > then a new search keeps it chosen", async () => {
    mocks.listCanonicalBrands.mockImplementation(
      ({ search }: { search?: string }) =>
        Promise.resolve(
          search ? { ...ALL_BRANDS, data: [], total: 0 } : ALL_BRANDS,
        ),
    );
    renderClient();
    await userEvent.selectOptions(
      screen.getByLabelText("Group into"),
      await screen.findByRole("option", { name: /^Shopee/ }),
    );
    await userEvent.type(screen.getByLabelText("Find links"), "KOL");

    await waitFor(() =>
      expect(mocks.listCanonicalBrands).toHaveBeenLastCalledWith({
        limit: 100,
        search: "KOL",
      }),
    );
    expect(
      await screen.findByRole("option", { name: "Shopee" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Group into")).toHaveValue("b-shopee");
  });

  it("given brands from other countries cannot be loaded > then it says so and this country's brands can still be joined", async () => {
    mocks.listCanonicalBrands.mockRejectedValue(new Error("Network error"));
    renderClient();

    expect(
      await screen.findByText(
        "Brands from other countries could not be loaded.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Lazada" })).toBeInTheDocument();
  });

  it("given a new name that is already a brand > then the preview offers to join it, and joining previews again with that brand", async () => {
    mocks.previewBrandGrouping.mockResolvedValueOnce({
      ...PREVIEW,
      blockers: [
        'A brand called "Shopee" already exists. Join that brand instead of creating a second one.',
      ],
      join_brand: { _id: "b-shopee", name: "Shopee" },
    });
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Join Shopee instead" }),
    );

    await waitFor(() =>
      expect(mocks.previewBrandGrouping).toHaveBeenLastCalledWith({
        country: "TH",
        offer_ids: ["o-cps", "o-kol"],
        brand_id: "b-shopee",
      }),
    );
    expect(screen.getByLabelText("Group into")).toHaveValue("b-shopee");
    expect(screen.queryByLabelText("New brand name")).toBeNull();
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

  describe("moving links between brands (slice B)", () => {
    beforeEach(() => {
      mocks.getBrandPages.mockResolvedValue({
        ...LIST,
        data: [...LIST.data, MALL_ROW],
        total: 4,
      });
    });

    it("given a link in another brand > then it can be chosen and Preview sends it with the rest", async () => {
      renderClient();
      await userEvent.click(
        await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
      );
      await userEvent.click(
        screen.getByRole("checkbox", {
          name: /Shopee Mall TH - CPS.*in Shopee Mall/,
        }),
      );
      await userEvent.type(screen.getByLabelText("New brand name"), "Shopee");
      await userEvent.click(screen.getByRole("button", { name: "Preview" }));

      await waitFor(() =>
        expect(mocks.previewBrandGrouping).toHaveBeenCalledWith({
          country: "TH",
          offer_ids: ["o-cps", "o-mall"],
          brand_name: "Shopee",
        }),
      );
    });

    it("given the brand to group into is chosen > then its own links are not offered to move", async () => {
      renderClient();
      expect(
        await screen.findByRole("checkbox", {
          name: /Shopee Mall TH - CPS.*in Shopee Mall/,
        }),
      ).toBeInTheDocument();

      await userEvent.selectOptions(
        screen.getByLabelText("Group into"),
        screen.getByRole("option", { name: "Shopee Mall" }),
      );

      expect(
        screen.queryByRole("checkbox", { name: /Shopee Mall TH - CPS/ }),
      ).toBeNull();
      expect(
        screen.getByRole("checkbox", { name: /Lazada.*in Lazada/ }),
      ).toBeInTheDocument();
    });

    it("given a preview that moves a link > then it says Move from that brand and what that brand loses", async () => {
      mocks.previewBrandGrouping.mockResolvedValue(MOVE_PREVIEW);
      await chooseTwoAndPreview();

      expect(
        await screen.findByText(/Move from Shopee Mall/),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          name: "What the brands they leave lose",
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "Shopee Mall TH (KOL) becomes Shopee Mall's main link in TH.",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Shopee Mall: 1 link moves out, 1 link stays/),
      ).toBeInTheDocument();
    });

    it("given a source brand whose main links do not change > then the preview says so", async () => {
      mocks.previewBrandGrouping.mockResolvedValue({
        ...MOVE_PREVIEW,
        sources: [{ ...MALL_SOURCE, main_links: [], consequences: [] }],
      });
      await chooseTwoAndPreview();

      expect(
        await screen.findByText("Its main links do not change."),
      ).toBeInTheDocument();
    });

    it("given an API from before moves (no sources) > then the preview still shows", async () => {
      const { sources: _omit, ...older } = PREVIEW;
      mocks.previewBrandGrouping.mockResolvedValue(older);
      await chooseTwoAndPreview();

      expect(
        await screen.findByRole("heading", { name: "What customers will see" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("heading", {
          name: "What the brands they leave lose",
        }),
      ).toBeNull();
    });

    it("given an undo where a moved link stayed because its brand was deleted > then it is not also counted as moved since", async () => {
      const moved: BrandGroupingRecord = {
        ...RECORD,
        links: [
          { offer_id: "o-cps", before_brand_id: null },
          { offer_id: "o-mall", before_brand_id: "b-mall" },
        ],
      };
      mocks.listBrandGroupings.mockResolvedValue({ data: [moved] });
      mocks.undoBrandGrouping.mockResolvedValue({
        grouping: {
          ...moved,
          status: "undone",
          undo_result: {
            reverted: ["o-cps"],
            skipped: ["o-mall"],
            source_deleted: ["o-mall"],
            brand_removed: false,
            media_restored: false,
            notes: [
              "1 link stayed in Shopee because the brand it came from was deleted.",
              "The brand was kept for the link that stayed.",
            ],
          },
        },
      });
      renderClient();

      await userEvent.click(
        await screen.findByRole("button", { name: "Undo" }),
      );

      expect(
        await screen.findByText(
          "Undone: 1 link put back. 1 link stayed in Shopee because the brand it came from was deleted. The brand was kept for the link that stayed.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/had moved since/)).toBeNull();
    });

    it("given an applied move > then the confirmation and the list say how many links moved from other brands", async () => {
      const moved: BrandGroupingRecord = {
        ...RECORD,
        links: [
          { offer_id: "o-cps", before_brand_id: null },
          { offer_id: "o-mall", before_brand_id: "b-mall" },
        ],
      };
      mocks.previewBrandGrouping.mockResolvedValue(MOVE_PREVIEW);
      mocks.applyBrandGrouping.mockResolvedValue({ grouping: moved });
      mocks.listBrandGroupings.mockResolvedValue({ data: [moved] });
      await chooseTwoAndPreview();
      await userEvent.click(
        await screen.findByRole("button", { name: "Apply grouping" }),
      );

      expect(
        await screen.findByText(
          "Grouped 2 links into Shopee (1 moved from another brand).",
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText("Shopee · 2 links (1 moved from another brand)"),
      ).toBeInTheDocument();
    });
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
