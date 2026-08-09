import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const items = [
  { id: "score", label: "How to score!" },
  { id: "task", label: "Task" },
  { id: "leaderboard", label: "Leaderboard" },
] as const;

describe("CustomerSectionTabs", () => {
  it("exposes one selected tab and sends the stable item id on selection", () => {
    const onValueChange = vi.fn();
    render(
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerSectionTabs, {
          items,
          onValueChange,
          value: "score",
        }),
      ),
    );

    const score = screen.getByRole("tab", { name: "How to score!" });
    const task = screen.getByRole("tab", { name: "Task" });
    expect(score.getAttribute("aria-selected")).toBe("true");
    expect(task.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(task);

    expect(onValueChange).toHaveBeenCalledWith("task");
  });

  it("keeps long visual labels single-line while exposing the full accessible name", () => {
    render(
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerSectionTabs, {
          items,
          onValueChange: vi.fn(),
          value: "leaderboard",
        }),
      ),
    );

    expect(screen.getByRole("tab", { name: "Leaderboard" })).toBeTruthy();
    expect(
      window.getComputedStyle(screen.getAllByText("Leaderboard")[0]).whiteSpace,
    ).toBe("nowrap");
  });

  it("replaces the browser focus outline with the themed green border", () => {
    render(
      createElement(
        ThemeProvider,
        {},
        createElement(CustomerSectionTabs, {
          items,
          onValueChange: vi.fn(),
          value: "score",
        }),
      ),
    );

    const task = screen.getByRole("tab", { name: "Task" });
    fireEvent.focus(task);

    const computed = window.getComputedStyle(task);
    expect(computed.outlineWidth).toBe("0px");
    expect(computed.borderTopColor).toBe("rgba(0, 204, 153, 1.00)");
  });
});
