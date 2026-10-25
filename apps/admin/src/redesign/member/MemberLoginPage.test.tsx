// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MemberLoginPage from "./MemberLoginPage";
import { memberLinks } from "./memberLinks";

const h = vi.hoisted(() => ({ getTrackingLinks: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getTrackingLinks: h.getTrackingLinks,
}));

const LOG = [
  { action: "Login", at: "2026-10-14T02:05:00.000Z", ip: "203.0.113.24" },
  { action: "Login", at: "2026-10-10T06:55:00.000Z", ip: "198.51.100.7" },
];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 14/10/2026 at noon in Bangkok.
  vi.setSystemTime(new Date("2026-10-14T05:00:00.000Z"));
  h.getTrackingLinks.mockResolvedValue({
    data: [
      {
        id: "t1",
        userId: "u1",
        email: "s@example.com",
        source: "involve_xtra_click",
        offerId: 7,
        offerName: "Lazada",
        deeplink: "https://invl.me/cl000002",
        clicks: 2,
        lastClickAt: "2026-10-09T12:44:00.000Z",
        createDate: "2026-10-09T12:40:00.000Z",
        updateDate: "2026-10-09T12:44:00.000Z",
      },
    ],
    page: 1,
    limit: 5,
    total: 1,
    totalPages: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function renderPage(log: typeof LOG = LOG) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemberLoginPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
        log={log}
      />
    </QueryClientProvider>,
  );
}

describe("MemberLoginPage as board 7A draws it (owner, 25 Oct 2026)", () => {
  it("user log > the sign-ins of the last 30 days with their IP", () => {
    renderPage();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Login and tracking history",
      }),
    ).toBeTruthy();
    const table = screen.getByRole("table", { name: "User log" });
    expect(within(table).getByText("203.0.113.24")).toBeTruthy();
    expect(screen.getByText("2 logins, newest first")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More filters" })).toBeNull();
  });

  it("no log > the board's empty state", () => {
    renderPage([]);
    expect(screen.getByText("No login history yet")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
  });

  it("tracking > the links this member opened, five to a page", async () => {
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Tracking links from offers, shops & brands",
    });
    expect(within(table).getByText("Involve Xtra (tap)")).toBeTruthy();
    expect(within(table).getByText("Lazada")).toBeTruthy();
    expect(h.getTrackingLinks).toHaveBeenCalledWith({
      userId: "u1",
      page: 1,
      limit: 5,
    });
  });
});
