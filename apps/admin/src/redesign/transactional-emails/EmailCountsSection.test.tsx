// @vitest-environment happy-dom
/**
 * #5723 (email slice 2.3): Transactional emails' 30-day counts. Each message
 * beside its counts (table from 768 px, stacked cards below), the Bangkok
 * window, skips waiting on the server (#5813), and the failures: a 403 and
 * the 503 before the count index exists show the server's words with no Try
 * again and no retry; any other failure keeps Try again.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdminV2EmailCountRow,
  AdminV2EmailCountsResponse,
} from "@gogocash/contracts";

const api = vi.hoisted(() => ({ getEmailCounts: vi.fn() }));
vi.mock("@/lib/api/adminEmailCountsApi", () => ({
  getEmailCounts: api.getEmailCounts,
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import {
  makeTestQueryClient,
  renderWithAppQueryClient,
} from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubPhoneWidth,
  unstubPhoneWidth,
} from "@/redesign/testing/narrowViewport";
import { cardParts, stackedCard } from "@/redesign/testing/stackedCards";

import EmailCountsSection from "./EmailCountsSection";

const EVENTS = [
  { key: "withdrawal.paid", label: "Withdrawal paid" },
  { key: "security.new_sign_in", label: "New sign-in" },
];

const row = (
  ledger: "member" | "ops",
  event_key: string,
  channel: AdminV2EmailCountRow["channel"],
  extra: Partial<AdminV2EmailCountRow> = {},
): AdminV2EmailCountRow => ({
  ledger,
  event_key,
  channel,
  sent: 0,
  failed: 0,
  failed_by_kind: [],
  no_outcome: 0,
  last_sent_at: null,
  ...extra,
});

// Local noon, so the shown day is the same in Bangkok, UTC and Los Angeles.
const NOON = "2026-11-05T12:00:00";

/** As the API sends it: zeros included, every ops kind on email. */
const COUNTS: AdminV2EmailCountsResponse = {
  window: {
    days: 30,
    from: "2026-10-08T17:00:00.000Z",
    to: "2026-11-07T02:30:00.000Z",
    time_zone: "Asia/Bangkok",
  },
  rows: [
    row("member", "withdrawal.paid", "email", {
      sent: 42,
      failed: 3,
      failed_by_kind: [
        { kind: "rate_limited", count: 2 },
        { kind: "network", count: 1 },
      ],
      no_outcome: 1,
      last_sent_at: new Date(NOON).toISOString(),
    }),
    row("member", "withdrawal.paid", "push", {
      sent: 40,
      failed: 1,
      failed_by_kind: [{ kind: "unknown", count: 1 }],
      last_sent_at: new Date("2026-11-04T12:00:00").toISOString(),
    }),
    row("member", "withdrawal.paid", "line", { sent: 9 }),
    row("member", "withdrawal.paid", "in_app", { sent: 46 }),
    row("member", "security.new_sign_in", "email"),
    row("member", "security.new_sign_in", "line"),
    row("member", "security.new_sign_in", "in_app"),
    row("ops", "ops.withdrawal.requested", "email", {
      sent: 48,
      last_sent_at: new Date("2026-11-03T12:00:00").toISOString(),
    }),
    row("ops", "ops.daily.report", "email"),
    row("ops", "ops.fx.rate_fetch_failed", "email"),
  ],
  skips_recorded: false,
};

function httpError(status: number, message: string, code?: string) {
  // The admin client rejects with the response itself, `status` on top.
  return {
    status,
    data: { statusCode: status, message, ...(code ? { code } : {}) },
  };
}

function renderSection(client = makeTestQueryClient()) {
  return renderWithAppQueryClient(
    <EmailCountsSection events={EVENTS} />,
    client,
  );
}

/** A cell of the row whose Message cell reads `title`, by column header. */
function cell(title: string, header: string): HTMLElement {
  const table = screen.getByRole("table", { name: "Last 30 days" });
  const headers = within(table)
    .getAllByRole("columnheader")
    .map((h) => h.textContent);
  const line = within(table)
    .getAllByRole("row")
    .find((r) => within(r).queryByText(title, { exact: true }));
  if (!line) throw new Error(`no row ${title}`);
  return within(line).getAllByRole("cell")[headers.indexOf(header)];
}

beforeEach(() => {
  api.getEmailCounts.mockReset();
  stubPhoneWidth(1280);
});

afterEach(() => {
  cleanup();
  unstubPhoneWidth();
});

