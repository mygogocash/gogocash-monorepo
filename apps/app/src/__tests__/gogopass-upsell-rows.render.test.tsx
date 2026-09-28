import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import {
  GoGoPassQuestBonusLine,
  GoGoPassQuestUpsellCard,
  GoGoPassWithdrawUpsellCard,
  type GoGoPassUpsellEvent,
} from "@mobile/billing/upsell/GoGoPassUpsellRows";
import {
  setGoGoPassUpsellCapStoreForTests,
  type GoGoPassUpsellCapStore,
} from "@mobile/billing/upsell/gogoPassUpsellCap";
import type { GoGoPassWithdrawUpsell } from "@mobile/billing/upsell/gogoPassUpsellModel";

/*
 * Brief section 2: the upsell rows are inline, non-blocking and dismissible,
 * show at most once a week, and state only this transaction's facts. They
 * carry no price, no trial promise and no pre-ticked choice.
 */

const WITHDRAW_KEY = "gogocash.gogopass.upsell.v1.withdraw_fee";
const QUEST_KEY = "gogocash.gogopass.upsell.v1.quest_award";

const FULL_WAIVER: GoGoPassWithdrawUpsell = {
  kind: "prospect",
  feeSatang: 2_000,
  remainingSatang: 0,
  waivedSatang: 2_000,
  waiversPerMonth: 2,
};

let values: Map<string, string>;
let store: GoGoPassUpsellCapStore;
let events: GoGoPassUpsellEvent[];
const onEvent = (event: GoGoPassUpsellEvent) => events.push(event);

beforeEach(() => {
  values = new Map();
  store = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  };
  setGoGoPassUpsellCapStoreForTests(store);
  events = [];
});

afterEach(() => {
  cleanup();
  setGoGoPassUpsellCapStoreForTests(null);
  vi.restoreAllMocks();
});

function expectNoPriceOrTrialPromise(container: HTMLElement) {
  expect(container.textContent ?? "").not.toMatch(
    /฿49|฿490|\/month|\/year|free trial|free month|start free|up to/i,
  );
}

describe("GoGoPassWithdrawUpsellCard", () => {
  it("states this fee would be ฿0, records the weekly impression and reports it once", async () => {
    const { container } = render(
      <GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />,
    );
    expect(
      await screen.findByText("With GoGoPass this ฿20 fee would be ฿0 (2 a month)"),
    ).toBeTruthy();
    expect(values.get(WITHDRAW_KEY)).toMatch(/^\d+$/);
    expect(events).toEqual([{ surface: "withdraw_fee", type: "shown" }]);
    expect(container.querySelector("input[type=checkbox]")).toBeNull();
    expectNoPriceOrTrialPromise(container);
  });

  it("never claims ฿0 for a fee above the cap", async () => {
    render(
      <GoGoPassWithdrawUpsellCard
        upsell={{
          kind: "prospect",
          feeSatang: 2_500,
          remainingSatang: 500,
          waivedSatang: 2_000,
          waiversPerMonth: 2,
        }}
      />,
    );
    expect(
      await screen.findByText(
        "With GoGoPass this ฿25 fee would be ฿5 (฿20 off, 2 a month)",
      ),
    ).toBeTruthy();
  });

  it("opens /membership from See GoGoPass", async () => {
    const push = vi.spyOn(router, "push");
    render(<GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />);
    fireEvent.click(await screen.findByRole("link", { name: "See GoGoPass" }));
    expect(push).toHaveBeenCalledWith("/membership");
    expect(events).toContainEqual({ surface: "withdraw_fee", type: "opened" });
  });

  it("dismisses without blocking and restarts the week", async () => {
    render(<GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />);
    const dismiss = await screen.findByRole("button", {
      name: "Dismiss GoGoPass suggestion",
    });
    const shownAt = Number(values.get(WITHDRAW_KEY));
    await act(async () => {
      fireEvent.click(dismiss);
    });
    expect(
      screen.queryByText("With GoGoPass this ฿20 fee would be ฿0 (2 a month)"),
    ).toBeNull();
    expect(Number(values.get(WITHDRAW_KEY))).toBeGreaterThanOrEqual(shownAt);
    expect(events).toContainEqual({ surface: "withdraw_fee", type: "dismissed" });
  });

  it("stays hidden inside the weekly cap", async () => {
    values.set(WITHDRAW_KEY, String(Date.now() - 60_000));
    const { container } = render(
      <GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />,
    );
    await waitFor(() => expect(store.getItem).toHaveBeenCalledWith(WITHDRAW_KEY));
    await act(async () => {});
    expect(container.textContent).toBe("");
    expect(events).toEqual([]);
  });

  it("stays hidden when the cap cannot be read", async () => {
    store.getItem = vi.fn(() => {
      throw new Error("SecurityError");
    });
    const { container } = render(<GoGoPassWithdrawUpsellCard upsell={FULL_WAIVER} />);
    await act(async () => {});
    expect(container.textContent).toBe("");
  });

  it("renders nothing, and reads nothing, when there is no upsell", async () => {
    const { container } = render(
      <GoGoPassWithdrawUpsellCard upsell={{ kind: "hidden" }} />,
    );
    await act(async () => {});
    expect(container.textContent).toBe("");
    expect(store.getItem).not.toHaveBeenCalled();
  });

  it("keeps the row for this visit when the amount changes, without a second impression", async () => {
    const { rerender } = render(
      <GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />,
    );
    await screen.findByText("With GoGoPass this ฿20 fee would be ฿0 (2 a month)");
    rerender(<GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={{ kind: "hidden" }} />);
    rerender(<GoGoPassWithdrawUpsellCard onEvent={onEvent} upsell={FULL_WAIVER} />);
    expect(
      screen.getByText("With GoGoPass this ฿20 fee would be ฿0 (2 a month)"),
    ).toBeTruthy();
    expect(store.setItem).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.type === "shown")).toHaveLength(1);
  });
});

describe("GoGoPassQuestUpsellCard", () => {
  it("states the real boost this award would have earned", async () => {
    const { container } = render(
      <GoGoPassQuestUpsellCard
        onEvent={onEvent}
        prospect={{ boostPercent: 20, bonusPoints: 30, taskKey: "quest:spend" }}
      />,
    );
    expect(
      await screen.findByText(
        "Members get +20% on eligible Quests. This one would have added +30 points.",
      ),
    ).toBeTruthy();
    expect(values.get(QUEST_KEY)).toMatch(/^\d+$/);
    expect(events).toEqual([{ surface: "quest_award", type: "shown" }]);
    expectNoPriceOrTrialPromise(container);
  });

  it("renders nothing without a prospect", async () => {
    const { container } = render(<GoGoPassQuestUpsellCard prospect={null} />);
    await act(async () => {});
    expect(container.textContent).toBe("");
  });
});

describe("GoGoPassQuestBonusLine", () => {
  it("names the member's real bonus in points, never baht", () => {
    render(<GoGoPassQuestBonusLine points={1_250} />);
    expect(screen.getByText("+1,250 GoGoPass bonus")).toBeTruthy();
  });
});
