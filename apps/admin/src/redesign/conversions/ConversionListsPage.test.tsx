// @vitest-environment happy-dom
/**
 * Conversion lists (tab 20, #4205): one render test per drawn board 1A to 1E,
 * the permission rules, and a real API: the counts drawn (#4361, #5291) and
 * Export reading the server's file (#4364, BE-23).
 */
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
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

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

/** Switches the counts or Export gate off again, as a rollback PR would (#5291). */
const gate = vi.hoisted(() => ({ countsOff: false, exportOff: false }));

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

// The page keeps its view in the address (#5707 S13): history writes and
// Back re-render it, as Next's router does in the app.
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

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

vi.mock("./conversionListModel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./conversionListModel")>();
  return {
    ...actual,
    conversionCountsReady: () =>
      !gate.countsOff && actual.conversionCountsReady(),
    conversionExportReady: () =>
      !gate.exportOff && actual.conversionExportReady(),
  };
});

// A viewer in Manila (review M1 on #5806): the page's times are on the
// viewer's clock, so its note must name Manila, never Bangkok time.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { BANGKOK_TIME_NOTE } from "../format";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import { renderWithAppQueryClient } from "../testing/appQueryClient";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import { MANILA_NOTE } from "../testing/viewerZone";
import ConversionListsPage from "./ConversionListsPage";
import { expectTableFit } from "@/redesign/testing/tableFit";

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

/** A row as `GET /admin/conversion-all` sends it today: no `createdAt`, `updatedAt` or `source`. */
function asTheApiSendsIt(row: ConversionRow): ConversionRow {
  const copy: Partial<ConversionRow> = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  delete copy.source;
  return copy as ConversionRow;
}

function listOf(
  rows: ConversionRow[],
  total = rows.length,
): ResponseConversion {
  return {
    status: "success",
    message: "ok",
    // `ResponseConversion` says every row has both dates; the real route sends
    // neither (see `asTheApiSendsIt`), so the rows go in as the page reads them.
    data: rows as ResponseConversion["data"],
    pagination: { page: 1, limit: 25, total, totalPages: 1 },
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
  const utils = render(
    <QueryClientProvider client={client}>
      <ConversionListsPage />
    </QueryClientProvider>,
  );
  return { ...utils, client };
}

/** Another page sends the admin here while this one is already open. */
function goTo(href: string) {
  act(() => {
    window.history.pushState(null, "", href);
  });
}

/** Every address the page writes with replace, for the privacy pin. */
function recordReplaces(): string[] {
  const written: string[] = [];
  const patched = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data, unused, url) => {
    if (url != null) written.push(String(url));
    patched(data, unused, url);
  };
  onTestFinished(() => {
    window.history.replaceState = patched;
  });
  return written;
}

async function table() {
  return screen.findByRole("table", { name: "Conversions" });
}

/** The list reads only: the one-row read back after Read again is left out. */
function listCalls() {
  return api.getConversion.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((query) => query.limit !== 1);
}

function lastListQuery() {
  const calls = listCalls();
  return calls[calls.length - 1];
}

/** The cell of `row` under the column headed `header`. */
function cellUnder(list: HTMLElement, row: HTMLElement, header: string) {
  const headers = within(list)
    .getAllByRole("columnheader")
    .map((cell) => cell.textContent?.trim());
  const index = headers.indexOf(header);
  expect(index).toBeGreaterThanOrEqual(0);
  return within(row).getAllByRole("cell")[index];
}

/** The value a KeyValueList shows next to `label`. */
function valueOf(scope: HTMLElement, label: string) {
  const term = within(scope).getByText(label, { selector: "dt" });
  return (term.nextElementSibling?.textContent ?? "").trim();
}

/** The one alert whose words match `words`: a refusal or a Could not load. */
async function alertSaying(words: RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const matches = screen
      .getAllByRole("alert")
      .filter((alert) => words.test(alert.textContent ?? ""));
    expect(matches).toHaveLength(1);
    return matches[0];
  });
}

