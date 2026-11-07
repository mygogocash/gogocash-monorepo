// @vitest-environment happy-dom
/**
 * Flash sale redesign (#4240): one render test per drawn state 1A–1F,
 * plus the viewer permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_COULD_NOT_SAVE,
  FIXTURE_LIST_1A,
  FIXTURE_LIVE,
  FIXTURE_NOW_MS,
  FIXTURE_PICKER_COUPONS,
} from "./flashSaleFixtures";
import { LIVE_EDIT_WARNING } from "./flashSaleModel";

const api = vi.hoisted(() => ({
  fetchAdminFlashSales: vi.fn(),
  createAdminFlashSale: vi.fn(),
  updateAdminFlashSale: vi.fn(),
  searchFlashSaleCoupons: vi.fn(),
  searchFlashSaleBrands: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

const nav = vi.hoisted(() => ({
  market: "TH",
  replace: vi.fn(),
}));

vi.mock("@/lib/flashSaleApi", () => ({
  fetchAdminFlashSales: api.fetchAdminFlashSales,
  createAdminFlashSale: api.createAdminFlashSale,
  updateAdminFlashSale: api.updateAdminFlashSale,
  deleteAdminFlashSale: vi.fn(),
  searchFlashSaleCoupons: api.searchFlashSaleCoupons,
  searchFlashSaleBrands: api.searchFlashSaleBrands,
}));

vi.mock("@/components/flash-sale/useNowMs", () => ({
  useNowMs: () => FIXTURE_NOW_MS,
}));

vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    options: [
      { value: "TH", label: "Thailand" },
      { value: "VN", label: "Vietnam" },
    ],
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/flash-sale",
  useRouter: () => ({ replace: nav.replace }),
  useSearchParams: () => ({
    get: (key: string) => (key === "market" ? nav.market : null),
    toString: () => (nav.market ? `market=${nav.market}` : ""),
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
    ready: true,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FlashSalePage from "./FlashSalePage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedViewport";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <FlashSalePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  nav.market = "TH";
  api.fetchAdminFlashSales.mockResolvedValue([...FIXTURE_LIST_1A]);
  api.createAdminFlashSale.mockResolvedValue(FIXTURE_LIVE);
  api.updateAdminFlashSale.mockResolvedValue(FIXTURE_LIVE);
  api.searchFlashSaleCoupons.mockResolvedValue([...FIXTURE_PICKER_COUPONS]);
  api.searchFlashSaleBrands.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FlashSalePage: drawn states", () => {
  it("1A Flash sale", async () => {
    renderPage();
    expect(await screen.findByText("Lunch flash")).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 1, name: "Flash sale" }),
    ).toBeTruthy();
    expect(screen.getByText("Up to ฿100 off")).toBeTruthy();
    expect(screen.getByText("Weekend flash")).toBeTruthy();
    expect(screen.getByText("Morning flash")).toBeTruthy();
    expect(screen.getByText("Draft strip")).toBeTruthy();
    expect(screen.getByText("Live now")).toBeTruthy();
    expect(screen.getAllByText("Starts later").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ended").length).toBeGreaterThan(0);
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByText("3 items")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New flash sale" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit Lunch flash" }),
    ).toBeTruthy();
  });

  it("1A a frame with no sale > Clear filters lets go of the frame and lists every sale again (#5812 review M3)", async () => {
    // Lunch flash is the only live sale: without it the Live now frame is empty.
    const notLive = FIXTURE_LIST_1A.filter((sale) => sale.id !== "fs-live");
    api.fetchAdminFlashSales.mockResolvedValue(notLive);
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Weekend flash");
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(
      notLive.length,
    );
    await user.click(screen.getByRole("button", { name: /^Live now/ }));
    expect(
      screen.getByRole("button", { name: /^Live now/, pressed: true }),
    ).toBeTruthy();
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No flash sales match")).toBeTruthy();
    await user.click(clear);
    expect(
      screen.getByRole("button", { name: /^Live now/, pressed: false }),
    ).toBeTruthy();
    expect(screen.queryByText("No flash sales match")).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(
      notLive.length,
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("1B New flash sale", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lunch flash");
    await user.click(screen.getByRole("button", { name: "New flash sale" }));
    const panel = await screen.findByRole("dialog", { name: "New flash sale" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Title")).toHaveValue("");
    expect(within(panel).getByLabelText(/Promise line/)).toHaveValue("");
    expect(within(panel).getByLabelText("Look")).toHaveValue("coral");
    expect(within(panel).getByRole("checkbox", { name: "On" })).toBeChecked();
    expect(
      within(panel).getAllByText(/real value and a real countdown/i).length,
    ).toBeGreaterThan(0);
    expect(within(panel).getByRole("button", { name: "Save" })).toBeTruthy();
    // A name on a div with no role is never read out (axe
    // aria-prohibited-attr, #5728 review L2): the preview is a named group.
    expect(
      within(panel).getByRole("group", { name: "Member strip preview" }),
    ).toHaveTextContent(/real value and a real countdown/i);
  });

  it("1C Edit while live", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Lunch flash" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Lunch flash" });
    expect(within(panel).getByText(LIVE_EDIT_WARNING)).toBeTruthy();
    expect(within(panel).getByLabelText("Title")).toHaveValue("Lunch flash");
    expect(within(panel).getAllByText("Live").length).toBeGreaterThan(0);
  });

  it("1D Two overlap", async () => {
    const user = userEvent.setup();
    api.createAdminFlashSale.mockRejectedValue({
      response: { data: { message: FIXTURE_COULD_NOT_SAVE } },
    });
    renderPage();
    await screen.findByText("Lunch flash");
    await user.click(screen.getByRole("button", { name: "New flash sale" }));
    const panel = await screen.findByRole("dialog", { name: "New flash sale" });
    await user.type(within(panel).getByLabelText("Title"), "Clash sale");
    await user.type(within(panel).getByLabelText("Start date"), "2026-10-28");
    await user.type(within(panel).getByLabelText("Start time"), "11:00");
    await user.type(within(panel).getByLabelText("End date"), "2026-10-29");
    await user.type(within(panel).getByLabelText("End time"), "11:00");
    // Add one item so window validation can pass locally.
    await user.click(within(panel).getByRole("button", { name: "Coupons" }));
    await waitFor(() => {
      expect(within(panel).getByRole("button", { name: /NEW50/ })).toBeTruthy();
    });
    await user.click(within(panel).getByRole("button", { name: /NEW50/ }));
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Only one Flash Sale can be enabled/,
    );
  });

  it("1E Saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Edit Lunch flash" }),
    );
    const panel = await screen.findByRole("dialog", { name: "Lunch flash" });
    await user.clear(within(panel).getByLabelText("Title"));
    await user.type(within(panel).getByLabelText("Title"), "Lunch flash plus");
    await user.click(within(panel).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    await waitFor(() => {
      expect(api.updateAdminFlashSale).toHaveBeenCalled();
    });
  });

  it("1F None yet", async () => {
    api.fetchAdminFlashSales.mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByText("None yet")).toBeTruthy();
    expect(
      screen.getByText(/Add a flash sale to run a short window/),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "New flash sale" }).length,
    ).toBeGreaterThan(0);
  });
});

describe("FlashSalePage: permissions", () => {
  it("viewer analyst@gogocash.co sees no edit controls", async () => {
    perms.role = "viewer";
    perms.denied.add("banner:manage");
    renderPage();
    expect(await screen.findByText("Lunch flash")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New flash sale" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit Lunch flash" }),
    ).toBeNull();
  });
});

describe("FlashSalePage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("each sale is a card with its status, times, item count and Edit, and no table", async () => {
    stubViewport(390);
    renderPage();
    const list = await screen.findByRole("list", { name: "Flash sales" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items.length).toBeGreaterThan(3);
    // The page has only its h1 above the list, so each card is an h2 (#5707
    // review round 1, L3), and the heading adds the start, so two sales with
    // one title read apart (L4).
    const lunch = items.find((item) =>
      within(item).queryByRole("heading", {
        level: 2,
        name: "Flash sale Lunch flash, starts 28/10/2026 · 10:00",
      }),
    ) as HTMLElement;
    expect(lunch).toBeTruthy();
    expect(within(lunch).getByText("Live").closest("details")).toBeNull();
    expect(within(lunch).getAllByText("28/10/2026 · 10:00")).not.toHaveLength(
      0,
    );
    expect(within(lunch).getByText(/items?$/)).toBeInTheDocument();
    // Every fact on the card's face, never under More details (L1).
    expectOnCardFace(lunch, {
      status: "Live",
      starts: "28/10/2026 · 10:00",
      ends: "28/10/2026 · 22:00",
      coupons: /\d+ items?$/,
    });
    expect(
      within(lunch)
        .getByRole("button", { name: "Edit Lunch flash" })
        .closest("details"),
    ).toBeNull();
  });

  it("a viewer's cards carry no Edit", async () => {
    stubViewport(390);
    perms.role = "viewer";
    perms.denied.add("banner:manage");
    renderPage();
    const list = await screen.findByRole("list", { name: "Flash sales" });
    expect(
      within(list).queryAllByRole("button", { name: /^Edit / }),
    ).toHaveLength(0);
  });
});
