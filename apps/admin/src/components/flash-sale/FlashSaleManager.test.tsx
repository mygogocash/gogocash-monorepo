// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FlashSaleAdminCampaign } from "@gogocash/contracts";
import {
  createAdminFlashSale,
  deleteAdminFlashSale,
  fetchAdminFlashSales,
  fetchFlashSaleOfferLabel,
  searchFlashSaleBrands,
  searchFlashSaleCoupons,
  updateAdminFlashSale,
} from "@/lib/flashSaleApi";
import FlashSaleManager from "./FlashSaleManager";

vi.mock("@/lib/flashSaleApi", () => ({
  ADMIN_FLASH_SALES_PATH: "/admin/flash-sales",
  FLASH_SALE_PICKER_RESULTS_LIMIT: 100,
  createAdminFlashSale: vi.fn(),
  deleteAdminFlashSale: vi.fn(),
  fetchAdminFlashSales: vi.fn(),
  fetchFlashSaleOfferLabel: vi.fn(),
  searchFlashSaleBrands: vi.fn(),
  searchFlashSaleCoupons: vi.fn(),
  updateAdminFlashSale: vi.fn(),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/flash-sale",
  useSearchParams: () => searchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/components/market/CmsMarketScopeBar", () => ({
  default: ({ market }: { market: string }) => (
    <div data-testid="market-scope">{market}</div>
  ),
}));

let canManage = true;
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "banner:view" ||
      (canManage && permission === "banner:manage"),
    canMutateGlobal: true,
    countrySet: "all",
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));

const fetchListMock = vi.mocked(fetchAdminFlashSales);
const createMock = vi.mocked(createAdminFlashSale);
const updateMock = vi.mocked(updateAdminFlashSale);
const deleteMock = vi.mocked(deleteAdminFlashSale);
const couponSearchMock = vi.mocked(searchFlashSaleCoupons);
const brandSearchMock = vi.mocked(searchFlashSaleBrands);
const offerLabelMock = vi.mocked(fetchFlashSaleOfferLabel);

function campaign(
  patch: Partial<FlashSaleAdminCampaign> = {},
): FlashSaleAdminCampaign {
  return {
    id: "fs-1",
    market: "TH",
    title: "Payday flash",
    subtitle: null,
    startsAt: "2026-09-28T03:00:00.000Z",
    endsAt: "2026-09-28T15:00:00.000Z",
    enabled: true,
    items: [{ kind: "offer", refId: "o1" }],
    createdAt: "2026-09-27T01:00:00.000Z",
    updatedAt: "2026-09-27T01:00:00.000Z",
    ...patch,
  };
}

function renderManager() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <FlashSaleManager />
    </QueryClientProvider>,
  );
}

async function typeTime(label: string, hh: string, mm: string) {
  await userEvent.type(screen.getByLabelText(`${label} — hour (00–23)`), hh);
  await userEvent.type(screen.getByLabelText(`${label} — minute (00–59)`), mm);
}

beforeEach(() => {
  canManage = true;
  searchParams = new URLSearchParams();
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  fetchListMock.mockReset();
  createMock.mockReset();
  updateMock.mockReset();
  deleteMock.mockReset();
  couponSearchMock.mockReset();
  brandSearchMock.mockReset();
  offerLabelMock.mockReset();
  couponSearchMock.mockResolvedValue([
    {
      kind: "coupon",
      refId: "c1",
      label: "Shopee 10% off",
      detail: "Coupon · Shopee · Active",
      unavailableReason: null,
    },
    {
      kind: "coupon",
      refId: "c2",
      label: "Old deal",
      detail: "Coupon · Shopee · Expired",
      unavailableReason: "Expired coupons cannot be added.",
    },
  ]);
  brandSearchMock.mockResolvedValue([
    {
      kind: "offer",
      refId: "o1",
      label: "Shopee",
      detail: "Brand",
      unavailableReason: null,
    },
  ]);
  offerLabelMock.mockResolvedValue("Shopee");
});

afterEach(cleanup);

