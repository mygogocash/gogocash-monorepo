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
import { afterEach, describe, expect, it, vi } from "vitest";

import { opsSearchIdHref } from "@/lib/globalDashboardSearch";

const api = vi.hoisted(() => ({
  listTrackingTestOrders: vi.fn(),
  recordTrackingTestOrder: vi.fn(),
  updateTrackingTestOrderResult: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  apiRole: "support" as string | undefined,
  isHq: true,
}));
const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/trackingTestOrdersApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/trackingTestOrdersApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissions.apiRole,
    isHq: permissions.isHq,
  }),
}));
vi.mock("react-hot-toast", () => ({ default: toastMock }));

import TrackingTestOrdersPanel from "./TrackingTestOrdersPanel";

const shopeeRow = {
  id: "652a3ed1d92d82000b8b5036",
  testedAt: "2026-10-28T09:15:00.000Z",
  platform: "android",
  appVersion: "1.0.12 (131)",
  device: null,
  shopName: "Shopee TH",
  offerId: null,
  orderNumber: "241028ABCD",
  result: "waiting",
  conversionId: null,
  note: null,
  recordedBy: "ops",
  resultUpdatedAt: null,
  resultUpdatedBy: null,
};
const lazadaRow = {
  id: "652a3ed1d92d82000b8b5037",
  testedAt: "2026-10-27T03:30:00.000Z",
  platform: "ios",
  appVersion: "1.0.12 (49)",
  device: null,
  shopName: "Lazada TH",
  offerId: 520,
  orderNumber: "LZD-555",
  result: "tracked",
  conversionId: "763322654",
  note: null,
  recordedBy: "tester",
  resultUpdatedAt: "2026-10-28T12:00:00.000Z",
  resultUpdatedBy: "ops",
};

function fillRecordForm() {
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2026-10-28" },
  });
  fireEvent.change(screen.getByLabelText("Time"), {
    target: { value: "16:15" },
  });
  fireEvent.change(screen.getByLabelText("Phone"), {
    target: { value: "ios" },
  });
  fireEvent.change(screen.getByLabelText("App version"), {
    target: { value: "1.0.12 (49)" },
  });
  fireEvent.change(screen.getByLabelText("Shop"), {
    target: { value: "Lazada TH" },
  });
  fireEvent.change(screen.getByLabelText("Order number"), {
    target: { value: "LZD-777" },
  });
}

/**
 * #3133 B4: Conversion management, Test orders tab. The log is HQ only; recording
 * and setting a result mirror the API's `support` floor (the API enforces it).
 */
