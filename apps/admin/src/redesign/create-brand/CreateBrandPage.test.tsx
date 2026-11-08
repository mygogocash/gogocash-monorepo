// @vitest-environment happy-dom
/**
 * Create brand (#3513 slice 3, boards 4A to 4F), from the card's acceptance
 * criteria: one render test per state, the founder's decision 3 roles, the
 * 4E write order and a retry that never creates the brand twice.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
  ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE,
  ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
  type AdminV2BrandJoinRequest,
  type AdminV2BrandMatchCandidate,
  type AdminV2BrandMatched,
  type AdminV2FindCampaignFound,
} from "@gogocash/contracts";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  apiRole: "superadmin" as string,
  canManage: true,
  countrySet: "all" as "all" | string[],
  features: [] as unknown[],
  fee: { feePercent: 30, isFallback: false, isPending: false },
  findCampaign: vi.fn(),
  matchBrands: vi.fn(),
  joinBrand: vi.fn(),
  undoBrandJoin: vi.fn(),
  getCountriesWithRegions: vi.fn(),
  saveBrandCountries: vi.fn(),
  checkBrandShopSlug: vi.fn(),
  createCanonicalBrand: vi.fn(),
  attachAffiliateIntegration: vi.fn(),
  listCanonicalBrands: vi.fn(),
  fetcher: vi.fn(),
  patchOffer: vi.fn(),
  calls: [] as string[],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn() }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.apiRole,
    can: (permission: string) =>
      permission === "brands:manage" ? h.canManage : false,
    canMutateGlobal: true,
    countrySet: h.countrySet,
    isHq: true,
  }),
}));
vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => h.fee,
}));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () => ({ data: h.features }),
}));
vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  findCampaign: h.findCampaign,
  matchBrands: h.matchBrands,
  joinBrand: h.joinBrand,
  undoBrandJoin: h.undoBrandJoin,
  getCountriesWithRegions: h.getCountriesWithRegions,
  saveBrandCountries: h.saveBrandCountries,
  checkBrandShopSlug: h.checkBrandShopSlug,
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    createCanonicalBrand: h.createCanonicalBrand,
    attachAffiliateIntegration: h.attachAffiliateIntegration,
    listCanonicalBrands: h.listCanonicalBrands,
  },
}));
vi.mock("@/lib/axios/client", () => ({ fetcher: h.fetcher }));
vi.mock("@/redesign/brands/programPage/patchOffer", () => ({
  patchOffer: h.patchOffer,
}));

import CarriedToast, { carryToast } from "./CarriedToast";
import CreateBrandPage, { CREATE_BRAND_SUBTITLE } from "./CreateBrandPage";
import { WORLDWIDE_NOT_JOINABLE } from "./createBrandModel";

const FOUND: AdminV2FindCampaignFound = {
  status: "found",
  name: "Shopee - CPS",
  campaign_id: "7208",
  rate: "5%",
  countries: ["TH", "SG", "MY"],
  approved: true,
  tracking_days: 7,
  confirm_days: 45,
  cashback_rule: "allowed",
  cashback_rule_note: null,
  tracking_model: "CPS",
  currency: "THB",
  category: "Marketplace",
};

function candidate(
  country: string,
  overrides: Partial<AdminV2BrandMatchCandidate> = {},
): AdminV2BrandMatchCandidate {
  return {
    brand_id: "b-shopee",
    name: "Shopee",
    logo: "",
    country,
    reason: "same_name_and_website",
    recommended: true,
    programs_in_country: 3,
    partners_in_country: ["Involve Asia"],
    switched_off: false,
    joinable: true,
    ...overrides,
  };
}

function matched(
  perCountry: Record<string, AdminV2BrandMatchCandidate[]>,
): AdminV2BrandMatched {
  return {
    status: "matched",
    from: {
      name: "Shopee",
      websites: ["shopee.co.th"],
      countries: ["TH", "SG", "MY"],
    },
    countries: ["TH", "SG", "MY"].map((country) => ({
      country,
      in_your_markets: true as const,
      candidates: perCountry[country] ?? [],
    })),
  };
}

const MATCHED_4B = matched({
  TH: [
    candidate("TH"),
    candidate("TH", {
      brand_id: "b-mall",
      name: "Shopee Mall",
      reason: "similar_name",
      recommended: false,
    }),
  ],
  SG: [candidate("SG")],
  MY: [candidate("MY", { programs_in_country: 0 })],
});

const REGIONS = {
  regions: [
    {
      slug: "sea",
      label: "Southeast Asia",
      countries: [
        { iso2: "TH", name: "Thailand" },
        { iso2: "SG", name: "Singapore" },
        { iso2: "MY", name: "Malaysia" },
        { iso2: "ID", name: "Indonesia" },
      ],
    },
  ],
};

const CATEGORIES = [
  { _id: "c1", name: "Shopping" },
  { _id: "c2", name: "Marketplace" },
];

const URL_STUBS = {
  createObjectURL: () => "blob:preview/1",
  revokeObjectURL: () => {},
};

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <CreateBrandPage />
      <CarriedToast />
    </QueryClientProvider>,
  );
}

function bar() {
  return screen.getByRole("region", { name: "Next step" });
}

/** Every element drawn in the danger colour, named by its tag and text. */
function drawnRed() {
  return [
    ...document.querySelectorAll(
      ".border-ggc-danger, .ring-ggc-danger, .text-ggc-danger",
    ),
  ].map((el) => `${el.tagName}: ${(el.textContent ?? "").slice(0, 60)}`);
}

