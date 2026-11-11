// @vitest-environment happy-dom
import type { MissingOrderClaim } from "@gogocash/contracts";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { address, lagAddress, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import MissingConversionsRoute from "./MissingConversionsPage";

const api = vi.hoisted(() => ({
  getMissingOrderDetail: vi.fn(),
  getMissingOrders: vi.fn(),
  getMissingOrderStats: vi.fn(),
  postMissingOrderNote: vi.fn(),
  putMissingOrderSubmit: vi.fn(),
}));
vi.mock("@/lib/api/adminModulesApi", () => api);

// The page keeps its view in the address (#5707 S13): history writes and
// Back re-render it, as Next's router does in the app.
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);
// The mock admin's viewer is analyst@gogocash.co (role viewer: views only).
// `can` answers from the real static role matrix, so a test per role pins
// the one permission the page gates on (`brands:manage`), not any `:manage`.
type TestRole = "admin" | "viewer" | "editor" | "accountant";
const perms = vi.hoisted(() => ({
  role: "admin" as TestRole,
  countrySet: "all" as "all" | string[],
}));
const SESSION_USER: Record<TestRole, { name: string; email: string }> = {
  admin: { name: "admin.ad", email: "admin@gogocash.co" },
  viewer: { name: "analyst", email: "analyst@gogocash.co" },
  editor: { name: "editor.ed", email: "editor@gogocash.co" },
  accountant: { name: "accounts.ac", email: "accounts@gogocash.co" },
};
// The real module stays under `useSession`: every error line draws "Report
// this problem", which reads the session from its `SessionContext` (#5790).
vi.mock("next-auth/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth/react")>()),
  useSession: () => ({
    data: { user: { ...SESSION_USER[perms.role], role: perms.role } },
  }),
}));
vi.mock("@/hooks/usePermissions", async () => {
  const { can } = await import("@/lib/rbac/permissions");
  return {
    usePermissions: () => ({
      countrySet: perms.countrySet,
      can: (permission: Parameters<typeof can>[1]) =>
        can(perms.role, permission),
      isHq: true,
    }),
  };
});
const evidence = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () => ({
    data: [
      {
        key: "missing_order_evidence",
        label: "Customer proof on missing-order claims",
        enabled: evidence.enabled,
        whenOff: "Customers cannot attach proof yet.",
      },
    ],
  }),
}));

const at = (month: number, day: number, hour: number, minute: number) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

const TAP = {
  found: true,
  partnerFrom: "last_tap" as const,
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: at(10, 14, 19, 58),
  tapCount: 3,
  programmeTaps: [],
};

const NEW_ID = "66f1c2a9e4b07d3a1c5e8f01";
const NONE_ID = "66f1c2a9e4b07d3a1c5e8f03";
const SENT_ID = "66f1c2a9e4b07d3a1c5e8f11";
const REJECTED_ID = "66f1c2a9e4b07d3a1c5e8f51";

function claim(over: Partial<MissingOrderClaim> = {}): MissingOrderClaim {
  return {
    id: NEW_ID,
    userId: "66f1c2a9e4b07d3a1c5e8f20",
    userName: "Somchai Jaidee",
    email: "somchai@example.com",
    phone: "+66 81 234 5678",
    merchantId: "66f1c2a9e4b07d3a1c5e8f30",
    merchantName: "Shopee TH",
    offerSource: "involve",
    providerOfferId: 5031,
    orderId: "1234567890120001",
    orderAmount: 1290,
    currency: "THB",
    purchaseDate: "2026-10-14T00:00:00.000Z",
    expectedCashback: null,
    overrideCashback: null,
    submittedDate: at(10, 14, 20, 41),
    remarks: "Paid with ShopeePay.",
    status: "pending",
    assignedTo: null,
    evidence: [],
    notes: [],
    resolutionNote: null,
    rejectionReason: null,
    resolvedAt: null,
    schemaVersion: 2,
    partnerTracking: TAP,
    ...over,
  };
}

const NEW = claim();
const NONE = claim({
  id: NONE_ID,
  merchantName: "Agoda",
  orderId: "AGD-90031275",
  orderAmount: 4200,
  partnerTracking: {
    ...TAP,
    found: false,
    partnerFrom: null,
    partner: null,
    programme: null,
    lastTapAt: null,
    tapCount: 0,
  },
});
const SENT = claim({
  id: SENT_ID,
  merchantName: "Lazada TH",
  orderId: "LZ-5502987110",
  orderAmount: 1150,
  status: "under_review",
  partnerSubmittedAt: at(10, 13, 10, 20),
  partnerSubmittedByName: "ploy.k",
  partnerSubmittedTo: "Involve Asia",
});
const REJECTED = claim({
  id: REJECTED_ID,
  merchantName: "Lazada TH",
  orderId: "LZ-5502011873",
  status: "rejected",
  rejectionReason: "Not match with advertiser report",
  partnerSubmittedAt: at(10, 7, 16, 30),
  partnerSubmittedByName: "ploy.k",
  partnerRecord: {
    status: "rejected",
    conversionIds: ["990000051"],
    linkedAt: at(10, 11, 2, 0),
  },
});

const APPROVED_ID = "66f1c2a9e4b07d3a1c5e8f21";
const PAID_ID = "66f1c2a9e4b07d3a1c5e8f41";
const TRACKED_ID = "66f1c2a9e4b07d3a1c5e8f04";

/** Board 2E: the partner approved the order and has not paid GoGoCash. */
const APPROVED = claim({
  id: APPROVED_ID,
  merchantName: "Lazada TH",
  orderId: "LZ-5502011021",
  orderAmount: 1720,
  status: "approved",
  partnerSubmittedAt: at(10, 10, 11, 0),
  partnerSubmittedByName: "ploy.k",
  partnerSubmittedTo: "Involve Asia",
  resolvedAt: at(10, 13, 2, 10),
  resolvedBy: "partner_record",
  partnerRecord: {
    status: "approved",
    conversionIds: ["990000021"],
    linkedAt: at(10, 13, 2, 10),
  },
  partnerSettlement: {
    payment: "approved",
    paymentKnown: true,
    partnerPaid: false,
    conversionIds: ["990000021"],
    updatedAt: at(10, 13, 2, 10),
    cashback: 51.6,
    currency: "THB",
    withdrawable: false,
  },
});

/** Board 2F: the partner paid GoGoCash for the order. */
const PAID = claim({
  id: PAID_ID,
  userName: "kittipong.s",
  orderId: "1234567890120041",
  orderAmount: 780,
  status: "approved",
  partnerSubmittedAt: at(10, 9, 10, 15),
  partnerSubmittedByName: "nok.s",
  partnerSubmittedTo: "Involve Asia",
  resolvedAt: at(10, 12, 2, 5),
  resolvedBy: "partner_record",
  partnerRecord: {
    status: "approved",
    conversionIds: ["990000041"],
    linkedAt: at(10, 12, 2, 5),
  },
  partnerSettlement: {
    payment: "paid",
    paymentKnown: true,
    partnerPaid: true,
    conversionIds: ["990000041"],
    updatedAt: at(10, 14, 3, 20),
    cashback: 39,
    currency: "THB",
    withdrawable: true,
  },
});

/** Board 2C as a list row: list rows carry tracked conversions now (#3502). */
const TRACKED = claim({
  id: TRACKED_ID,
  orderId: "1234567890120004",
  trackedConversions: [
    {
      conversionId: "990000004",
      status: "approved",
      offerName: "Shopee",
      convertedAt: at(10, 12, 9, 12),
    },
  ],
});

const STATS = {
  byStatus: { pending: 7, under_review: 12, approved: 22, rejected: 9 },
  pendingReview: 19,
  approvedWeek: 4,
  rejectedWeek: 1,
  avgResolutionHours: 18,
  oldestPendingAt: at(10, 12, 21, 33),
  byStage: {
    toSend: 7,
    submitted: 12,
    approved: 13,
    paid: 9,
    rejected: 9,
    noAnswer: 3,
  },
  stageCountCapped: false,
};

