// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type {
  AdminV2MemberMessage,
  AdminV2MemberMessagesResponse,
} from "@gogocash/contracts";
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

import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

import { formatDateTimeLine, formatDateTimeParts } from "../format";

import MemberMessagesPage from "./MemberMessagesPage";
import { memberLinks } from "./memberLinks";

const h = vi.hoisted(() => ({ getMemberMessages: vi.fn() }));

vi.mock("@/lib/api/memberMessagesApi", () => ({
  getMemberMessages: h.getMemberMessages,
}));

// As the API sends them: UTC instants, newest first. Midday instants, so the
// viewer's day is the same in Bangkok, UTC and Los Angeles.
const ROWS: AdminV2MemberMessage[] = [
  {
    id: "665000000000000000000004",
    event: "withdrawal.paid",
    eventLabel: "Withdrawal paid",
    channel: "email",
    status: "sent",
    errorKind: null,
    outcome: "delivered",
    at: "2026-11-06T12:00:01.000Z",
    sentAt: "2026-11-06T12:00:02.000Z",
    providerIdShort: "00000001",
  },
  {
    id: "665000000000000000000003",
    event: "withdrawal.paid",
    eventLabel: "Withdrawal paid",
    channel: "in_app",
    status: "sent",
    errorKind: null,
    outcome: null,
    at: "2026-11-06T12:00:00.000Z",
    sentAt: "2026-11-06T12:00:00.000Z",
    providerIdShort: null,
  },
  {
    id: "665000000000000000000002",
    event: "security.new_sign_in",
    eventLabel: "New sign-in",
    channel: "email",
    status: "failed",
    errorKind: "rate_limited",
    outcome: null,
    at: "2026-11-04T12:00:00.000Z",
    sentAt: null,
    providerIdShort: null,
  },
  {
    id: "665000000000000000000001",
    event: "promo.legacy_digest",
    eventLabel: null,
    channel: "line",
    status: "claimed",
    errorKind: null,
    outcome: null,
    at: "2026-10-02T12:00:00.000Z",
    sentAt: null,
    providerIdShort: null,
  },
];

const PAGE_ONE: AdminV2MemberMessagesResponse = {
  data: ROWS,
  meta: { total: 45, page: 1, limit: 25, totalPages: 3 },
};
const EMPTY: AdminV2MemberMessagesResponse = {
  data: [],
  meta: { total: 0, page: 1, limit: 25, totalPages: 0 },
};

/** The admin client rejects with the response itself (`lib/axios/client.ts`). */
function apiError(status: number, message: string) {
  return {
    status,
    data: {
      statusCode: status,
      message,
      timestamp: "2026-11-07T03:00:00.000Z",
      path: "/admin/members/u1/messages",
    },
  };
}

beforeEach(() => {
  h.getMemberMessages.mockResolvedValue(PAGE_ONE);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderPage(client: QueryClient = makeQueryClient()) {
  // Retries come at once here, so a retry the page allowed would show in the call count.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemberMessagesPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
      />
    </QueryClientProvider>,
  );
}

const lastQuery = () => h.getMemberMessages.mock.calls.at(-1)?.[1];
const pager = () =>
  screen.getByRole("navigation", { name: "Message log pages" });
const currentPage = () =>
  within(pager()).getByText(
    (_, element) => element?.getAttribute("aria-current") === "page",
  ).textContent;
const cells = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    );
const when = (iso: string) => {
  const { date, time } = formatDateTimeParts(iso);
  return `${date}${time}`;
};

