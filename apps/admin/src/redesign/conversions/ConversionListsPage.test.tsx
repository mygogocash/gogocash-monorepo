// @vitest-environment happy-dom
/**
 * Conversion lists (tab 20, #4205): one render test per drawn board 1A to 1E,
 * the permission rules, and the two parts that wait on the server (#4361
 * counts, #4364 export).
 */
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResponseConversion } from "@/types/api";

import type { ConversionRow } from "./conversionListModel";

const api = vi.hoisted(() => ({
  getConversion: vi.fn(),
  getConversionListSummary: vi.fn(),
  exportConversionListCsv: vi.fn(),
  downloadCsv: vi.fn(),
}));

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  apiRole: "superadmin" as string,
  countrySet: "all" as string | string[],
}));

const url = vi.hoisted(() => ({ params: {} as Record<string, string> }));

vi.mock("@/lib/api", () => ({
  apiClient: { getConversion: api.getConversion },
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getConversionListSummary: api.getConversionListSummary,
}));

vi.mock("@/lib/api/adminV2ConversionsPartnersApi", () => ({
  exportConversionListCsv: api.exportConversionListCsv,
}));

vi.mock("@/lib/csvExport", () => ({ downloadCsv: api.downloadCsv }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => url.params[key] ?? null,
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/conversion",
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    isHq: perms.countrySet === "all",
    can: (permission: string) =>
      perms.role === "viewer" ? permission.endsWith(":view") : true,
  }),
}));

vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    countries: [
      { iso2: "TH", name: "Thailand" },
      { iso2: "VN", name: "Vietnam" },
    ],
    options: [
      { value: "", label: "All markets" },
      { value: "TH", label: "TH — Thailand" },
      { value: "VN", label: "VN — Vietnam" },
    ],
    loading: false,
  }),
}));

import ConversionListsPage from "./ConversionListsPage";

const MEMBER_A = "66f1c2a9e4b07d3a1c5e8f20";
const MEMBER_B = "66f1c2a9e4b07d3a1c5e8f21";

const ROW_A: ConversionRow = {
  conversion_id: 600100,
  offer_id: 1001,
  offer_name: "Banana IT TH - CPS",
  aff_sub1: MEMBER_A,
  aff_sub2: null,
  aff_sub3: null,
  aff_sub4: null,
  aff_sub5: null,
  adv_sub1: "SO-77812",
  adv_sub2: "INV-2001",
  adv_sub3: "",
  adv_sub4: null,
  adv_sub5: "electronics",
  datetime_conversion: new Date("2026-10-14T10:41:00.000Z"),
  conversion_status: "approved",
  affiliate_remarks: null,
  currency: "THB",
  sale_amount: "1290.00",
  payout: "64.50",
  payoutNew: 51.6,
  base_payout: "64.50",
  bonus_payout: "0.00",
  merchant_id: 1,
  market: "TH",
  source: "involve",
  createdAt: new Date("2026-10-14T11:00:00.000Z"),
  updatedAt: new Date("2026-10-15T08:00:00.000Z"),
};

const ROW_B: ConversionRow = {
  ...ROW_A,
  conversion_id: 600101,
  offer_name: "Adidas VN - CPS",
  aff_sub1: `user_id:${MEMBER_B}`,
  adv_sub1: "VN-5521",
  adv_sub2: "",
  adv_sub5: "",
  conversion_status: "pending",
  currency: "USD",
  sale_amount: "84.10",
  payout: "24.958",
  payoutNew: undefined,
  market: "VN",
  source: undefined,
};

function listOf(
  rows: ConversionRow[],
  total = rows.length,
): ResponseConversion {
  return {
    status: "success",
    message: "ok",
    data: rows,
    pagination: { page: 1, limit: 10, total, totalPages: 1 },
  };
}

const SUMMARY = {
  summary: {
    counts: { pending: 1834, approved: 83120, rejected: 757 },
    totals: {},
    items: {},
    asOf: "2026-11-01T03:00:00.000Z",
  },
};

function apiError(status: number, message: string) {
  return { response: { status, data: { statusCode: status, message } } };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ConversionListsPage />
    </QueryClientProvider>,
  );
}

async function table() {
  return screen.findByRole("table", { name: "Conversions" });
}

function lastListQuery() {
  const calls = api.getConversion.mock.calls;
  return calls[calls.length - 1]?.[0] as Record<string, unknown>;
}

