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
import type { AdminCountrySet } from "@/lib/rbac";

const api = vi.hoisted(() => ({ summary: vi.fn() }));

const perms = vi.hoisted(() => ({
  // Head office reads every country ("all"); [] is no country at all.
  countrySet: "all" as AdminCountrySet,
}));

vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>()),
  getCustomerInboxSummary: api.summary,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ countrySet: perms.countrySet }),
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

function summary({ inApp = true, waiting = 5, all = 24, asOf = AS_OF } = {}) {
  return {
    summary: {
      counts: { all, waiting, in_app: 1, line_oa: 15, messenger: 8 },
      totals: {},
      items: {},
      asOf,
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

/** The grid cell that holds `label`, whether or not it is a link. */
function cell(label: string) {
  const item = screen.getByText(label).closest("li");
  if (!item) throw new Error(`No tile holds "${label}"`);
  return item;
}

beforeEach(() => {
  perms.countrySet = "all";
  vi.stubEnv(
    "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
    "frame,section-overview,customer-inbox",
  );
  api.summary.mockResolvedValue(summary());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("Inbox overview", () => {
  it("given the counts answer > then one tile per view of the Customer inbox, each opening that view", async () => {
    renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Inbox overview" }),
    ).toBeTruthy();

    const waiting = await tile("Waiting for a reply");
    expect(waiting.getAttribute("href")).toBe("/customer-inbox?view=waiting");
    // The whole text, so a 5 cannot pass as the 15 of another count, and a
    // count of 1 must say "chat" (CodeRabbit on #8910, O1 and O2).
    expect(waiting.textContent).toBe("Waiting for a reply5chats");

    const all = await tile("All chats");
    expect(all.getAttribute("href")).toBe("/customer-inbox");
    expect(all.textContent).toBe("All chats24chats");

    const inApp = await tile("In-app chats");
    expect(inApp.getAttribute("href")).toBe("/customer-inbox?view=in_app");
    expect(inApp.textContent).toBe("In-app chats1chat");

    const line = await tile("LINE chats");
    expect(line.getAttribute("href")).toBe("/customer-inbox?view=line");
    expect(line.textContent).toBe("LINE chats15chats");

    const messenger = await tile("Messenger chats");
    expect(messenger.getAttribute("href")).toBe(
      "/customer-inbox?view=messenger",
    );
    expect(messenger.textContent).toBe("Messenger chats8chats");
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

  it("given an admin with no countries assigned > then the no-countries line, and nothing is read", async () => {
    // The server counts nothing for an empty assignment and answers zeros,
    // which would read as no chat waiting (review C1-L1).
    perms.countrySet = [];
    renderPage();

    expect(
      await screen.findByText(
        "You have no countries assigned, so there are no numbers to show.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Waiting for a reply")).toBeNull();
    expect(api.summary).not.toHaveBeenCalled();
  });

  it("given the Customer inbox is still the classic page > then each tile shows its count with no link and no arrow", async () => {
    // The classic inbox reads no `view` (review C1-M2).
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
    renderPage();

    expect(
      await screen.findByText(`Counted at ${formatDateTimeLine(AS_OF)}`),
    ).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
    // Every tile's own count, as in the linked test (review r3 on #8910, L2).
    expect(cell("Waiting for a reply").textContent).toContain("5chats");
    expect(cell("All chats").textContent).toContain("24chats");
    expect(cell("In-app chats").textContent).toContain("1chat");
    expect(cell("LINE chats").textContent).toContain("15chats");
    expect(cell("Messenger chats").textContent).toContain("8chats");
    // The subtitle says "A tile with an arrow opens that view of the inbox",
    // so no tile draws one here (review r2 on #8910, L1).
    expect(
      screen
        .getByRole("list", { name: "Inbox numbers" })
        .querySelectorAll("svg"),
    ).toHaveLength(0);
  });

  it("given the overview opens again after the inbox changed > then the tiles and the count time wait for the new read, never the first visit's copy", async () => {
    const client = makeTestQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <InboxOverviewPage />
      </QueryClientProvider>,
    );
    expect((await tile("Waiting for a reply")).textContent).toContain("5chats");
    first.unmount();

    const LATER = "2026-12-10T02:30:00.000Z";
    api.summary.mockResolvedValue(
      summary({ waiting: 6, all: 25, asOf: LATER }),
    );
    render(
      <QueryClientProvider client={client}>
        <InboxOverviewPage />
      </QueryClientProvider>,
    );

    // The client still holds the first answer; none of it is drawn (C1-M1).
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.getByText("Loading the inbox counts")).toBeTruthy();
    expect(screen.queryByText(/^Counted at/)).toBeNull();

    expect((await tile("Waiting for a reply")).textContent).toContain("6chats");
    expect((await tile("All chats")).textContent).toContain("25chats");
    expect(
      screen.getByText(`Counted at ${formatDateTimeLine(LATER)}`),
    ).toBeTruthy();
    expect(api.summary).toHaveBeenCalledTimes(2);
  });

  it("given a return visit's read fails and Try again reads it again > then the tiles show loading until it answers, never the first visit's copy", async () => {
    // A failed read keeps the first visit's answer, and while Try again reads
    // the query stays in error with that answer: TanStack Query resets the
    // status only when it holds no data. So only the error check keeps the
    // old counts off the tiles (review r2 on #8910, L2).
    const client = makeTestQueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <InboxOverviewPage />
      </QueryClientProvider>,
    );
    expect((await tile("Waiting for a reply")).textContent).toContain("5chats");
    first.unmount();

    api.summary.mockRejectedValueOnce(
      apiError(500, "The inbox did not answer in time."),
    );
    render(
      <QueryClientProvider client={client}>
        <InboxOverviewPage />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByText(
        "Could not load the inbox counts. The inbox did not answer in time.",
      ),
    ).toBeTruthy();

    let answer!: (value: ReturnType<typeof summary>) => void;
    api.summary.mockReturnValueOnce(
      new Promise<ReturnType<typeof summary>>((resolve) => {
        answer = resolve;
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Loading the inbox counts")).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.queryByText(/^Counted at/)).toBeNull();

    const LATER = "2026-12-10T02:30:00.000Z";
    answer(summary({ waiting: 6, all: 25, asOf: LATER }));
    expect((await tile("Waiting for a reply")).textContent).toContain("6chats");
    expect(
      screen.getByText(`Counted at ${formatDateTimeLine(LATER)}`),
    ).toBeTruthy();
    expect(api.summary).toHaveBeenCalledTimes(3);
  });
});
