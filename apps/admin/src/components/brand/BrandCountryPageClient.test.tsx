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

import type {
  BrandPageView,
  LinkSuggestionCandidate,
} from "@/types/brandPages";

const mocks = vi.hoisted(() => ({
  getBrandPage: vi.fn(),
  updateBrandPageInfo: vi.fn(),
  setBrandMainLink: vi.fn(),
  uploadBrandMedia: vi.fn(),
  getBrandDeleteWarnings: vi.fn(),
  getShopLinks: vi.fn(),
  fetcher: vi.fn(),
  replace: vi.fn(),
  canManageBrands: true,
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    updateBrandPageInfo: mocks.updateBrandPageInfo,
    setBrandMainLink: mocks.setBrandMainLink,
    uploadBrandMedia: mocks.uploadBrandMedia,
    getBrandDeleteWarnings: mocks.getBrandDeleteWarnings,
    getShopLinks: mocks.getShopLinks,
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    can: (permission: string) =>
      permission === "brands:manage" && mocks.canManageBrands,
  }),
}));

vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace }),
  usePathname: () => "/brands/brand/b-shopee/TH",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/components/offer/OffersManagementTabs", () => ({
  default: () => null,
}));

import BrandCountryPageClient from "./BrandCountryPageClient";

const TAGS = {
  brand_category_enabled: true,
  brand_category_label: "Marketplace",
  extra_cashback_tag: false,
  grab_coupon_tag: true,
  expire_in_days_enabled: false,
  expire_in_days: null,
};

const CPS = {
  offer_id: "o-cps",
  name: "Shopee TH - CPS",
  partner: "Involve Asia",
  source: "involve",
  state: "live" as const,
  highest_rate: 0.29,
  total_approval_days: 105,
  approval_is_default: false,
  is_main: true,
  is_worldwide: false,
  countries: ["TH"],
  main_in: ["TH"],
};

const SHOPEE: BrandPageView = {
  brand: { _id: "b-shopee", name: "Shopee" },
  view: "TH",
  tabs: [
    { code: "ALL", count: 3 },
    { code: "TH", count: 2 },
    { code: "SG", count: 1 },
  ],
  countries: ["TH", "SG"],
  link_total: 3,
  media: { logo: "", cover: "", logo_is_brand: false, cover_is_brand: false },
  info: {
    name: "Shopee",
    category: "Marketplace",
    offer_display_tags: TAGS,
    top_brands: true,
    platform: true,
  },
  programmes: [
    CPS,
    {
      ...CPS,
      offer_id: "o-kol",
      name: "Shopee TH (KOL) - CPS",
      state: "inactive",
      highest_rate: 18.13,
      is_main: false,
      main_in: [],
    },
  ],
  main_link: {
    offer_id: "o-cps",
    set_by: "ops@gogocash.co",
    set_at: null,
    picked_on: "country",
  },
  customer_rate: 0.29,
  countries_without_main: [],
};

const LAZADA: BrandPageView = {
  ...SHOPEE,
  brand: { _id: "b-lazada", name: "Lazada" },
  tabs: [
    { code: "ALL", count: 2 },
    { code: "TH", count: 2 },
  ],
  countries: ["TH"],
  link_total: 2,
  info: { ...SHOPEE.info, name: "Lazada", top_brands: false },
  programmes: [
    {
      ...CPS,
      offer_id: "o-cps-l",
      name: "Lazada - CPS",
      partner: "Manual link",
      is_main: false,
      main_in: [],
      highest_rate: 1.12,
      total_approval_days: 90,
    },
    {
      ...CPS,
      offer_id: "o-talent",
      name: "Lazada Talent (TH)",
      is_main: false,
      main_in: [],
      highest_rate: 1.12,
      total_approval_days: 75,
    },
  ],
  main_link: null,
  customer_rate: null,
  countries_without_main: ["TH"],
};

const SHOPEE_ALL: BrandPageView = {
  ...SHOPEE,
  view: "ALL",
  programmes: [
    { ...CPS, is_main: false },
    {
      ...CPS,
      offer_id: "o-ww",
      name: "Shopee Global",
      is_worldwide: true,
      countries: [],
      is_main: false,
      main_in: ["SG"],
    },
  ],
  main_link: null,
  customer_rate: null,
};

function renderPage(
  brandId = "b-shopee",
  country = "TH",
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(BrandCountryPageClient, { brandId, country }),
    ),
  );
}

const programmeRow = async (name: string) =>
  (
    await screen.findByText(name, { selector: "[data-programme-name]" })
  ).closest("[data-programme]") as HTMLElement;

const headerCard = async () =>
  within(
    (await screen.findByRole("heading", { name: "Shopee", level: 3 })).closest(
      "section",
    ) as HTMLElement,
  );

const brandInfoCard = async () =>
  within(
    (await screen.findByRole("heading", { name: "Brand info" })).closest(
      "section",
    ) as HTMLElement,
  );