beforeEach(() => {
  perms.role = "super_admin";
  perms.apiRole = "superadmin";
  perms.countrySet = "all";
  gate.countsOff = false;
  gate.exportOff = false;
  startAt("/conversion");
  // Dates print in the viewer's zone, and admins work in Bangkok.
  vi.stubEnv("TZ", "Asia/Bangkok");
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
    // One zone note in the header, naming the clock the cells use.
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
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
    // Each amount sits under its own header: the sale under Order, with the
    // partner's order ID, and the commission under Commission.
    const orderA = cellUnder(list, rows[1], "Order");
    expect(within(orderA).getByText("1,290.00 THB")).toBeTruthy();
    expect(within(orderA).getByText("SO-77812")).toBeTruthy();
    expect(within(orderA).queryByText("64.50 THB")).toBeNull();
    expect(cellUnder(list, rows[1], "Commission").textContent?.trim()).toBe(
      "64.50 THB",
    );
    expect(a.getByText("Approved")).toBeTruthy();
    expect(
      a.getByRole("button", { name: "View conversion 600100" }),
    ).toBeTruthy();

    const b = within(rows[2]);
    // An Optimise User ID loses its prefix; money is cut, never rounded.
    expect(b.getByText(MEMBER_B)).toBeTruthy();
    expect(
      within(cellUnder(list, rows[2], "Order")).getByText("84.10 USD"),
    ).toBeTruthy();
    expect(cellUnder(list, rows[2], "Commission").textContent?.trim()).toBe(
      "24.95 USD",
    );
    expect(b.getByText("Pending")).toBeTruthy();
    expect(b.getByText("Vietnam")).toBeTruthy();

    expect(screen.getByText("Showing 1 to 2 of 2 results")).toBeTruthy();
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
  });

  it("a member is the username over the ID; with none, the ID alone with Copy user ID, as the kit cell does (D3)", async () => {
    api.getConversion.mockResolvedValue(
      listOf([
        {
          ...ROW_A,
          memberName: { displayName: " mali.t ", source: "username" },
        },
        ROW_B,
      ]),
    );
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");
    const named = cellUnder(list, rows[1], "Member");
    expect(within(named).getByText("mali.t")).toBeTruthy();
    expect(within(named).getAllByText(MEMBER_A)).toHaveLength(1);
    expect(
      within(named).getByRole("button", { name: "Copy user ID of mali.t" }),
    ).toBeTruthy();
    const bare = cellUnder(list, rows[2], "Member");
    expect(within(bare).getAllByText(MEMBER_B)).toHaveLength(1);
    expect(
      within(bare).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(bare).queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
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
        limit: 25,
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
      expect(lastListQuery()).toEqual({ page: 1, limit: 25 }),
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
        limit: 25,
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
        limit: 25,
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
    startAt("/conversion?key=conversion_id&search=600100");
    renderPage();
    await table();
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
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
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(await screen.findByText("Export done")).toBeTruthy();
  });

  it("Export is off while one runs, so one press saves one file", async () => {
    const user = userEvent.setup();
    let finish: (csv: string) => void = () => undefined;
    api.exportConversionListCsv.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    await table();
    const exportButton = screen.getByRole("button", {
      name: "Export",
    }) as HTMLButtonElement;

    await user.click(exportButton);
    await waitFor(() => expect(exportButton.disabled).toBe(true));
    await user.click(exportButton);
    expect(api.exportConversionListCsv).toHaveBeenCalledTimes(1);

    finish("conversion_id,status\n600100,approved\n");
    await waitFor(() => expect(exportButton.disabled).toBe(false));
    expect(api.downloadCsv).toHaveBeenCalledTimes(1);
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
    // The board's roomy side panel: 440px, the kit's one width on every page.
    expect(panel.className).toContain("w-[440px]");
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

    // Dates, each under its own label, in Bangkok time.
    expect(valueOf(panel, "Ordered")).toBe("14/10/2026 · 17:41");
    expect(valueOf(panel, "Created here")).toBe("14/10/2026 · 18:00");
    expect(valueOf(panel, "Last update")).toBe("15/10/2026 · 15:00");

    // Order IDs from the partner and the category.
    expect(p.getByText("Order ID 1")).toBeTruthy();
    expect(p.getByText("SO-77812")).toBeTruthy();
    expect(p.getByText("Order ID 2")).toBeTruthy();
    expect(p.getByText("INV-2001")).toBeTruthy();
    expect(p.getByText("Category")).toBeTruthy();
    expect(p.getByText("electronics")).toBeTruthy();

    // Sale amount, commission and the member's cashback, each by its label.
    expect(valueOf(panel, "Sale amount")).toBe("1,290.00 THB");
    expect(valueOf(panel, "Commission")).toBe("64.50 THB");
    expect(valueOf(panel, "Member's cashback")).toBe("51.60 THB");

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

  it("a row as the real API sends it: the two dates it lacks wait on the server, never a dash", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([asTheApiSendsIt(ROW_A)]));
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });

    expect(valueOf(panel, "Ordered")).toBe("14/10/2026 · 17:41");
    expect(valueOf(panel, "Created here")).toBe("Waiting on the server");
    expect(valueOf(panel, "Last update")).toBe("Waiting on the server");
    expect(
      within(panel).getByText("Partner waiting on the server · Thailand"),
    ).toBeTruthy();
  });

  it("a date the server sends as null waits on the server too", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(
      listOf([{ ...ROW_A, createdAt: null, updatedAt: null }]),
    );
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });

    expect(valueOf(panel, "Created here")).toBe("Waiting on the server");
    expect(valueOf(panel, "Last update")).toBe("Waiting on the server");
  });

  it("the panel follows the list: a reload that changes the row changes the panel", async () => {
    const user = userEvent.setup();
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) =>
        query.market === "TH"
          ? listOf([{ ...ROW_A, conversion_status: "rejected" }])
          : listOf([ROW_A, ROW_B]),
    );
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });
    expect(within(panel).getByText("Approved")).toBeTruthy();

    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "TH" },
    });

    await waitFor(() =>
      expect(within(panel).getByText("Rejected")).toBeTruthy(),
    );
    expect(within(panel).queryByText("Approved")).toBeNull();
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

  // #5211 (founder, 2 Nov 2026): one switch stops every partner re-read. The
  // server refuses Read again while it is off, in the month Apply's words.
  it("with the partner re-read switched off, Read again shows the switch's words and reads nothing back", async () => {
    const user = userEvent.setup();
    const off =
      "Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).";
    http.patch.mockRejectedValue(apiError(403, off));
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
    expect(alert.textContent).toBe(`Could not read it again. ${off}`);
    expect(await screen.findByText(`Conversion 600100: ${off}`)).toBeTruthy();
    expect(http.patch.mock.calls).toEqual([
      ["/admin/update-conversion/600100"],
    ]);
    // Refused, so nothing is read back.
    expect(
      api.getConversion.mock.calls.some(
        ([query]) => (query as { limit?: number }).limit === 1,
      ),
    ).toBe(false);
  });

  // #5211 (founder decision, 4 Nov 2026): Read again is limited to the
  // admin's own markets. A Thailand approver's list shows a conversion with no
  // market (the list reads a missing market as Thailand), and the server keeps
  // that one for head office. Asking again cannot change a refusal.
  it("a conversion the server keeps for head office: Read again shows its words, with no Try again, and reads nothing back", async () => {
    const user = userEvent.setup();
    const words = "This record is outside your assigned markets.";
    perms.role = "admin";
    perms.apiRole = "approver";
    perms.countrySet = ["TH"];
    const noMarket: Partial<ConversionRow> = {
      ...asTheApiSendsIt(ROW_A),
      conversion_id: 600102,
    };
    delete noMarket.market;
    api.getConversion.mockResolvedValue(listOf([noMarket as ConversionRow]));
    http.patch.mockRejectedValue(apiError(403, words));
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600102" }),
    );
    const panel = await screen.findByRole("dialog");
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toBe(`Could not read it again. ${words}`);
    expect(await screen.findByText(`Conversion 600102: ${words}`)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /try again|retry/i }),
    ).toBeNull();
    expect(http.patch.mock.calls).toEqual([
      ["/admin/update-conversion/600102"],
    ]);
    // Refused, so nothing is read back.
    expect(
      api.getConversion.mock.calls.some(
        ([query]) => (query as { limit?: number }).limit === 1,
      ),
    ).toBe(false);
  });

  it("after Read again, the panel shows what the partner sends now, even when the row leaves a filtered list", async () => {
    const user = userEvent.setup();
    const approvedNow: ConversionRow = {
      ...ROW_B,
      conversion_status: "approved",
      payout: "30.00",
    };
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.key === "conversion_id") {
          return listOf([reread ? approvedNow : ROW_B]);
        }
        if (query.status === "pending") return listOf(reread ? [] : [ROW_B]);
        return listOf([ROW_A, ROW_B]);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    renderPage();
    const list = await table();

    // Pick a status, open one, refresh it from the partner.
    await user.click(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    );
    await waitFor(() =>
      expect(within(list).getAllByRole("row")).toHaveLength(2),
    );
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    expect(within(panel).getByText("Pending")).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    expect(
      await screen.findByText(
        "Conversion 600101 shows what the partner sends now.",
      ),
    ).toBeTruthy();
    // The partner approved it, so the Pending list no longer has it ...
    expect(
      await screen.findByText("No conversions match these filters"),
    ).toBeTruthy();
    // ... and the panel shows the partner's latest, not the old snapshot.
    expect(within(panel).getByText("Approved")).toBeTruthy();
    expect(within(panel).queryByText("Pending")).toBeNull();
    expect(valueOf(panel, "Commission")).toBe("30.00 USD");
    expect(api.getConversion).toHaveBeenCalledWith({
      page: 1,
      limit: 1,
      key: "conversion_id",
      search: "600101",
    });
  });

  it("when the latest cannot be read back and the list no longer has it, the panel says it may be out of date", async () => {
    const user = userEvent.setup();
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.limit === 1) {
          throw apiError(503, "Conversion store is offline.");
        }
        if (query.status === "pending") return listOf(reread ? [] : [ROW_B]);
        return listOf([ROW_A, ROW_B]);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    startAt("/conversion?status=pending");
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toMatch(/may be out of date/);
    expect(alert.textContent).toMatch(/Conversion store is offline/);
    // The panel keeps the copy it opened, and says so.
    expect(within(panel).getByText("Pending")).toBeTruthy();
    // The toast keeps the server's reason and never claims the panel is current.
    expect(
      await screen.findByText(
        "Conversion 600101 was read again, but loading it back failed. Conversion store is offline.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("Conversion 600101 shows what the partner sends now."),
    ).toBeNull();
  });

  it("a read-back that does not return this conversion is not taken as the latest", async () => {
    const user = userEvent.setup();
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        // The one-row read-back answers with another conversion.
        if (query.limit === 1) return listOf([ROW_A]);
        if (query.status === "pending") return listOf(reread ? [] : [ROW_B]);
        return listOf([ROW_A, ROW_B]);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    startAt("/conversion?status=pending");
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    const alert = await within(panel).findByRole("alert");
    expect(alert.textContent).toMatch(/may be out of date/);
    expect(alert.textContent).toMatch(/The server did not return it/);
    expect(
      screen.getByRole("dialog", { name: "Adidas VN - CPS" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Conversion 600101 shows what the partner sends now."),
    ).toBeNull();
  });

  it("after Read again, a list reload that fails does not put the list's older copy back in the panel", async () => {
    const user = userEvent.setup();
    const pendingA: ConversionRow = { ...ROW_A, conversion_status: "pending" };
    const approvedA: ConversionRow = {
      ...ROW_A,
      conversion_status: "approved",
      payout: "70.00",
    };
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.limit === 1) return listOf([reread ? approvedA : pendingA]);
        if (reread) throw apiError(504, "The list took too long.");
        return listOf([pendingA, ROW_B]);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });
    expect(within(panel).getByText("Pending")).toBeTruthy();

    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    expect(
      await screen.findByText(
        "Conversion 600100 shows what the partner sends now.",
      ),
    ).toBeTruthy();
    // The list reload failed (the list says so) ...
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // ... so the panel shows the copy read back, not the list's older one.
    expect(within(panel).getByText("Approved")).toBeTruthy();
    expect(within(panel).queryByText("Pending")).toBeNull();
    expect(valueOf(panel, "Commission")).toBe("70.00 THB");
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("when the read-back fails but the reloaded list has the latest, the panel shows it with no warning", async () => {
    // Every clock read is a later millisecond, so a list that loads after the
    // re-pull is always stamped after it, as on a real network.
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
    onTestFinished(() => clock.mockRestore());
    const user = userEvent.setup();
    const pendingA: ConversionRow = { ...ROW_A, conversion_status: "pending" };
    const approvedA: ConversionRow = {
      ...ROW_A,
      conversion_status: "approved",
      payout: "70.00",
    };
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.limit === 1) throw apiError(429, "Too many requests.");
        return listOf([reread ? approvedA : pendingA, ROW_B]);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    // The re-read has finished once its toast is up.
    expect(
      await screen.findByText(/^Conversion 600100\b.*Too many requests\.$/),
    ).toBeTruthy();
    // The list loaded after the re-read, so what the panel shows is current.
    expect(within(panel).queryByRole("alert")).toBeNull();
    expect(within(panel).getByText("Approved")).toBeTruthy();
    expect(valueOf(panel, "Commission")).toBe("70.00 THB");
  });

  it("a re-read that finishes while another conversion is open leaves that one open", async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => undefined;
    http.patch.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const first = await screen.findByRole("dialog");
    await user.click(
      within(first).getByRole("button", {
        name: "Read again from the partner",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    await screen.findByRole("dialog", { name: "Adidas VN - CPS" });

    finish({ data: { message: "ok" } });

    expect(
      await screen.findByText(
        "Conversion 600100 shows what the partner sends now.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("dialog", { name: "Adidas VN - CPS" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeNull();
  });

  it("a read-back that lands while another conversion is open stays with its own conversion, even when the list reload fails", async () => {
    const user = userEvent.setup();
    const approvedA: ConversionRow = {
      ...ROW_A,
      conversion_status: "approved",
      payout: "70.00",
    };
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.limit === 1) return listOf([approvedA]);
        if (reread) throw apiError(504, "The list took too long.");
        return listOf([ROW_A, ROW_B]);
      },
    );
    let finish: () => void = () => undefined;
    http.patch.mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          reread = true;
          resolve({ data: { message: "ok" } });
        };
      }),
    );
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const first = await screen.findByRole("dialog");
    await user.click(
      within(first).getByRole("button", {
        name: "Read again from the partner",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    await screen.findByRole("dialog", { name: "Adidas VN - CPS" });

    finish();

    expect(
      await screen.findByText(
        "Conversion 600100 shows what the partner sends now.",
      ),
    ).toBeTruthy();
    // The list reload failed, so the open panel keeps the list's older rows ...
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // ... and conversion 600100's read-back never lands on 600101's panel.
    const panel = screen.getByRole("dialog", { name: "Adidas VN - CPS" });
    expect(within(panel).getByText("Pending")).toBeTruthy();
    expect(within(panel).getByText("600101")).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeNull();
  });

  it("a refused read again on one conversion is not shown on the next one opened", async () => {
    const user = userEvent.setup();
    http.patch.mockRejectedValue(apiError(403, "Forbidden resource"));
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const first = await screen.findByRole("dialog");
    await user.click(
      within(first).getByRole("button", {
        name: "Read again from the partner",
      }),
    );
    await within(first).findByRole("alert");

    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const next = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    expect(within(next).queryByRole("alert")).toBeNull();

    // Opened again, the first one starts clean too.
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const again = await screen.findByRole("dialog", {
      name: "Banana IT TH - CPS",
    });
    expect(within(again).queryByRole("alert")).toBeNull();
  });

  it("while one read again runs, every Read again waits, and its outcome is reported with its ID", async () => {
    const user = userEvent.setup();
    let refuse: (error: unknown) => void = () => undefined;
    http.patch.mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    renderPage();
    await table();
    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    const first = await screen.findByRole("dialog");
    await user.click(
      within(first).getByRole("button", {
        name: "Read again from the partner",
      }),
    );

    // Another conversion opened while the first one is still being read.
    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    const next = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    const again = within(next).getByRole("button", {
      name: "Read again from the partner",
    }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);

    refuse(apiError(502, "Involve did not answer."));

    // The first one's failure is reported with its ID, whatever is open.
    expect(
      await screen.findByText("Conversion 600100: Involve did not answer."),
    ).toBeTruthy();
    expect(within(next).queryByRole("alert")).toBeNull();
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(http.patch).toHaveBeenCalledTimes(1);
  });
});