async function getInfo(link = "  https://invl.me/cl007208  ") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Tracking link"), link);
  await user.click(screen.getByRole("button", { name: "Get info" }));
  return user;
}

function pickLogo() {
  fireEvent.change(screen.getByLabelText("Square logo"), {
    target: {
      files: [new File(["x"], "shopee.png", { type: "image/png" })],
    },
  });
}

beforeEach(() => {
  for (const [key, value] of Object.entries(URL_STUBS)) {
    Object.defineProperty(URL, key, {
      configurable: true,
      writable: true,
      value: vi.fn(value),
    });
  }
  h.calls = [];
  h.apiRole = "superadmin";
  h.canManage = true;
  h.features = [];
  h.countrySet = "all";
  h.fee = { feePercent: 30, isFallback: false, isPending: false };
  h.getCountriesWithRegions.mockResolvedValue(REGIONS);
  h.findCampaign.mockResolvedValue(FOUND);
  h.matchBrands.mockImplementation(async (body: { name?: string }) =>
    body.name ? matched({ TH: [candidate("TH")] }) : MATCHED_4B,
  );
  h.checkBrandShopSlug.mockImplementation(
    async ({ slug }: { slug: string }) => ({
      slug,
      available: true,
      reason: null,
    }),
  );
  h.listCanonicalBrands.mockResolvedValue({
    data: [],
    page: 1,
    limit: 8,
    total: 0,
    totalPages: 0,
  });
  h.fetcher.mockImplementation(async (url: string) => {
    h.calls.push(`GET ${url}`);
    if (url === "/offer/admin/category/list") return CATEGORIES;
    return { _id: "p1", status: "pending_review", cashback_allowed: null };
  });
  h.createCanonicalBrand.mockImplementation(async () => {
    h.calls.push("POST /brand");
    return { _id: "b-new", brand_name: "Shopee", brand_slug: "shopee" };
  });
  h.saveBrandCountries.mockImplementation(async (id: string) => {
    h.calls.push(`PUT /brand/${id}/countries`);
    return {};
  });
  h.joinBrand.mockImplementation(async (body: AdminV2BrandJoinRequest) => {
    h.calls.push("POST /admin/brand-join");
    return {
      replayed: false,
      join: {
        undo_id: "u1",
        request_id: body.request_id,
        partner: body.partner,
        campaign_id: body.campaign_id,
        program_id: "p1",
        brand_id: body.picks[0].brand_id,
        brand_name: "Shopee",
        countries: body.picks.map((p) => p.country),
        status: "joined",
        joined_at: "2026-11-05T00:00:00.000Z",
        undone_at: null,
      },
    };
  });
  h.undoBrandJoin.mockResolvedValue({});
  h.patchOffer.mockImplementation(async (id: string) => {
    h.calls.push(`PATCH /admin/update-offer/${id}`);
  });
});

afterEach(() => {
  cleanup();
  carryToast(null);
  vi.clearAllMocks();
});