function page(rows: MissingOrderClaim[], total = rows.length) {
  return { data: rows, page: 1, limit: 10, total, totalPages: 1 };
}

function axiosError(status: number, message: string) {
  return Object.assign(new Error(message), {
    response: { status, data: { message } },
  });
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MissingConversionsRoute />
    </QueryClientProvider>,
  );
}

async function openClaim(orderId: string, detail: MissingOrderClaim) {
  api.getMissingOrderDetail.mockResolvedValue(detail);
  const button = await screen.findByRole("button", {
    name: new RegExp(`claim for order ${orderId}$`),
  });
  await act(async () => {});
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: /·/ });
}

function lastListCall() {
  return api.getMissingOrders.mock.calls.at(-1)?.[0];
}

/** The big number of a total frame ("Open claims", "Closed claims"). */
function totalValue(label: string): string | null | undefined {
  return screen.getByText(label).nextElementSibling?.firstElementChild
    ?.textContent;
}

beforeEach(() => {
  startAt("/missing-orders");
  evidence.enabled = true;
  perms.role = "admin";
  perms.countrySet = "all";
  api.getMissingOrderStats.mockResolvedValue(STATS);
  api.getMissingOrders.mockResolvedValue(page([NEW, NONE, SENT, REJECTED], 41));
  api.getMissingOrderDetail.mockResolvedValue(NEW);
  api.putMissingOrderSubmit.mockResolvedValue({ success: true });
  api.postMissingOrderNote.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Missing conversions (redesign Page 5): list states", () => {
  it("given the list is loading > then skeleton rows and a dash in the count badge, no table (#5710 UX 17)", () => {
    api.getMissingOrders.mockReturnValue(new Promise(() => {}));
    const { container } = renderPage();
    expect(screen.getByText("Loading claims")).toBeTruthy();
    expect(container.querySelectorAll('[data-block="row"]').length).toBe(5);
    expect(screen.queryByText("Loading claims…")).toBeNull();
    expect(
      within(
        screen.getByRole("heading", { name: "Claims" }).parentElement!,
      ).getByText("—"),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("given a re-read fails while the old page is held > then the count badge shows a dash, not the old count", async () => {
    const client = makeTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MissingConversionsRoute />
      </QueryClientProvider>,
    );
    const heading = await screen.findByRole("heading", { name: "Claims" });
    expect(
      await within(heading.parentElement!).findByText("4 of 41"),
    ).toBeTruthy();
    api.getMissingOrders.mockRejectedValue(axiosError(503, "Down"));
    await act(async () => {
      await client.invalidateQueries();
    });
    await screen.findByText("Could not load claims");
    expect(within(heading.parentElement!).getByText("—")).toBeTruthy();
    expect(within(heading.parentElement!).queryByText("4 of 41")).toBeNull();
  });

  it("given a new range is loading while the old page is held > then the count badge shows a dash, not the old range's count (#5710 review L5)", async () => {
    renderPage();
    const heading = await screen.findByRole("heading", { name: "Claims" });
    expect(
      await within(heading.parentElement!).findByText("4 of 41"),
    ).toBeTruthy();
    api.getMissingOrders.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("radio", { name: "30D" }));
    await waitFor(() =>
      expect(lastListCall()?.from).toMatch(/^\d{4}-\d{2}-\d{2}$/),
    );
    expect(await within(heading.parentElement!).findByText("—")).toBeTruthy();
    expect(within(heading.parentElement!).queryByText("4 of 41")).toBeNull();
  });

  it("given the list fails > then the API's reason and a retry that reads again", async () => {
    api.getMissingOrders.mockRejectedValueOnce(
      axiosError(500, "Claims store is down"),
    );
    renderPage();
    expect(await screen.findByText("Could not load claims")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Claims store is down",
    );
    // One error block for the area, and the count says it does not know.
    expect(screen.getAllByRole("alert").length).toBe(1);
    expect(
      within(
        screen.getByRole("heading", { name: "Claims" }).parentElement!,
      ).getByText("—"),
    ).toBeTruthy();
    api.getMissingOrders.mockResolvedValue(page([NEW]));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
  });

  it("given an admin with no country in scope > then no read, and the page says why the list is empty, never that no claims exist (#5812 review r3, L1 sibling)", () => {
    perms.countrySet = [];
    renderPage();
    expect(api.getMissingOrders).not.toHaveBeenCalled();
    expect(screen.getByText("No country to show")).toBeTruthy();
    expect(screen.queryByText("No missing conversion claims yet.")).toBeNull();
    expect(screen.queryByText("Loading claims")).toBeNull();
  });

  it("given it opened on a search with no match > then Clear filters says it is loading while the unfiltered read is out, never 'No missing conversion claims yet.' (#5812 review r3, M1)", async () => {
    startAt("/missing-orders?search=nobody");
    let answer: (value: ReturnType<typeof page>) => void = () => {};
    api.getMissingOrders.mockImplementation((query: { search?: string }) =>
      query.search
        ? Promise.resolve(page([]))
        : new Promise((resolve) => {
            answer = resolve;
          }),
    );
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    await waitFor(() => expect(lastListCall()?.search).toBeUndefined());
    expect(screen.queryByText("No missing conversion claims yet.")).toBeNull();
    expect(screen.queryByText("No claims match these filters.")).toBeNull();
    expect(screen.getByText("Loading claims")).toBeTruthy();
    expect(document.querySelectorAll('[data-block="row"]').length).toBe(5);
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => answer(page([NEW])));
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
  });

  it("given no claims at all > then the empty line, never an empty table", async () => {
    api.getMissingOrders.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText("No missing conversion claims yet."),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("given the counts fail > then the frames say so and the list still loads", async () => {
    api.getMissingOrderStats.mockRejectedValue(
      axiosError(503, "Stats timed out"),
    );
    renderPage();
    expect(
      (await screen.findByText(/Could not load the claim counts\./))
        .textContent,
    ).toContain("Stats timed out");
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
  });
});

describe("Missing conversions: the claims list", () => {
  it("given claims > then each row reads member, brand and order, sale amount and status in words", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Claims" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(5);

    const first = rows[1];
    expect(within(first).getByText("14/10/2026")).toBeTruthy();
    expect(within(first).getByText("20:41")).toBeTruthy();
    expect(within(first).getByText("Somchai Jaidee")).toBeTruthy();
    expect(
      within(first).getByRole("button", {
        name: "Copy user ID of Somchai Jaidee",
      }),
    ).toBeTruthy();
    expect(within(first).getByText("Shopee TH")).toBeTruthy();
    expect(within(first).getByText("Involve Asia · 14/10/2026")).toBeTruthy();
    expect(
      within(first).getByRole("button", {
        name: "Copy order ID 1234567890120001",
      }),
    ).toBeTruthy();
    expect(within(first).getByText("1,290.00 THB")).toBeTruthy();
    expect(within(first).getByText("New")).toBeTruthy();
    expect(
      within(first).getByRole("button", { name: /^Review claim/ }),
    ).toBeTruthy();

    // The tracking note is caption text under the order ID, not a pill.
    const none = rows[2];
    expect(within(none).getByText("*No tracking found").className).toContain(
      "text-ggc-caption",
    );
    expect(
      within(none).getByText("14/10/2026", {
        selector: "span.text-ggc-caption",
      }),
    ).toBeTruthy();

    const sent = rows[3];
    expect(within(sent).getByText("Submitted")).toBeTruthy();
    expect(within(sent).getByText("13/10/2026")).toBeTruthy();
    expect(
      within(sent).getByRole("button", { name: /^View claim/ }),
    ).toBeTruthy();

    const rejected = rows[4];
    expect(within(rejected).getByText("Rejected")).toBeTruthy();
    expect(
      within(rejected).getByText("Not match with advertiser report"),
    ).toBeTruthy();

    expect(screen.getByText("4 of 41")).toBeTruthy();
    expect(screen.getByText("Showing 1 to 25 of 41 results")).toBeTruthy();
    // No assignment anywhere (owner, 15 Oct 2026).
    expect(screen.queryByText(/Assign/)).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Assigned" })).toBeNull();
  });

  it("given a failed Shop Now tap > then *Shop Now link failed under the order ID", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([
        claim({ partnerTracking: { ...TAP, found: false, failedTapCount: 1 } }),
      ]),
    );
    renderPage();
    expect(await screen.findByText("*Shop Now link failed")).toBeTruthy();
  });

  it("given an approved claim and a paid claim > then Approved reads 'Not paid yet' and Paid shows as Paid", async () => {
    api.getMissingOrders.mockResolvedValue(page([APPROVED, PAID]));
    renderPage();
    const table = await screen.findByRole("table", { name: "Claims" });
    const [, approved, paid] = within(table).getAllByRole("row");
    expect(within(approved).getByText("Approved")).toBeTruthy();
    expect(within(approved).getByText("Not paid yet")).toBeTruthy();
    expect(within(paid).getByText("Paid")).toBeTruthy();
    expect(within(paid).queryByText("Not paid yet")).toBeNull();
    expect(within(paid).queryByText("Approved")).toBeNull();
  });

  it("given a list row the partner already tracked > then Tracking in the list, not New", async () => {
    api.getMissingOrders.mockResolvedValue(page([TRACKED]));
    renderPage();
    const table = await screen.findByRole("table", { name: "Claims" });
    const [, row] = within(table).getAllByRole("row");
    expect(within(row).getByText("Tracking")).toBeTruthy();
    expect(within(row).queryByText("New")).toBeNull();
    expect(
      within(row).getByRole("button", { name: /^View claim/ }),
    ).toBeTruthy();
  });

  it("given the stats > then a frame per stage, paid apart from approved, and a frame filters the list by its stage", async () => {
    renderPage();
    const toSend = await screen.findByRole("button", { name: /To send/ });
    await waitFor(() => expect(toSend.textContent).toContain("7"));
    expect(toSend.textContent).toContain("oldest filed 12/10/2026 · 21:33");
    const frame = (name: RegExp) => screen.getByRole("button", { name });
    expect(frame(/^Submitted/).textContent).toContain("12");
    expect(frame(/^Submitted/).textContent).toContain(
      "no answer yet · 3 over 30 days",
    );
    expect(frame(/^Approved/).textContent).toContain("13");
    expect(frame(/^Approved/).textContent).toContain("not paid yet");
    expect(frame(/^Paid/).textContent).toContain("9");
    expect(frame(/^Paid/).textContent).toContain("partner paid GoGoCash");
    expect(frame(/^Rejected/).textContent).toContain("9");
    // Open is to send + submitted + approved (7 + 12 + 13); Closed is paid +
    // rejected (9 + 9).
    expect(totalValue("Open claims")).toBe("32");
    expect(
      screen.getByText("7 to send · 12 submitted · 13 approved"),
    ).toBeTruthy();
    expect(totalValue("Closed claims")).toBe("18");
    expect(screen.getByText("9 paid · 9 rejected")).toBeTruthy();

    // A frame pick starts the list at page 1, wherever the pager was.
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListCall()).toMatchObject({ page: 2 }));
    fireEvent.click(frame(/^Paid/));
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ stage: "paid", page: 1 }),
    );
    expect(lastListCall()?.status).toBeUndefined();
    expect(frame(/^Paid/).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/^Paid claims, newest filed first\./)).toBeTruthy();

    fireEvent.click(frame(/^Paid/));
    await waitFor(() => expect(lastListCall()?.stage).toBeUndefined());
  });

  it("given the paid split read only the newest approved claims > then approved and Open read as at most, paid and Closed as at least", async () => {
    // The API counts paid among the newest 200 approved claims and calls
    // every other approved claim not paid, so approved is an upper bound and
    // paid a lower bound, never counts "of the newest 200".
    api.getMissingOrderStats.mockResolvedValue({
      ...STATS,
      stageCountCapped: true,
    });
    renderPage();
    const paid = await screen.findByRole("button", { name: /^Paid/ });
    await waitFor(() =>
      expect(paid.textContent).toContain(
        "partner paid GoGoCash · at least: checked on the newest 200 approved",
      ),
    );
    const approved = screen.getByRole("button", { name: /^Approved/ });
    expect(approved.textContent).toContain(
      "not paid yet · at most: paid was checked on the newest 200 approved",
    );
    expect(approved.textContent).not.toContain("of the newest 200");
    expect(
      screen.getByText("7 to send · 12 submitted · at most 13 approved"),
    ).toBeTruthy();
    expect(screen.getByText("at least 9 paid · 9 rejected")).toBeTruthy();
    expect(totalValue("Open claims")).toBe("32");
    expect(totalValue("Closed claims")).toBe("18");
  });

  it("given the paid split read every approved claim > then no bound words on the frames", async () => {
    renderPage();
    const approved = await screen.findByRole("button", { name: /^Approved/ });
    await waitFor(() => expect(approved.textContent).toContain("13"));
    expect(approved.textContent).not.toMatch(/at most|newest 200/);
    expect(
      screen.getByRole("button", { name: /^Paid/ }).textContent,
    ).not.toMatch(/at least|newest 200/);
  });

  it("given an older API with no stage counts > then approved and paid show no number", async () => {
    const { byStage: _byStage, ...older } = STATS;
    api.getMissingOrderStats.mockResolvedValue(older);
    renderPage();
    const toSend = await screen.findByRole("button", { name: /To send/ });
    await waitFor(() => expect(toSend.textContent).toContain("7"));
    expect(screen.getByRole("button", { name: /^Paid/ }).textContent).toContain(
      "—",
    );
    expect(
      screen.getByRole("button", { name: /^Approved/ }).textContent,
    ).toContain("—");
    expect(screen.queryByText(/0 paid/)).toBeNull();
  });

  it("given every frame in turn > then each sends its own stage and is the only frame pressed (L1)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    const FRAMES = [
      [/^To send/, "to_send"],
      [/^Submitted/, "submitted"],
      [/^Approved/, "approved"],
      [/^Paid/, "paid"],
      [/^Rejected/, "rejected"],
    ] as const;
    for (const [name, stage] of FRAMES) {
      fireEvent.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(lastListCall()).toMatchObject({ stage }));
      for (const [other] of FRAMES) {
        expect(
          screen
            .getByRole("button", { name: other })
            .getAttribute("aria-pressed"),
        ).toBe(other === name ? "true" : "false");
      }
      expect(
        (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
          .value,
      ).toBe(stage);
    }
  });

  it("given the counts still loading > then every frame reads a dash, never 0 (L4)", async () => {
    api.getMissingOrderStats.mockReturnValue(new Promise(() => {}));
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    for (const name of [
      /^To send/,
      /^Submitted/,
      /^Approved/,
      /^Paid/,
      /^Rejected/,
    ]) {
      const frame = screen.getByRole("button", { name });
      expect(frame.textContent).toContain("—");
      expect(frame.textContent).not.toMatch(/\d/);
    }
    expect(totalValue("Open claims")).toBe("—");
    expect(totalValue("Closed claims")).toBe("—");
  });

  it("given the stats > then each bar names every stage for a screen reader and draws its share (L4)", async () => {
    renderPage();
    const open = await screen.findByRole("img", {
      name: "To send 7, submitted 12, approved 13",
    });
    const closed = screen.getByRole("img", { name: "Paid 9, rejected 9" });
    // Open is 7 + 12 + 13 = 32: approved is its last segment, 13 of 32.
    const widths = (bar: HTMLElement) =>
      [...bar.children].map((part) => (part as HTMLElement).style.width);
    expect(widths(open)).toEqual(["21.875%", "37.5%", "40.625%"]);
    expect(widths(closed)).toEqual(["50%", "50%"]);
  });

  it("given an API whose stage counts have no no-answer count > then the no-answer view shows no number, never 0 (L4)", async () => {
    const { noAnswer: _noAnswer, ...byStage } = STATS.byStage;
    api.getMissingOrderStats.mockResolvedValue({ ...STATS, byStage });
    renderPage();
    const submitted = await screen.findByRole("button", {
      name: /^Submitted/,
    });
    await waitFor(() => expect(submitted.textContent).toContain("12"));
    expect(submitted.textContent).toContain("no answer yet");
    expect(submitted.textContent).not.toContain("over 30 days");
    const status = screen.getByRole("combobox", { name: "Status" });
    expect(
      within(status).getByRole("option", {
        name: "No partner answer (30+ days)",
      }),
    ).toBeTruthy();
  });

  it("given the status select > then the list reads that stage", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ stage: "rejected" }),
    );
    expect(
      screen
        .getByRole("button", { name: /^Rejected/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("given 'No partner answer (30+ days)' > then its count, the no_answer view and oldest submitted first", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    const status = screen.getByRole("combobox", { name: "Status" });
    await waitFor(() =>
      expect(
        within(status).getByRole("option", {
          name: "No partner answer (30+ days) · 3",
        }),
      ).toBeTruthy(),
    );
    fireEvent.change(status, { target: { value: "no_answer" } });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ stage: "no_answer", page: 1 }),
    );
    expect(
      screen.getByText(
        /^Claims submitted 30 or more days ago with no partner answer, oldest submitted first\./,
      ),
    ).toBeTruthy();
    // No frame stands for this view, so none is pressed.
    expect(
      screen
        .getByRole("button", { name: /^Submitted/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("given the partner select > then the list reads that partner network, from page 1", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListCall()).toMatchObject({ page: 2 }));
    const partner = screen.getByRole("combobox", { name: "Partner" });
    expect(
      within(partner)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "All partners",
      "Involve Asia",
      "Optimise",
      "AccessTrade",
      "Impact",
      "Manual",
    ]);
    fireEvent.change(partner, { target: { value: "involve" } });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ partner: "involve", page: 1 }),
    );
    fireEvent.change(partner, { target: { value: "" } });
    await waitFor(() => expect(lastListCall()?.partner).toBeUndefined());
  });

  it("given a search > then the list reads it, from page 1", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListCall()).toMatchObject({ page: 2 }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search claims" }), {
      target: { value: " LZ-55 " },
    });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ search: "LZ-55", page: 1 }),
    );
  });

  it("given a filed range > then the list reads from and to", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    expect(lastListCall()?.from).toBeUndefined();
    fireEvent.click(screen.getByRole("radio", { name: "30D" }));
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({
        from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    );
  });

  it("given filters that match nothing > then the no-match line", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    api.getMissingOrders.mockResolvedValue(page([]));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search claims" }), {
      target: { value: "nothing" },
    });
    expect(
      await screen.findByText("No claims match these filters."),
    ).toBeTruthy();
  });

  it("given only a partner picked and no claims for it > then the no-match line, not 'no claims yet'", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    api.getMissingOrders.mockResolvedValue(page([]));
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "impact" },
    });
    expect(
      await screen.findByText("No claims match these filters."),
    ).toBeTruthy();
    expect(screen.queryByText("No missing conversion claims yet.")).toBeNull();
  });

  // One filter at a time: each one makes the list filtered, so the no-match
  // line and Clear filters show, never "no claims yet" (#5812 review r2, M1).
  it.each([
    [
      "only a Status picked",
      () =>
        fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
          target: { value: "rejected" },
        }),
    ],
    [
      "only a Filed range picked",
      () => fireEvent.click(screen.getByRole("radio", { name: "30D" })),
    ],
  ])(
    "given %s and no claims for it > then the no-match line and Clear filters",
    async (_label, pick) => {
      renderPage();
      await screen.findByRole("table", { name: "Claims" });
      api.getMissingOrders.mockResolvedValue(page([]));
      pick();
      expect(
        await screen.findByText("No claims match these filters."),
      ).toBeTruthy();
      expect(
        screen.queryByText("No missing conversion claims yet."),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("given every filter set and no match > then Clear filters puts the search, Status, Partner and Filed range back, and the read after it carries none of them (#5812 review r2, M1)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    api.getMissingOrders.mockResolvedValue(page([]));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search claims" }), {
      target: { value: "nothing" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "submitted" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "impact" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "30D" }));
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({
        search: "nothing",
        stage: "submitted",
        partner: "impact",
        from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      }),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    api.getMissingOrders.mockResolvedValue(
      page([NEW, NONE, SENT, REJECTED], 41),
    );
    const readsBefore = api.getMissingOrders.mock.calls.length;
    fireEvent.click(clear);
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search claims",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Partner" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    expect(api.getMissingOrders.mock.calls.length).toBeGreaterThan(readsBefore);
    for (const [query] of api.getMissingOrders.mock.calls.slice(readsBefore)) {
      expect(query).toEqual({ page: 1, limit: 25 });
    }
  });

  it("given filters that match nothing > then Clear filters empties the search and the Partner and lists again", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    api.getMissingOrders.mockResolvedValue(page([]));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search claims" }), {
      target: { value: "nothing" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "impact" },
    });
    await waitFor(() =>
      expect(api.getMissingOrders.mock.calls.at(-1)?.[0]).toMatchObject({
        search: "nothing",
      }),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    api.getMissingOrders.mockResolvedValue(
      page([NEW, NONE, SENT, REJECTED], 41),
    );
    const readsBefore = api.getMissingOrders.mock.calls.length;
    fireEvent.click(clear);
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search claims",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Partner" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    // No read after the click carries the old search, not even for a typing
    // pause (#5812 review M3).
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const [query] of api.getMissingOrders.mock.calls.slice(readsBefore)) {
      expect((query as { search?: string }).search).toBeUndefined();
    }
  });
});