describe("1C No match", () => {
  it("says nothing matches and Clear filters shows every conversion", async () => {
    const user = userEvent.setup();
    startAt("/conversion?search=nobody&status=pending&market=VN");
    api.getConversion.mockResolvedValue(listOf([]));
    renderPage();

    expect(
      await screen.findByText("No conversions match these filters"),
    ).toBeTruthy();
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
      search: "nobody",
      key: "aff_sub1",
      status: "pending",
      market: "VN",
    });

    api.getConversion.mockResolvedValue(listOf([ROW_A]));
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    // Every filter goes: the search, the Status and the Country.
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25 }),
    );
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
    const box = screen.getByRole("searchbox", {
      name: "Search conversions",
    }) as HTMLInputElement;
    expect(box.value).toBe("");
    const status = screen.getByRole("combobox", {
      name: "Status",
    }) as HTMLSelectElement;
    expect(status.value).toBe("");
    const country = screen.getByRole("combobox", {
      name: "Country",
    }) as HTMLSelectElement;
    expect(country.value).toBe("");
  });

  // The list keeps the last answer while the next loads. Opened filtered, the
  // last answer after Clear filters is the filtered, empty one: not the
  // unfiltered list's, so the page waits (#5812 review r3, M1).
  it("opened filtered with no match > Clear filters shows the loading rows while the unfiltered read is out, never No conversions yet (#5812 review r3, M1)", async () => {
    startAt("/conversion?search=nobody");
    let unfiltered: (value: ResponseConversion) => void = () => {};
    api.getConversion.mockImplementation((query: { search?: string }) =>
      query.search
        ? Promise.resolve(listOf([]))
        : new Promise<ResponseConversion>((resolve) => {
            unfiltered = resolve;
          }),
    );
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 25 }),
    );
    expect(screen.queryByText("No conversions yet")).toBeNull();
    expect(screen.queryByText("No conversions match these filters")).toBeNull();
    expect(screen.getByText("Loading conversions")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => unfiltered(listOf([ROW_A])));
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
  });

  it("a Country alone with no rows is a filter that matches nothing, not an empty store", async () => {
    startAt("/conversion?market=VN");
    api.getConversion.mockResolvedValue(listOf([]));
    renderPage();

    expect(
      await screen.findByText("No conversions match these filters"),
    ).toBeTruthy();
    expect(screen.queryByText("No conversions yet")).toBeNull();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("with no filters and no rows, it says there are none yet", async () => {
    api.getConversion.mockResolvedValue(listOf([]));
    renderPage();
    expect(await screen.findByText("No conversions yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("an admin with no country in scope is told so, and nothing is read", async () => {
    perms.countrySet = [];
    renderPage();

    expect(await screen.findByText("No country to show")).toBeTruthy();
    expect(
      screen.getByText(/Your admin account has no country in its scope/),
    ).toBeTruthy();
    expect(screen.queryByText("No conversions yet")).toBeNull();
    expect(api.getConversion).not.toHaveBeenCalled();
    expect(api.getConversionListSummary).not.toHaveBeenCalled();
    // No frames (not even loading ones) and nothing to export.
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
    expect(screen.queryByText("Loading the status counts")).toBeNull();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });
});

describe("paging", () => {
  it("a frame press or a Country change starts again at page 1", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([ROW_A, ROW_B], 60));
    renderPage();
    await table();

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));
    await user.click(
      await screen.findByRole("button", { name: /Rejected\s*757/ }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        status: "rejected",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "VN" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        status: "rejected",
        market: "VN",
      }),
    );
  });

  it("a new search, a Search by change or a page size change starts again at page 1", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([ROW_A, ROW_B], 60));
    renderPage();
    await table();

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600100",
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600100",
        key: "aff_sub1",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Search by" }), {
      target: { value: "conversion_id" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600100",
        key: "conversion_id",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));
    fireEvent.change(screen.getByRole("combobox", { name: /^Show/ }), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 50,
        search: "600100",
        key: "conversion_id",
      }),
    );
  });

  it("a re-read that empties the last page steps back to the last page with rows, pager and all", async () => {
    const user = userEvent.setup();
    const pageOne = Array.from({ length: 25 }, (_, index): ConversionRow => ({
      ...ROW_B,
      conversion_id: 600200 + index,
    }));
    let reread = false;
    api.getConversion.mockImplementation(
      async (query: Record<string, unknown>) => {
        if (query.limit === 1) {
          return listOf([{ ...ROW_B, conversion_status: "approved" }]);
        }
        if (query.page === 2) {
          return reread ? listOf([], 25) : listOf([ROW_B], 26);
        }
        return listOf(pageOne, reread ? 25 : 26);
      },
    );
    http.patch.mockImplementation(async () => {
      reread = true;
      return { data: { message: "ok" } };
    });
    startAt("/conversion?status=pending");
    renderPage();
    await table();

    // Page 2 of Pending holds one conversion; the partner has approved it.
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(
      await screen.findByRole("button", { name: "View conversion 600101" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Adidas VN - CPS",
    });
    await user.click(
      within(panel).getByRole("button", {
        name: "Read again from the partner",
      }),
    );
    expect(
      await screen.findByText(
        "Conversion 600101 shows what the partner sends now.",
      ),
    ).toBeTruthy();

    // Page 2 is past the end now: back to page 1, with its rows and pager.
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        status: "pending",
      }),
    );
    expect(
      await screen.findByText("Showing 1 to 25 of 25 results"),
    ).toBeTruthy();
    expect(screen.queryByText("No conversions match these filters")).toBeNull();
    // The step back is the page fixing itself. The open conversion stays.
    expect(
      screen.getByRole("dialog", { name: "Adidas VN - CPS" }),
    ).toBeTruthy();
    expect(address()).toMatch(/open=600101/);
    expect(address()).not.toMatch(/page=/);
  });
});