describe("BrandCountryPageClient", () => {
  beforeEach(() => {
    mocks.getBrandPage.mockReset().mockResolvedValue(SHOPEE);
    mocks.updateBrandPageInfo.mockReset().mockResolvedValue(SHOPEE);
    mocks.setBrandMainLink.mockReset();
    mocks.getShopLinks.mockReset().mockResolvedValue({
      data: [],
      total: 0,
      on: 0,
      page: 1,
      limit: 1,
      totalPages: 1,
    });
    mocks.uploadBrandMedia.mockReset().mockResolvedValue(undefined);
    mocks.getBrandDeleteWarnings.mockReset().mockResolvedValue({
      warnings: [],
    });
    mocks.canManageBrands = true;
    mocks.apiRole = "superadmin";
    mocks.replace.mockReset();
    mocks.fetcher.mockReset().mockResolvedValue([
      { _id: "c1", name: "Marketplace" },
      { _id: "c2", name: "Fashion" },
    ]);
  });

  afterEach(() => cleanup());

  it("given Shopee opened from Thailand > then one Shopee page shows, on the TH tab, with a tab for every country", async () => {
    renderPage();

    expect(
      (await screen.findAllByRole("heading", { name: "Shopee" })).length,
    ).toBeGreaterThan(0);
    expect(mocks.getBrandPage).toHaveBeenCalledWith("b-shopee", "TH");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "All3",
      "TH2",
      "SG1",
    ]);
    expect(screen.getByRole("tab", { name: /TH/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("given another country tab is clicked > then that country's view opens", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole("tab", { name: /SG/ }));

    expect(mocks.replace).toHaveBeenCalledWith("/brands/brand/b-shopee/SG", {
      scroll: false,
    });
  });

  it("given the TH tab > then it says what Thailand customers see, from TH's main link", async () => {
    renderPage();

    expect(
      await screen.findByText("Thailand customers see 0.29%"),
    ).toBeInTheDocument();
  });

  it("given a main link > then it is first, marked for its country, and the row shows partner, rate, approval and countries", async () => {
    renderPage();
    const main = within(await programmeRow("Shopee TH - CPS"));
    const rows = screen
      .getAllByText(/.+/, { selector: "[data-programme-name]" })
      .map((n) => n.textContent);

    expect(rows).toEqual(["Shopee TH - CPS", "Shopee TH (KOL) - CPS"]);
    expect(main.getByText("Main link · TH")).toBeInTheDocument();
    expect(main.getByText("Involve Asia")).toBeInTheDocument();
    expect(main.getByText("0.29%")).toBeInTheDocument();
    expect(main.getByText("105 days")).toBeInTheDocument();
    expect(main.getByText("TH")).toBeInTheDocument();
    expect(main.getByRole("link", { name: /Open programme/ })).toHaveAttribute(
      "href",
      "/brands/o-cps?country=TH",
    );
  });

  it("given an inactive programme > then it says so and can never become the main link", async () => {
    renderPage();
    const kol = within(await programmeRow("Shopee TH (KOL) - CPS"));

    expect(kol.getByText("Inactive")).toBeInTheDocument();
    expect(kol.queryByRole("button", { name: /Make main link/ })).toBeNull();
  });

  it("given two live links in TH and no choice yet > then admin is asked to pick for TH, and picking saves it for TH", async () => {
    mocks.getBrandPage.mockResolvedValue(LAZADA);
    mocks.setBrandMainLink.mockResolvedValue({
      ...LAZADA,
      programmes: [
        { ...LAZADA.programmes[1], is_main: true, main_in: ["TH"] },
        LAZADA.programmes[0],
      ],
      main_link: {
        offer_id: "o-talent",
        set_by: "ops",
        set_at: null,
        picked_on: "country",
      },
      countries_without_main: [],
    });
    renderPage("b-lazada");

    expect(
      await screen.findByText(/No main link for TH yet/),
    ).toBeInTheDocument();
    await userEvent.click(
      within(await programmeRow("Lazada Talent (TH)")).getByRole("button", {
        name: /Make main link/,
      }),
    );

    expect(mocks.setBrandMainLink).toHaveBeenCalledWith(
      "b-lazada",
      "TH",
      "o-talent",
    );
    await waitFor(() =>
      expect(screen.queryByText(/No main link for TH yet/)).toBeNull(),
    );
  });

  it("given the All tab > then picking a main link sets it for every country that link works in", async () => {
    mocks.getBrandPage.mockResolvedValue(SHOPEE_ALL);
    mocks.setBrandMainLink.mockResolvedValue(SHOPEE_ALL);
    renderPage("b-shopee", "ALL");

    const ww = within(await programmeRow("Shopee Global"));
    expect(ww.getByText("Worldwide")).toBeInTheDocument();
    expect(ww.getByText("Main in SG")).toBeInTheDocument();
    await userEvent.click(
      within(await programmeRow("Shopee TH - CPS")).getByRole("button", {
        name: /Make main link/,
      }),
    );

    expect(mocks.setBrandMainLink).toHaveBeenCalledWith(
      "b-shopee",
      "ALL",
      "o-cps",
    );
  });

  it("given brand info > then it shows the brand-wide name, category, tags and switches, without a per-country rate", async () => {
    renderPage();
    const card = await brandInfoCard();

    expect(card.getByText("Shopee")).toBeInTheDocument();
    expect(card.getAllByText("Marketplace").length).toBeGreaterThan(0);
    expect(card.getByText("Grab Coupon")).toBeInTheDocument();
    expect(card.getByText(/every link, in every country/)).toBeInTheDocument();
    expect(card.queryByText("0.29%")).toBeNull();
    expect(card.getByRole("switch", { name: "Top Brands" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("given an edited name and platform switch > then saving sends the name, platform and tags for every link, but not Top Brands (unchanged)", async () => {
    renderPage();
    const card = await brandInfoCard();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    const name = card.getByRole("textbox", { name: "Name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Shopee Thailand");
    await userEvent.click(card.getByRole("switch", { name: "Platform brand" }));
    await userEvent.click(card.getByRole("button", { name: "Save changes" }));

    expect(mocks.updateBrandPageInfo).toHaveBeenCalledWith("b-shopee", "TH", {
      name: "Shopee Thailand",
      platform: false,
      offer_display_tags: TAGS,
    });
  });

  it("given Edit with nothing changed > then saving closes the editor without sending anything", async () => {
    renderPage();
    const card = await brandInfoCard();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.click(card.getByRole("button", { name: "Save changes" }));

    expect(mocks.updateBrandPageInfo).not.toHaveBeenCalled();
    expect(card.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("given brand info is saved > then the other tabs and the programme pages load fresh", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(["brand-pages", "page", "b-shopee", "ALL"], SHOPEE_ALL);
    client.setQueryData(["getOffersDetailData", "o-cps"], { _id: "o-cps" });
    renderPage("b-shopee", "TH", client);
    const card = await brandInfoCard();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.click(card.getByRole("switch", { name: "Platform brand" }));
    await userEvent.click(card.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(
        client.getQueryState(["brand-pages", "page", "b-shopee", "ALL"])
          ?.isInvalidated,
      ).toBe(true),
    );
    const offerState = client.getQueryState(["getOffersDetailData", "o-cps"]);
    expect(offerState === undefined || offerState.isInvalidated).toBe(true);
  });

  it("given the save is refused > then the reason is shown on the card", async () => {
    mocks.updateBrandPageInfo.mockRejectedValue({
      response: { data: { message: "Choose a main link first." } },
    });
    renderPage();
    const card = await brandInfoCard();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.click(card.getByRole("switch", { name: "Platform brand" }));
    await userEvent.click(card.getByRole("button", { name: "Save changes" }));

    expect(
      await card.findByText("Choose a main link first."),
    ).toBeInTheDocument();
  });

  it("given the API client refuses the save with its own Error > then the server's reason is shown, not a generic line", async () => {
    // apiClient.request throws an Error carrying the server message and
    // status, not an axios-shaped `response`.
    mocks.updateBrandPageInfo.mockRejectedValue(
      Object.assign(
        new Error(
          "Choose a main link first. Top Brands shows the brand through its main link.",
        ),
        { status: 409 },
      ),
    );
    renderPage();
    const card = await brandInfoCard();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    await userEvent.click(card.getByRole("switch", { name: "Platform brand" }));
    await userEvent.click(card.getByRole("button", { name: "Save changes" }));

    expect(
      await card.findByText(
        "Choose a main link first. Top Brands shows the brand through its main link.",
      ),
    ).toBeInTheDocument();
  });

  it("given an admin who manages brands > then the header has an Edit that opens the Logo and Cover boxes", async () => {
    renderPage();
    const header = await headerCard();
    await userEvent.click(
      header.getByRole("button", { name: "Edit logo and cover" }),
    );

    expect(header.getByLabelText("Logo")).toHaveAttribute("type", "file");
    expect(header.getByLabelText("Cover")).toHaveAttribute("type", "file");
    expect(header.getByText(/Wide 1,200 × 410 ratio/)).toBeInTheDocument();
  });

  it("given a new cover is saved > then it is saved once for the whole brand, and every view of the brand loads fresh", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(["brand-pages", "page", "b-shopee", "ALL"], SHOPEE_ALL);
    client.setQueryData(["getOffersDetailData", "o-cps"], { _id: "o-cps" });
    renderPage("b-shopee", "TH", client);
    const header = await headerCard();
    await userEvent.click(
      header.getByRole("button", { name: "Edit logo and cover" }),
    );
    const cover = new File(["x"], "cover.webp", { type: "image/webp" });
    await userEvent.upload(header.getByLabelText("Cover"), cover);
    await userEvent.click(header.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.uploadBrandMedia).toHaveBeenCalledWith("b-shopee", {
        logo: null,
        banner: cover,
      }),
    );
    await waitFor(() =>
      expect(
        client.getQueryState(["brand-pages", "page", "b-shopee", "ALL"])
          ?.isInvalidated,
      ).toBe(true),
    );
    const offerState = client.getQueryState(["getOffersDetailData", "o-cps"]);
    expect(offerState === undefined || offerState.isInvalidated).toBe(true);
  });

  it("given image storage is not available > then the header says nothing was saved, in plain words", async () => {
    mocks.uploadBrandMedia.mockRejectedValue({
      message: "Media storage is temporarily unavailable",
      status: 503,
    });
    renderPage();
    const header = await headerCard();
    await userEvent.click(
      header.getByRole("button", { name: "Edit logo and cover" }),
    );
    await userEvent.upload(
      header.getByLabelText("Logo"),
      new File(["x"], "logo.png", { type: "image/png" }),
    );
    await userEvent.click(header.getByRole("button", { name: "Save changes" }));

    expect(
      await header.findByText(/Images can't be saved right now/),
    ).toBeInTheDocument();
  });

  // #2876: a country admin may change the brand-wide logo of a worldwide
  // brand, not its cover. The API says what this admin may change.
  it("given a country admin on a worldwide brand > then the header Edit opens only the Logo box", async () => {
    mocks.getBrandPage.mockResolvedValue({
      ...SHOPEE,
      media_edit: { logo: true, cover: false },
    });
    renderPage();
    const header = await headerCard();
    await userEvent.click(header.getByRole("button", { name: "Edit logo" }));

    expect(header.getByLabelText("Logo")).toHaveAttribute("type", "file");
    expect(header.queryByLabelText("Cover")).toBeNull();
    expect(
      header.getByText(/Only HQ or a region lead can change the cover/),
    ).toBeInTheDocument();
  });

  it("given the API says this admin may change no brand media > then there is no Edit on the header", async () => {
    mocks.getBrandPage.mockResolvedValue({
      ...SHOPEE,
      media_edit: { logo: false, cover: false },
    });
    renderPage();
    const header = await headerCard();

    expect(header.queryByRole("button", { name: /^Edit logo/ })).toBeNull();
  });

  it("given an admin who cannot manage brands > then there is no Edit on the header", async () => {
    mocks.canManageBrands = false;
    renderPage();
    const header = await headerCard();

    expect(
      header.queryByRole("button", { name: "Edit logo and cover" }),
    ).toBeNull();
  });

  it("given the brand has its own cover > then the header says so", async () => {
    mocks.getBrandPage.mockResolvedValue({
      ...SHOPEE,
      media: { ...SHOPEE.media, cover_is_brand: true },
    });
    renderPage();
    const header = await headerCard();

    expect(header.getByText(/the brand's own cover/)).toBeInTheDocument();
    expect(header.queryByText(/next round/)).toBeNull();
  });

  it("given a Shopee page > shows the shops line for this brand and country with a link to the Shops page", async () => {
    mocks.getShopLinks.mockResolvedValue({
      data: [],
      total: 12,
      on: 5,
      page: 1,
      limit: 1,
      totalPages: 12,
    });
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Shops inside Shopee" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Shops inside: 12 · 5 on"),
    ).toBeInTheDocument();
    expect(mocks.getShopLinks).toHaveBeenCalledWith({
      marketplace: "shopee",
      country: "TH",
      limit: 1,
    });
    expect(
      screen.getByRole("link", { name: "View all shops →" }),
    ).toHaveAttribute("href", "/shops?marketplace=shopee&country=TH");
  });

  it("given a brand that is not Shopee or Lazada > shows no shops line", async () => {
    mocks.getBrandPage.mockResolvedValue({
      ...SHOPEE,
      brand: { _id: "b-agoda", name: "Agoda" },
      info: { ...SHOPEE.info, name: "Agoda" },
    });
    renderPage();

    await screen.findByRole("heading", { name: "Brand info" });
    expect(screen.queryByText(/Shops inside/)).toBeNull();
    expect(mocks.getShopLinks).not.toHaveBeenCalled();
  });

  it("given Delete brand… > then it asks the API what deleting this brand would cost and shows it before the delete (#2875)", async () => {
    const warning =
      "Grouping into Shopee Mall (TH) moved 1 link out of this brand. If you delete this brand, undoing that grouping leaves that link in Shopee Mall, so this brand cannot be put back exactly.";
    mocks.getBrandDeleteWarnings.mockResolvedValue({ warnings: [warning] });
    renderPage();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete brand…" }),
    );

    expect(await screen.findByText(warning)).toBeInTheDocument();
    expect(mocks.getBrandDeleteWarnings).toHaveBeenCalledWith("b-shopee");
  });

  // #2890 slice 2: PATCH /admin/brand-pages/:brandId/:country and PUT
  // .../main-link are Super Admin only on the API, so only a Super Admin sees
  // Brand info Edit and "Make main link".
  // #4487 leftover: include admin and a custom role id (ops_lead). Treating
  // either as Super Admin still passed the old lists. Pin the Super Admin
  // wording of the two notes.
  describe("who may change the brand page (#2890)", () => {
    it.each([
      ["approver"],
      ["support"],
      ["viewer"],
      ["admin"],
      ["ops_lead"],
      [undefined],
    ])(
      "given the %s role > then Brand info has no Edit and says only a Super Admin can change it",
      async (role) => {
        mocks.apiRole = role;
        renderPage();
        const card = await brandInfoCard();

        expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
        expect(
          card.getByText("Only a Super Admin can change brand info."),
        ).toBeInTheDocument();
        expect(mocks.updateBrandPageInfo).not.toHaveBeenCalled();
      },
    );

    it.each([
      ["approver"],
      ["support"],
      ["viewer"],
      ["admin"],
      ["ops_lead"],
      [undefined],
    ])(
      "given the %s role > then no programme offers Make main link, and the note says only a Super Admin can pick one",
      async (role) => {
        mocks.apiRole = role;
        mocks.getBrandPage.mockResolvedValue(LAZADA);
        renderPage("b-lazada");

        expect(
          await screen.findByText(
            /No main link for TH yet\. Only a Super Admin can pick one\./,
          ),
        ).toBeInTheDocument();
        await programmeRow("Lazada Talent (TH)");
        expect(
          screen.queryAllByRole("button", { name: /Make main link/ }),
        ).toHaveLength(0);
      },
    );

    it.each([["superadmin"], ["super_admin"]])(
      "PIN: given the %s role > then Brand info offers Edit and a live programme offers Make main link",
      async (role) => {
        mocks.apiRole = role;
        mocks.getBrandPage.mockResolvedValue(LAZADA);
        renderPage("b-lazada");

        const card = await brandInfoCard();
        expect(card.getByRole("button", { name: "Edit" })).toBeInTheDocument();
        expect(
          within(await programmeRow("Lazada Talent (TH)")).getByRole("button", {
            name: /Make main link/,
          }),
        ).toBeInTheDocument();
      },
    );

    // #2890 slice 3: the API says what this admin's markets let them save
    // (`can_edit_info`, and `can_make_main` per programme), by the saves' own
    // checks, so a Super Admin limited to a country or region sees no Edit
    // or Make main link that the API would refuse with 403. The role gate
    // stays, and an API without the fields leaves the role gate alone.
    it("given a Super Admin whose markets do not cover every link of the brand (can_edit_info false) > then Brand info has no Edit and says to ask head office", async () => {
      mocks.getBrandPage.mockResolvedValue({ ...SHOPEE, can_edit_info: false });
      renderPage();
      const card = await brandInfoCard();

      expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(
        card.getByText(
          "This brand also has links outside your markets, so ask head office to change its brand info.",
        ),
      ).toBeInTheDocument();
      expect(
        card.queryByText("Only a Super Admin can change brand info."),
      ).toBeNull();
    });

    it("given a programme this admin's markets cannot make the main link (can_make_main false) > then only that row loses Make main link", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        programmes: [
          { ...LAZADA.programmes[0], can_make_main: false },
          { ...LAZADA.programmes[1], can_make_main: true },
        ],
      });
      renderPage("b-lazada");

      expect(
        within(await programmeRow("Lazada - CPS")).queryByRole("button", {
          name: /Make main link/,
        }),
      ).toBeNull();
      expect(
        within(await programmeRow("Lazada Talent (TH)")).getByRole("button", {
          name: /Make main link/,
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /No main link for TH yet\. Pick one with “Make main link”\./,
        ),
      ).toBeInTheDocument();
    });

    it("given no live programme this admin's markets can make the main link > then no row offers it, and the note says to ask head office", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        programmes: LAZADA.programmes.map((p) => ({
          ...p,
          can_make_main: false,
        })),
      });
      renderPage("b-lazada");

      expect(
        await screen.findByText(
          "No main link for TH yet. Picking one would change links outside your markets, so ask head office to pick it. Until then the app keeps showing each link as its own card, like today.",
        ),
      ).toBeInTheDocument();
      await programmeRow("Lazada Talent (TH)");
      expect(
        screen.queryAllByRole("button", { name: /Make main link/ }),
      ).toHaveLength(0);
    });

    it("PIN: given can_edit_info and can_make_main true but the admin role > then there is still no Edit or Make main link (the role gate stays)", async () => {
      mocks.apiRole = "admin";
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        can_edit_info: true,
        programmes: LAZADA.programmes.map((p) => ({
          ...p,
          can_make_main: true,
        })),
      });
      renderPage("b-lazada");
      const card = await brandInfoCard();

      expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(
        card.getByText("Only a Super Admin can change brand info."),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          /No main link for TH yet\. Only a Super Admin can pick one\./,
        ),
      ).toBeInTheDocument();
      await programmeRow("Lazada Talent (TH)");
      expect(
        screen.queryAllByRole("button", { name: /Make main link/ }),
      ).toHaveLength(0);
    });

    it("PIN: given an older API with no can_edit_info or can_make_main > then a Super Admin keeps Edit and Make main link on every live programme (the role gate alone, as before)", async () => {
      mocks.getBrandPage.mockResolvedValue(LAZADA);
      renderPage("b-lazada");
      const card = await brandInfoCard();

      expect(LAZADA).not.toHaveProperty("can_edit_info");
      expect(LAZADA.programmes.some((p) => "can_make_main" in p)).toBe(false);
      expect(card.getByRole("button", { name: "Edit" })).toBeInTheDocument();
      for (const name of ["Lazada - CPS", "Lazada Talent (TH)"]) {
        expect(
          within(await programmeRow(name)).getByRole("button", {
            name: /Make main link/,
          }),
        ).toBeInTheDocument();
      }
    });

    // #6002 review M3: the API's flags ignore the role and the programme's
    // state, so the page's notes must check both.
    it("PIN: given can_edit_info false and the support role > then Brand info says only a Super Admin can change it, not the markets note", async () => {
      mocks.apiRole = "support";
      mocks.getBrandPage.mockResolvedValue({ ...SHOPEE, can_edit_info: false });
      renderPage();
      const card = await brandInfoCard();

      expect(card.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(
        card.getByText("Only a Super Admin can change brand info."),
      ).toBeInTheDocument();
      expect(card.queryByText(/outside your markets/)).toBeNull();
    });

    it("PIN: given the live programmes outside this admin's markets and an inactive one inside them > then the note still says to ask head office (only live programmes count)", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        programmes: [
          ...LAZADA.programmes.map((p) => ({ ...p, can_make_main: false })),
          {
            ...LAZADA.programmes[0],
            offer_id: "o-old",
            name: "Lazada TH (old) - CPS",
            state: "inactive",
            can_make_main: true,
          },
        ],
      });
      renderPage("b-lazada");

      expect(
        await screen.findByText(
          "No main link for TH yet. Picking one would change links outside your markets, so ask head office to pick it. Until then the app keeps showing each link as its own card, like today.",
        ),
      ).toBeInTheDocument();
      await programmeRow("Lazada TH (old) - CPS");
      expect(
        screen.queryAllByRole("button", { name: /Make main link/ }),
      ).toHaveLength(0);
    });
  });

  describe("suggested main link (#2879)", () => {
    const candidate = (
      over: Partial<LinkSuggestionCandidate>,
    ): LinkSuggestionCandidate => ({
      offer_id: "o-talent",
      name: "Lazada Talent (TH)",
      partner: "Involve Asia",
      source: "involve",
      rate: 1.12,
      total_approval_days: 75,
      approval_is_default: false,
      eligible: true,
      excluded_reason: null,
      warnings: [],
      last_rate_check: {
        state: "succeeded",
        error: null,
        last_success_at: "2026-09-28T05:00:00.000Z",
      },
      recent_tap_failures: 0,
      last_tap_failure_at: null,
      ...over,
    });

    const LAZADA_SUGGESTED: BrandPageView = {
      ...LAZADA,
      link_suggestions: [
        {
          country: "TH",
          suggested_offer_id: "o-talent",
          current_main_offer_id: null,
          matches_main: false,
          reason: "close_call_shorter_approval",
          rates_comparable: true,
          candidates: [
            candidate({}),
            candidate({
              offer_id: "o-cps-l",
              name: "Lazada - CPS",
              partner: "Manual link",
              source: "manual",
              total_approval_days: 90,
              warnings: ["rate_check_failed", "recent_tap_failures"],
              last_rate_check: {
                state: "failed",
                error: "provider_request_failed",
                last_success_at: null,
              },
              recent_tap_failures: 3,
            }),
            candidate({
              offer_id: "o-kol",
              name: "Lazada KOL",
              rate: 9.5,
              eligible: false,
              excluded_reason: "not_live",
            }),
          ],
        },
      ],
    };

    const LAZADA_NOT_COMPARABLE: BrandPageView = {
      ...LAZADA,
      link_suggestions: [
        {
          country: "TH",
          suggested_offer_id: null,
          current_main_offer_id: null,
          matches_main: false,
          reason: "rates_not_comparable",
          rates_comparable: false,
          candidates: [
            candidate({
              offer_id: "o-cps-l",
              name: "Lazada - CPS",
              partner: "AccessTrade",
              source: "accesstrade",
              rate: 2.4,
            }),
            candidate({}),
          ],
        },
      ],
    };

    const suggestionPanel = async () =>
      within(
        (
          await screen.findByRole("heading", {
            name: /Suggested main link · TH/,
          })
        ).closest("[data-link-suggestion]") as HTMLElement,
      );

    it("given a suggestion > then it names the link with its rate, approval and why, and marks its row, without saving anything", async () => {
      mocks.getBrandPage.mockResolvedValue(LAZADA_SUGGESTED);
      renderPage("b-lazada");
      const panel = await suggestionPanel();

      expect(
        panel.getByText("Lazada Talent (TH)", { selector: "b" }),
      ).toBeInTheDocument();
      expect(
        panel.getByText(/\(Involve Asia\) · 1\.12% · 75 days approval/),
      ).toBeInTheDocument();
      expect(
        panel.getByText(/within 0\.1 point.*shorter total approval wins/i),
      ).toBeInTheDocument();
      expect(panel.getByText(/No main link for TH yet/)).toBeInTheDocument();
      expect(
        panel.getByText(/Nothing changes until an admin uses “Make main link”/),
      ).toBeInTheDocument();
      expect(
        within(await programmeRow("Lazada Talent (TH)")).getByText("Suggested"),
      ).toBeInTheDocument();
      expect(
        within(await programmeRow("Lazada - CPS")).queryByText("Suggested"),
      ).toBeNull();
      expect(mocks.setBrandMainLink).not.toHaveBeenCalled();
    });

    it("given an admin who cannot pick the main link > then the suggestion says a Super Admin makes the change", async () => {
      mocks.apiRole = "approver";
      mocks.getBrandPage.mockResolvedValue(LAZADA_SUGGESTED);
      renderPage("b-lazada");
      const panel = await suggestionPanel();

      expect(
        panel.getByText(
          "Nothing changes until a Super Admin makes it the main link.",
        ),
      ).toBeInTheDocument();
      expect(panel.queryByText(/an admin uses “Make main link”/)).toBeNull();
    });

    it("given an admin who cannot pick the main link and rates that cannot be compared > then the warning asks a Super Admin to pick", async () => {
      mocks.apiRole = "approver";
      mocks.getBrandPage.mockResolvedValue(LAZADA_NOT_COMPARABLE);
      renderPage("b-lazada");
      const panel = await suggestionPanel();

      expect(
        panel.getByText(/then ask a Super Admin to pick the main link\./),
      ).toBeInTheDocument();
    });

    it("given links whose rates cannot be compared (two partners) > then no link is named, the reason and the partner warning show, and the help names the member rate", async () => {
      mocks.getBrandPage.mockResolvedValue(LAZADA_NOT_COMPARABLE);
      renderPage("b-lazada");
      const panel = await suggestionPanel();

      expect(panel.getByText(/No link is suggested/)).toBeInTheDocument();
      expect(
        panel.getByText(/partners report rates differently/i),
      ).toBeInTheDocument();
      expect(panel.getByText(/member rate the app shows/)).toBeInTheDocument();
      expect(panel.queryByText(/Nothing changes until/)).toBeNull();
      expect(panel.queryByText(/highest rate \(Max %\)/)).toBeNull();
      expect(
        within(await programmeRow("Lazada Talent (TH)")).queryByText(
          "Suggested",
        ),
      ).toBeNull();
      expect(
        within(await programmeRow("Lazada - CPS")).queryByText("Suggested"),
      ).toBeNull();
      expect(mocks.setBrandMainLink).not.toHaveBeenCalled();
    });

    it("given the only usable link pays a fixed amount > then the panel shows the amount the app shows, not a dash", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        link_suggestions: [
          {
            country: "TH",
            suggested_offer_id: "o-talent",
            current_main_offer_id: null,
            matches_main: false,
            reason: "only_eligible_link",
            rates_comparable: true,
            candidates: [
              candidate({ rate: null, member_rate: "USD 6.37" }),
              candidate({
                offer_id: "o-cps-l",
                name: "Lazada - CPS",
                eligible: false,
                excluded_reason: "not_live",
              }),
            ],
          },
        ],
      });
      renderPage("b-lazada");
      const panel = await suggestionPanel();
      const talent = within(
        panel
          .getByText("Lazada Talent (TH)", {
            selector: "[data-candidate-name]",
          })
          .closest("[data-candidate]") as HTMLElement,
      );

      expect(
        panel.getByText(/\(Involve Asia\) · USD 6\.37 · 75 days approval/),
      ).toBeInTheDocument();
      expect(
        talent.getByText(/Involve Asia · USD 6\.37 ·/),
      ).toBeInTheDocument();
    });

    it("given compared links > then each shows whether it was left out, and its rate check and failed taps", async () => {
      mocks.getBrandPage.mockResolvedValue(LAZADA_SUGGESTED);
      renderPage("b-lazada");
      const panel = await suggestionPanel();
      const row = (name: string) =>
        within(
          panel
            .getByText(name, { selector: "[data-candidate-name]" })
            .closest("[data-candidate]") as HTMLElement,
        );

      expect(
        row("Lazada KOL").getByText(/Left out: switched off/),
      ).toBeInTheDocument();
      expect(
        row("Lazada - CPS").getByText(
          /Last rate check failed \(partner did not answer\)/,
        ),
      ).toBeInTheDocument();
      expect(
        row("Lazada - CPS").getByText(/3 failed taps in a row/),
      ).toBeInTheDocument();
      expect(
        row("Lazada Talent (TH)").getByText(/Rate checked 28 Sep 2026/),
      ).toBeInTheDocument();
    });

    it("given no link can be suggested because one is unanswered and one has no member rate > then nothing is named, each says why, and the main link is not touched", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...LAZADA,
        link_suggestions: [
          {
            country: "TH",
            suggested_offer_id: null,
            current_main_offer_id: null,
            matches_main: false,
            reason: "no_eligible_link",
            rates_comparable: true,
            candidates: [
              candidate({
                eligible: false,
                excluded_reason: "cashback_unanswered",
              }),
              candidate({
                offer_id: "o-cps-l",
                name: "Lazada - CPS",
                rate: null,
                eligible: false,
                excluded_reason: "no_member_rate",
              }),
            ],
          },
        ],
      });
      renderPage("b-lazada");
      const panel = await suggestionPanel();
      const row = (name: string) =>
        within(
          panel
            .getByText(name, { selector: "[data-candidate-name]" })
            .closest("[data-candidate]") as HTMLElement,
        );

      expect(panel.getByText(/No link can be suggested/)).toBeInTheDocument();
      expect(panel.queryByText(/Nothing changes until/)).toBeNull();
      expect(
        row("Lazada Talent (TH)").getByText(
          /Left out: “Partner allows cashback” not answered/,
        ),
      ).toBeInTheDocument();
      expect(
        row("Lazada - CPS").getByText(/Left out: no member rate/),
      ).toBeInTheDocument();
      expect(
        within(await programmeRow("Lazada Talent (TH)")).queryByText(
          "Suggested",
        ),
      ).toBeNull();
      expect(mocks.setBrandMainLink).not.toHaveBeenCalled();
    });

    it("given a live link the partner does not allow cashback on (KOL 5030) > then it is tagged so, left out of the suggestion, and offers no Make main link", async () => {
      const KOL = {
        ...CPS,
        offer_id: "o-kol",
        name: "Shopee TH (KOL) - CPS",
        state: "cashback_not_allowed" as const,
        highest_rate: 18.13,
        is_main: false,
        main_in: [],
      };
      mocks.getBrandPage.mockResolvedValue({
        ...SHOPEE,
        programmes: [CPS, KOL],
        link_suggestions: [
          {
            country: "TH",
            suggested_offer_id: "o-cps",
            current_main_offer_id: "o-cps",
            matches_main: true,
            reason: "only_eligible_link",
            rates_comparable: true,
            candidates: [
              candidate({
                offer_id: "o-cps",
                name: "Shopee TH - CPS",
                rate: 0.29,
                total_approval_days: 105,
              }),
              candidate({
                offer_id: "o-kol",
                name: "Shopee TH (KOL) - CPS",
                rate: 18.13,
                eligible: false,
                excluded_reason: "cashback_not_allowed",
              }),
            ],
          },
        ],
      });
      renderPage();
      const panel = await suggestionPanel();
      const kolCandidate = within(
        panel
          .getByText("Shopee TH (KOL) - CPS", {
            selector: "[data-candidate-name]",
          })
          .closest("[data-candidate]") as HTMLElement,
      );
      const kolRow = within(await programmeRow("Shopee TH (KOL) - CPS"));

      expect(
        kolCandidate.getByText("Left out: partner does not allow cashback"),
      ).toBeInTheDocument();
      expect(kolRow.getByText("Cashback not allowed")).toBeInTheDocument();
      expect(
        kolRow.queryByRole("button", { name: /Make main link/ }),
      ).toBeNull();
    });

    it("given the suggestion is already the main link > then it says so", async () => {
      mocks.getBrandPage.mockResolvedValue({
        ...SHOPEE,
        link_suggestions: [
          {
            country: "TH",
            suggested_offer_id: "o-cps",
            current_main_offer_id: "o-cps",
            matches_main: true,
            reason: "only_eligible_link",
            rates_comparable: true,
            candidates: [
              candidate({
                offer_id: "o-cps",
                name: "Shopee TH - CPS",
                rate: 0.29,
                total_approval_days: 105,
              }),
            ],
          },
        ],
      });
      renderPage();
      const panel = await suggestionPanel();

      expect(panel.getByText(/Already the main link/)).toBeInTheDocument();
      expect(
        panel.queryByText(/partners report rates differently/i),
      ).toBeNull();
    });

    it("given no suggestion > then no suggestion panel shows", async () => {
      renderPage();
      await programmeRow("Shopee TH - CPS");

      expect(
        screen.queryByRole("heading", { name: /Suggested main link/ }),
      ).toBeNull();
    });
  });
});