describe("EmailCountsSection (#5723 slice 2.3)", () => {
  it("draws each message beside its counts: sent, failed by reason, no outcome and the last send", async () => {
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();

    await screen.findByRole("table", { name: "Last 30 days" });
    expect(cell("Withdrawal paid", "Email").textContent).toBe(
      "42 sent3 failed: 2 rate limited, 1 no answer from the provider1 with no outcome yet",
    );
    expect(cell("Withdrawal paid", "Push").textContent).toBe(
      "40 sent1 failed: 1 reason not recorded",
    );
    expect(cell("Withdrawal paid", "LINE").textContent).toBe("9 sent");
    expect(cell("Withdrawal paid", "In app").textContent).toBe("46 sent");
    expect(cell("Withdrawal paid", "Last sent").textContent).toBe(
      "05/11/202612:00by Email",
    );
    // A message with nothing sent shows its zeros, a channel it does not use
    // says so, and no send says none, never a dash.
    expect(cell("New sign-in", "Email").textContent).toBe("0 sent");
    expect(cell("New sign-in", "Push").textContent).toBe("Not used");
    expect(cell("New sign-in", "Last sent").textContent).toBe(
      "None in 30 days",
    );
  });

  it("lists an ops alert with sends under its Alert routing title and counts the quiet kinds", async () => {
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();

    const table = await screen.findByRole("table", { name: "Last 30 days" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(cell("Ops alert: Withdrawal requested", "Email").textContent).toBe(
      "48 sent",
    );
    expect(cell("Ops alert: Withdrawal requested", "Push").textContent).toBe(
      "Not used",
    );
    expect(
      screen.getByText(
        "2 other ops alert kinds sent nothing in these 30 days.",
      ),
    ).toBeTruthy();
  });

  it("names the window's first day on the Bangkok clock", async () => {
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();
    expect(
      await screen.findByText(
        /^The last 30 days: from 09\/10\/2026 to now, Bangkok time\./,
      ),
    ).toBeTruthy();
  });

  it("draws skips by reason greyed, waiting on the server, while the ledgers record none", async () => {
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();
    const skipped = await screen.findByText("Skipped, by reason", {
      exact: true,
    });
    const greyed = skipped.closest("[inert]");
    expect(greyed).not.toBeNull();
    expect(greyed?.getAttribute("aria-hidden")).toBe("true");
    expect(greyed?.textContent).toContain("Opted out");
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
  });

  it("draws no skips block once the server says it records them", async () => {
    api.getEmailCounts.mockResolvedValue({
      ...COUNTS,
      skips_recorded: true,
    });
    renderSection();
    await screen.findByRole("table", { name: "Last 30 days" });
    expect(screen.queryByText("Skipped, by reason")).toBeNull();
  });

  it("shows grey rows while loading", () => {
    api.getEmailCounts.mockReturnValue(new Promise(() => {}));
    renderSection();
    expect(screen.getByText("Loading email counts")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says so when the server sends no rows", async () => {
    api.getEmailCounts.mockResolvedValue({ ...COUNTS, rows: [] });
    renderSection();
    expect(await screen.findByText("No messages to count")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("shows a 403 in the server's words with no Try again and no table", async () => {
    api.getEmailCounts.mockRejectedValue(
      httpError(
        403,
        "Email counts cover every country, so only head office can see them.",
        "EMAIL_COUNTS_COUNTRY_SCOPED",
      ),
    );
    renderSection();
    expect(
      await screen.findByText(
        "Email counts cover every country, so only head office can see them.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByText("Skipped, by reason")).toBeNull();
  });

  it("shows the 503 before the count index exists in the server's words, with no Try again and no retry", async () => {
    const client = makeQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });
    api.getEmailCounts.mockRejectedValue(
      httpError(
        503,
        "Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.",
        "EMAIL_COUNTS_INDEX_NOT_READY",
      ),
    );
    renderSection(client);
    expect(
      await screen.findByText(/Email counts are not set up yet/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText(/EMAIL_COUNTS_INDEX_NOT_READY/)).toBeTruthy();
    expect(api.getEmailCounts).toHaveBeenCalledTimes(1);
  });

  it("retries any other 503 as the app does, then offers Try again, which reads again", async () => {
    const client = makeQueryClient();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
    });
    api.getEmailCounts.mockRejectedValue(httpError(503, "Service unavailable"));
    renderSection(client);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(
      screen.getByText("Could not load. The server had a problem."),
    ).toBeTruthy();
    expect(api.getEmailCounts).toHaveBeenCalledTimes(4);

    api.getEmailCounts.mockResolvedValue(COUNTS);
    await userEvent.click(retry);
    await screen.findByRole("table", { name: "Last 30 days" });
    expect(api.getEmailCounts).toHaveBeenCalledTimes(5);
  });

  it("reads the counts again on every visit", async () => {
    api.getEmailCounts.mockResolvedValue(COUNTS);
    const client = makeTestQueryClient();
    const first = renderSection(client);
    await screen.findByRole("table", { name: "Last 30 days" });
    first.unmount();
    renderSection(client);
    await waitFor(() => expect(api.getEmailCounts).toHaveBeenCalledTimes(2));
  });
});

describe("EmailCountsSection below 768px (#5707 S12)", () => {
  it("draws one card per message, with Email, Push, LINE and Last sent on its face, and no table", async () => {
    stubPhoneWidth(PHONE_WIDTH);
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();
    const list = await screen.findByRole("list", { name: "Last 30 days" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);

    const card = stackedCard(list, "Withdrawal paid");
    expect(card.heading.tagName).toBe("H3");
    expect(card.fact("email").textContent).toBe(
      "42 sent3 failed: 2 rate limited, 1 no answer from the provider1 with no outcome yet",
    );
    expect(card.fact("push").textContent).toBe(
      "40 sent1 failed: 1 reason not recorded",
    );
    expect(card.fact("line").textContent).toBe("9 sent");
    expect(card.fact("last").textContent).toBe("05/11/202612:00by Email");
    expect(cardParts(card.card).heading.textContent).toBe("Withdrawal paid");
  });

  it("puts the cards under the Last 30 days heading", async () => {
    stubPhoneWidth(PHONE_WIDTH);
    api.getEmailCounts.mockResolvedValue(COUNTS);
    renderSection();
    const list = await screen.findByRole("list", { name: "Last 30 days" });
    expect(stackedCard(list, "New sign-in").heading.tagName).toBe("H3");
    expect(
      screen.getByRole("heading", { level: 2, name: "Last 30 days" }),
    ).toBeTruthy();
  });
});