describe("the address follows the filters", () => {
  it("a Country or Status change is written to the address; a search never is", async () => {
    const user = userEvent.setup();
    const written = recordReplaces();
    renderPage();
    await table();
    expect(written).toEqual([]);
    expect(address()).toBe("/conversion");

    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "VN" },
    });
    await waitFor(() => expect(address()).toBe("/conversion?market=VN"));

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "yet to consume" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Search by" }), {
      target: { value: "conversion_id" },
    });
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600101",
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600101",
        key: "conversion_id",
        status: "yet to consume",
        market: "VN",
      }),
    );
    expect(address()).toBe("/conversion?market=VN&status=yet+to+consume");
    // A member's User ID or a partner's order ID never reaches the address,
    // so it stays out of browser history and the admin host's request logs.
    for (const href of written) {
      expect(href).not.toMatch(/search=|key=/);
    }
  });

  it("a linked search is taken in, then left out of the address", async () => {
    startAt("/conversion?key=conversion_id&search=600100&status=pending");
    renderPage();
    await table();

    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
      search: "600100",
      key: "conversion_id",
      status: "pending",
    });
    await waitFor(() => expect(address()).toBe("/conversion?status=pending"));
    const box = screen.getByRole("searchbox", {
      name: "Search conversions",
    }) as HTMLInputElement;
    expect(box.value).toBe("600100");
  });

  it("the page's own address coming back keeps the search, which the address never carries", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const box = screen.getByRole("searchbox", {
      name: "Search conversions",
    }) as HTMLInputElement;
    await user.type(box, "600100");
    await waitFor(() => expect(lastListQuery().search).toBe("600100"));
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "pending" },
    });
    await waitFor(() => expect(address()).toBe("/conversion?status=pending"));

    // The router lands the address the page wrote.
    goTo("/conversion?status=pending");

    expect(box.value).toBe("600100");
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600100",
        key: "aff_sub1",
        status: "pending",
      }),
    );
  });

  it("a link while open takes its Country and Status too, from page 1", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([ROW_A, ROW_B], 60));
    renderPage();
    await table();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery().page).toBe(2));

    goTo("/conversion?market=VN&status=pending");

    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        status: "pending",
        market: "VN",
      }),
    );
    const country = screen.getByRole("combobox", {
      name: "Country",
    }) as HTMLSelectElement;
    expect(country.value).toBe("VN");
    const status = screen.getByRole("combobox", {
      name: "Status",
    }) as HTMLSelectElement;
    expect(status.value).toBe("pending");
  });

  it("a link to this page while it is open (the global search) takes its filters", async () => {
    renderPage();
    await table();
    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });

    goTo("/conversion?key=conversion_id&search=600101");

    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600101",
        key: "conversion_id",
      }),
    );
    const box = screen.getByRole("searchbox", {
      name: "Search conversions",
    }) as HTMLInputElement;
    expect(box.value).toBe("600101");
    const searchBy = screen.getByRole("combobox", {
      name: "Search by",
    }) as HTMLSelectElement;
    expect(searchBy.value).toBe("conversion_id");
  });

  it("a link while open swaps the search at once, so the list is never asked for the typed search under the link's Search by", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "SO-77812",
    );
    await waitFor(() => expect(lastListQuery().search).toBe("SO-77812"));

    goTo("/conversion?key=conversion_id&search=600101");

    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "600101",
        key: "conversion_id",
      }),
    );
    // An order ID read as a conversion ID would be a wrong, wasted request.
    expect(listCalls()).not.toContainEqual(
      expect.objectContaining({ search: "SO-77812", key: "conversion_id" }),
    );
  });
});

