// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "../../format";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { makeQueryClient } from "@/lib/query/queryClient";
import type { OfferTermsHistoryEntry } from "@/types/api";

const mocks = vi.hoisted(() => ({ getOfferTermsHistory: vi.fn() }));

vi.mock("@/lib/api", () => ({
  apiClient: { getOfferTermsHistory: mocks.getOfferTermsHistory },
}));

import CashbackTermsHistory from "./CashbackTermsHistory";

type CardProps = {
  offerId: string;
  maxCap: number | null;
  memberRate: number | null;
};

const BASE: CardProps = {
  offerId: "o-cps",
  maxCap: 10.129,
  memberRate: 5.999,
};

function version(): OfferTermsHistoryEntry {
  return {
    id: "v-2",
    effective_from: "2026-10-28T03:15:00.000Z",
    actor: { id: "admin-7", label: "ploy.k", role: "superadmin" },
    // #5438: each side carries its caps' currency, as the server sends it.
    before: { max_cap: null, member_rate: 7.555, cap_currency: "THB" },
    after: { max_cap: 10.129, member_rate: 5.999, cap_currency: "THB" },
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
  return makeTestQueryClient();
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

  it("given no version > then it says none is recorded yet, and that changes saved before recording began were not recorded", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({ data: [], total: 0 });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText(
        "No Max cap or member rate change is recorded yet.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Changes saved before recording began were not recorded.",
      ),
    ).toBeTruthy();
  });

  it("given only a save that changed nothing the card shows > then it is not listed and the card says none is recorded yet", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        {
          ...version(),
          before: { max_cap: null, member_rate: null },
          after: { max_cap: 0, member_rate: 0 },
        },
      ],
      total: 1,
    });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText(
        "No Max cap or member rate change is recorded yet.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/^Max cap: /)).toBeNull();
    expect(screen.queryByText(/^Member rate: /)).toBeNull();
    expect(screen.queryByText("By ploy.k")).toBeNull();
  });

  it("given a save that changed nothing the card shows after a real change > then only the real change is listed, with no line down to the hidden one", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        version(),
        {
          ...version(),
          id: "v-1",
          before: { max_cap: null, member_rate: null },
          after: { max_cap: 0, member_rate: 0 },
        },
      ],
      total: 2,
    });
    const view = render(section(BASE, newClient()));
    expect(await screen.findByText("Max cap: Off → 10.12 THB")).toBeTruthy();
    const items = view.container.querySelectorAll("li");
    expect(items).toHaveLength(1);
    // The last listed change draws no connector to a change that is not listed.
    expect(
      items[0]?.querySelector('[aria-hidden="true"]')?.children,
    ).toHaveLength(1);
  });

  it("given saved versions > then the description says it lists the changes saved since recording began", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [version()],
      total: 1,
    });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText(
        "Changes to the Max cap or the member rate saved since recording began, with when each took effect and who saved it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Every saved change/)).toBeNull();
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

  it("given a hidden none-to-0 row among fetched versions > then the footer counts listed rows, not the hidden one (#4554)", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        version(),
        {
          ...version(),
          id: "v-hidden",
          before: { max_cap: null, member_rate: null },
          after: { max_cap: 0, member_rate: 0 },
        },
      ],
      total: 51,
    });
    render(section(BASE, newClient()));
    expect(
      await screen.findByText("Showing the newest 1 of 51 changes."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Showing the newest 2 of 51 changes."),
    ).toBeNull();
  });

  it("given the app's query defaults and the Max cap goes 10 -> 20 -> 10 > then the history is read again and lists both changes", async () => {
    const raised: OfferTermsHistoryEntry = {
      id: "v-raise",
      effective_from: "2026-10-29T01:00:00.000Z",
      actor: { id: "admin-7", label: "ploy.k", role: "superadmin" },
      before: { max_cap: 10.129, member_rate: 5.999 },
      after: { max_cap: 20, member_rate: 5.999 },
    };
    const restored: OfferTermsHistoryEntry = {
      id: "v-restore",
      effective_from: "2026-10-29T01:05:00.000Z",
      actor: { id: "admin-7", label: "ploy.k", role: "superadmin" },
      before: { max_cap: 20, member_rate: 5.999 },
      after: { max_cap: 10.129, member_rate: 5.999 },
    };
    mocks.getOfferTermsHistory
      .mockResolvedValueOnce({ data: [], total: 0 })
      .mockResolvedValueOnce({ data: [raised], total: 1 })
      .mockResolvedValueOnce({ data: [restored, raised], total: 2 });
    const client = makeQueryClient();
    const view = render(section(BASE, client));
    await waitFor(() =>
      expect(mocks.getOfferTermsHistory).toHaveBeenCalledTimes(1),
    );

    view.rerender(section({ ...BASE, maxCap: 20 }, client));
    await waitFor(() =>
      expect(mocks.getOfferTermsHistory).toHaveBeenCalledTimes(2),
    );

    view.rerender(section(BASE, client));
    await waitFor(() =>
      expect(mocks.getOfferTermsHistory).toHaveBeenCalledTimes(3),
    );
    expect(await screen.findAllByText(/^Max cap: /)).toHaveLength(2);
  });

  it("given a version with no recorded caps currency > then its amounts print with no code, never the program's currency (#5438 slice 3, review round 3, M1)", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        {
          ...version(),
          before: { max_cap: 300, member_rate: 3, cap_currency: null },
          after: { max_cap: 500, member_rate: 3, cap_currency: null },
        },
        {
          ...version(),
          id: "v-1",
          before: { max_cap: 500, member_rate: 3, cap_currency: "THB" },
          after: { max_cap: 15, member_rate: 3, cap_currency: "USD" },
        },
      ],
      total: 2,
    });
    render(section(BASE, newClient()));

    expect(await screen.findByText("Max cap: 300.00 → 500.00")).toBeTruthy();
    expect(screen.getByText("Max cap: 500.00 THB → 15.00 USD")).toBeTruthy();
    // Review round 4, Low 1: one line says why an amount has no code.
    expect(
      screen.getAllByText(
        "Amounts with no currency were saved before the currency was recorded.",
      ),
    ).toHaveLength(1);
  });

  it("given every listed amount carries its currency > then no line about amounts with no currency shows (#5438, review round 4, Low 1)", async () => {
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        version(),
        {
          ...version(),
          id: "v-1",
          // An Off side with no currency prints no amount, so it needs no line.
          before: { max_cap: 0, member_rate: 3, cap_currency: null },
          after: { max_cap: 0, member_rate: 5, cap_currency: null },
        },
      ],
      total: 2,
    });
    render(section(BASE, newClient()));

    expect(await screen.findByText("Max cap: Off → 10.12 THB")).toBeTruthy();
    expect(screen.getByText("Member rate: 3% → 5%")).toBeTruthy();
    expect(
      screen.queryByText(
        "Amounts with no currency were saved before the currency was recorded.",
      ),
    ).toBeNull();
  });
});
