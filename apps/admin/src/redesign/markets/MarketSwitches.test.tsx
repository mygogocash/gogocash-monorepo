// @vitest-environment happy-dom
/**
 * Markets (tab 71, #4263): the switch flow's own guard. The pages draw no
 * switch an admin may not use, so these tests call `ask` directly with each
 * question the guard must refuse, and one it must open, so none passes empty.
 */
import React, { useEffect } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { useMarketSwitchFlow, type SwitchAsk } from "./MarketSwitches";
import type { MarketsOverview } from "./marketsApi";
import type { MarketRow } from "./marketsModel";

type CountryState = MarketRow["state"];

/**
 * The list the flow words its questions from: Thailand (home) and Vietnam,
 * both on a fee rule, Vietnam with the given state (null: none sent).
 */
function overviewWith(vietnam: CountryState): MarketsOverview {
  return {
    countries: [
      {
        iso2: "TH",
        name: "Thailand",
        timezone: "Asia/Bangkok",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "THB",
      },
      {
        iso2: "VN",
        name: "Vietnam",
        timezone: "Asia/Ho_Chi_Minh",
        locale_ids: ["en"],
        payout_rails: ["crypto"],
        fee_lane: "USD",
      },
    ],
    view: {
      availability: {
        TH: { launched: true, withdrawalsEnabled: true },
        ...(vietnam ? { VN: vietnam } : {}),
      },
      recorded: [],
      readiness: [
        { market: "TH", feeRule: "not-required", legalVariants: 0 },
        { market: "VN", feeRule: "ready", legalVariants: 0 },
      ],
    },
    chrome: {
      chrome: {},
      recorded: [],
    } as unknown as MarketsOverview["chrome"],
  };
}

const OPEN: CountryState = { launched: true, withdrawalsEnabled: true };

function Harness({
  canEdit,
  stateKnown,
  vietnam,
  onAsk,
}: {
  canEdit: (code: string) => boolean;
  stateKnown: boolean;
  vietnam: CountryState;
  onAsk: (ask: (next: SwitchAsk) => void) => void;
}) {
  // A list read once and drawn: nothing is being read.
  const flow = useMarketSwitchFlow(
    {
      data: overviewWith(vietnam),
      isError: !stateKnown,
      fetchStatus: "idle",
    },
    canEdit,
  );
  useEffect(() => {
    onAsk(flow.ask);
  });
  return <>{flow.ui}</>;
}

/** Mounts the flow and returns its `ask`, wrapped in act. */
function mountFlow({
  canEdit = () => true,
  stateKnown = true,
  vietnam = OPEN,
}: {
  canEdit?: (code: string) => boolean;
  stateKnown?: boolean;
  vietnam?: CountryState;
} = {}): (next: SwitchAsk) => Promise<void> {
  let latest: ((next: SwitchAsk) => void) | null = null;
  const client = makeTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <Harness
        canEdit={canEdit}
        stateKnown={stateKnown}
        vietnam={vietnam}
        onAsk={(ask) => {
          latest = ask;
        }}
      />
    </QueryClientProvider>,
  );
  return async (next) => {
    await act(async () => {
      if (!latest) throw new Error("the flow did not mount");
      latest(next);
    });
  };
}

/**
 * Nothing was asked: no question waits on its read, and none opens once the
 * reads it would start have had time to answer. A close or pause question
 * waits for its counts, so the dialog alone would show nothing at first.
 */
async function expectNoQuestion() {
  expect(screen.queryByText(/Checking the current state/)).toBeNull();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.loadMarketsSummary).not.toHaveBeenCalled();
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
  it("asks for a country this admin may switch", async () => {
    const ask = mountFlow();
    await ask({ code: "VN", kind: "signups", next: false });
    expect(
      await screen.findByRole("dialog", {
        name: "Close new sign-ups in Vietnam?",
      }),
    ).toBeTruthy();
  });

  it("never asks for a country outside this admin's access", async () => {
    const ask = mountFlow({ canEdit: (code) => code === "LA" });
    await ask({ code: "VN", kind: "signups", next: false });
    await ask({ code: "VN", kind: "withdrawals", next: false });
    await expectNoQuestion();
  });

  it("never asks while the switches' state is unknown, and so has nothing to close", async () => {
    const ask = mountFlow({ stateKnown: false });
    await ask({ code: "VN", kind: "withdrawals", next: false });
    await expectNoQuestion();
    expect(screen.queryByText("The question closed")).toBeNull();
  });

  it("never asks for a country the server sent no state for", async () => {
    const ask = mountFlow({ vietnam: null });
    await ask({ code: "VN", kind: "signups", next: false });
    await ask({ code: "VN", kind: "withdrawals", next: true });
    await expectNoQuestion();
    // Never opened, so there is no question to close either.
    expect(screen.queryByText("The question closed")).toBeNull();
  });

  it("never asks for a country that is not in the list", async () => {
    const ask = mountFlow();
    await ask({ code: "ZZ", kind: "signups", next: true });
    await expectNoQuestion();
    expect(screen.queryByText("The question closed")).toBeNull();
  });

  it("never asks to close the home country, but asks to pause its withdrawals", async () => {
    const ask = mountFlow();
    await ask({ code: "TH", kind: "signups", next: false });
    await expectNoQuestion();

    await ask({ code: "TH", kind: "withdrawals", next: false });
    expect(
      await screen.findByRole("dialog", {
        name: "Pause withdrawals in Thailand?",
      }),
    ).toBeTruthy();
  });
});