describe("Missing conversions: the claim panel", () => {
  it("given a New claim > then progress, details, the tick, member, tracking and notes, in order", async () => {
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    expect(api.getMissingOrderDetail).toHaveBeenCalledWith(NEW_ID);
    expect(
      within(panel).getByRole("heading", { name: "Shopee TH · 1,290.00 THB" }),
    ).toBeTruthy();
    expect(within(panel).getByText("Filed 14/10/2026 · 20:41")).toBeTruthy();
    await within(panel).findByRole("checkbox");

    const headings = within(panel)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent);
    expect(headings).toEqual([
      "Progress",
      "Missing conversion details",
      "Member",
      "Partner tracking",
      "Admin notes",
    ]);
    const steps = within(panel).getByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain("Partner paid GoGoCash");
    expect(steps.textContent).toContain("Never paid from this page");
    expect(within(panel).getByText("Member tag (Sub ID 1)")).toBeTruthy();
    expect(
      within(panel).getByText("user_id:66f1c2a9e4b07d3a1c5e8f20"),
    ).toBeTruthy();
    expect(within(panel).getByText("From the last tap")).toBeTruthy();
    expect(within(panel).getByText("Claim filed by the member.")).toBeTruthy();
    // Nothing on a claim pays the member, approves or undoes.
    for (const name of [/approve/i, /reject/i, /pay/i, /undo/i, /assign/i]) {
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    }
  });

  it("given the tick > then one submit for this claim, and the box becomes the record line for good", async () => {
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    const box = await within(panel).findByRole("checkbox", {
      name: "I filed this order in Involve Asia's Missing Conversion Tool.",
    });
    api.getMissingOrderDetail.mockResolvedValue(
      claim({
        status: "under_review",
        partnerSubmittedAt: at(10, 15, 9, 30),
        partnerSubmittedByName: "admin.ad",
      }),
    );
    await act(async () => {});
    fireEvent.click(box);
    await waitFor(() =>
      expect(api.putMissingOrderSubmit).toHaveBeenCalledTimes(1),
    );
    expect(api.putMissingOrderSubmit).toHaveBeenCalledWith(NEW_ID);
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(
      within(panel).getByText(/^Submitted by admin\.ad( \(you\))? · /),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        within(panel).getByText("Submitted by admin.ad · 15/10/2026 · 09:30"),
      ).toBeTruthy(),
    );
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(within(panel).queryByRole("button", { name: /undo/i })).toBeNull();
  });

  it("given the submit fails > then the API's reason, and the box comes back unticked", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      axiosError(409, "The partner already reported this order."),
    );
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    const box = await within(panel).findByRole("checkbox");
    await act(async () => {});
    fireEvent.click(box);
    expect(
      (await within(panel).findByText(/^Not submitted\./)).textContent,
    ).toContain("The partner already reported this order.");
    const again = within(panel).getByRole("checkbox") as HTMLInputElement;
    expect(again.checked).toBe(false);
  });

  it("given a New claim with no tracking > then no tick, and the panel says there is nothing to send", async () => {
    renderPage();
    const panel = await openClaim("AGD-90031275", NONE);
    expect(
      await within(panel).findByText(
        /No Agoda tracking found before this purchase\..*Reply to the member from the inbox\./,
      ),
    ).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(within(panel).queryByText("Member tag (Sub ID 1)")).toBeNull();
  });

  it("given a submitted claim > then only who submitted it and when, no box", async () => {
    renderPage();
    const panel = await openClaim("LZ-5502987110", SENT);
    expect(
      await within(panel).findByText(
        "Submitted by ploy.k · 13/10/2026 · 10:20",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(
      within(panel).getByRole("list", { name: "Progress" }).textContent,
    ).toContain("Submitted to Involve Asia by ploy.k · 13/10/2026 · 10:20");
  });

  it("given a claim the partner already tracked > then Tracking, no tick, and its conversion as the answer", async () => {
    renderPage();
    const panel = await openClaim(
      "1234567890120001",
      claim({
        trackedConversions: [
          {
            conversionId: "990000004",
            status: "approved",
            offerName: "Shopee",
            convertedAt: at(10, 12, 9, 12),
          },
        ],
      }),
    );
    const steps = await within(panel).findByRole("list", { name: "Progress" });
    expect(within(panel).getByText("Tracking")).toBeTruthy();
    expect(steps.textContent).toContain(
      "Tracked automatically, before the claim · conversion 990000004",
    );
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(
      within(panel).getByRole("heading", { name: "Partner's answer" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Copy conversion ID" }),
    ).toBeTruthy();
    expect(within(panel).getByText("Converted")).toBeTruthy();
  });

  it("given a rejected claim > then the failed step, and the partner's answer with its reason", async () => {
    renderPage();
    const panel = await openClaim("LZ-5502011873", REJECTED);
    const steps = await within(panel).findByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain(
      "Rejected · Not match with advertiser report",
    );
    expect(steps.textContent).toContain("(rejected)");
    expect(within(panel).getByText("990000051")).toBeTruthy();
    expect(within(panel).getByText("Linked")).toBeTruthy();
    expect(within(panel).getByText("Reason")).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
  });

  it("given a note > then it posts to this claim, and the history reads newest first", async () => {
    renderPage();
    const panel = await openClaim(
      "1234567890120001",
      claim({
        notes: [
          {
            adminId: "a1",
            adminName: "ploy.k",
            note: "Older note",
            timestamp: at(10, 14, 21, 5),
          },
          {
            adminId: "a2",
            adminName: "nok.s",
            note: "Newer note",
            timestamp: at(10, 15, 8, 0),
          },
        ],
      }),
    );
    const notes = await within(panel).findByText("Newer note");
    expect(
      notes.compareDocumentPosition(within(panel).getByText("Older note")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(panel).getByText("2 notes")).toBeTruthy();
    fireEvent.change(within(panel).getByLabelText("Add a note"), {
      target: { value: "Filed in the partner tool, ticket IA-552019" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Add note" }));
    await waitFor(() =>
      expect(api.postMissingOrderNote).toHaveBeenCalledWith(
        NEW_ID,
        "Filed in the partner tool, ticket IA-552019",
      ),
    );
  });

  it("given a note that fails > then the API's reason", async () => {
    api.postMissingOrderNote.mockRejectedValue(
      axiosError(403, "Missing permission"),
    );
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    const input = await within(panel).findByLabelText("Add a note");
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Add note" }));
    expect(
      (await within(panel).findByText(/^Note not added\./)).textContent,
    ).toContain("Missing permission");
  });

  it("given proof photos > then they open full size; with none, the line says so", async () => {
    renderPage();
    const panel = await openClaim(
      "1234567890120001",
      claim({ evidence: ["missing-orders/abc/slip.webp"] }),
    );
    const view = await within(panel).findByRole("button", {
      name: "View proof 1 photo",
    });
    expect(view.querySelector("img")?.getAttribute("src")).toBe(
      "/api/backend/admin/stored-media/stream?ref=missing-orders%2Fabc%2Fslip.webp",
    );
    fireEvent.click(view);
    expect(
      await screen.findByRole("dialog", { name: "Proof 1 · Shopee TH" }),
    ).toBeTruthy();
  });

  it("given the detail fails > then the API's reason in the panel", async () => {
    renderPage();
    api.getMissingOrderDetail.mockRejectedValue(
      axiosError(404, "Missing order not found"),
    );
    const button = await screen.findByRole("button", {
      name: /claim for order 1234567890120001$/,
    });
    await act(async () => {});
    fireEvent.click(button);
    expect(
      (await screen.findByText(/Could not load this claim\./)).textContent,
    ).toContain("Missing order not found");
  });

  it("given ?claim=<id> from the linked search > then that claim opens", async () => {
    startAt(`/missing-orders?claim=${SENT_ID}`);
    api.getMissingOrderDetail.mockResolvedValue(SENT);
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: /Lazada TH/ }),
    ).toBeTruthy();
    expect(api.getMissingOrderDetail).toHaveBeenCalledWith(SENT_ID);
  });

  it("given the close button > then the panel closes", async () => {
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    fireEvent.click(within(panel).getByRole("button", { name: "Close claim" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

/** The panel's "Partner's answer" card, found by its heading. */
async function partnersAnswer(panel: HTMLElement): Promise<HTMLElement> {
  const heading = await within(panel).findByRole("heading", {
    name: "Partner's answer",
  });
  const card = heading.closest("section");
  if (!card) throw new Error("Partner's answer has no card");
  return card;
}

/**
 * One render test per drawn board (`docs/design/admin-redesign/canvas/project/
 * Missing*.dc.html`): 1A the list, 2A to 2G a claim open in the panel.
 */
describe("Missing conversions: the drawn boards", () => {
  it("1A Claims list > frames per stage, then the claims with each stage in words", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([NEW, TRACKED, SENT, APPROVED, PAID, REJECTED], 50),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Claims" });
    const pills = within(table)
      .getAllByRole("row")
      .slice(1)
      .map(
        (row) =>
          within(row).getByText(
            /^(New|Tracking|Submitted|Approved|Paid|Rejected)$/,
          ).textContent,
      );
    expect(pills).toEqual([
      "New",
      "Tracking",
      "Submitted",
      "Approved",
      "Paid",
      "Rejected",
    ]);
    for (const label of [
      "To send",
      "Submitted",
      "Approved",
      "Paid",
      "Rejected",
    ]) {
      expect(
        screen.getByRole("button", { name: new RegExp(`^${label}`) }),
      ).toBeTruthy();
    }
    expect(screen.getByRole("combobox", { name: "Partner" })).toBeTruthy();
    expect(screen.getByText("6 of 50")).toBeTruthy();
  });

  it("2A Claim, new > the steps, the details to file and the one-way tick", async () => {
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    expect(within(panel).getByText("New")).toBeTruthy();
    expect(
      await within(panel).findByRole("checkbox", {
        name: "I filed this order in Involve Asia's Missing Conversion Tool.",
      }),
    ).toBeTruthy();
    expect(
      within(panel).queryByRole("heading", { name: "Partner's answer" }),
    ).toBeNull();
  });

  it("2B Proof photo open > the photo opens over the panel", async () => {
    renderPage();
    const panel = await openClaim(
      "1234567890120001",
      claim({ evidence: ["missing-orders/abc/order-page.webp"] }),
    );
    fireEvent.click(
      await within(panel).findByRole("button", { name: "View proof 1 photo" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Proof 1 · Shopee TH" }),
    ).toBeTruthy();
  });

  it("2C Tracking > tracked before the claim, nothing to send, the partner's conversion", async () => {
    api.getMissingOrders.mockResolvedValue(page([TRACKED]));
    renderPage();
    const panel = await openClaim("1234567890120004", TRACKED);
    const steps = await within(panel).findByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain(
      "Tracked automatically, before the claim · conversion 990000004",
    );
    expect(within(panel).getByText("Tracking")).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(await partnersAnswer(panel)).toBeTruthy();
  });

  it("2D Submitted > who submitted it and when, no box, no answer yet", async () => {
    renderPage();
    const panel = await openClaim("LZ-5502987110", SENT);
    expect(
      await within(panel).findByText(
        "Submitted by ploy.k · 13/10/2026 · 10:20",
      ),
    ).toBeTruthy();
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(
      within(panel).queryByRole("heading", { name: "Partner's answer" }),
    ).toBeNull();
  });

  it("2D Submitted, the partner already paid > Submitted stays the pill, and the steps say what Partner's answer says (M1)", async () => {
    // The claim stays Submitted until the partner-record sync writes (dry-run
    // since R73); the API already sends the partner's paid conversion.
    const paidSent = claim({
      ...SENT,
      partnerSettlement: {
        payment: "paid",
        paymentKnown: true,
        partnerPaid: true,
        conversionIds: ["990000081"],
        updatedAt: at(10, 14, 3, 20),
        cashback: 39,
        currency: "THB",
        withdrawable: true,
      },
    });
    api.getMissingOrders.mockResolvedValue(page([paidSent]));
    renderPage();
    const panel = await openClaim("LZ-5502987110", paidSent);
    const answer = await partnersAnswer(panel);
    const header = within(panel).getByRole("heading", {
      name: "Lazada TH · 1,150.00 THB",
    }).parentElement!;
    expect(within(header).getByText("Submitted")).toBeTruthy();
    expect(within(answer).getByText("Paid")).toBeTruthy();
    expect(within(answer).getByText("39.00 THB · withdrawable")).toBeTruthy();
    const steps = within(panel).getByRole("list", { name: "Progress" });
    expect(steps.textContent).not.toContain(
      "The partner decides, on its own conversion",
    );
    expect(steps.textContent).not.toContain("(next step)");
    expect(steps.textContent).toContain("Conversion 990000081");
    expect(steps.textContent).toContain("39.00 THB cashback is withdrawable");
    // Submit stays one-way: the record line, never a box.
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(
      within(panel).getByText("Submitted by ploy.k · 13/10/2026 · 10:20"),
    ).toBeTruthy();
  });

  it("2E Approved > the partner's answer with cashback the wallet holds until the partner pays", async () => {
    api.getMissingOrders.mockResolvedValue(page([APPROVED]));
    renderPage();
    const panel = await openClaim("LZ-5502011021", APPROVED);
    const answer = await partnersAnswer(panel);
    expect(within(answer).getByText("990000021")).toBeTruthy();
    expect(within(answer).getByText("Approved")).toBeTruthy();
    expect(within(answer).getByText("Updated")).toBeTruthy();
    expect(within(answer).getByText("13/10/2026 · 02:10")).toBeTruthy();
    expect(within(answer).getByText("Member's cashback")).toBeTruthy();
    expect(
      within(answer).getByText(
        "51.60 THB · not withdrawable until the partner pays",
      ).className,
    ).not.toContain("text-ggc-accent-strong");
    const steps = within(panel).getByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain("Partner paid GoGoCash");
    expect(steps.textContent).toContain("(next step)");
    expect(steps.textContent).not.toContain("cashback is withdrawable");
  });

  it("2E Approved, the wallet gate already open > no 'withdrawable' until the partner pays, and the partner's payment is still the next step (founder, 2 Nov)", async () => {
    // The mock's approved claim, and folded pre-cutoff rows in production:
    // `withdrawable` with no paid word. Steps 4 and 5 never follow the wallet,
    // and neither does the cashback line: only a partner-paid claim says
    // "withdrawable".
    const early = claim({
      ...APPROVED,
      partnerSettlement: {
        ...APPROVED.partnerSettlement!,
        partnerPaid: false,
        withdrawable: true,
        cashback: 51.61,
      },
    });
    api.getMissingOrders.mockResolvedValue(page([early]));
    renderPage();
    const panel = await openClaim("LZ-5502011021", early);
    const answer = await partnersAnswer(panel);
    expect(within(answer).getByText("Approved")).toBeTruthy();
    expect(
      within(answer).getByText("51.61 THB · waiting for the partner to pay")
        .className,
    ).not.toContain("text-ggc-accent-strong");
    expect(panel.textContent).not.toMatch(/withdrawable/i);
    const steps = within(panel).getByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain("(next step)");
  });

  it("2F Paid > Paid, the partner's payment time and the member's withdrawable cashback", async () => {
    api.getMissingOrders.mockResolvedValue(page([PAID]));
    renderPage();
    const panel = await openClaim("1234567890120041", PAID);
    const answer = await partnersAnswer(panel);
    const heading = within(panel).getByRole("heading", {
      name: "Shopee TH · 780.00 THB",
    });
    // The panel header's pill is the claim's stage: Paid, not Approved.
    const header = heading.parentElement!;
    expect(within(header).getByText("Paid")).toBeTruthy();
    expect(within(header).queryByText("Approved")).toBeNull();
    expect(within(answer).getByText("990000041")).toBeTruthy();
    expect(within(answer).getByText("Paid")).toBeTruthy();
    expect(within(answer).getByText("14/10/2026 · 03:20")).toBeTruthy();
    // The amount the member can withdraw is the one accent value (L2).
    expect(
      within(answer).getByText("39.00 THB · withdrawable").className,
    ).toContain("text-ggc-accent-strong");
    const steps = within(panel).getByRole("list", { name: "Progress" });
    expect(steps.textContent).toContain("39.00 THB cashback is withdrawable");
    expect(steps.textContent).not.toContain("(next step)");
    // Nothing here pays the member: the page only reads the partner's answer.
    for (const name of [/approve/i, /reject/i, /pay/i, /undo/i]) {
      expect(within(panel).queryByRole("button", { name })).toBeNull();
    }
  });

  it("2G Rejected > the failed step and the partner's reason, no cashback", async () => {
    renderPage();
    const panel = await openClaim("LZ-5502011873", REJECTED);
    const answer = await partnersAnswer(panel);
    expect(within(answer).getByText("Rejected")).toBeTruthy();
    expect(
      within(answer).getByText("Not match with advertiser report"),
    ).toBeTruthy();
    expect(within(answer).queryByText("Member's cashback")).toBeNull();
  });
});

describe("Missing conversions: permissions and keyboard", () => {
  it("given the viewer analyst@gogocash.co > then the page loads with no submit tick and no note box", async () => {
    perms.role = "viewer";
    renderPage();
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    const panel = await openClaim("1234567890120001", NEW);
    await within(panel).findByRole("list", { name: "Progress" });
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(within(panel).queryByLabelText("Add a note")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Add note" }),
    ).toBeNull();
    expect(within(panel).getByText("Claim filed by the member.")).toBeTruthy();
    // A viewer still sees what to file: the member tag is data, not a control.
    expect(within(panel).getByText("Member tag (Sub ID 1)")).toBeTruthy();
    expect(
      within(panel).getByText("user_id:66f1c2a9e4b07d3a1c5e8f20"),
    ).toBeTruthy();
    // The record line of a submitted claim is not a control, so it still shows.
    fireEvent.click(within(panel).getByRole("button", { name: "Close claim" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const sent = await openClaim("LZ-5502987110", SENT);
    expect(
      await within(sent).findByText("Submitted by ploy.k · 13/10/2026 · 10:20"),
    ).toBeTruthy();
  });

  it("given an editor (brands:manage, no withdraw:manage) > then the tick and the note box, as the API's submit and note routes allow", async () => {
    perms.role = "editor";
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    expect(
      await within(panel).findByRole("checkbox", {
        name: "I filed this order in Involve Asia's Missing Conversion Tool.",
      }),
    ).toBeTruthy();
    expect(within(panel).getByLabelText("Add a note")).toBeTruthy();
  });

  it("given an accountant (withdraw:manage, no brands:manage) > then no tick and no note box: the API would refuse both", async () => {
    perms.role = "accountant";
    renderPage();
    const panel = await openClaim("1234567890120001", NEW);
    await within(panel).findByRole("list", { name: "Progress" });
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(within(panel).queryByLabelText("Add a note")).toBeNull();
    expect(within(panel).getByText("Member tag (Sub ID 1)")).toBeTruthy();
  });

  it("given the server refuses the list > then its words", async () => {
    api.getMissingOrders.mockRejectedValue(
      axiosError(
        403,
        "You don't have permission for this action. Ask an administrator if you need access.",
      ),
    );
    renderPage();
    expect(await screen.findByText("Could not load claims")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "You don't have permission for this action.",
    );
  });

  it("given Esc in the claim panel > then it closes and focus returns to the row's button", async () => {
    renderPage();
    const opener = await screen.findByRole("button", {
      name: /claim for order 1234567890120001$/,
    });
    await act(async () => {});
    opener.focus();
    fireEvent.click(opener);
    const panel = await screen.findByRole("dialog", { name: /·/ });
    await within(panel).findByRole("list", { name: "Progress" });
    expect(document.activeElement).not.toBe(opener);
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("Missing conversions: a claimant with no username (D3, #3667)", () => {
  const MEMBER_ID = "66f1c2a9e4b07d3a1c5e8f20";

  it("given the API's empty name > then the Member cell is the user ID alone with Copy user ID, never a placeholder or the email", async () => {
    // The API answers an empty `userName` when the claim's snapshot has no
    // username (mission-order.contract.ts); it used to answer "Customer".
    api.getMissingOrders.mockResolvedValue(page([claim({ userName: "" })]));
    renderPage();
    const table = await screen.findByRole("table", { name: "Claims" });
    const row = within(table).getAllByRole("row")[1];

    const id = within(row).getByText(MEMBER_ID);
    expect(id.className).toContain("font-ggc-mono");
    expect(within(row).getAllByText(MEMBER_ID)).toHaveLength(1);
    const cell = id.closest('[role="cell"]');
    if (!(cell instanceof HTMLElement)) throw new Error("no Member cell");
    expect(cell.querySelector(".font-bold")).toBeNull();
    expect(
      within(cell).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: /^Copy user ID of / }),
    ).toBeNull();
    expect(within(row).queryByText("Customer")).toBeNull();
    expect(row.textContent).not.toContain("@");
  });

  it("given the API's empty name > then the claim panel has no Name line, and the User ID line stands alone", async () => {
    const detail = claim({ userName: "" });
    api.getMissingOrders.mockResolvedValue(page([detail]));
    renderPage();
    const panel = await openClaim("1234567890120001", detail);
    await within(panel).findByRole("checkbox");

    expect(within(panel).queryByText("Name")).toBeNull();
    expect(within(panel).queryByText("Customer")).toBeNull();
    expect(within(panel).getByText(MEMBER_ID).className).toContain(
      "font-ggc-mono",
    );
    expect(
      within(panel).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
  });
});

describe("Missing conversions: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each claim is a card headed by its brand and order, with its status beside the heading, filed, member, order and sale amount as its facts, and Review in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Claims" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Claims")).toEqual([
      "Shopee TH order 1234567890120001",
      "Agoda order AGD-90031275",
      "Lazada TH order LZ-5502987110",
      "Lazada TH order LZ-5502011873",
    ]);
    const first = cardParts(
      cardNamed(container, "Claims", "Shopee TH order 1234567890120001"),
    );
    // Under the list's h2 title.
    expect(first.level).toBe(3);
    expect(first.status?.textContent).toMatch(/\S/);
    expect(first.facts).toEqual([
      "Filed",
      "Member",
      "Brand and order",
      "Sale amount",
    ]);
    expect(first.fact("Sale amount").textContent).toContain("1,290");
    expect(first.more).toEqual([]);
    expect(
      first.action("Review claim for order 1234567890120001"),
    ).toBeTruthy();
  });

  it("at 390px > two claims for one brand and order (a claim filed again after a rejection) get headings no other card has", async () => {
    stubPhoneWidth(390);
    api.getMissingOrders.mockResolvedValue(
      page([
        NEW,
        claim({
          id: REJECTED_ID,
          status: "rejected",
          rejectionReason: "Not match with advertiser report",
        }),
      ]),
    );
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Claims" });
    expect(cardHeadings(container, "Claims")).toEqual([
      `Shopee TH order 1234567890120001, claim ${NEW_ID}`,
      `Shopee TH order 1234567890120001, claim ${REJECTED_ID}`,
    ]);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Claims" })).toBeNull();
  });
});

const OFF_PAGE_ID = "66f1c2a9e4b07d3a1c5e8f99";

function showSelect(): HTMLSelectElement {
  return screen.getByLabelText("Show") as HTMLSelectElement;
}

/**
 * The list view lives in the address (#5707 S13), the same rules as Withdraw:
 * filters, page and Show rewrite the current entry, and opening a claim adds
 * one entry so Back closes it. Search words stay out of the address.
 */
describe("Missing conversions: the view in the address (#5707 S13)", () => {
  it("a deep link reproduces the stage, partner, filed range, page and Show size", async () => {
    startAt(
      "/missing-orders?stage=rejected&partner=impact&filed=30d&page=2&size=50",
    );
    renderPage();
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("rejected");
    expect(
      (screen.getByRole("combobox", { name: "Partner" }) as HTMLSelectElement)
        .value,
    ).toBe("impact");
    expect(
      screen.getByRole("radio", { name: "30D" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(showSelect().value).toBe("50");
    expect(lastListCall()).toMatchObject({
      page: 2,
      limit: 50,
      stage: "rejected",
      partner: "impact",
      from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      to: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
    expect(address()).toBe(
      "/missing-orders?stage=rejected&partner=impact&filed=30d&page=2&size=50",
    );
  });

  it("?claim=<id> opens that claim and rewrites the address to open=, in place", async () => {
    startAt(`/missing-orders?stage=submitted&claim=${SENT_ID}`);
    api.getMissingOrderDetail.mockResolvedValue(SENT);
    const before = window.history.length;
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: /Lazada TH/ }),
    ).toBeTruthy();
    expect(api.getMissingOrderDetail).toHaveBeenCalledWith(SENT_ID);
    expect(address()).toBe(`/missing-orders?stage=submitted&open=${SENT_ID}`);
    expect(window.history.length).toBe(before);
  });

  it("?open= for a claim that is not on this page stays open and loads that claim", async () => {
    startAt(`/missing-orders?open=${OFF_PAGE_ID}`);
    api.getMissingOrderDetail.mockResolvedValue(
      claim({ id: OFF_PAGE_ID, merchantName: "Off Page Shop" }),
    );
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: /Off Page Shop/ }),
    ).toBeTruthy();
    expect(api.getMissingOrderDetail).toHaveBeenCalledWith(OFF_PAGE_ID);
    expect(address()).toBe(`/missing-orders?open=${OFF_PAGE_ID}`);
  });

  it("when claim and open are both set, open wins and claim leaves", async () => {
    startAt(`/missing-orders?claim=${NEW_ID}&open=${SENT_ID}`);
    api.getMissingOrderDetail.mockResolvedValue(SENT);
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: /Lazada TH/ }),
    ).toBeTruthy();
    expect(api.getMissingOrderDetail).toHaveBeenCalledWith(SENT_ID);
    expect(api.getMissingOrderDetail).not.toHaveBeenCalledWith(NEW_ID);
    expect(address()).toBe(`/missing-orders?open=${SENT_ID}`);
  });

  it("invalid stage, partner, filed range, size, page, open and claim fall back and leave the address", async () => {
    startAt(
      "/missing-orders?stage=done&partner=cash&filed=1y&size=7&page=0&open=../../admin&claim=../../admin",
    );
    renderPage();
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      (screen.getByRole("combobox", { name: "Partner" }) as HTMLSelectElement)
        .value,
    ).toBe("");
    expect(
      screen.getByRole("radio", { name: "All" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(showSelect().value).toBe("25");
    await waitFor(() => expect(address()).toBe("/missing-orders"));
    expect(lastListCall()).toMatchObject({ page: 1, limit: 25 });
    expect(lastListCall()?.stage).toBeUndefined();
    expect(lastListCall()?.partner).toBeUndefined();
    expect(lastListCall()?.from).toBeUndefined();
  });

  it("status, partner, filed range and Next rewrite the address in place", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: /^To send/ }));
    expect(address()).toBe("/missing-orders?stage=to_send");
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "involve" },
    });
    expect(address()).toBe("/missing-orders?stage=to_send&partner=involve");
    fireEvent.click(screen.getByRole("radio", { name: "90D" }));
    expect(address()).toBe(
      "/missing-orders?stage=to_send&partner=involve&filed=90d",
    );
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe(
      "/missing-orders?stage=to_send&partner=involve&filed=90d&page=2",
    );
    expect(window.history.length).toBe(before);
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({
        stage: "to_send",
        partner: "involve",
        page: 2,
        limit: 25,
      }),
    );
  });

  it("Review adds one history entry, and Back closes the claim and keeps the filter and Show size", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    fireEvent.change(showSelect(), { target: { value: "50" } });
    expect(address()).toBe("/missing-orders?stage=rejected&size=50");
    const before = window.history.length;
    fireEvent.click(
      screen.getByRole("button", {
        name: "Review claim for order 1234567890120001",
      }),
    );
    expect(address()).toBe(
      `/missing-orders?stage=rejected&size=50&open=${NEW_ID}`,
    );
    expect(window.history.length).toBe(before + 1);
    expect(
      await screen.findByRole("dialog", { name: /Shopee TH/ }),
    ).toBeTruthy();

    act(() => window.history.back());
    expect(address()).toBe("/missing-orders?stage=rejected&size=50");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(showSelect().value).toBe("50");
    expect(
      (screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement)
        .value,
    ).toBe("rejected");
  });

  it("Close on a deep link rewrites the address in place and does not step Back", async () => {
    startAt("/missing-orders?stage=paid");
    window.history.pushState(
      null,
      "",
      `/missing-orders?stage=rejected&open=${SENT_ID}`,
    );
    api.getMissingOrderDetail.mockResolvedValue(SENT);
    renderPage();
    const panel = await screen.findByRole("dialog", { name: /Lazada TH/ });
    const before = window.history.length;
    fireEvent.click(within(panel).getByRole("button", { name: "Close claim" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(address()).toBe("/missing-orders?stage=rejected");
    expect(window.history.length).toBe(before);
  });

  it("typing does not write the words or add a history entry; a new search resets the page and closes the claim", async () => {
    startAt(`/missing-orders?page=2&open=${NEW_ID}`);
    api.getMissingOrderDetail.mockResolvedValue(NEW);
    renderPage();
    await screen.findByRole("dialog", { name: /Shopee TH/ });
    const before = window.history.length;
    const box = screen.getByRole("searchbox", { name: "Search claims" });
    fireEvent.change(box, { target: { value: "L" } });
    fireEvent.change(box, { target: { value: "LZ" } });
    fireEvent.change(box, { target: { value: "LZ-55" } });
    expect(window.history.length).toBe(before);
    expect(address()).not.toContain("LZ");
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ search: "LZ-55", page: 1 }),
    );
    expect(address()).toBe("/missing-orders");
    expect(address()).not.toContain("LZ-55");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.history.length).toBe(before);
  });

  it("a search box change that trims to the same words keeps the page and the inbound search", async () => {
    startAt("/missing-orders?search=LZ-55&page=2");
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search claims" }), {
      target: { value: " LZ-55 " },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(address()).toBe("/missing-orders?search=LZ-55&page=2");
    expect(lastListCall()).toMatchObject({ search: "LZ-55", page: 2 });
  });

  it("Show 50 on page 1 writes only size, 25 writes nothing, and 50 stays through a filter, Review and Back", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    const before = window.history.length;
    fireEvent.change(showSelect(), { target: { value: "50" } });
    expect(address()).toBe("/missing-orders?size=50");
    expect(window.history.length).toBe(before);
    fireEvent.change(showSelect(), { target: { value: "25" } });
    expect(address()).toBe("/missing-orders");

    fireEvent.change(showSelect(), { target: { value: "50" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Partner" }), {
      target: { value: "manual" },
    });
    expect(address()).toBe("/missing-orders?partner=manual&size=50");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Review claim for order 1234567890120001",
      }),
    );
    expect(address()).toBe(
      `/missing-orders?partner=manual&size=50&open=${NEW_ID}`,
    );
    act(() => window.history.back());
    expect(address()).toBe("/missing-orders?partner=manual&size=50");
    expect(showSelect().value).toBe("50");
  });

  it("Clear filters keeps the Show size and drops the inbound search words", async () => {
    startAt("/missing-orders?search=nobody&stage=submitted&size=10");
    api.getMissingOrders.mockResolvedValue(page([]));
    renderPage();
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    api.getMissingOrders.mockResolvedValue(
      page([NEW, NONE, SENT, REJECTED], 41),
    );
    fireEvent.click(clear);
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search claims",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(address()).toBe("/missing-orders?size=10");
    await waitFor(() => expect(lastListCall()).toEqual({ page: 1, limit: 10 }));
    expect(await screen.findByRole("table", { name: "Claims" })).toBeTruthy();
    expect(showSelect().value).toBe("10");
  });

  it("a page past the end falls back once its empty answer is in, and not while that read is still out", async () => {
    startAt("/missing-orders?page=2");
    let answer: (value: ReturnType<typeof page>) => void = () => {};
    api.getMissingOrders.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderPage();
    expect(screen.getByText("Loading claims")).toBeTruthy();
    expect(address()).toBe("/missing-orders?page=2");

    await act(async () => answer(page([], 0)));
    await waitFor(() => expect(address()).toBe("/missing-orders"));
    expect(lastListCall()).toMatchObject({ page: 1, limit: 25 });
  });

  it("with the address a render behind the click, Review still opens that claim", async () => {
    lagAddress();
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Review claim for order 1234567890120001",
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(address()).toBe(`/missing-orders?open=${NEW_ID}`);
    expect(
      await screen.findByRole("dialog", { name: /Shopee TH/ }),
    ).toBeTruthy();
  });
});
