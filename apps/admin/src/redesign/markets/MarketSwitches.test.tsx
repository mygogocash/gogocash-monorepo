// @vitest-environment happy-dom
/**
 * Markets (tab 71, #4263): the switch flow's own guard. The pages draw no
 * switch an admin may not use, so these tests call `ask` directly with each
 * question the guard must refuse, and one it must open, so none passes empty.
 */
import React, { useEffect } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  loadMarketsOverview: vi.fn(),
  loadMarketsSummary: vi.fn(),
  setMarketSwitch: vi.fn(),
  addCountry: vi.fn(),
}));

vi.mock("./marketsApi", () => ({
  MARKETS_OVERVIEW_KEY: ["admin", "markets", "overview"],
  MARKETS_SUMMARY_KEY: ["admin", "markets", "summary"],
  ...api,
}));

import { useMarketSwitchFlow, type SwitchAsk } from "./MarketSwitches";
import type { MarketRow } from "./marketsModel";

function row(overrides: Partial<MarketRow> = {}): MarketRow {
  return {
    code: "VN",
    name: "Vietnam",
    timezone: "Asia/Ho_Chi_Minh",
    isHome: false,
    state: { launched: true, withdrawalsEnabled: true },
    feeRule: "ready",
    legalVariants: 0,
    menu: null,
    setAt: null,
    setBy: null,
    holdReason: null,
    ...overrides,
  };
}

const THAILAND = row({ code: "TH", name: "Thailand", isHome: true });

function Harness({
  canEdit,
  stateKnown,
  onAsk,
}: {
  canEdit: (code: string) => boolean;
  stateKnown: boolean;
  onAsk: (ask: (next: SwitchAsk) => void) => void;
}) {
  const flow = useMarketSwitchFlow(canEdit, stateKnown);
  useEffect(() => {
    onAsk(flow.ask);
  });
  return <>{flow.ui}</>;
}

/** Mounts the flow and returns its `ask`, wrapped in act. */
function mountFlow({
  canEdit = () => true,
  stateKnown = true,
}: {
  canEdit?: (code: string) => boolean;
  stateKnown?: boolean;
} = {}): (next: SwitchAsk) => void {
  let latest: ((next: SwitchAsk) => void) | null = null;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <Harness
        canEdit={canEdit}
        stateKnown={stateKnown}
        onAsk={(ask) => {
          latest = ask;
        }}
      />
    </QueryClientProvider>,
  );
  return (next) => {
    act(() => {
      if (!latest) throw new Error("the flow did not mount");
      latest(next);
    });
  };
}

beforeEach(() => {
  api.loadMarketsSummary.mockReset().mockResolvedValue({
    summary: { counts: {}, totals: {}, items: {}, asOf: null },
  });
  api.setMarketSwitch.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("useMarketSwitchFlow ask guard", () => {
  it("asks for a country this admin may switch", () => {
    const ask = mountFlow();
    ask({ row: row(), kind: "signups", next: false });
    expect(
      screen.getByRole("dialog", { name: "Close new sign-ups in Vietnam?" }),
    ).toBeTruthy();
  });

  it("never asks for a country outside this admin's access", () => {
    const ask = mountFlow({ canEdit: (code) => code === "LA" });
    ask({ row: row(), kind: "signups", next: false });
    ask({ row: row(), kind: "withdrawals", next: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never asks while the switches' state is unknown, and so has nothing to close", () => {
    const ask = mountFlow({ stateKnown: false });
    ask({ row: row(), kind: "withdrawals", next: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("The question closed")).toBeNull();
  });

  it("never asks for a country the server sent no state for", () => {
    const ask = mountFlow();
    ask({ row: row({ state: null }), kind: "signups", next: false });
    ask({ row: row({ state: null }), kind: "withdrawals", next: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never asks to close the home country, but asks to pause its withdrawals", () => {
    const ask = mountFlow();
    ask({ row: THAILAND, kind: "signups", next: false });
    expect(screen.queryByRole("dialog")).toBeNull();

    ask({ row: THAILAND, kind: "withdrawals", next: false });
    expect(
      screen.getByRole("dialog", { name: "Pause withdrawals in Thailand?" }),
    ).toBeTruthy();
  });
});