describe("the address is the view (#5707 S13)", () => {
  const landed = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 0)));

  it("a page past the end steps back to the last page with rows, keeping the page size", async () => {
    // 60 rows at 50 per page is two pages. Page 5 is past the end, so the
    // address lands on page 2, not page 1, and Show stays 50.
    api.getConversion.mockResolvedValue(listOf([ROW_A], 60));
    startAt("/conversion?page=5&size=50");
    renderPage();

    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 2, limit: 50 }),
    );
    expect(address()).toBe("/conversion?page=2&size=50");
  });

  it("a deep link reproduces the status, country, page, page size and open conversion", async () => {
    api.getConversion.mockResolvedValue(listOf([ROW_A], 100));
    startAt("/conversion?market=VN&open=600100&page=2&size=50&status=pending");
    renderPage();

    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 2,
        limit: 50,
        status: "pending",
        market: "VN",
      }),
    );
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("pending");
    expect(
      (screen.getByRole("combobox", { name: "Country" }) as HTMLSelectElement)
        .value,
    ).toBe("VN");
    expect(
      await screen.findByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: /^Show/ }) as HTMLSelectElement)
        .value,
    ).toBe("50");
    expect(address()).toBe(
      "/conversion?market=VN&open=600100&page=2&size=50&status=pending",
    );
  });

  it("opening a conversion is the one new history entry, and Back closes it", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    const before = window.history.length;

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "pending" },
    });
    await waitFor(() => expect(address()).toBe("/conversion?status=pending"));
    expect(window.history.length).toBe(before);

    await user.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();
    expect(window.history.length).toBe(before + 1);
    // `open` is added to the address already shown, so it follows status.
    expect(address()).toBe("/conversion?status=pending&open=600100");

    await user.click(
      screen.getByRole("button", { name: "View conversion 600101" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Adidas VN - CPS" }),
    ).toBeTruthy();
    expect(window.history.length).toBe(before + 1);
    expect(address()).toBe("/conversion?status=pending&open=600101");

    await act(async () => {
      window.history.back();
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Adidas VN - CPS" }),
      ).toBeNull(),
    );
    expect(address()).toBe("/conversion?status=pending");
  });

  it("a page change and a page size change replace the address and do not add a history entry", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([ROW_A], 100));
    renderPage();
    await table();
    const before = window.history.length;

    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/conversion?page=2"));
    expect(window.history.length).toBe(before);
    expect(lastListQuery().page).toBe(2);

    fireEvent.change(screen.getByRole("combobox", { name: /^Show/ }), {
      target: { value: "50" },
    });
    await waitFor(() => expect(address()).toBe("/conversion?size=50"));
    expect(window.history.length).toBe(before);
    expect(lastListQuery()).toEqual({ page: 1, limit: 50 });
  });

  it("typing a search does not add a history entry, and the words never reach the address", async () => {
    const user = userEvent.setup();
    const written = recordReplaces();
    renderPage();
    await table();
    const before = window.history.length;
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600100",
    );
    await waitFor(() => expect(lastListQuery().search).toBe("600100"));
    expect(window.history.length).toBe(before);
    expect(address()).toBe("/conversion");
    for (const href of written) expect(href).not.toMatch(/search=|key=/);
  });

  it("Clear filters keeps a page size that is not 25", async () => {
    const user = userEvent.setup();
    // Rows until a filter is set, so Show can be changed, then nothing, so
    // Clear filters is offered. Clearing must keep the size.
    api.getConversion.mockImplementation(
      async (query: { status?: string; market?: string; search?: string }) =>
        query.status || query.market || query.search
          ? listOf([])
          : listOf([ROW_A], 100),
    );
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: /^Show/ }), {
      target: { value: "50" },
    });
    await waitFor(() => expect(lastListQuery().limit).toBe(50));
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "VN" },
    });
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600100",
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 50,
        search: "600100",
        key: "aff_sub1",
        status: "rejected",
        market: "VN",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Clear filters" }));

    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 1, limit: 50 }),
    );
    expect(address()).toBe("/conversion?size=50");
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search conversions",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
  });

  it("a status change on page 2 keeps the page size in the address", async () => {
    const user = userEvent.setup();
    api.getConversion.mockResolvedValue(listOf([ROW_A], 100));
    startAt("/conversion?page=2&size=50");
    renderPage();
    await table();
    await waitFor(() =>
      expect(lastListQuery()).toEqual({ page: 2, limit: 50 }),
    );

    await user.click(screen.getByRole("button", { name: /Rejected\s*757/ }));

    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 50,
        status: "rejected",
      }),
    );
    expect(address()).toBe("/conversion?size=50&status=rejected");
  });

  it("unknown status, market, page, size and open fall back and leave the address", async () => {
    startAt(
      "/conversion?status=nope&market=x&page=0&size=7&open=!!!&key=email",
    );
    renderPage();
    await table();

    expect(lastListQuery()).toEqual({ page: 1, limit: 25 });
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Country" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Search by" }) as HTMLSelectElement)
        .value,
    ).toBe("aff_sub1");
    expect(
      (screen.getByRole("combobox", { name: /^Show/ }) as HTMLSelectElement)
        .value,
    ).toBe("25");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(address()).toBe("/conversion"));
  });

  it("an open id the list does not have is dropped, and never fetched on its own", async () => {
    startAt("/conversion?open=999999");
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe("/conversion"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      api.getConversion.mock.calls.map((call) => call[0]),
    ).not.toContainEqual(expect.objectContaining({ limit: 1 }));
  });

  it("export sends exactly the filters on screen, including a search the address does not carry", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: "Search by" }), {
      target: { value: "conversion_id" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Country" }), {
      target: { value: "VN" },
    });
    await user.type(
      screen.getByRole("searchbox", { name: "Search conversions" }),
      "600100",
    );
    await waitFor(() => expect(lastListQuery().search).toBe("600100"));
    expect(address()).not.toMatch(/search=|key=/);

    await user.click(screen.getByRole("button", { name: "Export" }));

    await waitFor(() =>
      expect(api.exportConversionListCsv).toHaveBeenCalledWith({
        search: "600100",
        key: "conversion_id",
        status: "rejected",
        market: "VN",
      }),
    );
    expect(api.getConversionListSummary).toHaveBeenLastCalledWith({
      search: "600100",
      key: "conversion_id",
      market: "VN",
    });
  });

  it("a row picked as the address is still landing stays open when the list drops it", async () => {
    const { client } = renderPage();
    await table();
    lagAddress();
    // A click, not a keystroke wait: the address is written now and the page
    // is told a task later. The panel has to be open on that render.
    fireEvent.click(
      screen.getByRole("button", { name: "View conversion 600100" }),
    );
    expect(address()).toBe("/conversion?open=600100");
    expect(
      screen.getByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();

    client.setQueryData(
      ["conversion", "lists", "list", { page: 1, limit: 25 }, "all"],
      listOf([]),
    );
    expect(
      screen.getByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();

    await landed();
    expect(address()).toBe("/conversion?open=600100");
    expect(
      screen.getByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();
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

  it("a list the server refuses shows its words with no Try again: trying again cannot change a refusal (rule 11)", async () => {
    api.getConversion.mockRejectedValue(
      apiError(403, "You do not have access to this market."),
    );
    renderPage();
    const refusal = await alertSaying(/You do not have access to this market/);
    // A screen reader hears what was refused first.
    expect(refusal.textContent).toMatch(/^Could not load conversions\. /);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("table", { name: "Conversions" })).toBeNull();
  });

  it("a Try again on the list that comes back refused puts focus on the server's words, never the page body", async () => {
    const user = userEvent.setup();
    api.getConversion.mockRejectedValue(
      apiError(503, "Conversion store is offline."),
    );
    renderPage();
    await alertSaying(/Conversion store is offline/);

    api.getConversion.mockRejectedValue(
      apiError(403, "You do not have access to this market."),
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));

    const refusal = await alertSaying(/You do not have access to this market/);
    await waitFor(() => expect(document.activeElement).toBe(refusal));
  });

  it("status counts the server refuses show its words with no Try again, and the list still shows (#5375 review)", async () => {
    api.getConversionListSummary.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage();
    await table();

    const refusal = await alertSaying(
      /This record is outside your assigned markets/,
    );
    expect(refusal.textContent).toMatch(/^Could not load the status counts\. /);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
  });

  it("a Try again on the counts that comes back refused puts focus on the server's words, never the page body", async () => {
    const user = userEvent.setup();
    api.getConversionListSummary.mockRejectedValue(
      apiError(500, "Counts store is offline."),
    );
    renderPage();
    await table();
    await alertSaying(/Counts store is offline/);

    api.getConversionListSummary.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));

    const refusal = await alertSaying(
      /This record is outside your assigned markets/,
    );
    await waitFor(() => expect(document.activeElement).toBe(refusal));
  });

  it("a count the server leaves out is a dash, never 0 (#5375 review)", async () => {
    api.getConversionListSummary.mockResolvedValue({
      summary: {
        ...SUMMARY.summary,
        counts: { pending: 1834, approved: 83120 },
      },
    });
    renderPage();
    await table();

    const rejected = await screen.findByRole("button", {
      name: /^Rejected\s*—\s*conversions$/,
    });
    expect(rejected.textContent).not.toMatch(/\d/);
    expect(
      screen.getByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Approved\s*83,120/ }),
    ).toBeTruthy();
  });

  it("a 200 with no summary in it draws the frames with dashes and the page keeps working (#5375 review)", async () => {
    const user = userEvent.setup();
    api.getConversionListSummary.mockResolvedValue({});
    renderPage();
    await table();

    for (const label of ["Pending", "Approved", "Rejected"]) {
      expect(
        await screen.findByRole("button", {
          name: new RegExp(`^${label}\\s*—\\s*conversions$`),
        }),
      ).toBeTruthy();
    }
    // A frame still filters the list.
    await user.click(screen.getByRole("button", { name: /^Rejected/ }));
    await waitFor(() => expect(lastListQuery().status).toBe("rejected"));
  });

  it("status counts that do not load say so, with Try again, and the list still shows", async () => {
    const user = userEvent.setup();
    api.getConversionListSummary.mockRejectedValue(
      apiError(500, "Counts store is offline."),
    );
    renderPage();
    await table();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not load the status counts/);
    expect(alert.textContent).toMatch(/Counts store is offline/);
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();

    api.getConversionListSummary.mockResolvedValue(SUMMARY);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();
  });
});

