import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * My Rating Score, look B (owner, 2026-10-16): the score frame holds the
 * distance line (no big green button), three tabs — earn (way 1: green buttons
 * to do, grey "Got it" done), levels ("A with icon C": medals on a step line,
 * a tap opens the level's perks), perks (B: grouped by level) — and the
 * Personal Information "other pages" row.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// This suite reads the page's final layout; the count-up and the sweep are
// covered in design-guide-score-motion.render.test.tsx.
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => true }));

// Status-bar inset (default 0, the render stub's value); the top-inset case sets a
// 59pt Dynamic Island. Design-mix pages draw edge to edge, so the page top owns it.
const topInset = vi.hoisted(() => ({ top: 0 }));
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: topInset.top }) };
});

import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";
import { ScoreGuide, type ScoreGuideProps } from "@mobile/screens/guide/score/ScoreGuide";

function props(overrides: Partial<ScoreGuideProps> = {}): ScoreGuideProps {
  return {
    onBack: vi.fn(),
    onGo: vi.fn(),
    onInvite: vi.fn(),
    onRetry: vi.fn(),
    status: "ready",
    view: mapRatingToViewModel(null),
    ...overrides,
  };
}

const tab = (name: string) => screen.getAllByRole("tab").find((element) => element.textContent === name) as HTMLElement;

describe("My Rating Score look B · page", () => {
  it("bar > given the page > the section in the bar, the page's own name beneath, and Back works", () => {
    const onBack = vi.fn();
    render(createElement(ScoreGuide, props({ onBack })));
    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "My Rating Score" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("score frame > given 160 Bronze > the score, out of 1000, the level and the distance line inside the frame", () => {
    render(createElement(ScoreGuide, props()));
    const frame = screen.getByTestId("score-guide-frame");
    expect(within(frame).getByText("160")).toBeTruthy();
    expect(within(frame).getByText("out of 1000 points")).toBeTruthy();
    expect(within(frame).getByText("Bronze")).toBeTruthy();
    expect(within(frame).getByText("You're 41 points from Silver!")).toBeTruthy();
  });

  it("earn tab > given the page opens > it starts on Earn more points, with no big green button (owner: each row has its own)", () => {
    render(createElement(ScoreGuide, props()));
    expect(tab("Earn more points").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Start earning →")).toBeNull();
  });

  it("earn tab > given three rows to do > each has its own green button that goes where the row says", () => {
    const onGo = vi.fn();
    render(createElement(ScoreGuide, props({ onGo })));
    const todo = screen.getByTestId("score-guide-todo");
    expect(within(todo).getByText("Monthly spend ≥ ฿3,000")).toBeTruthy();
    expect(within(todo).getByText("+40 pts")).toBeTruthy();
    expect(within(todo).getByText("฿0 this month")).toBeTruthy();
    expect(within(todo).getAllByRole("link", { name: "Go shop" })).toHaveLength(2);
    fireEvent.click(within(todo).getByRole("link", { name: "Complete profile" }));
    expect(onGo).toHaveBeenCalledWith("/profile/info");
    fireEvent.click(within(todo).getAllByRole("link", { name: "Go shop" })[0]);
    expect(onGo).toHaveBeenCalledWith("/brand");
  });

  it("earn tab > given two rows done > they sit apart under Complete, grey, each with Got it and no button", () => {
    render(createElement(ScoreGuide, props()));
    const done = screen.getByTestId("score-guide-done");
    expect(within(done).getByText("Email verified")).toBeTruthy();
    expect(within(done).getAllByText("Got it")).toHaveLength(2);
    expect(within(done).queryByRole("link")).toBeNull();
  });

  it("levels tab > given Bronze > four medals on the step line, Bronze marked as theirs", () => {
    render(createElement(ScoreGuide, props()));
    fireEvent.click(tab("Member levels"));
    const ladder = screen.getByTestId("score-guide-ladder");
    for (const name of ["Bronze", "Silver", "Gold", "Platinum"]) {
      expect(within(ladder).getByRole("button", { name: new RegExp(name) })).toBeTruthy();
    }
    expect(within(ladder).getByRole("button", { name: /Bronze/ }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByText("Tap a level to see its perks")).toBeTruthy();
  });

  it("levels tab > given a tap on Silver > its pop-up lists Silver's perks, the two Bronze lacks marked New", () => {
    render(createElement(ScoreGuide, props()));
    fireEvent.click(tab("Member levels"));
    fireEvent.click(within(screen.getByTestId("score-guide-ladder")).getByRole("button", { name: /Silver/ }));
    const sheet = screen.getByTestId("score-guide-level-sheet");
    expect(within(sheet).getByText("201 – 500 pts")).toBeTruthy();
    expect(within(sheet).getByText("41 more points")).toBeTruthy();
    expect(within(sheet).getByText("Perks at this level")).toBeTruthy();
    expect(within(sheet).getByText("Priority customer support")).toBeTruthy();
    expect(within(sheet).getAllByText("New")).toHaveLength(2);
  });

  it("levels tab > given See how to earn points in the pop-up > the pop-up closes on the earn tab", () => {
    render(createElement(ScoreGuide, props()));
    fireEvent.click(tab("Member levels"));
    fireEvent.click(within(screen.getByTestId("score-guide-ladder")).getByRole("button", { name: /Silver/ }));
    fireEvent.click(screen.getByRole("link", { name: "See how to earn points" }));
    expect(screen.queryByTestId("score-guide-level-sheet")).toBeNull();
    expect(tab("Earn more points").getAttribute("aria-selected")).toBe("true");
  });

  it("perks tab > given Bronze > a block per level: Bronze theirs, Silver the points to go, each level adding to the one before", () => {
    render(createElement(ScoreGuide, props()));
    fireEvent.click(tab("What you get"));
    const bronze = screen.getByTestId("score-guide-perks-Bronze");
    expect(within(bronze).getByText("Your level")).toBeTruthy();
    expect(within(bronze).getByText("Cashback on every purchase")).toBeTruthy();
    const silver = screen.getByTestId("score-guide-perks-Silver");
    expect(within(silver).getByText("41 more points")).toBeTruthy();
    expect(within(silver).getByText("Everything in Bronze, plus")).toBeTruthy();
    expect(within(silver).getByText("Priority customer support")).toBeTruthy();
    expect(within(silver).queryByText("Cashback on every purchase")).toBeNull();
  });

  it("other pages > given Invite friends > it opens the invite page", () => {
    const onInvite = vi.fn();
    render(createElement(ScoreGuide, props({ onInvite })));
    fireEvent.click(screen.getByRole("link", { name: "Invite friends" }));
    expect(onInvite).toHaveBeenCalledTimes(1);
  });

  it("states > given loading > the loading line and no tabs, so no stranger's demo score shows as theirs", () => {
    render(createElement(ScoreGuide, props({ status: "loading" })));
    expect(screen.getByText("Loading your rating score…")).toBeTruthy();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryByText("160")).toBeNull();
  });

  it("states > given an error > today's reassurance and Try again", () => {
    const onRetry = vi.fn();
    render(createElement(ScoreGuide, props({ onRetry, status: "error" })));
    expect(screen.getByText("We could not load your rating score")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("My Rating Score look B · status bar", () => {
  it("given a 59pt Dynamic Island > the Account bar starts below it, not under the clock", () => {
    topInset.top = 59;
    try {
      render(createElement(ScoreGuide, props()));
      expect(Number.parseFloat(screen.getByTestId("score-guide-bar").style.paddingTop)).toBe(59);
    } finally {
      topInset.top = 0;
    }
  });
});
