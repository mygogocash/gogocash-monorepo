// @vitest-environment happy-dom
/**
 * Owner's pick of 14 Nov 2026, "Like the app": a tab's highlight glides to
 * the new tab, like the customer app's bottom menu, and a box folds open
 * smoothly while its arrow turns, like the app's accordions.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import FoldIn from "./FoldIn";
import { GLIDE } from "./interactiveMotion";
import RangeToggle from "./RangeToggle";
import Tabs from "./Tabs";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode }) => (
    <a {...props}>{children}</a>
  ),
}));

afterEach(() => {
  cleanup();
});

const source = (path: string) => readFileSync(resolve(__dirname, path), "utf8");

function Range() {
  const [value, setValue] = useState("7D");
  return (
    <RangeToggle
      options={["7D", "30D", "90D"] as const}
      value={value}
      onChange={setValue}
    />
  );
}

describe("a tab's highlight glides (owner's pick, 14 Nov 2026)", () => {
  it("given the date range > then one highlight sits in the picked option and moves with the pick", () => {
    render(<Range />);
    const glides = () => document.querySelectorAll("[data-ggc-glide]");
    expect(glides()).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: "7D" }).contains(glides()[0]),
    ).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "90D" }));
    expect(glides()).toHaveLength(1);
    expect(
      screen.getByRole("radio", { name: "90D" }).contains(glides()[0]),
    ).toBe(true);
  });

  it("given the tabs > then the current tab carries the one underline that glides", () => {
    render(
      <Tabs
        label="Withdraw views"
        items={[
          {
            key: "pending",
            label: "Pending",
            onSelect: () => {},
            current: true,
          },
          { key: "done", label: "Transferred", onSelect: () => {} },
        ]}
      />,
    );
    const glides = document.querySelectorAll("[data-ggc-glide]");
    expect(glides).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: "Pending" }).contains(glides[0]),
    ).toBe(true);
  });

  it("given the glide > then it moves on duration-glide and ease-glide, the app's bottom-menu timing", () => {
    expect(GLIDE).toBe(
      "transition-ggc duration-ggc-glide ease-ggc-glide origin-left",
    );
  });

  it("given a new pick > then its highlight starts where the last one sat and comes to rest in place", () => {
    // happy-dom lays nothing out: give each option a place, 60px apart.
    const place = (el: Element) => {
      const option = el.closest('[role="radio"]');
      const i = option
        ? ["7D", "30D", "90D"].indexOf(option.textContent ?? "")
        : -1;
      const left = i < 0 ? 0 : 100 + i * 60;
      return {
        left,
        top: 10,
        width: 48,
        height: 30,
        right: left + 48,
        bottom: 40,
        x: left,
        y: 10,
        toJSON: () => ({}),
      } as DOMRect;
    };
    const spy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return place(this);
      });
    try {
      render(<Range />);
      const watch = new MutationObserver(() => {});
      watch.observe(document.body, {
        attributes: true,
        attributeFilter: ["style"],
        attributeOldValue: true,
        subtree: true,
      });
      fireEvent.click(screen.getByRole("radio", { name: "90D" }));
      const steps = watch
        .takeRecords()
        .filter((r) => (r.target as HTMLElement).hasAttribute("data-ggc-glide"))
        .map((r) => r.oldValue ?? "");
      watch.disconnect();
      // It was moved back to 7D (120px to the left) first …
      expect(steps.join(" | ")).toContain("translate(-120px, 0px)");
      // … and now rests in place, so the CSS transition carries it over.
      const glide = document.querySelector<HTMLElement>("[data-ggc-glide]");
      expect(screen.getByRole("radio", { name: "90D" }).contains(glide)).toBe(
        true,
      );
      expect(glide?.style.transform).toBe("");
    } finally {
      spy.mockRestore();
    }
  });

  it("given the kit parts nearly every page loads > then none imports the motion library, so it stays off a page's first load", () => {
    for (const file of [
      "Tabs.tsx",
      "RangeToggle.tsx",
      "FoldIn.tsx",
      "Toast.tsx",
    ]) {
      const text = source(file);
      expect(text, file).not.toMatch(/from "motion\/react"/);
      expect(text, file).not.toMatch(/from "\.\/listMotion"/);
    }
  });
});

describe("a box folds open (owner's pick, 14 Nov 2026)", () => {
  it("given a fold > then its content shows, marked as the fold", () => {
    render(
      <FoldIn>
        <p>Inside</p>
      </FoldIn>,
    );
    expect(screen.getByText("Inside").closest("[data-ggc-fold]")).toBeTruthy();
  });

  it("given a fold > then it unfolds on duration-fold and ease-glide, and only fades under reduced motion", () => {
    render(
      <FoldIn>
        <p>Inside</p>
      </FoldIn>,
    );
    const fold = screen.getByText("Inside").closest("[data-ggc-fold]");
    expect(fold?.classList.contains("ggc-fold-in")).toBe(true);
    const css = source("../../app/globals.css");
    const base = css.split(".ggc-fold-in {")[1]?.split("}")[0] ?? "";
    expect(base).toContain("var(--duration-ggc-fold) var(--easing-ggc-glide)");
    const reduced =
      css.split("@media (prefers-reduced-motion: reduce)").pop() ?? "";
    expect(reduced).toMatch(/\.ggc-fold-in \{\s*animation-name: ggc-fade-in;/);
  });

  it("given Needs you today and the two More filters rows > then each opens in a fold, and the arrow turns", () => {
    const todo = source("../dashboard/NeedsYouToday.tsx");
    expect(todo).toContain("<FoldIn");
    expect(todo).toContain("TURN");
    expect(source("../rewards/GivenRewards.tsx")).toContain("<FoldIn");
    expect(source("../platform-activity/PlatformActivityPage.tsx")).toContain(
      "<FoldIn",
    );
  });
});
