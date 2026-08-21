// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const activityApi = vi.hoisted(() => ({ listAdminActivity: vi.fn() }));
vi.mock("@/lib/api/activityApi", () => activityApi);

import PlatformActivityTable from "./PlatformActivityTable";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(PlatformActivityTable),
    ),
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  activityApi.listAdminActivity.mockReset().mockResolvedValue({
    data: [
      {
        _id: "event-1",
        action: "wallet.adjusted",
        actor_id: "admin-1",
        actor_label: "Support Agent",
        actor_type: "admin",
        entity_id: "user-1",
        entity_type: "user",
        metadata: { delta: 100 },
        occurred_at: "2026-07-18T10:30:00.000Z",
        summary: "Wallet adjusted",
      },
    ],
    limit: 25,
    page: 1,
    total: 1,
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("PlatformActivityTable list layout", () => {
  it("given a phone-width container > then each event is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Wallet adjusted")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Time" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