describe("on a real API (#4361 counts and #4364 Export read the server)", () => {
  it("the frames draw the server's counts and filter the list, and Export saves the server's file with the list's filters", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    const user = userEvent.setup();
    renderPage();
    await table();

    const pending = await screen.findByRole("button", {
      name: /Pending\s*1,834/,
    });
    expect(
      screen.getByRole("button", { name: /Approved\s*83,120/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Rejected\s*757/ })).toBeTruthy();
    expect(api.getConversionListSummary).toHaveBeenLastCalledWith({});
    // Nothing waits on the server, and nothing says Could not load.
    expect(screen.queryByText("Waiting on the server")).toBeNull();
    expect(screen.queryByRole("group", { name: "Status counts" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Export" })).toBeNull();
    expect(screen.queryByText(/Could not load/)).toBeNull();

    // A frame filters the list; the counts never take its status.
    await user.click(pending);
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        status: "pending",
      }),
    );
    expect(pending.getAttribute("aria-pressed")).toBe("true");
    expect(api.getConversionListSummary).toHaveBeenLastCalledWith({});

    // Export asks the server (BE-23, #5213) for the list's filters, once.
    await user.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(api.downloadCsv).toHaveBeenCalledTimes(1));
    expect(api.exportConversionListCsv).toHaveBeenCalledTimes(1);
    expect(api.exportConversionListCsv).toHaveBeenCalledWith({
      status: "pending",
    });
    expect(await screen.findByText("Export done")).toBeTruthy();
  });

  it("with Export switched off again, it is greyed, named for a screen reader, and sends nothing", async () => {
    gate.exportOff = true;
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await table();

    const exporting = screen.getByRole("group", { name: "Export" });
    expect(within(exporting).getByText("Waiting on the server")).toBeTruthy();
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(1);
    // The greyed Export is inert: it cannot be pressed and sends nothing.
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(api.exportConversionListCsv).not.toHaveBeenCalled();
  });

  it("with the counts switched off again, the frames are greyed and named, and the counts are never asked for", async () => {
    gate.countsOff = true;
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com");
    renderPage();
    await table();

    const counts = screen.getByRole("group", { name: "Status counts" });
    expect(within(counts).getByText("Waiting on the server")).toBeTruthy();
    // Export reads the server, so the counts are all that wait.
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(1);
    expect(api.getConversionListSummary).not.toHaveBeenCalled();
    // Greyed frames are inert: no press, no zeros, no Could not load.
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });
});

