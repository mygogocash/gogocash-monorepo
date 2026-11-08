// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DateTimeCell from "./DateTimeCell";

afterEach(() => {
  cleanup();
});

const filed = new Date(2026, 9, 14, 20, 41);

describe("redesign DateTimeCell", () => {
  it("given the table form > then the date over the time, no middle dot", () => {
    const { container } = render(<DateTimeCell value={filed} />);
    const date = screen.getByText("14/10/2026");
    const time = screen.getByText("20:41");
    expect(date.className).toContain("text-ggc-body");
    expect(time.className).toContain("text-ggc-caption");
    expect(time.className).toContain("text-ggc-ink-faint");
    expect(container.textContent).not.toContain("·");
    expect(container.firstElementChild?.className).toContain("tabular-nums");
  });

  it("given the running-text form > then one dd/mm/yyyy · hh:mm line", () => {
    render(<DateTimeCell value={filed} variant="line" />);
    expect(screen.getByText("14/10/2026 · 20:41")).toBeTruthy();
  });

  it("given the running-text form with seconds asked for > then the line to the second (review L5 on #5806)", () => {
    const at = new Date(2026, 9, 14, 20, 41, 7);
    const { container } = render(
      <DateTimeCell value={at} variant="line" seconds />,
    );
    expect(container.textContent).toBe("14/10/2026 · 20:41:07");
  });

  it("given the table form with seconds asked for > then the time to the second", () => {
    const at = new Date(2026, 9, 14, 20, 41, 7);
    const { container } = render(<DateTimeCell value={at} seconds />);
    expect(container.textContent).toBe("14/10/202620:41:07");
  });

  it("given a date-only value > then the date alone, no empty time line", () => {
    const { container } = render(<DateTimeCell value="2026-10-14" />);
    expect(container.textContent).toBe("14/10/2026");
  });

  it("given unreadable input > then one em dash", () => {
    const { container } = render(<DateTimeCell value="nope" />);
    expect(container.textContent).toBe("—");
  });

  it("given the stack form > then no seconds, as every other list", () => {
    const at = new Date(2026, 9, 14, 20, 41, 7);
    const { container } = render(<DateTimeCell value={at} variant="stack" />);
    expect(container.textContent).toBe("14/10/202620:41");
  });

  it("given the stack form with seconds asked for > then the time to the second", () => {
    const at = new Date(2026, 9, 14, 20, 41, 7);
    const { container } = render(
      <DateTimeCell value={at} variant="stack" seconds />,
    );
    expect(container.textContent).toBe("14/10/202620:41:07");
  });
});
