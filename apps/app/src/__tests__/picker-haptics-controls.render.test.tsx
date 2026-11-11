import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #6058 task 4: the shared pickers. A selection that really changes ticks
 * `segmentChange`; the option already on is silent. Only the policy MOMENT is
 * observed: `segmentChange` and `stepTick` share the `valueChanged` kind, so an
 * engine stub could not tell them apart. (The stepper is in
 * picker-haptics-stepper.render.test.tsx.)
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: vi.fn() }),
}));

import { AppearanceSection } from "@mobile/components/AppearanceSection";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { ListFilterBar } from "@mobile/components/ListFilterBar";
import { NavigationBarSection } from "@mobile/components/NavigationBarSection";
import { NavDensityProvider } from "@mobile/navigation/NavDensityProvider";
import { AgeWheel } from "@mobile/screens/guide/age/AgeWheel";
import { SpendSectionTabs } from "@mobile/spend/SpendSectionTabs";

beforeEach(() => {
  playHaptic.mockClear();
  nav.push.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

const TABS = [
  { id: "score", label: "How to score!" },
  { id: "task", label: "Task" },
  { id: "locked", label: "Locked", disabled: true },
] as const;

describe("CustomerSectionTabs (one strip, seven in-page callers)", () => {
  it("tab > given another tab > then one segmentChange and the id is reported", () => {
    const onValueChange = vi.fn();
    render(createElement(CustomerSectionTabs, { items: TABS, onValueChange, value: "score" }));

    fireEvent.click(screen.getByRole("tab", { name: "Task" }));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onValueChange).toHaveBeenCalledWith("task");
  });

  it("tab > given the tab already on > then nothing is felt", () => {
    render(createElement(CustomerSectionTabs, { items: TABS, onValueChange: vi.fn(), value: "score" }));

    fireEvent.click(screen.getByRole("tab", { name: "How to score!" }));

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("tab > given a locked tab > then nothing is felt and nothing is chosen", () => {
    const onValueChange = vi.fn();
    render(createElement(CustomerSectionTabs, { items: TABS, onValueChange, value: "score" }));

    fireEvent.click(screen.getByRole("tab", { name: "Locked" }));

    expect(playHaptic).not.toHaveBeenCalled();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("tab > given a strip that navigates > then it names a silent moment instead", () => {
    render(createElement(CustomerSectionTabs, { haptic: "navigate", items: TABS, onValueChange: vi.fn(), value: "score" }));

    fireEvent.click(screen.getByRole("tab", { name: "Task" }));

    expect(playHaptic.mock.calls).toEqual([["navigate"]]);
  });

  it("spend sections > given a tap on another section > then it navigates and stays silent (navigate is none)", () => {
    render(createElement(SpendSectionTabs, { active: "overview" }));

    fireEvent.click(screen.getByRole("tab", { name: "Records" }));

    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(playHaptic.mock.calls).toEqual([["navigate"]]);
  });
});

describe("ListFilterBar (the wallet and missing-orders filter dropdowns)", () => {
  function renderBar(selectedValue: string) {
    const onSelect = vi.fn();
    render(
      createElement(ListFilterBar, {
        filters: [
          {
            icon: "status",
            id: "status",
            onSelect,
            options: [
              { label: "All", value: "all" },
              { label: "Paid", value: "paid" },
            ],
            pillLabel: "Any status",
            selectedValue,
            title: "Status",
          },
        ],
        onSearchChange: vi.fn(),
        searchValue: "",
      }),
    );
    fireEvent.click(screen.getByText("Any status"));
    return onSelect;
  }

  it("option > given another option > then one segmentChange and the choice is reported", () => {
    const onSelect = renderBar("all");

    fireEvent.click(screen.getByText("Paid"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onSelect).toHaveBeenCalledWith("paid");
  });

  it("option > given the option already on > then nothing is felt, and the menu still closes", () => {
    const onSelect = renderBar("all");

    fireEvent.click(screen.getByText("All"));

    expect(playHaptic).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("all");
    expect(screen.queryByText("Paid")).toBeNull();
  });
});

describe("Settings: Appearance and Navigation bar", () => {
  it("appearance > given a different theme > then one segmentChange, and the one already on is silent", () => {
    render(createElement(AppearanceSection));

    fireEvent.click(screen.getByRole("radio", { name: "System default" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });

  it("navigation bar > given a different density > then one segmentChange, and the one already on is silent", () => {
    render(createElement(NavDensityProvider, null, createElement(NavigationBarSection)));

    fireEvent.click(screen.getByRole("radio", { name: "Country default" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: "5 tabs" }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(screen.getByRole("radio", { name: "5 tabs" }));
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});

describe("AgeWheel (day, month and year wheels)", () => {
  const START = { day: 1, month: 0, year: 2000 };

  it("row > given a different year > then one segmentChange and the new date is reported", () => {
    const onChange = vi.fn();
    render(createElement(AgeWheel, { onChange, value: START }));

    fireEvent.click(screen.getByTestId("age-wheel-year-1995"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onChange).toHaveBeenCalledWith({ day: 1, month: 0, year: 1995 });
  });

  it("row > given the row already picked > then nothing is felt", () => {
    render(createElement(AgeWheel, { onChange: vi.fn(), value: START }));

    fireEvent.click(screen.getByTestId("age-wheel-year-2000"));

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("scroll > given a wheel that settles on another row > then one segmentChange, and settling back on the picked row is silent", () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    render(createElement(AgeWheel, { onChange, value: START }));
    const settleOn = (row: number) => {
      const wheel = screen.getByTestId("age-wheel-day");
      fireEvent.scroll(wheel, { target: { scrollTop: row * 40 } });
      // The web ScrollView debounces its scroll end by 100 ms, then the wheel
      // waits its own 120 ms before it settles on a row.
      act(() => {
        vi.advanceTimersByTime(1000);
      });
    };

    settleOn(4); // the 5th day
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onChange).toHaveBeenCalledWith({ day: 5, month: 0, year: 2000 });

    playHaptic.mockClear();
    settleOn(0); // back on the picked 1st
    expect(playHaptic).not.toHaveBeenCalled();
  });
});