/**
 * On the app's own query client (a 2 minute `staleTime`, no read on mount, a
 * 30 minute cache), a page left and opened again must not draw the counts it
 * read last time beside a list read now (#5375 review: stale counts).
 */
describe("a revisit on the app's query client (#5291)", () => {
  it("reads the counts and the list again, and never draws the last visit's counts while it does", async () => {
    const first = renderWithAppQueryClient(<ConversionListsPage />);
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();
    expect(api.getConversionListSummary).toHaveBeenCalledTimes(1);
    expect(listCalls()).toHaveLength(1);
    first.unmount();

    // Since then a partner reported one more pending conversion.
    let answer: (value: typeof SUMMARY) => void = () => undefined;
    api.getConversionListSummary.mockReturnValue(
      new Promise<typeof SUMMARY>((resolve) => {
        answer = resolve;
      }),
    );
    renderWithAppQueryClient(<ConversionListsPage />, first.client);

    expect(await screen.findByText("Loading the status counts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
    expect(api.getConversionListSummary).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(listCalls()).toHaveLength(2));

    answer({
      summary: {
        ...SUMMARY.summary,
        counts: { ...SUMMARY.summary.counts, pending: 1835 },
      },
    });
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,835/ }),
    ).toBeTruthy();
  });

  it("a search cleared on the same visit reads the unfiltered counts again, and is never left loading", async () => {
    const user = userEvent.setup();
    renderWithAppQueryClient(<ConversionListsPage />);
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();

    const box = screen.getByRole("searchbox", { name: "Search conversions" });
    await user.type(box, "600100");
    await waitFor(() =>
      expect(api.getConversionListSummary).toHaveBeenLastCalledWith({
        search: "600100",
        key: "aff_sub1",
      }),
    );
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();

    await user.clear(box);
    await waitFor(() =>
      expect(api.getConversionListSummary).toHaveBeenLastCalledWith({}),
    );
    expect(api.getConversionListSummary).toHaveBeenCalledTimes(3);
    expect(
      await screen.findByRole("button", { name: /Pending\s*1,834/ }),
    ).toBeTruthy();
  });
});