beforeEach(() => {
  perms.role = "super_admin";
  perms.apiRole = "superadmin";
  perms.countrySet = "all";
  url.params = {};
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  api.getConversion.mockReset().mockResolvedValue(listOf([ROW_A, ROW_B]));
  api.getConversionListSummary.mockReset().mockResolvedValue(SUMMARY);
  api.exportConversionListCsv
    .mockReset()
    .mockResolvedValue("conversion_id,status\n600100,approved\n");
  api.downloadCsv.mockReset();
  http.patch.mockReset().mockResolvedValue({ data: { message: "ok" } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("1A Conversion lists", () => {
  it("draws the frames, the filters, Export and the list in the order's own currency", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Conversion lists",
      }),
    ).toBeTruthy();
    const list = await table();

    // Frames by status, from the counts.
    const pending = await screen.findByRole("button", {
      name: /Pending\s*1,834/,
    });
    expect(pending.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.getByRole("button", { name: /Approved\s*83,120/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Rejected\s*757/ })).toBeTruthy();

    // Country, Status and Search by, one search box, Export.
    const filters = screen.getByRole("search", { name: "Search conversions" });
    expect(within(filters).getByText("Country")).toBeTruthy();
    expect(within(filters).getByText("Status")).toBeTruthy();
    expect(within(filters).getByText("Search by")).toBeTruthy();
    expect(
      within(filters).getByRole("searchbox", { name: "Search conversions" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();

    // The list: when, shop with conversion ID and country, member, order,
    // commission, status in words, View.
    const rows = within(list).getAllByRole("row");
    expect(rows).toHaveLength(3);
    const a = within(rows[1]);
    expect(a.getByText("Banana IT TH - CPS")).toBeTruthy();
    expect(a.getByText("600100")).toBeTruthy();
    expect(a.getByText("Thailand")).toBeTruthy();
    expect(a.getByText(MEMBER_A)).toBeTruthy();
    expect(a.getByText("1,290.00 THB")).toBeTruthy();
    expect(a.getByText("SO-77812")).toBeTruthy();
    expect(a.getByText("64.50 THB")).toBeTruthy();
    expect(a.getByText("Approved")).toBeTruthy();
    expect(
      a.getByRole("button", { name: "View conversion 600100" }),
    ).toBeTruthy();

    const b = within(rows[2]);
    // An Optimise User ID loses its prefix; money is cut, never rounded.
    expect(b.getByText(MEMBER_B)).toBeTruthy();
    expect(b.getByText("24.95 USD")).toBeTruthy();
    expect(b.getByText("Pending")).toBeTruthy();
    expect(b.getByText("Vietnam")).toBeTruthy();

    expect(screen.getByText("Showing 1 to 2 of 2 results")).toBeTruthy();
    expect(lastListQuery()).toEqual({ page: 1, limit: 10 });
  });

  it("a frame filters the list by its status, and a second press shows them all", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    const pending = await screen.findByRole("button", {
      name: /Pending\s*1,834/,
    });
    await user.click(pending);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 10,
        status: "pending",
      }),
    );
    expect(pending.getAttribute("aria-pressed")).toBe("true");
    const status = screen.getByRole("combobox", {
      name: "Status",
    }) as HTMLSelectElement;
    expect(status.value).toBe("pending");
    // A frame never zeroes the others: the counts ignore the status.
    expect(api.getConversionListSummary).toHaveBeenLastCalledWith({});

    await user.click(pending);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 10 }),
    );
    expect(pending.getAttribute("aria-pressed")).toBe("false");
  });

  it("searches the field picked in Search by, and narrows by country", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    fireEvent.change(screen.getByRole("combobox", { name: "Search by" }), {
      target: { value: "conversion_id" },
    });
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600100",
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 10,
        search: "600100",
        key: "conversion_id",
      }),
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "VN" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 10,
        search: "600100",
        key: "conversion_id",
        market: "VN",
      }),
    );
    expect(api.getConversionListSummary).toHaveBeenLastCalledWith({
      search: "600100",
      key: "conversion_id",
      market: "VN",
    });
  });

  it("opens with a linked search: ?key=conversion_id&search=600100", async () => {
    url.params = { key: "conversion_id", search: "600100" };
    renderPage();
    await table();
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 10,
      search: "600100",
      key: "conversion_id",
    });
    const searchBy = screen.getByRole("combobox", {
      name: "Search by",
    }) as HTMLSelectElement;
    expect(searchBy.value).toBe("conversion_id");
  });

  it("Export saves the list's filters as a CSV file", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    await waitFor(() => expect(lastListQuery().status).toBe("rejected"));

    await user.click(screen.getByRole("button", { name: "Export" }));

    await waitFor(() => expect(api.downloadCsv).toHaveBeenCalledTimes(1));
    expect(api.exportConversionListCsv).toHaveBeenCalledWith({
      status: "rejected",
    });
    const [fileName, csv] = api.downloadCsv.mock.calls[0] as [string, string];
    expect(fileName).toMatch(/^conversions-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(await screen.findByText("Export done")).toBeTruthy();
  });

  it("an export the server refuses shows its words", async () => {
    const user = userEvent.setup();
    api.exportConversionListCsv.mockRejectedValue(
      apiError(
        400,
        "More than 10000 conversions match this export. Narrow the filters, then export again.",
      ),
    );
    renderPage();
    await table();

    await user.click(screen.getByRole("button", { name: "Export" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not export/);
    expect(alert.textContent).toMatch(/More than 10000 conversions match/);
    expect(api.downloadCsv).not.toHaveBeenCalled();
  });
});

