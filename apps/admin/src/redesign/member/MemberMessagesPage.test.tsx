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
  meta: { total: 45, page: 1, limit: 20, totalPages: 3 },
};
const EMPTY: AdminV2MemberMessagesResponse = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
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
      limit: 20,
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
    await waitFor(() => expect(lastQuery()).toEqual({ page: 2, limit: 20 }));
    await screen.findByRole("table", { name: "Message log" });
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
      target: { value: "email" },
    });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ channel: "email", page: 1, limit: 20 }),
    );
    await screen.findByRole("table", { name: "Message log" });
    expect(currentPage()).toBe("1");
    fireEvent.change(screen.getByRole("combobox", { name: "Channel" }), {
      target: { value: "" },
    });
    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 20 }));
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
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This record is outside your assigned markets.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText(/newest first/)).toBeNull();
    expect(h.getMemberMessages).toHaveBeenCalledTimes(1);
  });

  it("error > says it could not load, never retried behind the admin's back, and Try again reads again", async () => {
    h.getMemberMessages.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    expect(
      await screen.findByText("Could not load the messages."),
    ).toBeTruthy();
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