describe("FlashSaleManager > list", () => {
  it("lists the market's campaigns with status and times in the labelled market timezone", async () => {
    fetchListMock.mockResolvedValue([campaign()]);

    renderManager();

    expect(await screen.findByText("Payday flash")).toBeInTheDocument();
    expect(fetchListMock).toHaveBeenCalledWith("TH");
    expect(
      screen.getAllByText(/Asia\/Bangkok \(UTC\+7\)/).length,
    ).toBeGreaterThan(0);
    const row = screen.getByRole("listitem", { name: "Payday flash" });
    expect(within(row).getByText("2026-09-28 10:00")).toBeInTheDocument();
    expect(within(row).getByText("2026-09-28 22:00")).toBeInTheDocument();
    expect(within(row).getByText("1 item")).toBeInTheDocument();
    expect(within(row).getByText(/Scheduled|Live|Ended/)).toBeInTheDocument();
  });

  it("scopes the list to the market in the URL", async () => {
    searchParams = new URLSearchParams("market=vn");
    fetchListMock.mockResolvedValue([]);

    renderManager();

    expect(
      await screen.findByText(/No flash sales for VN yet/),
    ).toBeInTheDocument();
    expect(fetchListMock).toHaveBeenCalledWith("VN");
    expect(
      screen.getAllByText(/Asia\/Ho_Chi_Minh \(UTC\+7\)/).length,
    ).toBeGreaterThan(0);
  });

  it("shows a load failure verbatim (mock mode has no route) instead of an empty list", async () => {
    fetchListMock.mockRejectedValue({
      status: 404,
      data: { message: "Mock endpoint not found: GET /admin/flash-sales" },
    });

    renderManager();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Mock endpoint not found: GET /admin/flash-sales",
    );
    expect(screen.queryByText(/No flash sales for/)).toBeNull();
  });

  it("gives view-only admins no way to create, edit or delete", async () => {
    canManage = false;
    fetchListMock.mockResolvedValue([campaign()]);

    renderManager();

    await screen.findByText("Payday flash");
    expect(
      screen.getByRole("button", { name: "New flash sale" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Edit Payday flash" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete Payday flash" }),
    ).toBeNull();
    expect(screen.getByText(/banner:manage/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Theme")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset appearance" }),
    ).toBeNull();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("deletes a campaign only after confirmation, then reloads the list", async () => {
    fetchListMock.mockResolvedValueOnce([campaign()]).mockResolvedValueOnce([]);
    deleteMock.mockResolvedValue(undefined);

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "Delete Payday flash" }),
    );
    expect(deleteMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith("fs-1"));
    await waitFor(() => expect(fetchListMock).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalled();
  });
});