describe("founder calls of 2 Nov 2026", () => {
  /** ROW_B as ingest stores a Vietnam order: USD on the ledger, VND kept (#1953). */
  const VN_PINNED: ConversionRow = {
    ...ROW_B,
    original_currency: "VND",
    original_sale_amount: 2135000.999,
    original_payout: 633587.5,
    ingest_fx_rate: 25386.44,
  };

  /** Held for a missing click record: Held conversions lists it. */
  const HELD: ConversionRow = {
    ...ROW_A,
    conversion_id: 600102,
    offer_name: "Lazada TH - CPS",
    conversion_status: "quarantined",
    flag_reason: "unmatched_attribution",
  };

  /** Held for a forged reward name: no page lists it, so no link (r1 M1). */
  const HELD_FORGED: ConversionRow = {
    ...HELD,
    conversion_id: 600103,
    flag_reason: "forged_quest_reward_name",
  };

  /** An untagged-link order: worked on Unclaimed, not Held (r1 M1). */
  const HELD_UNTAGGED: ConversionRow = {
    ...HELD,
    conversion_id: 600104,
    flag_reason: "unattributed_manual_link",
  };

  it("a Vietnam row shows the partner's own amount on a second line, cut to 2 decimals; a Thai row shows none", async () => {
    api.getConversion.mockResolvedValue(listOf([ROW_A, VN_PINNED]));
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    const order = cellUnder(list, rows[2], "Order");
    expect(within(order).getByText("84.10 USD")).toBeTruthy();
    expect(within(order).getByText("Original: 2,135,000.99 VND")).toBeTruthy();
    expect(within(order).getByText("VN-5521")).toBeTruthy();
    const commission = cellUnder(list, rows[2], "Commission");
    expect(within(commission).getByText("24.95 USD")).toBeTruthy();
    expect(
      within(commission).getByText("Original: 633,587.50 VND"),
    ).toBeTruthy();

    expect(rows[1].textContent).not.toMatch(/Original/);
    // The list route sends the receipt, so nothing here waits on the server.
    expect(screen.queryByText("Waiting on the server")).toBeNull();
  });

  it("a Held row links to Held conversions, where release lives; other rows do not", async () => {
    api.getConversion.mockResolvedValue(listOf([ROW_A, HELD]));
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");

    const status = cellUnder(list, rows[2], "Status");
    expect(within(status).getByText("Held")).toBeTruthy();
    const link = within(status).getByRole("link", {
      name: "Open Held conversions",
    });
    expect(link.getAttribute("href")).toBe("/conversion/held");
    expect(within(rows[1]).queryByRole("link")).toBeNull();
    // A link, never a control that releases from here.
    expect(
      within(status).queryByRole("button", { name: /release/i }),
    ).toBeNull();
  });

  it("a row held for a reason Held conversions does not list gets the Held pill and no link (r1 M1)", async () => {
    api.getConversion.mockResolvedValue(listOf([HELD_FORGED]));
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");
    const status = cellUnder(list, rows[1], "Status");
    expect(within(status).getByText("Held")).toBeTruthy();
    expect(within(status).queryByRole("link")).toBeNull();
  });

  it("an untagged-link hold links to Unclaimed, where Attach member lives, not to Held conversions (r1 M1)", async () => {
    api.getConversion.mockResolvedValue(listOf([HELD_UNTAGGED]));
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");
    const status = cellUnder(list, rows[1], "Status");
    expect(within(status).getByText("Held")).toBeTruthy();
    const link = within(status).getByRole("link", { name: "Open Unclaimed" });
    expect(link.getAttribute("href")).toBe("/conversion/unclaimed");
    expect(
      within(status).queryByRole("link", { name: "Open Held conversions" }),
    ).toBeNull();
  });

  it("a country team does not get either link: Held conversions and Unclaimed are head office only", async () => {
    perms.countrySet = ["TH"];
    api.getConversion.mockResolvedValue(listOf([HELD, HELD_UNTAGGED]));
    renderPage();
    const list = await table();
    const rows = within(list).getAllByRole("row");
    for (const row of [rows[1], rows[2]]) {
      const status = cellUnder(list, row, "Status");
      expect(within(status).getByText("Held")).toBeTruthy();
      expect(within(status).queryByRole("link")).toBeNull();
    }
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
    // Testing Library's own accessible-name computation: every control of
    // each role is also found when a non-blank name is required.
    for (const role of ["button", "combobox", "link", "searchbox"] as const) {
      const all = screen.getAllByRole(role);
      expect(all.length).toBeGreaterThan(0);
      expect(screen.getAllByRole(role, { name: /\S/ })).toHaveLength(
        all.length,
      );
    }
  });
});

describe("Conversion lists: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each conversion is a card headed by its ID, with its status beside the heading, shop, member, order and commission as its facts, and View in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Conversions" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Conversions")).toEqual([
      "Conversion 600100",
      "Conversion 600101",
    ]);
    const first = cardParts(
      cardNamed(container, "Conversions", "Conversion 600100"),
    );
    // No h2 sits between the page's h1 and the list, so the cards are h2.
    expect(first.level).toBe(2);
    expect(first.status?.textContent).toMatch(/\S/);
    expect(first.facts).toEqual(["Shop", "Member", "Order", "Commission"]);
    // When is not a card fact, so it sits under More details.
    expect(first.more).toEqual(["When"]);
    expect(first.action("View conversion 600100")).toBeTruthy();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await table()).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Conversions" })).toBeNull();
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("pins Shop and View while it scrolls, Order and Commission are money, and its least width is the columns' own, not 1000px", async () => {
    renderPage();
    // Member (a user ID that never wraps) and the order ID keep it a little
    // wider than the 1280 frame: it scrolls there with Shop and View pinned.
    expectTableFit(await table(), {
      pinStart: "Shop",
      pinEnd: "Action",
      money: ["Order", "Commission"],
      fitsAt1280: false,
    });
  });
});
