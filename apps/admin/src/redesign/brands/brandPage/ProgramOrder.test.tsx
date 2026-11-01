// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrandPageView, BrandProgramme } from "@/types/brandPages";

/**
 * #4537: the Primary, 2nd, 3rd picker on the brand page's programs (design
 * canvas, Brands tab, page 2A), saved through
 * `PUT /admin/brand-pages/:brand/:country/order`.
 */
const mocks = vi.hoisted(() => ({
  getBrandPage: vi.fn(),
  setBrandMainLink: vi.fn(),
  setBrandProgramOrder: vi.fn(),
  listAdminActivity: vi.fn(),
  apiRole: "superadmin" as string,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: mocks.getBrandPage,
    setBrandMainLink: mocks.setBrandMainLink,
    setBrandProgramOrder: mocks.setBrandProgramOrder,
    updateBrandPageInfo: vi.fn(),
    uploadBrandMedia: vi.fn(),
    getBrandPages: vi.fn().mockResolvedValue({
      data: [],
      page: 1,
      limit: 50,
      total: 0,
      totalPages: 0,
    }),
  },
}));
vi.mock("@/lib/api/adminV2BrandsMarketingApi", () => ({
  getBrandSwitchState: vi
    .fn()
    .mockResolvedValue({ disabled: false, switched_off: null }),
  switchBrand: vi.fn(),
}));
vi.mock("@/lib/api/activityApi", () => ({
  listAdminActivity: mocks.listAdminActivity,
}));
vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn().mockResolvedValue([{ name: "Marketplace" }]),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brands/brand/brand-1/TH",
}));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    can: () => mocks.apiRole === "superadmin",
  }),
}));

import BrandPage from "./BrandPage";

const program = (over: Partial<BrandProgramme>): BrandProgramme => ({
  offer_id: "66f1c2a9e4b07d3a1c5e8f20",
  name: "Shopee TH - CPS",
  partner: "Involve Asia",
  source: "involve",
  state: "live",
  highest_rate: 15,
  max_cap: 500,
  currency: "THB",
  total_approval_days: 75,
  approval_is_default: false,
  tracking_days: 30,
  confirm_days: 45,
  flow_type: "three_step",
  state_at: null,
  is_main: false,
  is_worldwide: false,
  countries: ["TH"],
  main_in: [],
  cashback_answered: true,
  taps_failing: false,
  ...over,
});

const CPS = program({ is_main: true, main_in: ["TH"], place: 0 });
const APP = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f21",
  name: "Shopee TH - App",
  highest_rate: 3.5,
  max_cap: null,
  place: 1,
});
const KOL = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f22",
  name: "Shopee TH - KOL",
  state: "inactive",
  highest_rate: 12.69,
  place: 2,
});
const NEW = program({
  offer_id: "66f1c2a9e4b07d3a1c5e8f24",
  name: "Shopee TH NEW",
  state: "hidden_by_partner",
  highest_rate: 5.49,
  place: 3,
});

function view(over: Partial<BrandPageView> = {}): BrandPageView {
  return {
    brand: { _id: "brand-1", name: "Shopee TH", slug: "shopee-th" },
    view: "TH",
    tabs: [
      { code: "ALL", count: 4 },
      { code: "TH", count: 4 },
    ],
    countries: ["TH"],
    link_total: 4,
    media: {
      logo: "",
      cover: "",
      logo_is_brand: true,
      cover_is_brand: false,
      logo_file: null,
      cover_file: null,
    },
    info: {
      name: "Shopee",
      category: "Marketplace",
      offer_display_tags: {
        brand_category_enabled: false,
        brand_category_label: "",
      } as BrandPageView["info"]["offer_display_tags"],
      top_brands: false,
      platform: true,
    },
    programmes: [CPS, APP, KOL, NEW],
    main_link: {
      offer_id: CPS.offer_id,
      set_by: "nok.s",
      set_at: "2026-10-10T08:02:00.000Z",
      picked_on: "country",
    },
    program_order: {
      country: "TH",
      saved: true,
      primary_offer_id: CPS.offer_id,
      set_by: "nok.s",
      set_at: "2026-10-10T08:02:00.000Z",
    },
    customer_rate: 15,
    partner_rate: 21.43,
    fee_percent: 30,
    max_cap: 500,
    max_cap_currency: "THB",
    countries_without_main: [],
    media_edit: { logo: true, cover: true },
    ...over,
  };
}

function renderPage(country = "TH") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(BrandPage, { brandId: "brand-1", country }),
    ),
  );
}

