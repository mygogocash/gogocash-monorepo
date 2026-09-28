// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getTrackingLinks: vi.fn() }));
vi.mock("@/lib/api/adminModulesApi", () => api);

import DeeplinkTable from "./DeeplinkTable";

const ROW = {
  id: "d1",
  userId: "68bf99fed9667685c1637607",
  email: "member@example.com",
  source: "involve",
  offerId: 5116,
  offerName: "Makro PRO TH - CPS",
  deeplink: "https://invol.co/abc",
  clicks: 2,
  lastClickAt: "2026-09-28T02:42:10.000Z",
  createDate: "2026-09-28T02:41:00.000Z",
  updateDate: "2026-09-28T02:42:00.000Z",
};

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DeeplinkTable />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getTrackingLinks.mockResolvedValue({
    data: [ROW],
    page: 1,
    limit: 20,
    total: 1,
    totalPages: 1,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
  vi.clearAllMocks();
});

describe("DeeplinkTable list layout", () => {
  it("given a phone-width container > then each tracking link is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Makro PRO TH - CPS").length).toBeGreaterThan(0);
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    expect(
      await screen.findByRole("columnheader", { name: "USER ID" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});

describe("DeeplinkTable data (#2882)", () => {
  it("shows the tracking links the API returns, not sample rows", async () => {
    renderTable();
    expect(await screen.findByText("member@example.com")).toBeInTheDocument();
    expect(screen.getByText("Total: 1")).toBeInTheDocument();
    expect(screen.getByText("Involve")).toBeInTheDocument();
    expect(screen.queryByText("alice@example.com")).not.toBeInTheDocument();
    expect(api.getTrackingLinks).toHaveBeenCalledWith({
      page: 1,
      limit: 20,
      search: "",
    });
  });

  it("sends the search to the API", async () => {
    renderTable();
    await screen.findByText("member@example.com");
    fireEvent.change(screen.getByLabelText("Search tracking links"), {
      target: { value: " member@ " },
    });
    await waitFor(
      () =>
        expect(api.getTrackingLinks).toHaveBeenLastCalledWith({
          page: 1,
          limit: 20,
          search: "member@",
        }),
      { timeout: 2000 },
    );
  });

  it("says so when the API fails instead of showing an empty table", async () => {
    api.getTrackingLinks.mockRejectedValue(new Error("boom"));
    renderTable();
    expect(
      await screen.findByText("Could not load tracking links"),
    ).toBeInTheDocument();
  });
});