describe("Create brand, boards 4A to 4F (#3513)", () => {
  it("4A: the header, only the Tracking link frame, Get info off, no bar", () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Create brand" }),
    ).toBeTruthy();
    expect(screen.getByText(CREATE_BRAND_SUBTITLE)).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "1 · Tracking link" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /Brand group/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Get info" })).toBeDisabled();
    expect(screen.queryByRole("region", { name: "Next step" })).toBeNull();
  });

  it("link typed: Get info turns on", async () => {
    renderPage();
    await userEvent.type(
      screen.getByLabelText("Tracking link"),
      "https://invl.me/x",
    );
    expect(screen.getByRole("button", { name: "Get info" })).toBeEnabled();
  });

  it("not found: the partner's words on the field, after Find with the link trimmed", async () => {
    h.findCampaign.mockResolvedValue({
      status: "not_found",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
    });
    renderPage();
    await getInfo();
    expect(
      await screen.findByText(
        "Not found in Involve Asia's campaigns. Check the partner and the link.",
      ),
    ).toBeTruthy();
    expect(h.findCampaign).toHaveBeenCalledWith({
      partner: "involve",
      link: "https://invl.me/cl007208",
    });
    expect(screen.getByLabelText("Tracking link")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.queryByRole("region", { name: "Next step" })).toBeNull();
  });

  it("4B: Recommended rows come ticked, one pick per country, Create new stands alone", async () => {
    renderPage();
    await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    expect(screen.getByText("Found in Involve Asia's campaigns")).toBeTruthy();
    expect(h.matchBrands).toHaveBeenCalledWith({
      partner: "involve",
      campaign_id: "7208",
    });
    const th = screen.getByRole("checkbox", {
      name: "Pick Shopee in Thailand",
    });
    expect(th).toBeChecked();
    expect(within(bar()).getByText("Join Shopee in 3 countries")).toBeTruthy();

    // A new pick replaces the other one in its country.
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Pick Shopee Mall in Thailand" }),
    );
    expect(th).not.toBeChecked();
    expect(
      within(bar()).getByText("Join 2 brands in 3 countries"),
    ).toBeTruthy();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Pick Create new" }),
    );
    expect(within(bar()).getByText("Create new")).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Pick Shopee in Singapore" }),
    ).not.toBeChecked();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Pick Create new" }),
    );
    expect(within(bar()).getByText("Pick a brand, or Create new")).toBeTruthy();
    expect(
      within(bar()).getByRole("button", { name: "Confirm" }),
    ).toBeDisabled();
  });

  it("4C: the campaign read only, sections from the partner, Add joins and saves, then the brand page with Undo", async () => {
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));

    expect(
      screen.getByRole("heading", { name: "3 · Campaign from Involve Asia" }),
    ).toBeTruthy();
    expect(screen.getByText("Shopee - CPS")).toBeTruthy();
    // Upsize and the note to members are not drawn while creating.
    expect(screen.queryByText(/upsize/i)).toBeNull();
    expect(screen.getByLabelText("Partner rate")).toHaveValue("5");
    expect(screen.getByText("Members get 3.5%.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
    // Fee: Auto shows Fee Structure's %, Manual is offered as the program page offers it.
    const fee = screen.getByLabelText("GoGoCash fee");
    expect(
      within(fee).getByRole("option", { name: "Auto · 30%" }),
    ).toBeTruthy();
    expect(within(fee).getByRole("option", { name: "Manual" })).toBeTruthy();

    await user.click(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    );
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith("/brands/brand/b-shopee/TH"),
    );
    expect(h.calls.filter((c) => !c.includes("category"))).toEqual([
      "POST /admin/brand-join",
      "GET /offer/admin/p1",
      "PATCH /admin/update-offer/p1",
    ]);
    expect(h.createCanonicalBrand).not.toHaveBeenCalled();
    expect(h.joinBrand).toHaveBeenCalledWith(
      expect.objectContaining({
        partner: "involve",
        campaign_id: "7208",
        picks: [
          { country: "TH", brand_id: "b-shopee" },
          { country: "SG", brand_id: "b-shopee" },
          { country: "MY", brand_id: "b-shopee" },
        ],
      }),
    );
    const patch = h.patchOffer.mock.calls[0][1] as FormData;
    expect(patch.get("commission_store")).toBe("3.5");
    expect(patch.get("cashback_allowed")).toBe("true");

    // The toast says what the server did, and Undo takes the link out.
    expect(await screen.findByText("Added to Shopee")).toBeTruthy();
    expect(screen.getByText(/It is waiting for review\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(h.undoBrandJoin).toHaveBeenCalledWith("u1"));
    expect(
      await screen.findByText("The link is out of Shopee again."),
    ).toBeTruthy();
  });

  it("4C: the server's refusal shows its words and names the step", async () => {
    h.joinBrand.mockRejectedValue({
      message: ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE,
    });
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await user.click(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    );
    expect(
      await screen.findByText(
        `Adding the link did not finish: ${ADMIN_V2_BRAND_JOIN_CHANGED_MESSAGE}`,
      ),
    ).toBeTruthy();
    expect(h.patchOffer).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("4D: the link was added before; View opens that program and nothing is written", async () => {
    h.findCampaign.mockResolvedValue({
      ...FOUND,
      campaign_id: "5031",
      owner: {
        in_your_markets: true,
        program_id: "p-5031",
        program_name: "Shopee TH - CPS",
        brand: { id: "b-shopee", name: "Shopee" },
        countries: ["TH"],
        is_worldwide: false,
      },
    });
    renderPage();
    await getInfo("https://invl.me/aff_c?offer_id=5031");
    expect(
      await screen.findByText(
        "This exact link was added before: Shopee TH - CPS · Involve Asia offer 5031 · Thailand.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "View Shopee TH - CPS" }),
    ).toHaveAttribute("href", "/brands/p-5031");
    expect(h.matchBrands).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Next step" })).toBeNull();
    expect(h.joinBrand).not.toHaveBeenCalled();
    expect(h.createCanonicalBrand).not.toHaveBeenCalled();
  });

  async function toCreateNew() {
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(screen.getByRole("checkbox", { name: "Pick Create new" }));
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await screen.findByRole("heading", { name: "3 · Brand" });
    return user;
  }

  it("4E: the brand from the partner, countries left out where it already is, slug checked, Create brand off until a logo", async () => {
    const user = await toCreateNew();
    expect(screen.getByLabelText("Brand name")).toHaveValue("Shopee");
    expect(screen.getByLabelText("Category")).toHaveValue("Marketplace");
    // Shopee is already in Thailand: a box with Link; Singapore and Malaysia to create.
    expect(
      await screen.findByRole("button", { name: "Link to Shopee in Thailand" }),
    ).toBeTruthy();
    expect(screen.getByText("2 countries")).toBeTruthy();
    expect(screen.getByLabelText("Shop slug")).toHaveValue("shopee");
    expect(
      await screen.findByText("Available · made from the brand name"),
    ).toBeTruthy();
    expect(h.checkBrandShopSlug).toHaveBeenCalledWith({ slug: "shopee" });
    expect(
      within(bar()).getByText("Add the square logo to create"),
    ).toBeTruthy();
    expect(
      within(bar()).getByRole("button", { name: "Create brand" }),
    ).toBeDisabled();
    pickLogo();
    expect(within(bar()).getByText("Ready to create")).toBeTruthy();
    expect(
      within(bar()).getByRole("button", { name: "Create brand" }),
    ).toBeEnabled();
    void user;
  });

  it("4E write order: POST /brand, PUT countries, the join, PATCH; then the list with the created toast", async () => {
    const user = await toCreateNew();
    await screen.findByRole("button", { name: "Link to Shopee in Thailand" });
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/brands"));
    expect(h.calls.filter((c) => !c.includes("category"))).toEqual([
      "POST /brand",
      "PUT /brand/b-new/countries",
      "POST /admin/brand-join",
      "GET /offer/admin/p1",
      "PATCH /admin/update-offer/p1",
    ]);
    const form = h.createCanonicalBrand.mock.calls[0][0] as FormData;
    expect(form.get("brand_name")).toBe("Shopee");
    expect(form.get("default_country")).toBe("Singapore");
    expect(form.get("is_global")).toBe("false");
    expect(form.get("categories")).toBe(JSON.stringify(["Marketplace"]));
    expect(form.get("shop_slug")).toBe("shopee");
    expect(h.saveBrandCountries).toHaveBeenCalledWith("b-new", {
      countries: ["SG", "MY"],
    });
    expect(
      await screen.findByText("Shopee created in Singapore and Malaysia"),
    ).toBeTruthy();
  });

  it("4E retry: a failed join never creates the brand twice, and sends the same request id", async () => {
    let tries = 0;
    const join = h.joinBrand.getMockImplementation()!;
    h.joinBrand.mockImplementation(async (body: AdminV2BrandJoinRequest) => {
      tries += 1;
      if (tries === 1) throw { message: "Network Error" };
      return join(body);
    });
    const user = await toCreateNew();
    await screen.findByRole("button", { name: "Link to Shopee in Thailand" });
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    expect(
      await screen.findByText(
        /Adding the link did not finish: .*It is not created twice\./,
      ),
    ).toBeTruthy();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/brands"));
    expect(h.createCanonicalBrand).toHaveBeenCalledTimes(1);
    expect(h.saveBrandCountries).toHaveBeenCalledTimes(1);
    const ids = h.joinBrand.mock.calls.map(
      ([body]) => (body as AdminV2BrandJoinRequest).request_id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  // #4336, the sibling of the merge's replay 403 (#5694 review): the join
  // under this request id went through; only its result is withheld because
  // the link is now outside the admin's markets. Pressing again cannot
  // finish it, so the page never asks for that.
  it("4E retry whose join went through earlier (the coded 403) > the server's words alone, with no 'did not finish' and no 'press the button again'", async () => {
    let tries = 0;
    h.joinBrand.mockImplementation(async () => {
      tries += 1;
      if (tries === 1) throw { message: "Network Error" };
      throw {
        status: 403,
        data: {
          statusCode: 403,
          code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
          message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
        },
      };
    });
    const user = await toCreateNew();
    await screen.findByRole("button", { name: "Link to Shopee in Thailand" });
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await screen.findByText(/Adding the link did not finish: /);
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    // The server's words, then what this page did not save: the program
    // step never ran (review round 1 auth L2 on #5717).
    expect(
      await screen.findByText(
        `${ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE} The program settings on this page were not saved: an admin whose markets hold every country of the link must set them.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/did not finish/)).toBeNull();
    expect(screen.queryByText(/press the button again/)).toBeNull();
    expect(h.createCanonicalBrand).toHaveBeenCalledTimes(1);
    expect(h.patchOffer).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    const ids = h.joinBrand.mock.calls.map(
      ([body]) => (body as AdminV2BrandJoinRequest).request_id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("countries list open (board 6.5): Worldwide first, regions with Select all, search, Esc closes", async () => {
    const user = await toCreateNew();
    const box = screen.getByRole("button", { name: "Countries" });
    await user.click(box);
    const list = screen.getByRole("group", { name: "Pick countries" });
    const ticks = within(list).getAllByRole("checkbox");
    expect(ticks[0]).toHaveAccessibleName(/Worldwide/);
    expect(
      within(list).getByRole("group", { name: "Southeast Asia" }),
    ).toBeTruthy();
    await user.click(
      within(list).getByRole("button", {
        name: "Select all in Southeast Asia",
      }),
    );
    expect(screen.getByText("4 countries")).toBeTruthy();
    await user.click(within(list).getByRole("checkbox", { name: /Worldwide/ }));
    expect(box).toHaveTextContent("WorldwideEvery country");
    await user.type(within(list).getByLabelText("Search countries"), "indo");
    expect(within(list).queryByText("Thailand")).toBeNull();
    expect(within(list).getByText("Indonesia")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Pick countries" })).toBeNull();
    expect(box).toHaveFocus();
  });

  it("4F: the brand is in every country: nothing to create, the rest greyed, Add on once every country is linked", async () => {
    h.matchBrands.mockImplementation(async (body: { name?: string }) =>
      body.name
        ? matched({
            TH: [candidate("TH")],
            SG: [candidate("SG")],
            MY: [candidate("MY")],
          })
        : MATCHED_4B,
    );
    const user = await toCreateNew();
    await screen.findByRole("button", { name: "Link to Shopee in Malaysia" });
    // Logo and cover and everything below are greyed and not focusable.
    expect(
      screen.queryByRole("button", { name: "Choose file for square logo" }),
    ).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Partner rate" })).toBeNull();
    expect(
      within(bar()).getByText("Shopee is already in every country"),
    ).toBeTruthy();
    const add = within(bar()).getByRole("button", { name: "Add to Shopee" });
    expect(add).toBeDisabled();
    for (const country of ["Thailand", "Singapore", "Malaysia"]) {
      await user.click(
        screen.getByRole("button", { name: `Link to Shopee in ${country}` }),
      );
    }
    expect(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    ).toBeEnabled();
    await user.click(
      screen.getByRole("button", {
        name: "Undo the link to Shopee in Malaysia",
      }),
    );
    expect(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    ).toBeDisabled();
  });

  it("Impact: the server's not-supported words, then a brand or Create new", async () => {
    h.findCampaign.mockResolvedValue({
      status: "not_supported",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
    });
    renderPage();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Partner"), "impact");
    await user.type(
      screen.getByLabelText("Tracking link"),
      "https://x.impact.com/c/1/2/3",
    );
    await user.click(screen.getByRole("button", { name: "Get info" }));
    expect(
      await screen.findByText(
        new RegExp(
          ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE.replace(
            /[().]/g,
            "\\$&",
          ),
        ),
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Pick Create new" }),
    ).toBeTruthy();
    expect(h.matchBrands).not.toHaveBeenCalled();
  });

  it("parity: the category list loading, failed with Retry, and empty", async () => {
    h.fetcher.mockImplementation(async (url: string) => {
      if (url === "/offer/admin/category/list") throw { message: "Down" };
      return {};
    });
    h.apiRole = "support";
    renderPage();
    await userEvent.type(screen.getByLabelText("Brand name"), "Klook");
    expect(
      await screen.findByText("The category list cannot be read right now."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      within(bar()).getByText(
        /The category list cannot be read, so the brand would have no category/,
      ),
    ).toBeTruthy();
    cleanup();
    h.fetcher.mockResolvedValue([]);
    renderPage();
    expect(
      await screen.findByText("No categories yet. Add one in Category first."),
    ).toBeTruthy();
  });
});

describe("Create brand: who can do what (decision 3 A)", () => {
  it("a viewer (analyst@gogocash.co) sees the page with no write control", () => {
    h.apiRole = "viewer";
    h.canManage = false;
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Create brand" }),
    ).toBeTruthy();
    expect(
      screen.getByText("You do not have permission to manage Brands."),
    ).toBeTruthy();
    for (const button of screen.queryAllByRole("button")) {
      expect(button).toBeDisabled();
    }
    expect(screen.getByLabelText("Tracking link")).toBeDisabled();
    expect(screen.queryByRole("region", { name: "Next step" })).toBeNull();
  });

  it("support with brands:manage: Create brand without a link (POST /brand and PUT countries only)", async () => {
    h.apiRole = "support";
    renderPage();
    expect(
      screen.queryByRole("heading", { name: "1 · Tracking link" }),
    ).toBeNull();
    expect(screen.getByText(/A Super Admin adds tracking links/)).toBeTruthy();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Brand name"), "Klook");
    await screen.findByLabelText("Category");
    expect(screen.getByLabelText("Category")).toHaveValue("Shopping");
    await user.click(screen.getByRole("button", { name: "Countries" }));
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    expect(screen.getByLabelText("Shop slug")).toHaveValue("klook-th");
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/brands"));
    expect(h.createCanonicalBrand).toHaveBeenCalledTimes(1);
    expect(h.saveBrandCountries).toHaveBeenCalledWith("b-new", {
      countries: ["TH"],
    });
    expect(h.joinBrand).not.toHaveBeenCalled();
    expect(h.patchOffer).not.toHaveBeenCalled();
    expect(await screen.findByText("Klook created in Thailand")).toBeTruthy();
  });

  it("a first load without a link > no field is red, the name's help still says what to type, and the red comes after the name is left empty (#5705 P2-15)", async () => {
    h.apiRole = "support";
    renderPage();
    await screen.findByRole("button", { name: "Countries" });
    await screen.findByLabelText("Category");
    expect(document.querySelector("[aria-invalid='true']")).toBeNull();
    // Review r1 M1: Countries is a button, which never carries aria-invalid,
    // so the drawn red is checked too.
    expect(drawnRed()).toEqual([]);
    const name = screen.getByLabelText("Brand name");
    expect(name).toHaveAccessibleDescription("Type the brand name.");

    const user = userEvent.setup();
    await user.click(name);
    expect(name).not.toHaveAttribute("aria-invalid");
    await user.tab();
    expect(name).toHaveAttribute("aria-invalid", "true");

    await user.type(name, "K");
    expect(name).not.toHaveAttribute("aria-invalid");
    await user.clear(name);
    expect(name).toHaveAttribute("aria-invalid", "true");
  });

  it("review r1 M1: Countries turns red only after the list closes with nothing picked, and an untick back to none is red at once (#5705 P2-15)", async () => {
    h.apiRole = "support";
    renderPage();
    const box = await screen.findByRole("button", { name: "Countries" });
    const help = () =>
      screen.getByText("Pick Worldwide or at least one country.");
    expect(box).toHaveAccessibleDescription(
      "Pick Worldwide or at least one country.",
    );
    expect(box.className).not.toContain("border-ggc-danger");
    expect(help().className).not.toContain("text-ggc-danger");

    const user = userEvent.setup();
    await user.click(box);
    // Open with nothing picked yet: still not red.
    expect(box.className).not.toContain("border-ggc-danger");
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(box.className).toContain("border-ggc-danger");
    expect(help().className).toContain("text-ggc-danger");

    await user.click(box);
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    expect(box.className).not.toContain("border-ggc-danger");
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    expect(box.className).toContain("border-ggc-danger");
  });

  it("review r1 M1: tabbing past Countries with nothing picked turns it red, as Brand name does when left empty", async () => {
    h.apiRole = "support";
    renderPage();
    const box = await screen.findByRole("button", { name: "Countries" });
    const user = userEvent.setup();
    box.focus();
    expect(box.className).not.toContain("border-ggc-danger");
    await user.tab();
    expect(document.activeElement).not.toBe(box);
    expect(box.className).toContain("border-ggc-danger");
  });

  it("review r1 M1: Esc closing an empty list turns Countries red too", async () => {
    h.apiRole = "support";
    renderPage();
    const box = await screen.findByRole("button", { name: "Countries" });
    const user = userEvent.setup();
    await user.click(box);
    expect(box.className).not.toContain("border-ggc-danger");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Pick countries" })).toBeNull();
    expect(document.activeElement).toBe(box);
    expect(box.className).toContain("border-ggc-danger");
  });

  it("review r1 M1: a tick and an untick with the list still open turn Countries red at once", async () => {
    h.apiRole = "support";
    renderPage();
    const box = await screen.findByRole("button", { name: "Countries" });
    const user = userEvent.setup();
    await user.click(box);
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    expect(box.className).not.toContain("border-ggc-danger");
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    expect(box).toHaveAttribute("aria-expanded", "true");
    expect(box.className).toContain("border-ggc-danger");
  });

  it("review r1 M1: pressing the box again to close an empty list turns Countries red too", async () => {
    h.apiRole = "support";
    renderPage();
    const box = await screen.findByRole("button", { name: "Countries" });
    const user = userEvent.setup();
    await user.click(box);
    expect(box).toHaveAttribute("aria-expanded", "true");
    expect(box.className).not.toContain("border-ggc-danger");
    await user.click(box);
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(box.className).toContain("border-ggc-danger");
  });

  it("Super Admin with linking reported off: without a link, and the page says why", () => {
    h.features = [
      {
        key: "brand_affiliate_linking",
        enabled: false,
        whenOff: "It turns on after the index migration runs.",
      },
    ];
    renderPage();
    expect(
      screen.getByText(
        "Linking a brand is not available yet. It turns on after the index migration runs.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "1 · Tracking link" }),
    ).toBeNull();
  });

  it("Super Admin: the link flow", () => {
    renderPage();
    expect(
      screen.getByRole("heading", { name: "1 · Tracking link" }),
    ).toBeTruthy();
    expect(screen.getByLabelText("Tracking link")).toBeEnabled();
  });
});

describe("Create brand: fresh-review fixes", () => {
  async function toCreateNewHere() {
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(screen.getByRole("checkbox", { name: "Pick Create new" }));
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await screen.findByRole("heading", { name: "3 · Brand" });
    await screen.findByRole("button", { name: "Link to Shopee in Thailand" });
    return user;
  }

  it("H1 and M4: once this page created the brand, Link, Change, the link and the brand fields are locked, and a retry creates nothing", async () => {
    h.saveBrandCountries.mockRejectedValueOnce({ message: "Brand not found." });
    const user = await toCreateNewHere();
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    expect(
      await screen.findByText(/Saving the brand's countries did not finish/),
    ).toBeTruthy();
    // H1: no Link to another brand once ours exists.
    expect(
      screen.queryByRole("button", { name: "Link to Shopee in Thailand" }),
    ).toBeNull();
    // M4: no way back to a second Create new, and no edit that would be ignored.
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.getByLabelText("Tracking link")).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: "Brand name" })).toBeNull();
    expect(
      screen.getByText(
        /Shopee is created\. Its name, category, logo and shop profile are saved/,
      ),
    ).toBeTruthy();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/brands"));
    expect(h.createCanonicalBrand).toHaveBeenCalledTimes(1);
    expect(h.joinBrand).toHaveBeenCalledWith(
      expect.objectContaining({
        picks: expect.arrayContaining([{ country: "TH", brand_id: "b-new" }]),
      }),
    );
  });

  it("H2: switching the fee keeps what the number means (Auto 5 is Manual 3.5)", async () => {
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await user.selectOptions(screen.getByLabelText("GoGoCash fee"), "manual");
    expect(screen.getByLabelText("Members get")).toHaveValue("3.5");
    await user.click(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    );
    await waitFor(() => expect(h.patchOffer).toHaveBeenCalled());
    const patch = h.patchOffer.mock.calls[0][1] as FormData;
    expect(patch.get("commission_store")).toBe("3.5");
    expect(patch.get("fee_mode")).toBe("manual");
  });

  it("M5: Impact attaches in the picked brand's country, never outside the admin's markets", async () => {
    h.findCampaign.mockResolvedValue({
      status: "not_supported",
      message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
    });
    h.listCanonicalBrands.mockResolvedValue({
      data: [
        {
          _id: "b-klook",
          brand_name: "Klook",
          brand_slug: "klook",
          default_country: "Singapore",
        },
      ],
      page: 1,
      limit: 8,
      total: 1,
      totalPages: 1,
    });
    h.attachAffiliateIntegration.mockImplementation(async () => {
      h.calls.push("POST integrations");
      return { _id: "p-impact" };
    });
    const go = async () => {
      renderPage();
      const user = userEvent.setup();
      await user.selectOptions(screen.getByLabelText("Partner"), "impact");
      await user.type(
        screen.getByLabelText("Tracking link"),
        "https://x.impact.com/c/1/2/3",
      );
      await user.click(screen.getByRole("button", { name: "Get info" }));
      await user.type(
        await screen.findByLabelText("Search other brands"),
        "klook",
      );
      await user.click(
        await screen.findByRole("checkbox", { name: "Pick Klook" }),
      );
      await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
      await user.type(screen.getByLabelText("Partner rate"), "5");
      await user.click(screen.getByRole("radio", { name: "Yes" }));
      await user.click(
        within(bar()).getByRole("button", { name: "Add to Klook" }),
      );
      await waitFor(() =>
        expect(h.attachAffiliateIntegration).toHaveBeenCalled(),
      );
      return h.attachAffiliateIntegration.mock.calls[0][1] as {
        countries: string[];
      };
    };
    expect((await go()).countries).toEqual(["Singapore"]);
    cleanup();
    vi.clearAllMocks();
    h.countrySet = ["TH"];
    h.listCanonicalBrands.mockResolvedValue({
      data: [
        {
          _id: "b-klook",
          brand_name: "Klook",
          brand_slug: "klook",
          default_country: "Singapore",
        },
      ],
      page: 1,
      limit: 8,
      total: 1,
      totalPages: 1,
    });
    h.attachAffiliateIntegration.mockResolvedValue({ _id: "p-impact" });
    expect((await go()).countries).toEqual(["Thailand"]);
  });

  it("M6: a campaign with no countries cannot be added or created with its link, before anything is written", async () => {
    h.matchBrands.mockResolvedValue({
      ...MATCHED_4B,
      from: { ...MATCHED_4B.from, countries: [] },
      countries: [],
    });
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(screen.getByRole("checkbox", { name: "Pick Create new" }));
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await screen.findByRole("heading", { name: "3 · Brand" });
    await user.click(screen.getByRole("button", { name: "Countries" }));
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    pickLogo();
    expect(
      within(bar()).getByRole("button", { name: "Create brand" }),
    ).toBeDisabled();
    expect(
      within(bar()).getByText(/The partner gave no countries for this link/),
    ).toBeTruthy();
    expect(h.createCanonicalBrand).not.toHaveBeenCalled();
  });

  it("L9: the bar announces its state, not every keystroke of the brand name", async () => {
    await toCreateNewHere();
    const live = bar().querySelector("[aria-live]");
    expect(live?.textContent).not.toMatch(/Creates Shopee/);
  });

  it("L11: the campaign's max cap is shown in the currency the cap is counted in", async () => {
    h.findCampaign.mockResolvedValue({
      ...FOUND,
      currency: "SGD",
      max_cap: 500,
    });
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    expect(screen.getByText("500.00 USD")).toBeTruthy();
  });

  it("L12 and round 2 L-c: leaving while the writes run skips only the navigation; the refetch and the toast still happen", async () => {
    let finish: (value: unknown) => void = () => {};
    const join = h.joinBrand.getMockImplementation()!;
    h.joinBrand.mockImplementation(
      (body: AdminV2BrandJoinRequest) =>
        new Promise((resolve) => {
          finish = () => resolve(join(body));
        }),
    );
    const client = makeTestQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const view = renderPage(client);
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await user.click(
      within(bar()).getByRole("button", { name: "Add to Shopee" }),
    );
    view.unmount();
    invalidate.mockClear();
    finish(undefined);
    await waitFor(() => expect(h.patchOffer).toHaveBeenCalled());
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["brand-pages"] }),
    );
    expect(h.push).not.toHaveBeenCalled();
    // The layout shows the toast on whatever page the admin went to.
    render(<CarriedToast />);
    expect(screen.getByText("Added to Shopee")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("round 2 L-a: without a link, a failed countries save locks the saved fields, keeps Countries open, and the retry creates once", async () => {
    h.apiRole = "support";
    h.saveBrandCountries.mockRejectedValueOnce({ message: "Brand not found." });
    renderPage();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Brand name"), "Klook");
    await screen.findByLabelText("Category");
    await user.click(screen.getByRole("button", { name: "Countries" }));
    await user.click(screen.getByRole("checkbox", { name: "Thailand" }));
    pickLogo();
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    expect(
      await screen.findByText(/Saving the brand's countries did not finish/),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Brand name" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Choose file for square logo" }),
    ).toBeNull();
    expect(screen.getByText(/Klook is created\./)).toBeTruthy();
    // Countries is the step still to save, so it stays editable.
    await user.click(screen.getByRole("checkbox", { name: "Singapore" }));
    await user.click(
      within(bar()).getByRole("button", { name: "Create brand" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/brands"));
    expect(h.createCanonicalBrand).toHaveBeenCalledTimes(1);
    expect(h.saveBrandCountries).toHaveBeenLastCalledWith("b-new", {
      countries: ["TH", "SG"],
    });
    expect(
      await screen.findByText("Klook created in Thailand and Singapore"),
    ).toBeTruthy();
  });

  it("round 2 L-b: two different brands linked read the API's one-brand rule", async () => {
    h.matchBrands.mockImplementation(async (body: { name?: string }) =>
      body.name
        ? matched({
            TH: [candidate("TH")],
            SG: [candidate("SG", { brand_id: "b-other", name: "Shopee" })],
          })
        : MATCHED_4B,
    );
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    await user.click(screen.getByRole("checkbox", { name: "Pick Create new" }));
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await user.click(
      await screen.findByRole("button", { name: "Link to Shopee in Thailand" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Link to Shopee in Singapore" }),
    );
    expect(
      within(bar()).getByText(ADMIN_V2_BRAND_JOIN_DIFFERENT_BRANDS_MESSAGE),
    ).toBeTruthy();
  });

  it("round 2 L-d: the fee cannot be switched while Fee structure loads", async () => {
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    h.fee = { feePercent: 30, isFallback: true, isPending: true };
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    expect(screen.getByLabelText("GoGoCash fee")).toBeDisabled();
  });

  it("#5549: a Thailand team cannot pick or Link a worldwide Shopee; it is shown greyed with the reason", async () => {
    h.countrySet = ["TH"];
    const worldwide = candidate("TH", {
      brand_id: "b-world",
      joinable: false,
      recommended: false,
    });
    const onlyTh = (c: AdminV2BrandMatchCandidate[]): AdminV2BrandMatched => ({
      status: "matched",
      from: { name: "Shopee", websites: ["shopee.co.th"], countries: ["TH"] },
      countries: [{ country: "TH", in_your_markets: true, candidates: c }],
    });
    h.matchBrands.mockImplementation(async () => onlyTh([worldwide]));
    renderPage();
    const user = await getInfo();
    await screen.findByRole("heading", { name: "2 · Brand group" });
    const tick = screen.getByRole("checkbox", {
      name: "Pick Shopee in Thailand",
    });
    expect(tick).toBeDisabled();
    expect(tick).not.toBeChecked();
    expect(screen.getByText(WORLDWIDE_NOT_JOINABLE)).toBeTruthy();
    expect(
      within(bar()).getByRole("button", { name: "Confirm" }),
    ).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: "Pick Create new" }));
    await user.click(within(bar()).getByRole("button", { name: "Confirm" }));
    await screen.findByRole("heading", { name: "3 · Brand" });
    expect(
      (await screen.findAllByText(new RegExp(WORLDWIDE_NOT_JOINABLE))).length,
    ).toBe(2);
    expect(
      screen.queryByRole("button", { name: "Link to Shopee in Thailand" }),
    ).toBeNull();
    expect(
      within(bar()).getByRole("button", { name: /Add to Shopee/ }),
    ).toBeDisabled();
    expect(
      within(bar()).getByText(new RegExp(WORLDWIDE_NOT_JOINABLE)),
    ).toBeTruthy();
  });
});