describe("1B One opened", () => {
  it("View opens the side panel: facts, dates, order IDs, money and the rule", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    const view = screen.getByRole("button", { name: "View conversion 600100" });
    await user.click(view);

    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });
    const p = within(panel);
    expect(p.getByText("Approved")).toBeTruthy();
    expect(p.getByText("600100")).toBeTruthy();
    expect(
      p.getByRole("button", { name: "Copy conversion ID 600100" }),
    ).toBeTruthy();
    expect(p.getByText("Involve Asia · Thailand")).toBeTruthy();

    // Member.
    expect(p.getByText(MEMBER_A)).toBeTruthy();
    expect(
      p.getByRole("link", { name: "Open member" }).getAttribute("href"),
    ).toBe(`/withdraw/${MEMBER_A}`);

    // Dates.
    expect(p.getByText("Ordered")).toBeTruthy();
    expect(p.getByText("Created here")).toBeTruthy();
    expect(p.getByText("Last update")).toBeTruthy();

    // Order IDs from the partner and the category.
    expect(p.getByText("Order ID 1")).toBeTruthy();
    expect(p.getByText("SO-77812")).toBeTruthy();
    expect(p.getByText("Order ID 2")).toBeTruthy();
    expect(p.getByText("INV-2001")).toBeTruthy();
    expect(p.getByText("Category")).toBeTruthy();
    expect(p.getByText("electronics")).toBeTruthy();

    // Sale amount, commission and the member's cashback, side by side.
    expect(p.getByText("Sale amount")).toBeTruthy();
    expect(p.getByText("1,290.00 THB")).toBeTruthy();
    expect(p.getByText("Commission")).toBeTruthy();
    expect(p.getByText("64.50 THB")).toBeTruthy();
    expect(p.getByText("Member's cashback")).toBeTruthy();
    expect(p.getByText("51.60 THB")).toBeTruthy();

    expect(p.getByText(/No admin sets a status by hand/)).toBeTruthy();
    expect(
      p.getByRole("button", { name: "Read again from the partner" }),
    ).toBeTruthy();

    // The selected row is marked in the list.
    const rows = within(await table()).getAllByRole("row");
    expect(rows[1].getAttribute("aria-current")).toBe("true");
  });

  it("Esc closes the panel and focus returns to View", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const view = screen.getByRole("button", { name: "View conversion 600100" });
    await user.click(view);
    await screen.findByRole("dialog", { name: "Banana IT TH - CPS" });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(view);
  });

  it("a part the server does not send yet waits, never faked", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const p = within(
      await screen.findByRole("dialog", { name: "Adidas VN - CPS" }),
    );
    // No partner on the row: the line says so; no member's cashback: one dash.
    expect(p.getByText("Partner waiting on the server · Vietnam")).toBeTruthy();
    expect(p.getByText("24.95 USD")).toBeTruthy();
    const cashback = p.getByText("Member's cashback").closest("div");
    expect(cashback?.textContent).toContain("—");
  });

  it("Read again from the partner re-pulls this one conversion and reloads the list", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog");
    const before = api.getConversion.mock.calls.length;

    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    await waitFor(() => expect(http.patch).toHaveBeenCalledTimes(1));
    // No body: nothing that could look like setting a status.
    expect(http.patch.mock.calls[0]).toEqual([
      "/admin/update-conversion/600100",
    ]);
    expect(
      await screen.findByText(
        "Conversion 600100 shows what the partner sends now.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(api.getConversion.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("a refused read again shows the server's words", async () => {
    const user = userEvent.setup();
    http.patch.mockRejectedValue(apiError(403, "Forbidden resource"));
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog");
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );
    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toMatch(/Could not read it again/);
    expect(alert.textContent).toMatch(/Forbidden resource/);
  });
});

