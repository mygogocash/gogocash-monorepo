// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { MemberActivityEvent } from "@/types/memberActivity";

import MemberActivityPage from "./MemberActivityPage";
import { memberLinks } from "./memberLinks";

const h = vi.hoisted(() => ({ getMemberActivity: vi.fn() }));

vi.mock("@/lib/api/memberActivityApi", () => ({
  getMemberActivity: h.getMemberActivity,
}));

// Clock times in the viewer's zone: the page shows local time (format.ts), so
// these read the same on a Bangkok laptop and on UTC CI.
const at = (y: number, m: number, d: number, h: number, min: number) =>
  new Date(y, m - 1, d, h, min).toISOString();

const event = (patch: Partial<MemberActivityEvent>): MemberActivityEvent => ({
  id: "e1",
  type: "cashback_approved",
  title: "Cashback approved",
  amount: 78.4,
  currency: "THB",
  status: "approved",
  related_type: "conversion",
  related_id: "48577",
  detail: "Shopee",
  occurred_at: at(2026, 10, 10, 14, 2),
  ...patch,
});

const page = (data: MemberActivityEvent[], total = data.length) => ({
  data,
  meta: { total, page: 1, limit: 100, totalPages: 1 },
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 14/10/2026 at noon in Bangkok.
  vi.setSystemTime(new Date("2026-10-14T05:00:00.000Z"));
  h.getMemberActivity.mockResolvedValue(
    page([
      event({}),
      event({
        id: "e2",
        type: "withdrawal_requested",
        title: "Asked to withdraw",
        amount: 2000,
        detail: "GoGoCash wallet to Kasikorn Bank",
        occurred_at: at(2026, 10, 14, 9, 12),
      }),
    ]),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberActivityPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
      />
    </QueryClientProvider>,
  );
}

describe("MemberActivityPage as board 6A draws it (owner, 25 Oct 2026)", () => {
  it("timeline > the last 30 days, newest first, no More filters", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Activity" }),
    ).toBeTruthy();
    const list = await screen.findByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "14/10/2026 · 09:12Asked to withdraw · 2,000.00 THBGoGoCash wallet to Kasikorn Bank",
      "10/10/2026 · 14:02Cashback approved · 78.40 THBShopee",
    ]);
    expect(h.getMemberActivity).toHaveBeenCalledWith("u1", {
      from: "2026-09-15",
      limit: 100,
    });
    expect(screen.queryByRole("button", { name: "More filters" })).toBeNull();
  });

  it("type > Cashback asks the server for cashback events only", async () => {
    renderPage();
    await screen.findByRole("list");
    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "Cashback" },
    });
    await waitFor(() =>
      expect(h.getMemberActivity).toHaveBeenLastCalledWith("u1", {
        types: ["cashback_tracked", "cashback_approved"],
        from: "2026-09-15",
        limit: 100,
      }),
    );
  });

  it("loading > skeleton rows with a status label, not a bare 'Loading…' (#5710 UX 17)", () => {
    h.getMemberActivity.mockReturnValue(new Promise(() => {}));
    const { container } = renderPage();
    expect(screen.getByText("Loading activity")).toBeTruthy();
    expect(container.querySelectorAll('[data-block="row"]').length).toBe(5);
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("empty after a filter > says nothing matches these filters", async () => {
    renderPage();
    await screen.findByRole("list");
    h.getMemberActivity.mockResolvedValue(page([]));
    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "Rewards" },
    });
    expect(
      await screen.findByText("No activity matches these filters."),
    ).toBeTruthy();
  });

  it("more than one read > says only the newest are shown", async () => {
    h.getMemberActivity.mockResolvedValue(page([event({})], 240));
    renderPage();
    expect(
      await screen.findByText("Showing the newest 1 of 240."),
    ).toBeTruthy();
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";

/** What the admin client rejects with: the response, status on top. */
function reject(
  status: number,
  message: string,
  extra: { headers?: Record<string, string>; code?: string } = {},
) {
  return {
    status,
    data: {
      statusCode: status,
      message,
      ...(extra.code ? { code: extra.code } : {}),
    },
    headers: extra.headers ?? {},
  };
}

describe("MemberActivityPage: a refused read (#5363, #5710)", () => {
  it("refused > the server's words in one announced line, and no Try again: a 403 does not change on a retry", async () => {
    h.getMemberActivity.mockRejectedValue(
      reject(403, "This record is outside your assigned markets."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(alert.textContent?.startsWith("Could not load the activity.")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("refused after Try again > focus moves from the gone Try again to the server's words, never the page body", async () => {
    h.getMemberActivity
      .mockRejectedValueOnce(reject(500, "Internal server error"))
      .mockRejectedValueOnce(
        reject(403, "This record is outside your assigned markets."),
      );
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(alert.textContent?.startsWith("Could not load the activity.")).toBe(
      true,
    );
    // A browser focuses a line only when it carries tabindex.
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(alert);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("error > a 500 the server wrote says the server had a problem, and Try again reads again", async () => {
    h.getMemberActivity.mockRejectedValueOnce(
      reject(500, "Internal server error"),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent?.startsWith("Could not load the activity.")).toBe(
      true,
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list")).toBeTruthy();
    expect(h.getMemberActivity).toHaveBeenCalledTimes(2);
  });
});

describe("MemberActivityPage: the kit's read cases (#5710)", () => {
  it("offline > says you are offline, in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    let fail: (error: unknown) => void = () => {};
    h.getMemberActivity.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    renderPage();
    const region = screen.getAllByRole("status").at(-1)!;
    screen.getByRole("searchbox", { name: "Search activity" }).focus();
    fail(new Error("Network Error"));
    await waitFor(() => {
      expect(region).toHaveTextContent("You are offline.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the activity.")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("401 > says the session ended and offers Sign in", async () => {
    h.getMemberActivity.mockRejectedValue(
      reject(401, "Sign in again to continue."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 > says it was moved or removed, offers Back to the list, and no Try again", async () => {
    h.getMemberActivity.mockRejectedValue(reject(404, "No such member."));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such member.");
    expect(screen.getByRole("link", { name: "Back to the list" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 > says someone changed it, and offers Reload", async () => {
    h.getMemberActivity.mockRejectedValue(reject(409, "The timeline changed."));
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The timeline changed.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 > says the server did not accept the request, and shows the server's words", async () => {
    h.getMemberActivity.mockRejectedValue(
      reject(422, "The date range is not valid."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The date range is not valid.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("429 > counts down in the status region that was there while it loaded, with no alert", async () => {
    let fail: (error: unknown) => void = () => {};
    h.getMemberActivity.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    renderPage();
    const region = screen.getAllByRole("status").at(-1)!;
    screen.getByRole("searchbox", { name: "Search activity" }).focus();
    fail({
      ...reject(429, "Slow down."),
      headers: { "retry-after": "3" },
    });
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the activity.")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("5xx with a request id > shows Ref under the line", async () => {
    h.getMemberActivity.mockRejectedValue(
      reject(503, "Counting timed out", {
        headers: { "x-request-id": REF_ID },
      }),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });
});

describe("MemberActivityPage: an empty list and Clear filters (#5812 review M3, M4)", () => {
  it("empty with no filter touched > says nothing happened in the last 30 days, and offers no Clear filters that would change nothing", async () => {
    h.getMemberActivity.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText("No activity in the last 30 days."),
    ).toBeTruthy();
    expect(screen.queryByText("No activity matches these filters.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    [
      "Type",
      () =>
        fireEvent.change(screen.getByLabelText("Type"), {
          target: { value: "Rewards" },
        }),
    ],
    [
      "Date",
      () =>
        fireEvent.change(screen.getByLabelText("Date"), {
          target: { value: "Last 7 days" },
        }),
    ],
    [
      "the search",
      () =>
        fireEvent.change(
          screen.getByRole("searchbox", { name: "Search activity" }),
          { target: { value: "shopee" } },
        ),
    ],
  ])(
    "empty with only %s changed > says nothing matches these filters, and offers Clear filters",
    async (_label, pick) => {
      renderPage();
      await screen.findByRole("list");
      h.getMemberActivity.mockResolvedValue(page([]));
      pick();
      expect(
        await screen.findByText("No activity matches these filters."),
      ).toBeTruthy();
      expect(screen.queryByText("No activity in the last 30 days.")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("Clear filters > puts Type, Date and the search back, reads the unfiltered list again, and keeps focus off the page body", async () => {
    renderPage();
    await screen.findByRole("list");
    const unfiltered = h.getMemberActivity.mock.calls.at(-1);
    const twoEvents = await h.getMemberActivity.mock.results.at(-1)?.value;
    h.getMemberActivity.mockResolvedValue(page([]));
    const search = screen.getByRole("searchbox", { name: "Search activity" });
    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "Cashback" },
    });
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: "Last 7 days" },
    });
    fireEvent.change(search, { target: { value: "shopee" } });
    await waitFor(() =>
      expect(h.getMemberActivity).toHaveBeenLastCalledWith("u1", {
        types: ["cashback_tracked", "cashback_approved"],
        from: "2026-10-08",
        search: "shopee",
        limit: 100,
      }),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No activity matches these filters.")).toBeTruthy();

    h.getMemberActivity.mockResolvedValue(twoEvents);
    const readsBefore = h.getMemberActivity.mock.calls.length;
    clear.focus();
    fireEvent.click(clear);
    expect(screen.getByLabelText("Type")).toHaveValue("");
    expect(screen.getByLabelText("Date")).toHaveValue("Last 30 days");
    expect(search).toHaveValue("");
    // The unfiltered list comes back from its own key, and no read after the
    // click carries a filter, not even for a typing pause.
    expect(await screen.findByRole("list")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const call of h.getMemberActivity.mock.calls.slice(readsBefore)) {
      expect(call).toEqual(unfiltered);
    }
    expect(unfiltered).toEqual(["u1", { from: "2026-09-15", limit: 100 }]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("GoGoPass billing events (#4069 S1d) > formats positive charge, negative refund, no amount on cancel, and never invents THB when currency is missing", async () => {
    h.getMemberActivity.mockResolvedValue(
      page([
        event({
          id: "gogopass_billing:b1:renewal",
          type: "gogopass_renewal",
          title: "GoGoPass renewed",
          amount: 99,
          currency: "THB",
          status: null,
          related_type: "gogopass_billing",
          related_id: "b1",
          detail: "App Store · gogopass_monthly",
          occurred_at: at(2026, 10, 14, 10, 0),
        }),
        event({
          id: "gogopass_billing:b2:refund",
          type: "gogopass_refund",
          title: "GoGoPass refunded",
          amount: -99,
          currency: "THB",
          status: null,
          related_type: "gogopass_billing",
          related_id: "b2",
          detail: "App Store · gogopass_monthly",
          occurred_at: at(2026, 10, 13, 10, 0),
        }),
        event({
          id: "gogopass_billing:b3:cancel",
          type: "gogopass_cancel",
          title: "GoGoPass cancelled",
          amount: null,
          currency: null,
          status: null,
          related_type: "gogopass_billing",
          related_id: "b3",
          detail: "App Store · gogopass_monthly · unsubscribe",
          occurred_at: at(2026, 10, 12, 10, 0),
        }),
        event({
          id: "gogopass_billing:b4:renewal",
          type: "gogopass_renewal",
          title: "GoGoPass renewed",
          amount: 99,
          currency: null,
          status: null,
          related_type: "gogopass_billing",
          related_id: "b4",
          detail: "Play Store",
          occurred_at: at(2026, 10, 11, 10, 0),
        }),
      ]),
    );
    renderPage();
    const list = await screen.findByRole("list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "14/10/2026 · 10:00GoGoPass renewed · 99.00 THBApp Store · gogopass_monthly",
      "13/10/2026 · 10:00GoGoPass refunded · -99.00 THBApp Store · gogopass_monthly",
      "12/10/2026 · 10:00GoGoPass cancelledApp Store · gogopass_monthly · unsubscribe",
      "11/10/2026 · 10:00GoGoPass renewedPlay Store",
    ]);

    fireEvent.change(screen.getByLabelText("Type"), {
      target: { value: "GoGoPass" },
    });
    await waitFor(() =>
      expect(h.getMemberActivity).toHaveBeenLastCalledWith("u1", {
        types: [
          "gogopass_initial",
          "gogopass_renewal",
          "gogopass_product_change",
          "gogopass_cancel",
          "gogopass_uncancel",
          "gogopass_billing_issue",
          "gogopass_expiration",
          "gogopass_refund",
          "gogopass_refund_reversed",
          "gogopass_transfer",
        ],
        from: "2026-09-15",
        limit: 100,
      }),
    );
  });
});
