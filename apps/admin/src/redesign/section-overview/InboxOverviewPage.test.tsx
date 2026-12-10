// @vitest-environment happy-dom
/**
 * Inbox overview (founder, 10 Dec 2026): the Customer inbox's own counts as
 * tiles, each opening that view of the inbox.
 */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "@/redesign/format";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const api = vi.hoisted(() => ({ summary: vi.fn() }));

vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>()),
  getCustomerInboxSummary: api.summary,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import InboxOverviewPage from "./InboxOverviewPage";

const AS_OF = "2026-12-10T02:00:00.000Z";

function summary({ inApp = true } = {}) {
  return {
    summary: {
      counts: { all: 24, waiting: 5, in_app: 1, line_oa: 15, messenger: 8 },
      totals: {},
      items: {},
      asOf: AS_OF,
    },
    in_app_enabled: inApp,
  };
}

function apiError(status: number, message: string) {
  return { status, data: { statusCode: status, message } };
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <InboxOverviewPage />
    </QueryClientProvider>,
  );
}

async function tile(label: string) {
  return screen.findByRole("link", { name: new RegExp(`^${label}`) });
}

beforeEach(() => {
  api.summary.mockResolvedValue(summary());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Inbox overview", () => {
  it("given the counts answer > then one tile per view of the Customer inbox, each opening that view", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Inbox overview" }),
    ).toBeTruthy();

    const waiting = await tile("Waiting for a reply");
    expect(waiting.getAttribute("href")).toBe("/customer-inbox?view=waiting");
    expect(waiting.textContent).toContain("5chats");

    const all = await tile("All chats");
    expect(all.getAttribute("href")).toBe("/customer-inbox");
    expect(all.textContent).toContain("24chats");

    const inApp = await tile("In-app chats");
    expect(inApp.getAttribute("href")).toBe("/customer-inbox?view=in_app");
    expect(inApp.textContent).toContain("1chat");
    expect(inApp.textContent).not.toContain("switched off");

    expect((await tile("LINE chats")).getAttribute("href")).toBe(
      "/customer-inbox?view=line",
    );
    expect((await tile("Messenger chats")).getAttribute("href")).toBe(
      "/customer-inbox?view=messenger",
    );
    expect(
      screen.getByText(`Counted at ${formatDateTimeLine(AS_OF)}`),
    ).toBeTruthy();
  });

  it("given in-app chat switched off > then its tile says so", async () => {
    api.summary.mockResolvedValue(summary({ inApp: false }));
    renderPage();

    expect((await tile("In-app chats")).textContent).toContain(
      "In-app chat is switched off",
    );
  });

  it("given the counts are still being read > then each tile shows its label over a loading block, and no number", () => {
    api.summary.mockReturnValue(new Promise(() => {}));
    renderPage();

    expect(screen.getByText("Waiting for a reply")).toBeTruthy();
    expect(screen.getByText("Messenger chats")).toBeTruthy();
    expect(screen.getByText("Loading the inbox counts")).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
  });

  it("given the read fails > then it says why with Try again, and Try again reads it again", async () => {
    api.summary.mockRejectedValueOnce(
      apiError(500, "The inbox did not answer in time."),
    );
    renderPage();

    const failed = await screen.findByText(
      "Could not load the inbox counts. The inbox did not answer in time.",
    );
    expect(failed.getAttribute("role")).toBe("alert");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect((await tile("All chats")).textContent).toContain("24chats");
    expect(api.summary).toHaveBeenCalledTimes(2);
  });

  it("given the read is refused > then the server's own words, and no Try again", async () => {
    api.summary.mockRejectedValue(
      apiError(403, "You do not have permission to view the inbox."),
    );
    renderPage();

    const refused = await screen.findByText(
      "You do not have permission to view the inbox.",
    );
    expect(refused.closest("[role=alert]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryAllByRole("link")).toEqual([]);
  });
});
