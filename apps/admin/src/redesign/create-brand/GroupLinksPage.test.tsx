// @vitest-environment happy-dom
/**
 * Group links into a brand on the redesign kit (#3513 slice 2, decision 1 A):
 * today's tool (`BrandGroupingClient`, #2875) with the same steps, calls and
 * words. One test per state the Ready check lists, then the parity, Apply and
 * permission rules from its "Group links into a brand" criteria.
 */
import { createElement } from "react";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";

import { formatDateTimeLine } from "@/redesign/format";
import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";
import type {
  BrandGroupingPreview,
  BrandGroupingRecord,
  BrandGroupingSource,
} from "@/types/brandGrouping";
import type { BrandListRow } from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPages: vi.fn(),
  listCanonicalBrands: vi.fn(),
  previewBrandGrouping: vi.fn(),
  applyBrandGrouping: vi.fn(),
  undoBrandGrouping: vi.fn(),
  listBrandGroupings: vi.fn(),
  permissions: {
    apiRole: "superadmin" as string | undefined,
    countrySet: "all" as "all" | string[],
    ready: true,
  },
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
  usePermissions: () => ({ ...mocks.permissions, can: () => true }),
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: ({ alt }: { alt: string }) =>
    createElement("span", { "data-testid": "img" }, alt),
}));

import GroupLinksPage from "./GroupLinksPage";

const ONLY_SUPERADMIN = "Only a superadmin can group links into a brand.";
const APPLY_FALLBACK =
  "Could not confirm the grouping was saved. Press Apply again: it will not group twice.";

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

const LAZADA_ROW: BrandListRow = {
  ...loose("o-laz", "Lazada"),
  kind: "brand",
  brand_id: "b-laz",
  offer_id: null,
  name: "Lazada",
};