describe("1C No match", () => {
  it("says nothing matches and Clear filters shows every conversion", async () => {
    const user = userEvent.setup();
    url.params = { search: "nobody" };
    api.getConversion.mockResolvedValue(listOf([]));
    renderPage();

    expect(
      await screen.findByText("No conversions match these filters"),
    ).toBeTruthy();
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 10,
      search: "nobody",
      key: "aff_sub1",
    });

    api.getConversion.mockResolvedValue(listOf([ROW_A]));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 10 }),
    );
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
    const box = screen.getByRole("searchbox", {
      name: "Search conversions",
    }) as HTMLInputElement;
    expect(box.value).toBe("");
  });

  it("with no filters and no rows, it says there are none yet", async () => {
    api.getConversion.mockResolvedValue(listOf([]));
    renderPage();
    expect(await screen.findByText("No conversions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});

describe("1D Loading", () => {
  it("shows grey rows until the list arrives", async () => {
    let resolveList: (value: ResponseConversion) => void = () => undefined;
    api.getConversion.mockReturnValue(
      new Promise<ResponseConversion>((resolve) => {
        resolveList = resolve;
      }),
    );
    api.getConversionListSummary.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(await screen.findByText("Loading conversions")).toBeTruthy();
    expect(screen.getByText("Loading the status counts")).toBeTruthy();

    resolveList(listOf([ROW_A]));
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
  });
});

describe("1E Could not load", () => {
  it("shows the server's words and Try again", async () => {
    const user = userEvent.setup();
    api.getConversion.mockRejectedValue(
      apiError(503, "Conversion store is offline."),
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not load conversions/);
    expect(alert.textContent).toMatch(/Conversion store is offline/);

    api.getConversion.mockResolvedValue(listOf([ROW_A]));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
  });

  it("a list the server refuses shows its words, not a generic failure", async () => {
    api.getConversion.mockRejectedValue(
      apiError(403, "You do not have access to this market."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/You do not have access to this market/);
  });
});

describe("parts waiting on the server (real API)", () => {
  it("frames and Export are greyed 'Waiting on the server': no zeros, no Could not load, no call", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await table();

    const waiting = screen.getAllByText("Waiting on the server");
    expect(waiting).toHaveLength(2);
    expect(api.getConversionListSummary).not.toHaveBeenCalled();
    expect(screen.queryByText(/Could not load/)).toBeNull();
    // Greyed parts are inert: neither the frames nor Export can be pressed.
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
    expect(api.exportConversionListCsv).not.toHaveBeenCalled();
  });
});

describe("permissions", () => {
  const STATUS_CONTROL =
    /^(approve|reject|set status|mark as|change status|release)\b/i;

  it("a viewer (analyst@gogocash.co) loads the page with no edit or decision control", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    await table();

    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).queryByRole("button", {
        name: "Read again from the partner",
      }),
    ).toBeNull();
    // Reading stays open to a viewer.
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();

    const allowed =
      /^(View conversion \d+|Copy .+|Previous|Next|Close conversion|(Pending|Approved|Rejected)\s*[\d,]+.*)$/;
    for (const button of screen.getAllByRole("button")) {
      const name = (
        button.getAttribute("aria-label") ??
        button.textContent ??
        ""
      ).trim();
      expect(name).toMatch(allowed);
    }
    expect(http.patch).not.toHaveBeenCalled();
  });

  it("support can export but cannot read again from the partner", async () => {
    perms.role = "editor";
    perms.apiRole = "support";
    const user = userEvent.setup();
    renderPage();
    await table();
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).queryByRole("button", {
        name: "Read again from the partner",
      }),
    ).toBeNull();
  });

  it("no role gets a control that sets a status by hand", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog");
    for (const button of screen.getAllByRole("button")) {
      const name = (
        button.getAttribute("aria-label") ??
        button.textContent ??
        ""
      ).trim();
      expect(name).not.toMatch(STATUS_CONTROL);
    }
    // The only selects are the list's filters, never one in the panel.
    expect(within(panel).queryByRole("combobox")).toBeNull();
  });

  it("every control has an accessible name", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    await screen.findByRole("dialog");
    for (const control of [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("combobox"),
      ...screen.getAllByRole("link"),
    ]) {
      const name = (
        control.getAttribute("aria-label") ??
        control.closest("label")?.textContent ??
        control.textContent ??
        ""
      ).trim();
      expect(name.length).toBeGreaterThan(0);
    }
  });
});
