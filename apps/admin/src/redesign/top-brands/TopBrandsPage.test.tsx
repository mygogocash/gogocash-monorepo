// @vitest-environment happy-dom
/**
 * Top brands redesign (#4218): one render test per drawn state 1A–1F,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_OFFERS,
  FIXTURE_TOP_BRANDS_1A,
  FIXTURE_TOP_BRANDS_EMPTY,
  FIXTURE_TOP_BRANDS_FULL,
} from "./topBrandsFixtures";

const api = vi.hoisted(() => ({
  getTopBrands: vi.fn(),
  saveTopBrands: vi.fn(),
}));

const fetchOffersListMock = vi.hoisted(() => vi.fn());

const perms = vi.hoisted(() => ({
  manage: true,
  role: "admin" as string,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getTopBrands: api.getTopBrands,
    saveTopBrands: api.saveTopBrands,
  },
}));

vi.mock("@/lib/query/offersQueries", () => ({
  offersListQueryKey: (query: { search?: string; market?: string }) => [
    "offers",
    "list",
    query.search ?? "",
    query.market ?? "",
  ],
  fetchOffersList: fetchOffersListMock,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "brands:manage" ? perms.manage : true,
    role: perms.role,
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
      },
    },
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/utils/helper", () => ({
  pathImage: (src: string) => `/media/${src}`,
}));

import TopBrandsPage from "./TopBrandsPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TopBrandsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  perms.role = "admin";
  api.getTopBrands.mockResolvedValue({ ...FIXTURE_TOP_BRANDS_1A });
  api.saveTopBrands.mockResolvedValue({ ...FIXTURE_TOP_BRANDS_1A });
  fetchOffersListMock.mockResolvedValue({
    data: FIXTURE_OFFERS,
    page: 1,
    limit: 24,
    total: FIXTURE_OFFERS.length,
    totalPages: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TopBrandsPage: drawn states", () => {
  it("1A Top brands: count, device toggle, ordered list, phone preview", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Top brands" }),
    ).toBeTruthy();
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Lazada TH").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);
    expect(screen.getByText("3 of 30")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Phone" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Computer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeTruthy();
    expect(screen.getByLabelText("Home preview, TH")).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Top brands in show order" }),
    ).toBeTruthy();
  });

  it("1B Add a brand: matches with logo, Added, switched-off greyed", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Shopee TH");
    await user.click(screen.getByRole("button", { name: "Add a brand" }));
    const panel = await screen.findByRole("dialog", { name: "Add a brand" });
    expect(panel.className).toContain("w-[440px]");
    await user.type(within(panel).getByLabelText("Brand name"), "a");
    const matches = await within(panel).findByLabelText("Brand matches");
    expect(
      within(matches).getByRole("button", { name: "Shopee TH, Added" }),
    ).toBeDisabled();
    expect(
      within(matches).getByRole("button", {
        name: "Quiet Brand, switched off",
      }),
    ).toBeDisabled();
    expect(
      within(matches).getByRole("button", { name: "Add Extra Mart" }),
    ).toBeEnabled();
  });

  it("1C Unsaved changes: bar after remove, Discard restores", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    expect(
      await screen.findByRole("region", { name: "Unsaved changes" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    ).toBeTruthy();
    expect(screen.queryAllByText("Banana Store")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "Unsaved changes" }),
      ).toBeNull();
    });
    expect(screen.getAllByText("Banana Store").length).toBeGreaterThan(0);
  });

  it("1D The list is full: Add disabled at 30", async () => {
    api.getTopBrands.mockResolvedValueOnce({ ...FIXTURE_TOP_BRANDS_FULL });
    renderPage();
    expect(await screen.findByText("30 of 30")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeDisabled();
    expect(screen.getByText(/The list is full \(30 brands\)/)).toBeTruthy();
  });

  it("1E Saved: toast after save writes the same order to both lists", async () => {
    const user = userEvent.setup();
    api.saveTopBrands.mockResolvedValueOnce({
      ...FIXTURE_TOP_BRANDS_1A,
      order: ["o-shopee", "o-lazada"],
      orderDesktop: ["o-shopee", "o-lazada"],
      orderMobile: ["o-shopee", "o-lazada"],
      brands: FIXTURE_TOP_BRANDS_1A.brands!.slice(0, 2),
      brandsDesktop: FIXTURE_TOP_BRANDS_1A.brandsDesktop!.slice(0, 2),
      brandsMobile: FIXTURE_TOP_BRANDS_1A.brandsMobile!.slice(0, 2),
      items: FIXTURE_TOP_BRANDS_1A.items!.slice(0, 2),
    });
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.getByText("Top brands for Thailand")).toBeTruthy();
    await waitFor(() => {
      expect(api.saveTopBrands).toHaveBeenCalled();
    });
    const [payload, market] = api.saveTopBrands.mock.calls[0]!;
    expect(market).toBeUndefined();
    expect(
      payload.brandsDesktop.map((row: { offerId: string }) => row.offerId),
    ).toEqual(["o-shopee", "o-lazada"]);
    expect(
      payload.brandsMobile.map((row: { offerId: string }) => row.offerId),
    ).toEqual(["o-shopee", "o-lazada"]);
  });

  it("1F None yet in this country", async () => {
    api.getTopBrands.mockResolvedValueOnce({ ...FIXTURE_TOP_BRANDS_EMPTY });
    renderPage();
    expect(await screen.findByText("None yet in this country")).toBeTruthy();
    expect(
      screen.getByText(
        /Add a brand to choose what members see first on the app home/,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a brand" })).toBeTruthy();
    expect(screen.getByText("No brands yet")).toBeTruthy();
  });
});

describe("TopBrandsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit controls", async () => {
    perms.manage = false;
    perms.role = "viewer";
    renderPage();
    expect((await screen.findAllByText("Shopee TH")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Add a brand" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole("button", { name: /Move Shopee TH/ })).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Unsaved changes" }),
    ).toBeNull();
  });

  it("a server refusal shows its words", async () => {
    const user = userEvent.setup();
    api.saveTopBrands.mockRejectedValueOnce({
      response: {
        status: 403,
        data: { message: "You cannot edit top brands in this market." },
      },
    });
    renderPage();
    await screen.findAllByText("Banana Store");
    await user.click(
      screen.getByRole("button", { name: "Remove Banana Store" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Save top brands for Thailand" }),
    );
    expect(
      await screen.findByText("You cannot edit top brands in this market."),
    ).toBeTruthy();
  });

  it("Escape closes the add panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByText("Shopee TH");
    await user.click(screen.getByRole("button", { name: "Add a brand" }));
    expect(
      await screen.findByRole("dialog", { name: "Add a brand" }),
    ).toBeTruthy();
    await act(async () => {
      await user.keyboard("{Escape}");
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add a brand" })).toBeNull();
    });
  });
});