const LIST = {
  data: [
    loose("o-cps", "Shopee TH - CPS"),
    loose("o-kol", "Shopee TH (KOL) - CPS"),
    LAZADA_ROW,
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
  // 12:00 UTC reads as 28/09/2026 in Bangkok, UTC and Los Angeles alike; the kit
  // draws an instant in the viewer's own zone (`npm run test:redesign:tz`).
  applied_at: "2026-09-28T12:00:00.000Z",
  undone_by: null,
  undone_at: null,
  undo_result: null,
};

function renderPage() {
  return renderWithAppQueryClient(createElement(GroupLinksPage));
}

async function chooseTwoAndPreview() {
  const view = renderPage();
  await userEvent.click(
    await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
  );
  await userEvent.click(
    screen.getByRole("checkbox", { name: /Shopee TH \(KOL\) - CPS/ }),
  );
  await userEvent.type(screen.getByLabelText("New brand name"), "Shopee");
  await userEvent.click(screen.getByRole("button", { name: "Preview" }));
  return view;
}

function optionLabels(select: HTMLElement): string[] {
  return within(select)
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
}

beforeEach(() => {
  mocks.getBrandPages.mockReset().mockResolvedValue(LIST);
  mocks.listCanonicalBrands.mockReset().mockResolvedValue(ALL_BRANDS);
  mocks.previewBrandGrouping.mockReset().mockResolvedValue(PREVIEW);
  mocks.applyBrandGrouping.mockReset().mockResolvedValue({ grouping: RECORD });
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
  mocks.permissions.apiRole = "superadmin";
  mocks.permissions.countrySet = "all";
  mocks.permissions.ready = true;
});

afterEach(() => cleanup());

describe("GroupLinksPage: one test per state (#3513)", () => {
  it("given an admin who is not a superadmin > then only the reason shows and nothing is read", () => {
    mocks.permissions.apiRole = "approver";
    renderPage();

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Group links into a brand",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(ONLY_SUPERADMIN)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(mocks.getBrandPages).not.toHaveBeenCalled();
    expect(mocks.listCanonicalBrands).not.toHaveBeenCalled();
    expect(mocks.listBrandGroupings).not.toHaveBeenCalled();
  });

  it("given the links are loading > then the list shows its loading rows and Preview is off", async () => {
    mocks.getBrandPages.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(await screen.findByText("Loading links")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
  });

  it("given the links cannot load > then it says so in the server's words, and Try again reads them again", async () => {
    mocks.getBrandPages
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValue(LIST);
    renderPage();

    expect(await screen.findByText("Could not load links")).toBeInTheDocument();
    expect(screen.getByText("Network error")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
    ).toBeInTheDocument();
  });

  it("given the links cannot load and the server gives no words > then today's words show", async () => {
    mocks.getBrandPages.mockRejectedValue({});
    renderPage();

    expect(
      await screen.findByText("The links could not be loaded."),
    ).toBeInTheDocument();
  });

  it("given no link without a brand > then it says none match, and links in a brand can still be moved", async () => {
    mocks.getBrandPages.mockResolvedValue({
      ...LIST,
      data: [LAZADA_ROW],
      total: 1,
    });
    renderPage();

    expect(
      await screen.findByText("No links without a brand match."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /Lazada.*in Lazada/ }),
    ).toBeInTheDocument();
  });

  it("given links in Thailand > then links with no brand and links already in a brand are listed, and Group into lists a new brand, this country's brands, then other countries' brands", async () => {
    renderPage();

    expect(
      await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Links with no brand in Thailand" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", {
        name: "Links already in a brand in Thailand",
      }),
    ).toBeInTheDocument();
    // A link already in a brand is offered to move, and says which brand.
    expect(
      screen.getByRole("checkbox", { name: /Lazada.*in Lazada/ }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(optionLabels(screen.getByLabelText("Group into"))).toEqual([
        "A new brand",
        "Lazada",
        "Shopee (no links in Thailand yet)",
      ]),
    );
    expect(mocks.getBrandPages).toHaveBeenCalledWith({
      country: "TH",
      limit: 100,
    });
    expect(screen.getByText("0 links chosen")).toBeInTheDocument();
  });

  it("given two links and a new name > then Preview shows what customers will see, each link before and after, the main link per country, the logo and cover choices, the warnings and what does not change", async () => {
    await chooseTwoAndPreview();

    expect(mocks.previewBrandGrouping).toHaveBeenCalledWith({
      country: "TH",
      offer_ids: ["o-cps", "o-kol"],
      brand_name: "Shopee",
    });
    const preview = await screen.findByRole("region", {
      name: "What customers will see",
    });
    expect(within(preview).getByText("Shopee (new brand)")).toBeInTheDocument();
    expect(
      within(preview).getByText("Countries on the brand page: TH"),
    ).toBeInTheDocument();
    expect(
      within(preview).getByText(/Shopee TH \(KOL\) - CPS → Shopee/),
    ).toBeInTheDocument();
    expect(
      within(preview).getByText("TH: no main link yet (2 live links)"),
    ).toBeInTheDocument();
    expect(
      within(preview).getByRole("radio", { name: "Logo from Shopee TH - CPS" }),
    ).toBeChecked();
    expect(
      within(preview).getByRole("radio", {
        name: "Cover from Shopee TH - CPS",
      }),
    ).toBeChecked();
    expect(
      within(preview).getByText(/two or more live links and no main link yet/),
    ).toBeInTheDocument();
    expect(
      within(preview).getByText(/Each link keeps its own countries, rates/),
    ).toBeInTheDocument();
    expect(
      within(preview).getByRole("button", { name: "Apply grouping" }),
    ).toBeEnabled();
    expect(mocks.applyBrandGrouping).not.toHaveBeenCalled();
  });

  it("given a preview with blockers > then Apply is off, the reason shows, and Join <brand> instead previews again with that brand", async () => {
    mocks.previewBrandGrouping.mockResolvedValueOnce({
      ...PREVIEW,
      blockers: [
        'A brand called "Shopee" already exists. Join that brand instead of creating a second one.',
      ],
      join_brand: { _id: "b-shopee", name: "Shopee" },
    });
    await chooseTwoAndPreview();

    expect(
      await screen.findByText(/A brand called "Shopee" already exists/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply grouping" }),
    ).toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", { name: "Join Shopee instead" }),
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
    expect(
      await screen.findByRole("button", { name: "Apply grouping" }),
    ).toBeEnabled();
  });

  it("given Apply succeeds > then the result line says what was grouped, with Open brand page and Undo", async () => {
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );

    expect(
      await screen.findByText("Grouped 2 links into Shopee."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open brand page" }),
    ).toHaveAttribute("href", "/brands/brand/b-shopee/TH");
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    // The choice is cleared for the next grouping.
    expect(
      screen.queryByRole("region", { name: "What customers will see" }),
    ).toBeNull();
    expect(screen.getByText("0 links chosen")).toBeInTheDocument();
    expect(screen.getByLabelText("New brand name")).toHaveValue("");
  });

  it("given Undo on the result line > then it says what was put back, in today's words", async () => {
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(mocks.undoBrandGrouping).toHaveBeenCalledWith("g-1"),
    );
    expect(
      await screen.findByText(
        "Undone: 2 links put back, the new brand was removed.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open brand page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("given no grouping yet in this country > then Recent groupings says so", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", {
        name: "Recent groupings in Thailand",
      }),
    ).toBeInTheDocument();
    expect(await screen.findByText("No groupings yet.")).toBeInTheDocument();
    expect(mocks.listBrandGroupings).toHaveBeenCalledWith("TH");
  });
});

describe("GroupLinksPage: Recent groupings", () => {
  it("given 20 earlier groupings > then all 20 are listed, each with Undo or Undone", async () => {
    const records = Array.from({ length: 20 }, (_, index) => ({
      ...RECORD,
      _id: `g-${index}`,
      status: index % 2 === 0 ? ("applied" as const) : ("undone" as const),
    }));
    mocks.listBrandGroupings.mockResolvedValue({ data: records });
    renderPage();

    const table = await screen.findByRole("table", {
      name: "Recent groupings in Thailand",
    });
    await waitFor(() =>
      expect(within(table).getAllByText("Shopee · 2 links")).toHaveLength(20),
    );
    expect(within(table).getAllByRole("button", { name: "Undo" })).toHaveLength(
      10,
    );
    expect(within(table).getAllByText("Undone")).toHaveLength(10);
    expect(within(table).getAllByText("ops@gogocash.co")).toHaveLength(20);
    expect(within(table).getAllByText("28/09/2026")).toHaveLength(20);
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
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      await screen.findByText(
        "Undone: 1 link put back. 1 link stayed in Shopee because the brand it came from was deleted. The brand was kept for the link that stayed.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/had moved since/)).toBeNull();
  });

  it("given an undo refused > then the server's words show", async () => {
    mocks.listBrandGroupings.mockResolvedValue({ data: [RECORD] });
    mocks.undoBrandGrouping.mockRejectedValue(
      new Error("This grouping was already undone."),
    );
    renderPage();

    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));

    expect(
      await screen.findByText("This grouping was already undone."),
    ).toBeInTheDocument();
  });
});