describe("TrackingTestOrdersPanel (#3133 B4)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    permissions.apiRole = "support";
    permissions.isHq = true;
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <TrackingTestOrdersPanel />
      </QueryClientProvider>,
    );
  }

  it("lists each test order with when, shop, phone, app version, result and who", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    renderPanel();

    const table = await screen.findByRole("table");
    for (const text of [
      "Shopee TH",
      "Android",
      "1.0.12 (131)",
      "Lazada TH",
      "iPhone",
      "ops",
    ]) {
      expect(within(table).getAllByText(text).length).toBeGreaterThan(0);
    }
    // Each row's Result dropdown also reads Waiting, Tracked and Not tracked, so
    // the labels are checked inside that row's Result cell, found by its header.
    const resultCellOf = (shop: string) => {
      const row = within(table).getByText(shop).closest("tr") as HTMLElement;
      const column = within(table)
        .getAllByRole("columnheader")
        .findIndex((header) => header.textContent === "Result");
      return within(row).getAllByRole("cell")[column] as HTMLElement;
    };
    expect(within(resultCellOf("Shopee TH")).getByText("Waiting")).toBeTruthy();
    expect(within(resultCellOf("Lazada TH")).getByText("Tracked")).toBeTruthy();
    const link = within(table).getByRole("link", { name: "763322654" });
    expect(link.getAttribute("href")).toBe(opsSearchIdHref("763322654"));
  });

  it("records a test order through the API and reloads the list", async () => {
    api.listTrackingTestOrders.mockResolvedValue([]);
    api.recordTrackingTestOrder.mockResolvedValue(lazadaRow);
    renderPanel();

    await screen.findByText("No test orders yet.");
    fillRecordForm();
    fireEvent.click(screen.getByRole("button", { name: "Save test order" }));

    await waitFor(() =>
      expect(api.recordTrackingTestOrder).toHaveBeenCalledTimes(1),
    );
    // TanStack Query also passes a context object as the second argument, so
    // assert on the first one (the saved draft) rather than the whole call.
    expect(api.recordTrackingTestOrder.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        testedAt: new Date("2026-10-28T16:15").toISOString(),
        platform: "ios",
        appVersion: "1.0.12 (49)",
        shopName: "Lazada TH",
        orderNumber: "LZD-777",
      }),
    );
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    await waitFor(() =>
      expect(api.listTrackingTestOrders).toHaveBeenCalledTimes(2),
    );
  });

  it("shows the API's reason when a save is refused", async () => {
    api.listTrackingTestOrders.mockResolvedValue([]);
    api.recordTrackingTestOrder.mockRejectedValue({
      response: {
        data: {
          message:
            "Enter when the test purchase was made: a date from 2026 on, and not in the future.",
        },
      },
    });
    renderPanel();

    await screen.findByText("No test orders yet.");
    fillRecordForm();
    fireEvent.click(screen.getByRole("button", { name: "Save test order" }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        "Enter when the test purchase was made: a date from 2026 on, and not in the future.",
      ),
    );
  });

  it("a viewer sees the log but no form and no result control", async () => {
    permissions.apiRole = "viewer";
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    renderPanel();

    await screen.findByRole("table");
    expect(
      screen.queryByRole("button", { name: "Save test order" }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Result" })).toBeNull();
    expect(
      screen.getByText(
        "Recording a test order needs the Editor role (support) or higher.",
      ),
    ).toBeTruthy();
  });

  it("is head-office only: a market admin sees why and nothing is fetched", async () => {
    permissions.isHq = false;
    renderPanel();

    expect(
      screen.getByText("The test-order log is for head-office admins only."),
    ).toBeTruthy();
    expect(api.listTrackingTestOrders).not.toHaveBeenCalled();
  });

  it("sets a row's result through the API", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    api.updateTrackingTestOrderResult.mockResolvedValue({
      ...shopeeRow,
      result: "not_tracked",
    });
    renderPanel();

    const row = (await screen.findByText("Shopee TH")).closest(
      "tr",
    ) as HTMLElement;
    fireEvent.change(within(row).getByRole("combobox", { name: "Result" }), {
      target: { value: "not_tracked" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    await waitFor(() =>
      expect(api.updateTrackingTestOrderResult).toHaveBeenCalledWith(
        shopeeRow.id,
        { result: "not_tracked" },
      ),
    );
  });

  it("says so when nothing is logged yet", async () => {
    api.listTrackingTestOrders.mockResolvedValue([]);
    renderPanel();

    expect(await screen.findByText("No test orders yet.")).toBeTruthy();
  });

  it("shows a load error with a retry", async () => {
    api.listTrackingTestOrders
      .mockRejectedValueOnce({
        response: {
          data: {
            message: "The test-order log is for head-office admins only.",
          },
        },
      })
      .mockResolvedValueOnce([]);
    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "The test-order log is for head-office admins only.",
    );
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("No test orders yet.")).toBeTruthy();
  });

  it("shows each row's offer id in its own column, or a dash when it has none", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    renderPanel();

    const table = await screen.findByRole("table");
    const column = within(table)
      .getAllByRole("columnheader")
      .findIndex((header) => header.textContent === "Offer id");
    const cellOf = (shop: string) => {
      const row = within(table).getByText(shop).closest("tr") as HTMLElement;
      return within(row).getAllByRole("cell")[column] as HTMLElement;
    };
    expect(cellOf("Lazada TH").textContent).toBe("520");
    expect(cellOf("Shopee TH").textContent).toBe("—");
  });

  it("links a row to a partner record id typed in its box, and saves it with the result", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    api.updateTrackingTestOrderResult.mockResolvedValue({
      ...shopeeRow,
      conversionId: "763322654",
    });
    renderPanel();

    const row = (await screen.findByText("Shopee TH")).closest(
      "tr",
    ) as HTMLElement;
    fireEvent.change(within(row).getByLabelText("Partner record id"), {
      target: { value: "763322654" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    await waitFor(() =>
      expect(api.updateTrackingTestOrderResult).toHaveBeenCalledWith(
        shopeeRow.id,
        { result: "waiting", conversionId: "763322654" },
      ),
    );
  });

  it("clears a row's partner record id when its box is emptied and saved", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow, lazadaRow]);
    api.updateTrackingTestOrderResult.mockResolvedValue({
      ...lazadaRow,
      conversionId: null,
    });
    renderPanel();

    const row = (await screen.findByText("Lazada TH")).closest(
      "tr",
    ) as HTMLElement;
    const box = within(row).getByLabelText(
      "Partner record id",
    ) as HTMLInputElement;
    expect(box.value).toBe("763322654");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    await waitFor(() =>
      expect(api.updateTrackingTestOrderResult).toHaveBeenCalledWith(
        lazadaRow.id,
        { result: "tracked", conversionId: null },
      ),
    );
  });

  it("refuses a partner record id that is not 1 to 16 digits, before any save", async () => {
    api.listTrackingTestOrders.mockResolvedValue([shopeeRow]);
    renderPanel();

    const row = (await screen.findByText("Shopee TH")).closest(
      "tr",
    ) as HTMLElement;
    fireEvent.change(within(row).getByLabelText("Partner record id"), {
      target: { value: "abc" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    expect(toastMock.error).toHaveBeenCalledWith(
      "The partner record id is 1 to 16 digits.",
    );
    expect(api.updateTrackingTestOrderResult).not.toHaveBeenCalled();

    fireEvent.change(within(row).getByLabelText("Partner record id"), {
      target: { value: "12345678901234567" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    expect(toastMock.error).toHaveBeenCalledTimes(2);
    expect(toastMock.error).toHaveBeenLastCalledWith(
      "The partner record id is 1 to 16 digits.",
    );
    expect(api.updateTrackingTestOrderResult).not.toHaveBeenCalled();

    api.updateTrackingTestOrderResult.mockResolvedValue({
      ...shopeeRow,
      conversionId: "1234567890123456",
    });
    fireEvent.change(within(row).getByLabelText("Partner record id"), {
      target: { value: "1234567890123456" },
    });
    fireEvent.click(within(row).getByRole("button", { name: "Save result" }));

    await waitFor(() =>
      expect(api.updateTrackingTestOrderResult).toHaveBeenCalledWith(
        shopeeRow.id,
        { result: "waiting", conversionId: "1234567890123456" },
      ),
    );
  });

  it("a viewer sees the offer id but no partner record box", async () => {
    permissions.apiRole = "viewer";
    api.listTrackingTestOrders.mockResolvedValue([lazadaRow]);
    renderPanel();

    const table = await screen.findByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: "Offer id" }),
    ).toBeTruthy();
    expect(within(table).getByText("520")).toBeTruthy();
    expect(screen.queryByLabelText("Partner record id")).toBeNull();
  });
});