describe("FlashSaleManager > editor", () => {
  it("validates all six custom colors and retains them after a failed save and retry", async () => {
    fetchListMock.mockResolvedValue([campaign()]);
    updateMock.mockRejectedValueOnce({
      data: { message: "Appearance rejected by policy." },
    });
    renderManager();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    fireEvent.change(screen.getByLabelText("Theme"), {
      target: { value: "custom" },
    });
    const values = {
      "Light background": "#FFFFFF",
      "Light text": "#111111",
      "Light accent": "#005500",
      "Dark background": "#111111",
      "Dark text": "#FFFFFF",
      "Dark accent": "#66FF99",
    };
    for (const [label, value] of Object.entries(values))
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const save = screen.getByRole("button", { name: "Save flash sale" });
    fireEvent.change(screen.getByLabelText("Light text"), {
      target: { value: "#11111180" },
    });
    expect(save).toBeDisabled();
    expect(screen.getAllByText(/opaque #RRGGBB/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Light text"), {
      target: { value: "#FFFFFF" },
    });
    expect(save).toBeDisabled();
    expect(screen.getAllByText(/at least 4.5:1/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Light text"), {
      target: { value: "#111111" },
    });
    expect(screen.getByTestId("flash-sale-bar-preview")).toHaveStyle({
      background: "#FFFFFF",
      color: "#111111",
    });
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByTestId("flash-sale-hero-preview")).toHaveStyle({
      background: "#111111",
      color: "#FFFFFF",
    });
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Appearance rejected by policy.",
    );
    for (const [label, value] of Object.entries(values))
      expect(screen.getByLabelText(label)).toHaveValue(value);
    const appearance = {
      preset: "custom",
      light: { background: "#FFFFFF", text: "#111111", accent: "#005500" },
      dark: { background: "#111111", text: "#FFFFFF", accent: "#66FF99" },
    } as const;
    updateMock.mockResolvedValue(campaign({ appearance }));
    fetchListMock.mockResolvedValue([campaign({ appearance })]);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByLabelText("Theme")).toBeNull());
    await userEvent.click(
      screen.getByRole("button", { name: "Edit Payday flash" }),
    );
    expect(screen.getByLabelText("Theme")).toHaveValue("custom");
    for (const [label, value] of Object.entries(values))
      expect(screen.getByLabelText(label)).toHaveValue(value);
  });

  it("edits a local appearance preview, saves it, reloads it, and resets with null", async () => {
    let stored = campaign();
    fetchListMock.mockImplementation(async () => [stored]);
    updateMock.mockImplementation(async (_id, input) => {
      stored = { ...stored, ...input };
      return stored;
    });
    renderManager();
    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    expect(screen.getByLabelText("Theme")).toHaveValue("coral");
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(
      screen.getByRole("button", { name: "Save flash sale" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    fireEvent.change(screen.getByLabelText("Theme"), {
      target: { value: "green" },
    });
    expect(screen.getByTestId("flash-sale-bar-preview")).toHaveStyle({
      color: "#172D25",
    });
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByTestId("flash-sale-bar-preview")).toHaveStyle({
      color: "#F1FFF9",
    });
    expect(updateMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save flash sale" }));
    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        "fs-1",
        expect.objectContaining({ appearance: { preset: "green" } }),
      ),
    );
    await waitFor(() => expect(screen.queryByLabelText("Theme")).toBeNull());
    await userEvent.click(
      screen.getByRole("button", { name: "Edit Payday flash" }),
    );
    expect(screen.getByLabelText("Theme")).toHaveValue("green");
    fireEvent.click(screen.getByRole("button", { name: "Reset appearance" }));
    expect(screen.getByLabelText("Theme")).toHaveValue("coral");
    fireEvent.click(screen.getByRole("button", { name: "Save flash sale" }));
    await waitFor(() =>
      expect(updateMock).toHaveBeenLastCalledWith(
        "fs-1",
        expect.objectContaining({
          appearance: null,
          startsAt: "2026-09-28T10:00:00+07:00",
        }),
      ),
    );
  });

  it("creates a campaign with offset instants and the picked items, then reloads", async () => {
    fetchListMock.mockResolvedValue([]);
    createMock.mockResolvedValue(campaign({ id: "srv-1" }));

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "New flash sale" }),
    );
    const save = screen.getByRole("button", { name: "Save flash sale" });
    expect(save).toBeDisabled();
    expect(screen.getByText("Enter a title.")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("Title"), "Payday flash");
    await userEvent.type(
      screen.getByLabelText("Promise line (optional)"),
      "Today only",
    );
    await userEvent.type(screen.getByLabelText("Start date"), "2026-09-28");
    await userEvent.type(screen.getByLabelText("End date"), "2026-09-28");
    await typeTime("Start time", "10", "00");
    await typeTime("End time", "22", "00");

    await userEvent.click(
      await screen.findByRole("button", { name: "Add Shopee 10% off" }),
    );
    expect(screen.getByRole("button", { name: "Add Old deal" })).toBeDisabled();
    expect(
      screen.getByText("Expired coupons cannot be added."),
    ).toBeInTheDocument();

    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);

    await waitFor(() =>
      expect(createMock).toHaveBeenCalledWith({
        market: "TH",
        title: "Payday flash",
        subtitle: "Today only",
        startsAt: "2026-09-28T10:00:00+07:00",
        endsAt: "2026-09-28T22:00:00+07:00",
        enabled: true,
        items: [{ kind: "coupon", refId: "c1" }],
      }),
    );
    await waitFor(() => expect(fetchListMock).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalledWith("Flash sale saved.");
    expect(
      screen.queryByRole("button", { name: "Save flash sale" }),
    ).toBeNull();
  });

  it("shows the server's validation message verbatim and keeps the draft open", async () => {
    fetchListMock.mockResolvedValue([campaign()]);
    updateMock.mockRejectedValue({
      status: 400,
      data: {
        message:
          "Flash sale overlaps another enabled campaign in TH (Mid-month flash).",
      },
    });

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    const title = screen.getByLabelText("Title");
    expect(title).toHaveValue("Payday flash");
    expect(
      await screen.findByText("Shopee", { selector: "li *" }),
    ).toBeInTheDocument();

    fireEvent.change(title, { target: { value: "Payday flash v2" } });
    await userEvent.click(
      screen.getByRole("button", { name: "Save flash sale" }),
    );

    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        "fs-1",
        expect.objectContaining({
          title: "Payday flash v2",
          startsAt: "2026-09-28T10:00:00+07:00",
          endsAt: "2026-09-28T22:00:00+07:00",
          items: [{ kind: "offer", refId: "o1" }],
        }),
      ),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Flash sale overlaps another enabled campaign in TH (Mid-month flash).",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toHaveValue("Payday flash v2");
  });

  it("blocks a window longer than 48 hours before any request is sent", async () => {
    fetchListMock.mockResolvedValue([
      campaign({
        startsAt: "2026-09-28T03:00:00.000Z",
        endsAt: "2026-09-30T03:00:00.000Z",
      }),
    ]);

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    const endMinute = screen.getByLabelText("End time — minute (00–59)");
    await userEvent.clear(endMinute);
    await userEvent.type(endMinute, "01");

    expect(
      await screen.findByText("The window can be at most 48 hours."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save flash sale" }),
    ).toBeDisabled();
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("searches brands inside the campaign market and refuses a duplicate", async () => {
    searchParams = new URLSearchParams("market=PH");
    fetchListMock.mockResolvedValue([campaign({ market: "PH" })]);

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Brands" }));
    await userEvent.type(screen.getByLabelText("Search brands in PH"), "sho");

    await waitFor(() =>
      expect(brandSearchMock).toHaveBeenLastCalledWith("sho", "PH"),
    );
    const add = await screen.findByRole("button", { name: "Add Shopee" });
    expect(add).toBeDisabled();
    expect(screen.getByText("Already added.")).toBeInTheDocument();
  });

  it("previews the bar with the admin promise and the item names, never a value it cannot know", async () => {
    fetchListMock.mockResolvedValue([
      campaign({ subtitle: "Up to 50% today" }),
    ]);

    renderManager();

    await userEvent.click(
      await screen.findByRole("button", { name: "Edit Payday flash" }),
    );
    const preview = screen.getByRole("region", { name: "Member preview" });
    // The promise sits on the bar and under the page hero.
    expect(within(preview).getAllByText("Up to 50% today")).toHaveLength(2);
    expect(within(preview).getByText("Flash Sale")).toBeInTheDocument();
    expect(await within(preview).findByText("Shopee")).toBeInTheDocument();
    expect(preview.textContent).not.toMatch(/฿|sold/i);
  });
});