describe("GroupLinksPage: parity with BrandGroupingClient", () => {
  it("given an admin with some markets > then the country tabs are only those, with no Worldwide", async () => {
    mocks.permissions.countrySet = ["TH", "MY"];
    renderPage();

    // The tool's country is a choice on this page, not a navigation landmark
    // (#5812 review L5).
    expect(screen.queryByRole("navigation", { name: "Country" })).toBeNull();
    const tabs = screen.getByRole("group", { name: "Country" });
    expect(
      within(tabs)
        .getAllByRole("button")
        .map((tab) => tab.textContent),
    ).toEqual(["Thailand", "Malaysia"]);
    expect(
      within(tabs).getByRole("button", { name: "Thailand" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(tabs).getByRole("button", { name: "Thailand" }),
    ).not.toHaveAttribute("aria-current");
    await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ });
  });

  it("given an admin with every market > then six country tabs and still no Worldwide", async () => {
    renderPage();

    const tabs = screen.getByRole("group", { name: "Country" });
    expect(
      within(tabs)
        .getAllByRole("button")
        .map((tab) => tab.textContent),
    ).toEqual([
      "Thailand",
      "Singapore",
      "Malaysia",
      "Indonesia",
      "Philippines",
      "Vietnam",
    ]);
    await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ });
  });

  it("given a preview > then changing country clears the picks and the preview", async () => {
    await chooseTwoAndPreview();
    await screen.findByRole("region", { name: "What customers will see" });

    await userEvent.click(screen.getByRole("button", { name: "Malaysia" }));

    expect(
      screen.queryByRole("region", { name: "What customers will see" }),
    ).toBeNull();
    expect(screen.getByText("0 links chosen")).toBeInTheDocument();
    expect(screen.getByLabelText("Group into")).toHaveValue("");
    await waitFor(() =>
      expect(mocks.getBrandPages).toHaveBeenLastCalledWith({
        country: "MY",
        limit: 100,
      }),
    );
    await waitFor(() =>
      expect(mocks.listBrandGroupings).toHaveBeenLastCalledWith("MY"),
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
    renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: "Malaysia" }),
    );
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

  it("given this country's list is not complete > then no brand is labelled as having no links here", async () => {
    mocks.getBrandPages.mockResolvedValue({ ...LIST, total: 150 });
    renderPage();

    await screen.findByRole("checkbox", { name: /Shopee TH - CPS/ });
    await waitFor(() =>
      expect(optionLabels(screen.getByLabelText("Group into"))).toEqual([
        "A new brand",
        "Lazada",
        "Shopee",
      ]),
    );
  });

  it("given a brand from another market is chosen > then a new search keeps it chosen", async () => {
    mocks.listCanonicalBrands.mockImplementation(
      ({ search }: { search?: string }) =>
        Promise.resolve(
          search ? { ...ALL_BRANDS, data: [], total: 0 } : ALL_BRANDS,
        ),
    );
    renderPage();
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
    renderPage();

    expect(
      await screen.findByText(
        "Brands from other countries could not be loaded.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Lazada" })).toBeInTheDocument();
  });

  it("given a new brand name > then it is at most 80 characters", async () => {
    renderPage();
    const name = screen.getByLabelText("New brand name");
    expect(name).toHaveAttribute("maxLength", "80");

    await userEvent.type(name, "x".repeat(85));
    expect((name as HTMLInputElement).value).toHaveLength(80);
  });

  it("given no link or no target > then Preview stays off", async () => {
    renderPage();
    const previewButton = screen.getByRole("button", { name: "Preview" });
    expect(previewButton).toBeDisabled();

    const link = await screen.findByRole("checkbox", {
      name: /Shopee TH - CPS/,
    });
    await userEvent.click(link);
    // A new brand with no name yet is no target.
    expect(previewButton).toBeDisabled();
    expect(screen.getByText("1 link chosen")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("New brand name"), "  ");
    expect(previewButton).toBeDisabled();
    await userEvent.type(screen.getByLabelText("New brand name"), "Shopee");
    expect(previewButton).toBeEnabled();

    await userEvent.click(link);
    expect(previewButton).toBeDisabled();

    await userEvent.click(link);
    await userEvent.selectOptions(
      screen.getByLabelText("Group into"),
      screen.getByRole("option", { name: "Lazada" }),
    );
    expect(previewButton).toBeEnabled();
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

  it("given the link a logo was picked from is no longer chosen > then the next preview does not send that logo", async () => {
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

    await userEvent.click(
      screen.getByRole("checkbox", { name: /Shopee TH \(KOL\) - CPS/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Preview" }));

    await waitFor(() =>
      expect(mocks.previewBrandGrouping).toHaveBeenLastCalledWith({
        country: "TH",
        offer_ids: ["o-cps"],
        brand_name: "Shopee",
      }),
    );
  });

  it("given a preview fails > then the server's words show and nothing is previewed", async () => {
    mocks.previewBrandGrouping.mockRejectedValue(
      new Error("Pick links from one country."),
    );
    await chooseTwoAndPreview();

    expect(
      await screen.findByText("Pick links from one country."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "What customers will see" }),
    ).toBeNull();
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
      renderPage();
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
      renderPage();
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
        await screen.findByText("Move from Shopee Mall"),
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
        screen.getByText("Shopee Mall: 1 link moves out, 1 link stays"),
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

    it("given an applied move > then the result line and the list say how many links moved from other brands", async () => {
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
});

describe("GroupLinksPage: Apply never groups twice", () => {
  it("given Apply > then it sends the previewed choice with one request id and the preview's plan hash", async () => {
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );

    await waitFor(() => expect(mocks.applyBrandGrouping).toHaveBeenCalled());
    const [input, requestId, planHash] = mocks.applyBrandGrouping.mock.calls[0];
    expect(input).toEqual({
      country: "TH",
      offer_ids: ["o-cps", "o-kol"],
      brand_name: "Shopee",
    });
    expect(requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(planHash).toBe("a".repeat(64));
  });

  it("given Apply fails with no words from the server > then it says to press Apply again, and Apply again sends the same request id and plan hash", async () => {
    mocks.applyBrandGrouping
      .mockRejectedValueOnce({})
      .mockResolvedValue({ grouping: RECORD });
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );

    expect(await screen.findByText(APPLY_FALLBACK)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Apply grouping" }),
    );

    await waitFor(() =>
      expect(mocks.applyBrandGrouping).toHaveBeenCalledTimes(2),
    );
    const [first, second] = mocks.applyBrandGrouping.mock.calls;
    expect(second[0]).toEqual(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe("a".repeat(64));
    expect(
      await screen.findByText("Grouped 2 links into Shopee."),
    ).toBeInTheDocument();
  });

  it("given a new preview of another choice > then Apply sends a new request id and that preview's plan hash", async () => {
    mocks.previewBrandGrouping
      .mockResolvedValueOnce(PREVIEW)
      .mockResolvedValue({
        ...PREVIEW,
        brand: { ...PREVIEW.brand, logo_offer_id: "o-kol" },
        plan_hash: "b".repeat(64),
      });
    mocks.applyBrandGrouping.mockRejectedValueOnce({});
    await chooseTwoAndPreview();
    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );
    await screen.findByText(APPLY_FALLBACK);

    await userEvent.click(
      screen.getByRole("radio", { name: "Logo from Shopee TH (KOL) - CPS" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("radio", { name: "Logo from Shopee TH (KOL) - CPS" }),
      ).toBeChecked(),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Apply grouping" }),
    );

    await waitFor(() =>
      expect(mocks.applyBrandGrouping).toHaveBeenCalledTimes(2),
    );
    const [first, second] = mocks.applyBrandGrouping.mock.calls;
    expect(second[0]).toEqual({ ...first[0], logo_offer_id: "o-kol" });
    expect(second[1]).not.toBe(first[1]);
    expect(second[2]).toBe("b".repeat(64));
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

  it("given Apply succeeds > then the history and links are read again, and a brand page cached earlier is not shown stale", async () => {
    const { client } = await chooseTwoAndPreview();
    const cachedBrandPage = ["brand-pages", "page", "b-shopee", "TH"];
    client.setQueryData(cachedBrandPage, { brand: { _id: "b-shopee" } });
    const historyReads = mocks.listBrandGroupings.mock.calls.length;
    const linkReads = mocks.getBrandPages.mock.calls.length;

    await userEvent.click(
      await screen.findByRole("button", { name: "Apply grouping" }),
    );
    await screen.findByText("Grouped 2 links into Shopee.");

    await waitFor(() =>
      expect(mocks.listBrandGroupings.mock.calls.length).toBeGreaterThan(
        historyReads,
      ),
    );
    expect(mocks.getBrandPages.mock.calls.length).toBeGreaterThan(linkReads);
    expect(client.getQueryData(cachedBrandPage)).toBeUndefined();
  });
});

describe("GroupLinksPage Recent groupings below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each grouping as a card named for its brand, links and time, with who, and Undo or Undone", async () => {
    // Local noon, so the day reads the same in every zone; the time line is
    // the viewer's own zone, so the names are built with the same formatter.
    const times = [new Date(2026, 8, 28, 12, 0), new Date(2026, 8, 27, 12, 0)];
    const records = (["applied", "undone"] as const).map((status, index) => ({
      ...RECORD,
      _id: `g-${index}`,
      status,
      applied_at: times[index].toISOString(),
    }));
    mocks.listBrandGroupings.mockResolvedValue({ data: records });
    renderPage();
    await screen.findByRole("list", { name: "Recent groupings in Thailand" });
    const names = times.map(
      (time) => `Shopee · 2 links, ${formatDateTimeLine(time)}`,
    );
    const cards = expectCards("Recent groupings in Thailand", names[0]);
    expect(cards).toHaveLength(2);
    expect(within(cards[1]).getByRole("heading").textContent).toBe(names[1]);
    // The grouping column says only what the name says: no More details.
    expectCardParts(cards[0], {
      facts: ["Date", "Applied by"],
      folded: [],
      action: "Undo",
    });
    expectCardParts(cards[1], { facts: ["Date", "Applied by"], folded: [] });
    expect(within(cards[0]).getByText("ops@gogocash.co")).toBeInTheDocument();
    expect(
      within(cards[0]).getByRole("button", { name: "Undo" }),
    ).toBeEnabled();
    expect(within(cards[1]).getByText("Undone")).toBeInTheDocument();
    expect(within(cards[1]).queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("given two groupings with one brand, link count and time > then their cards still have different names", async () => {
    const records = ["applied", "applied"].map((status, index) => ({
      ...RECORD,
      _id: `g-${index}`,
      status: status as "applied",
    }));
    mocks.listBrandGroupings.mockResolvedValue({ data: records });
    renderPage();
    await screen.findByRole("list", { name: "Recent groupings in Thailand" });
    const cards = expectCards(
      "Recent groupings in Thailand",
      /^Shopee · 2 links, .+ \(1\)$/,
    );
    expect(within(cards[1]).getByRole("heading").textContent).toMatch(
      /^Shopee · 2 links, .+ \(2\)$/,
    );
  });
});