describe("MemberMessagesPage, the member's Messages tab (#5723 slice 2.4)", () => {
  it("lists the member's messages from the delivery log, newest first, with event, channel, status, time and the provider id", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Messages" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Somchai Jaidee" })).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Message log" });
    expect(h.getMemberMessages).toHaveBeenCalledWith("u1", {
      page: 1,
      limit: 25,
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["When", "Message", "Channel", "Status", "Provider ID"]);
    expect(cells(table)).toEqual([
      [
        when(ROWS[0].at),
        "Withdrawal paidwithdrawal.paid",
        "Email",
        "Delivered",
        "00000001",
      ],
      [
        when(ROWS[1].at),
        "Withdrawal paidwithdrawal.paid",
        "In-app",
        "Sent",
        "None",
      ],
      [
        when(ROWS[2].at),
        "New sign-insecurity.new_sign_in",
        "Email",
        "Not sentThe email provider was busy (rate limited)",
        "None",
      ],
      [
        when(ROWS[3].at),
        "promo.legacy_digest",
        "LINE",
        "No answerSending started; no outcome was recorded",
        "None",
      ],
    ]);
    expect(screen.getByText("45 messages, newest first")).toBeTruthy();
  });

  it("says who may see it, that each look is logged, and that no address is shown", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Message log" });
    expect(
      screen.getByText(
        "Every email, push, LINE message and in-app notice GoGoCash sent this member. Only Super Admins see this page, and each look is logged. Addresses and phone numbers are never shown.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/@|\+66/);
  });

  it("filters by channel from page 1, and All channels sends none", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Message log" });
    fireEvent.click(within(pager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()).toEqual({ page: 2, limit: 25 }));
    await screen.findByRole("table", { name: "Message log" });
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
      target: { value: "email" },
    });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ channel: "email", page: 1, limit: 25 }),
    );
    await screen.findByRole("table", { name: "Message log" });
    expect(currentPage()).toBe("1");
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
      target: { value: "" },
    });
    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 25 }));
  });

  it("a new page size starts again at page 1", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Message log" });
    fireEvent.click(within(pager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByRole("table", { name: "Message log" });
    fireEvent.change(within(pager()).getByRole("combobox"), {
      target: { value: "50" },
    });
    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 50 }));
  });

  it("with no messages, the empty box; with a channel picked, says none on that channel", async () => {
    h.getMemberMessages.mockResolvedValue(EMPTY);
    renderPage();
    expect(await screen.findByText("No messages yet")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Message log" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
      target: { value: "push" },
    });
    expect(
      await screen.findByText("No messages on this channel."),
    ).toBeTruthy();
    expect(screen.queryByText("No messages yet")).toBeNull();
  });

  it("refused > the API's own words, no Try again and no count: a 403 does not change on a retry", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(alert.textContent?.startsWith("Could not load the messages.")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText(/newest first/)).toBeNull();
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(h.getMemberMessages).toHaveBeenCalledTimes(1);
  });

  it("error > a 500 the server wrote says the server had a problem, and Try again reads again", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent?.startsWith("Could not load the messages.")).toBe(
      true,
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    expect(h.getMemberMessages).toHaveBeenCalledTimes(1);
    h.getMemberMessages.mockResolvedValue(PAGE_ONE);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "Message log" });
    expect(h.getMemberMessages).toHaveBeenCalledTimes(2);
  });

  it("every visit > reads again, never from the last visit's cache, and shows nothing of it before its own answer", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("table", { name: "Message log" });
    first.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));
    let answer: (value: AdminV2MemberMessagesResponse) => void = () => {};
    h.getMemberMessages.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderPage(client);
    await waitFor(() => expect(h.getMemberMessages).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Message log" })).toBeNull();
    expect(screen.queryByText("45 messages, newest first")).toBeNull();
    await act(async () => {
      answer(PAGE_ONE);
    });
    expect(
      await screen.findByRole("table", { name: "Message log" }),
    ).toBeTruthy();
  });

  it("below 768px > one card per message, named by event, channel and time, with the status beside it", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Message log" });
    expect(screen.queryByRole("table", { name: "Message log" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    const email = stackedCard(
      list,
      `Withdrawal paid by Email, ${formatDateTimeLine(ROWS[0].at)}`,
    );
    expect(email.status().textContent).toBe("Delivered");
    expect(email.fact("when").textContent).toBe(when(ROWS[0].at));
    expect(email.fact("provider").textContent).toBe("00000001");
    const failed = stackedCard(
      list,
      `New sign-in by Email, ${formatDateTimeLine(ROWS[2].at)}`,
    );
    expect(failed.status().textContent).toBe(
      "Not sentThe email provider was busy (rate limited)",
    );
    expect(
      stackedCard(
        list,
        `promo.legacy_digest by LINE, ${formatDateTimeLine(ROWS[3].at)}`,
      ).fact("channel").textContent,
    ).toBe("LINE");
  });

  it("from 768px > the table, no cards", async () => {
    stubViewportWidth(768);
    renderPage();
    await screen.findByRole("table", { name: "Message log" });
    expect(screen.queryByRole("list", { name: "Message log" })).toBeNull();
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";

describe("MemberMessagesPage: the kit's read cases (#5710)", () => {
  function hang() {
    let fail: (error: unknown) => void = () => {};
    h.getMemberMessages.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    return (error: unknown) => fail(error);
  }

  it("offline > says you are offline, in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const fail = hang();
    renderPage(makeTestQueryClient());
    const region = screen.getAllByRole("status").at(-1)!;
    screen.getByRole("combobox", { name: "Channel" }).focus();
    fail(new Error("Network Error"));
    await waitFor(() => {
      expect(region).toHaveTextContent("You are offline.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the messages.")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("401 > says the session ended and offers Sign in", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(401, "Sign in again to continue."),
    );
    renderPage(makeTestQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 > says it was moved or removed, offers Back to the list, and no Try again", async () => {
    h.getMemberMessages.mockRejectedValue(apiError(404, "No such member."));
    renderPage(makeTestQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such member.");
    expect(screen.getByRole("link", { name: "Back to the list" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 > says someone changed it, and offers Reload", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(409, "The message log changed."),
    );
    renderPage(makeTestQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The message log changed.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 > says the server did not accept the request, and shows the server's words", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(422, "The channel is not valid."),
    );
    renderPage(makeTestQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The channel is not valid.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("429 > counts down in the status region that was there while it loaded, with no alert", async () => {
    const fail = hang();
    renderPage(makeTestQueryClient());
    const region = screen.getAllByRole("status").at(-1)!;
    screen.getByRole("combobox", { name: "Channel" }).focus();
    fail({
      ...apiError(429, "Slow down."),
      headers: { "retry-after": "3" },
    });
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the messages.")).toBe(
      true,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("5xx with a request id > shows Ref under the line", async () => {
    h.getMemberMessages.mockRejectedValue({
      ...apiError(503, "Counting timed out"),
      headers: { "x-request-id": REF_ID },
    });
    renderPage(makeTestQueryClient());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });
});
