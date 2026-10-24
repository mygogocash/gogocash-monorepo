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

import MissingConversionsRoute from "./MissingConversionsPage";

const api = vi.hoisted(() => ({
  getMissingOrderDetail: vi.fn(),
  getMissingOrders: vi.fn(),
  getMissingOrderStats: vi.fn(),
  postMissingOrderNote: vi.fn(),
  putMissingOrderSubmit: vi.fn(),
}));
vi.mock("@/lib/api/adminModulesApi", () => api);

const navigation = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "admin.ad" } } }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ countrySet: "all", can: () => true, isHq: true }),
}));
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

const STATS = {
  byStatus: { pending: 7, under_review: 12, approved: 13, rejected: 9 },
  pendingReview: 19,
  approvedWeek: 4,
  rejectedWeek: 1,
  avgResolutionHours: 18,
  oldestPendingAt: at(10, 12, 21, 33),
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

beforeEach(() => {
  navigation.search = "";
  evidence.enabled = true;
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
  it("given the list is loading > then a loading line, no table", () => {
    api.getMissingOrders.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading claims…")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("given the list fails > then the API's reason and a retry that reads again", async () => {
    api.getMissingOrders.mockRejectedValueOnce(
      axiosError(500, "Claims store is down"),
    );
    renderPage();
    const alert = await screen.findByText(/Could not load claims\./);
    expect(alert.textContent).toContain("Claims store is down");
    api.getMissingOrders.mockResolvedValue(page([NEW]));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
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
    expect(screen.getByText("Showing 1 to 10 of 41 results")).toBeTruthy();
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

  it("given an approved claim > then Approved with no 'Not paid yet' line, since paid is not known", async () => {
    api.getMissingOrders.mockResolvedValue(
      page([claim({ status: "approved" })]),
    );
    renderPage();
    expect(
      await screen.findByText("Approved", { selector: "td span" }),
    ).toBeTruthy();
    expect(screen.queryByText("Not paid yet")).toBeNull();
    expect(screen.queryByText("Paid")).toBeNull();
  });

  it("given the stats > then frames count each stage and a frame filters the list by its status", async () => {
    renderPage();
    const toSend = await screen.findByRole("button", { name: /To send/ });
    await waitFor(() => expect(toSend.textContent).toContain("7"));
    expect(toSend.textContent).toContain("oldest filed 12/10/2026 · 21:33");
    expect(screen.getByText("Not answered yet")).toBeTruthy();
    expect(screen.getByText("7 to send · 12 submitted")).toBeTruthy();
    expect(screen.getByText("13 approved · 9 rejected")).toBeTruthy();

    fireEvent.click(toSend);
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ status: "pending", page: 1 }),
    );
    expect(toSend.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toSend);
    await waitFor(() => expect(lastListCall()?.status).toBeUndefined());
  });

  it("given the status select > then the list reads that status", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Claims" });
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "rejected" },
    });
    await waitFor(() =>
      expect(lastListCall()).toMatchObject({ status: "rejected" }),
    );
    expect(
      screen
        .getByRole("button", { name: /Rejected/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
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
    navigation.search = `claim=${SENT_ID}`;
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
