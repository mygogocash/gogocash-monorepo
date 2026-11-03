// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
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

import MemberSignInsTab from "./MemberSignInsTab";

const h = vi.hoisted(() => ({ getMemberSignIns: vi.fn() }));

vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getMemberSignIns: h.getMemberSignIns,
}));

// The first rows of the mock API's u1 (`mockAdminV2MembersQuest.ts`), as the
// sign-in read sends them: UTC instants, newest first.
const ROWS = [
  {
    at: "2026-10-28T02:15:00.000Z",
    action: "sign_in",
    authMethod: "line",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: "ios",
    appVersion: "3.12.0",
  },
  {
    at: "2026-10-27T17:05:00.000Z",
    action: "sign_in",
    authMethod: "firebase",
    ip: "198.51.100.7",
    ipTrusted: false,
    platform: "web",
    appVersion: null,
  },
  {
    at: "2026-09-02T04:30:00.000Z",
    action: "register",
    authMethod: "firebase",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: null,
    appVersion: null,
  },
];

/** Page 1 of 3: the read answers 20 a page by default. */
const PAGE_ONE = {
  data: ROWS,
  meta: { total: 45, page: 1, limit: 20, totalPages: 3 },
};
const EMPTY = {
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
      timestamp: "2026-10-28T03:00:00.000Z",
      path: "/admin/members/u1/sign-ins",
    },
  };
}

beforeEach(() => {
  h.getMemberSignIns.mockResolvedValue(PAGE_ONE);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderTab(client: QueryClient = makeQueryClient()) {
  // Retries come at once here, so a retry the tab allowed would show in the call count.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemberSignInsTab userId="u1" />
    </QueryClientProvider>,
  );
}

const lastQuery = () => h.getMemberSignIns.mock.calls.at(-1)?.[1];

describe("classic Login Tracking tab (#3478)", () => {
  it("opens on the member's newest sign-ins, 20 to a page, in Bangkok time", async () => {
    renderTab();
    const table = await screen.findByRole("table", { name: "Sign-ins" });
    expect(h.getMemberSignIns).toHaveBeenCalledWith("u1", {
      page: 1,
      limit: 20,
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Date and time (Bangkok)", "Action", "IP", "App"]);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      ["28/10/2026 09:15", "Sign in · LINE", "203.0.113.24", "iOS · 3.12.0"],
      [
        "28/10/2026 00:05",
        "Sign in · Firebase",
        "198.51.100.7Unverified",
        "Web",
      ],
      [
        "02/09/2026 11:30",
        "Register · Firebase",
        "203.0.113.24",
        "Not reported",
      ],
    ]);
    expect(
      screen.getByText(
        "Times are Bangkok time. Firebase is the app's own sign-in: Google, Apple, Facebook, phone or email. Each sign-in is kept for 90 days.",
      ),
    ).toBeTruthy();
  });

  it("search > From, To and the IP go to the API together on Search, from page 1", async () => {
    renderTab();
    await screen.findByRole("table", { name: "Sign-ins" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()).toEqual({ page: 2, limit: 20 }));
    fireEvent.change(screen.getByLabelText("From"), {
      target: { value: "2026-10-01" },
    });
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "2026-10-28" },
    });
    fireEvent.change(screen.getByLabelText("IP address or its start"), {
      target: { value: " 203.0.113. " },
    });
    // Typing alone reads nothing.
    expect(lastQuery()).toEqual({ page: 2, limit: 20 });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(lastQuery()).toEqual({
        from: "2026-10-01",
        to: "2026-10-28",
        ip: "203.0.113.",
        page: 1,
        limit: 20,
      }),
    );
  });

  it("none > with no filter, the board's words; with one, nothing matches", async () => {
    h.getMemberSignIns.mockResolvedValue(EMPTY);
    renderTab();
    expect(await screen.findByText("No login history yet")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("IP address or its start"), {
      target: { value: "203.0.113." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(
      await screen.findByText("No sign-ins match these filters."),
    ).toBeTruthy();
    expect(screen.queryByText("No login history yet")).toBeNull();
    // A To day alone is a filter too.
    fireEvent.change(screen.getByLabelText("IP address or its start"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("To"), {
      target: { value: "2026-10-01" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(lastQuery()).toEqual({ to: "2026-10-01", page: 1, limit: 20 }),
    );
    expect(
      await screen.findByText("No sign-ins match these filters."),
    ).toBeTruthy();
    expect(screen.queryByText("No login history yet")).toBeNull();
  });

  it("refused > the API's own words, and no Try again", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderTab();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This record is outside your assigned markets.",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(1);
  });

  it("error > says it could not load, and Try again reads again", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderTab();
    expect(
      await screen.findByText("Could not load this member's sign-ins"),
    ).toBeTruthy();
    // Never retried behind the admin's back: one read until Try again.
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(1);
    h.getMemberSignIns.mockResolvedValue(PAGE_ONE);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "Sign-ins" });
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(2);
  });

  it("every open > an open that starts while the last one's page is still cached reads again", async () => {
    const client = makeQueryClient();
    const first = renderTab(client);
    await screen.findByRole("table", { name: "Sign-ins" });
    first.unmount();
    renderTab(client);
    await waitFor(() => expect(h.getMemberSignIns).toHaveBeenCalledTimes(2));
  });

  it("every open > a later open shows no row from the last one before its own answer", async () => {
    const client = makeQueryClient();
    const first = renderTab(client);
    await screen.findByRole("table", { name: "Sign-ins" });
    first.unmount();
    // The admin comes back later: the last open's page has let go by then.
    await new Promise((resolve) => setTimeout(resolve, 0));
    let answer: (value: typeof PAGE_ONE) => void = () => {};
    h.getMemberSignIns.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderTab(client);
    await waitFor(() => expect(h.getMemberSignIns).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("table", { name: "Sign-ins" })).toBeNull();
    expect(screen.queryByText("198.51.100.7")).toBeNull();
    await act(async () => {
      answer(PAGE_ONE);
    });
    expect(await screen.findByRole("table", { name: "Sign-ins" })).toBeTruthy();
  });
});
