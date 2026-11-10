// @vitest-environment happy-dom
/**
 * The CountBadge card (#5710, UX audit 17): a count that is not known yet is
 * a dash, never 0. While the list loads, or after it failed, the badge reads
 * "—"; only an answer from the server puts a number in it.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import CountBadge, { countWords } from "./CountBadge";

afterEach(cleanup);

describe("CountBadge", () => {
  it("given a count from the server > then it shows the count and the unit", () => {
    render(<CountBadge value={38} unit="total" />);
    expect(screen.getByText("38 total")).toBeTruthy();
  });

  it("given a real zero > then it shows 0, because the server said so", () => {
    render(<CountBadge value={0} unit="total" />);
    expect(screen.getByText("0 total")).toBeTruthy();
  });

  it.each([
    ["loading", { loading: true }],
    ["failed", { failed: true }],
    ["loading with an old number", { loading: true, value: 12 }],
    ["failed with an old number", { failed: true, value: 12 }],
    ["no number", {}],
  ])(
    "given %s > then it shows a dash, never 0 or the old number",
    (_name, state) => {
      render(<CountBadge unit="total" {...state} />);
      expect(screen.getByText("— total")).toBeTruthy();
      expect(screen.queryByText(/\b0\b/)).toBeNull();
      expect(screen.queryByText(/12/)).toBeNull();
    },
  );

  it("given text for a value > then it is shown as given (an 'N of M' line)", () => {
    render(<CountBadge value="5 of 20" />);
    expect(screen.getByText("5 of 20")).toBeTruthy();
  });

  it("given no unit and a dash > then only the dash shows", () => {
    render(<CountBadge loading />);
    expect(screen.getByText("—")).toBeTruthy();
  });
});

describe("countWords", () => {
  it("given a count from the server > then it is the count and the unit", () => {
    expect(countWords({ value: 38, unit: "repairs" })).toBe("38 repairs");
  });

  it("given a real zero > then it stays 0, because the server said so", () => {
    expect(countWords({ value: 0, unit: "open" })).toBe("0 open");
  });

  it("given a count with no unit > then it is the count alone", () => {
    expect(countWords({ value: 5 })).toBe("5");
    expect(countWords({ loading: true })).toBe("—");
  });

  it.each([
    ["loading", { loading: true }],
    ["failed", { failed: true }],
    ["loading with an old number", { loading: true, value: 12 }],
    ["failed with an old number", { failed: true, value: 12 }],
    ["no number", {}],
  ])("given %s > then it is a dash and the unit, never 0", (_name, state) => {
    expect(countWords({ unit: "changes", ...state })).toBe("— changes");
  });

  it("is the same words the badge draws", () => {
    render(<CountBadge value={3} unit="changes" failed />);
    expect(
      screen.getByText(countWords({ unit: "changes", failed: true })),
    ).toBeTruthy();
  });
});
