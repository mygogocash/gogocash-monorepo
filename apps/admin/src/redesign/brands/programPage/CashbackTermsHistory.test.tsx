// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "../../format";
import type { OfferTermsHistoryEntry } from "@/types/api";

const mocks = vi.hoisted(() => ({ getOfferTermsHistory: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiClient: { getOfferTermsHistory: mocks.getOfferTermsHistory },
}));

import CashbackTermsHistory from "./CashbackTermsHistory";

type CardProps = {
  offerId: string;
  currency: string;
  maxCap: number | null;
  memberRate: number | null;
};

const BASE: CardProps = {
  offerId: "o-cps",
  currency: "THB",
  maxCap: 10.129,
  memberRate: 5.999,
};

function version(): OfferTermsHistoryEntry {
  return {
    id: "v-2",
    effective_from: "2026-10-28T03:15:00.000Z",
    actor: { id: "admin-7", label: "ploy.k", role: "superadmin" },
    before: { max_cap: null, member_rate: 7.555 },
    after: { max_cap: 10.129, member_rate: 5.999 },
  };
}

function section(props: CardProps, client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <CashbackTermsHistory {...props} />
    </QueryClientProvider>
  );
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

describe("CashbackTermsHistory (#3106)", () => {
  beforeEach(() => {
    mocks.getOfferTermsHistory.mockReset();
  });

  afterEach(() => cleanup());

  it("given saved versions > then each shows when it took effect, the terms before → after cut to 2 decimals, and who saved it", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [version()],
      total: 1,
    });
    render(section(BASE, newClient()));

    expect(
      await screen.findByRole("heading", { name: "Cashback terms history" }),
    ).toBeTruthy();
    expect(await screen.findByText("Max cap: Off → 10.12 THB")).toBeTruthy();
    expect(screen.getByText("Member rate: 7.55% → 5.99%")).toBeTruthy();
    expect(screen.getByText("By ploy.k")).toBeTruthy();
    expect(
      screen.getByText(formatDateTimeLine("2026-10-28T03:15:00.000Z")),
    ).toBeTruthy();
    expect(mocks.getOfferTermsHistory).toHaveBeenCalledWith("o-cps");
  });

  it("given no version > then it says none is recorded yet", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({ data: [], total: 0 });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText(
        "No Max cap or member rate change is recorded yet.",
      ),
    ).toBeTruthy();
  });

  it("given the read is refused > then it shows the API's reason", async () => {
    mocks.getOfferTermsHistory.mockRejectedValue(
      new Error("This brand is outside your markets."),
    );
    render(section(BASE, newClient()));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This brand is outside your markets.",
    );
  });

  it("given more versions than it lists > then it says how many it shows", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [version()],
      total: 51,
    });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText("Showing the newest 1 of 51 changes."),
    ).toBeTruthy();
  });
});