const programsTable = () => screen.findByRole("table", { name: "Programs" });
const rowOf = async (name: string) => {
  const table = await programsTable();
  const cell = within(table)
    .getAllByText(name)
    .find((el) => el.classList.contains("font-bold"));
  return cell?.closest('[role="row"]') as HTMLElement;
};
const placeOf = (name: string) =>
  screen.getByRole("combobox", { name: `Place of ${name} in Thailand` });

beforeEach(() => {
  for (const fn of [
    mocks.getBrandPage,
    mocks.setBrandMainLink,
    mocks.setBrandProgramOrder,
    mocks.listAdminActivity,
  ])
    fn.mockReset();
  mocks.apiRole = "superadmin";
  mocks.getBrandPage.mockResolvedValue(view());
  mocks.listAdminActivity.mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    limit: 20,
  });
});

afterEach(() => {
  cleanup();
});

describe("brand page program order (#4537)", () => {
  it("lists the programs in the order, the first as Primary and a place picker next to Open on the others", async () => {
    renderPage();
    const table = await programsTable();
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector(".font-bold")?.textContent);
    expect(names).toEqual([
      "Shopee TH - CPS",
      "Shopee TH - App",
      "Shopee TH - KOL",
      "Shopee TH NEW",
    ]);

    const cps = await rowOf("Shopee TH - CPS");
    expect(within(cps).getByText("Primary")).toBeInTheDocument();
    expect(within(cps).queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      within(cps).getByRole("link", { name: "Open Shopee TH - CPS" }),
    ).toBeInTheDocument();

    const app = placeOf("Shopee TH - App") as HTMLSelectElement;
    expect(app.value).toBe("1");
    expect([...app.options].map((o) => o.text)).toEqual([
      "Primary",
      "2nd",
      "3rd",
      "4th",
    ]);
    expect(app.options[0].disabled).toBe(false);

    // Only a live program can be Primary: the option is off for the others.
    const kol = placeOf("Shopee TH - KOL") as HTMLSelectElement;
    expect(kol.value).toBe("2");
    expect(kol.options[0].disabled).toBe(true);
    expect(kol.title).toBe("Only a live program can be Primary");

    expect(
      screen.getByText(
        /Customers get the Primary; when it stops working, the next live program in the order \(2nd, 3rd and so on\) takes over\./,
      ),
    ).toBeInTheDocument();
  });

  it("makes a program Primary through the order save and says what customers now see", async () => {
    mocks.setBrandProgramOrder.mockResolvedValue(
      view({
        programmes: [
          { ...APP, place: 0, is_main: true },
          { ...CPS, place: 1, is_main: false },
          KOL,
          NEW,
        ],
        main_link: {
          offer_id: APP.offer_id,
          set_by: "admin.ad",
          set_at: "2026-10-15T02:30:00.000Z",
          picked_on: "country",
        },
        program_order: {
          country: "TH",
          saved: true,
          primary_offer_id: APP.offer_id,
          set_by: "admin.ad",
          set_at: "2026-10-15T02:30:00.000Z",
        },
        customer_rate: 3.5,
      }),
    );
    renderPage();
    await rowOf("Shopee TH - App");
    await act(async () => {});
    fireEvent.change(placeOf("Shopee TH - App"), { target: { value: "0" } });

    await waitFor(() =>
      expect(mocks.setBrandProgramOrder).toHaveBeenCalledWith(
        "brand-1",
        "TH",
        APP.offer_id,
        0,
      ),
    );
    const toast = (
      await screen.findByText("Shopee TH - App is primary in Thailand")
    ).closest('[role="status"]') as HTMLElement;
    expect(
      within(toast).getByText(
        /^Thailand customers now see 3\.50%\. Recorded as admin\.ad · /,
      ),
    ).toBeInTheDocument();
    expect(
      within(await rowOf("Shopee TH - App")).getByText("Primary"),
    ).toBeInTheDocument();
    expect(mocks.setBrandMainLink).not.toHaveBeenCalled();
  });

  it("moves a program to another place and says when customers get it", async () => {
    mocks.setBrandProgramOrder.mockResolvedValue(
      view({
        programmes: [
          CPS,
          { ...NEW, place: 1 },
          { ...APP, place: 2 },
          {
            ...KOL,
            place: 3,
          },
        ],
        program_order: {
          country: "TH",
          saved: true,
          primary_offer_id: CPS.offer_id,
          set_by: "admin.ad",
          set_at: "2026-10-15T02:30:00.000Z",
        },
      }),
    );
    renderPage();
    await rowOf("Shopee TH NEW");
    await act(async () => {});
    fireEvent.change(placeOf("Shopee TH NEW"), { target: { value: "1" } });

    await waitFor(() =>
      expect(mocks.setBrandProgramOrder).toHaveBeenCalledWith(
        "brand-1",
        "TH",
        NEW.offer_id,
        1,
      ),
    );
    const toast = (
      await screen.findByText("Shopee TH NEW is 2nd in Thailand")
    ).closest('[role="status"]') as HTMLElement;
    expect(
      within(toast).getByText(
        /^Customers get it only when every live program above it stops working\. Recorded as admin\.ad · /,
      ),
    ).toBeInTheDocument();
    expect((placeOf("Shopee TH NEW") as HTMLSelectElement).value).toBe("1");
  });

  it("shows the server's words when a move is refused, and keeps the order", async () => {
    mocks.setBrandProgramOrder.mockRejectedValue(
      Object.assign(
        new Error(
          'Answer "Partner allows cashback" (Yes or No) on this programme before it can be the Primary.',
        ),
        { status: 409 },
      ),
    );
    renderPage();
    await rowOf("Shopee TH - App");
    await act(async () => {});
    fireEvent.change(placeOf("Shopee TH - App"), { target: { value: "0" } });

    expect(
      await screen.findByText(
        'Answer "Partner allows cashback" (Yes or No) on this programme before it can be the Primary.',
      ),
    ).toHaveAttribute("role", "alert");
    expect((placeOf("Shopee TH - App") as HTMLSelectElement).value).toBe("1");
  });

  it("says when the Primary is not live and which program customers get instead", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({
        programmes: [
          { ...CPS, state: "hidden_by_partner", is_main: false, main_in: [] },
          { ...APP, is_main: true, main_in: ["TH"] },
          KOL,
          NEW,
        ],
        main_link: {
          offer_id: APP.offer_id,
          set_by: null,
          set_at: null,
          picked_on: "auto",
        },
        customer_rate: 3.5,
      }),
    );
    renderPage();
    const cps = await rowOf("Shopee TH - CPS");
    expect(within(cps).getByText("Primary")).toBeInTheDocument();
    expect(
      within(cps).getByText("Not live · the next live one is used"),
    ).toBeInTheDocument();
    const app = await rowOf("Shopee TH - App");
    expect(
      within(app).getByText("In use · Primary is not live"),
    ).toBeInTheDocument();
  });

  it("asks for a Primary where a country has none, with Make primary on the live programs", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({
        programmes: [{ ...CPS, is_main: false, main_in: [] }, APP, KOL, NEW],
        main_link: null,
        customer_rate: null,
        partner_rate: null,
        max_cap: null,
        countries_without_main: ["TH"],
        program_order: {
          country: "TH",
          saved: false,
          primary_offer_id: null,
          set_by: null,
          set_at: null,
        },
      }),
    );
    mocks.setBrandProgramOrder.mockResolvedValue(view());
    renderPage();
    expect(
      await screen.findByText(
        "No Primary in Thailand yet. Pick one of the live programs with Make primary.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("No Primary yet")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Place of/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Make primary Shopee TH - KOL" }),
    ).toBeDisabled();

    fireEvent.click(
      screen.getByRole("button", { name: "Make primary Shopee TH - App" }),
    );
    await waitFor(() =>
      expect(mocks.setBrandProgramOrder).toHaveBeenCalledWith(
        "brand-1",
        "TH",
        APP.offer_id,
        0,
      ),
    );
  });

  it("shows a viewer the places in words, with no control to change them", async () => {
    mocks.apiRole = "viewer";
    renderPage();
    const app = await rowOf("Shopee TH - App");
    expect(within(app).getByText("2nd")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /^Place of/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Make primary/ })).toBeNull();
    expect(
      within(await rowOf("Shopee TH - CPS")).getByText("Primary"),
    ).toBeInTheDocument();
  });

  it("keeps Make primary on the All countries tab, saved as the brand-wide pick", async () => {
    mocks.getBrandPage.mockResolvedValue(
      view({
        view: "ALL",
        program_order: null,
        programmes: [
          { ...CPS, place: null },
          { ...APP, place: null },
          { ...KOL, place: null },
          { ...NEW, place: null },
        ],
      }),
    );
    mocks.setBrandMainLink.mockResolvedValue(view({ view: "ALL" }));
    renderPage("ALL");
    const app = await rowOf("Shopee TH - App");
    await act(async () => {});
    expect(screen.queryByRole("combobox", { name: /^Place of/ })).toBeNull();
    fireEvent.click(
      within(app).getByRole("button", { name: "Make primary Shopee TH - App" }),
    );
    await waitFor(() =>
      expect(mocks.setBrandMainLink).toHaveBeenCalledWith(
        "brand-1",
        "ALL",
        APP.offer_id,
      ),
    );
    expect(mocks.setBrandProgramOrder).not.toHaveBeenCalled();
  });
});
