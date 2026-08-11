// @vitest-environment happy-dom
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BarChart, barWidths } from "@admin/charts/BarChart";
// The chart is themed now, so it needs a provider. `useThemedStyles` throws
// without one on purpose — unstyled UI should fail loudly, not silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";

describe("barWidths", () => {
  it("scales against the MAXIMUM, not the sum", () => {
    // A share-of-total scale makes a dominant category swamp the rest into
    // invisible slivers — the opposite of what a dashboard needs.
    expect(
      barWidths([
        { label: "a", value: 100 },
        { label: "b", value: 50 },
      ]),
    ).toEqual([100, 50]);
  });

  it("returns all-zero rather than NaN when every value is zero", () => {
    // Dividing by a zero max would yield NaN, and width:"NaN%" collapses the
    // bar so the row reads as a rendering bug rather than as no data.
    expect(
      barWidths([
        { label: "a", value: 0 },
        { label: "b", value: 0 },
      ]),
    ).toEqual([0, 0]);
  });

  it("treats negative and non-finite values as zero", () => {
    expect(
      barWidths([
        { label: "a", value: 10 },
        { label: "b", value: -5 },
        { label: "c", value: Number.NaN },
        { label: "d", value: Number.POSITIVE_INFINITY },
      ]),
    ).toEqual([100, 0, 0, 0]);
  });

  it("handles an empty series without throwing", () => {
    expect(barWidths([])).toEqual([]);
  });
});

describe("BarChart", () => {
  const data = [
    { label: "Clicks", value: 1200 },
    { label: "Conversions", value: 300 },
  ];

  it("renders a labelled row per datum", () => {
    render(<BarChart data={data} title="Traffic" />);
    expect(screen.getByText("Traffic")).toBeTruthy();
    expect(screen.getByText("Clicks")).toBeTruthy();
    expect(screen.getByText("Conversions")).toBeTruthy();
  });

  it("exposes each bar to assistive tech with its value", () => {
    render(<BarChart data={data} />);
    // A bare coloured rectangle is invisible to a screen reader; the label is
    // the only way the datum is conveyed.
    expect(screen.getByLabelText("Clicks: 1200")).toBeTruthy();
    expect(screen.getByLabelText("Conversions: 300")).toBeTruthy();
  });

  it("applies a custom formatter to both the row and the label", () => {
    render(<BarChart data={data} format={(v) => `${v} THB`} />);
    expect(screen.getByText("1200 THB")).toBeTruthy();
    expect(screen.getByLabelText("Clicks: 1200 THB")).toBeTruthy();
  });

  it("says so rather than rendering an empty frame", () => {
    render(<BarChart data={[]} title="Traffic" />);
    expect(screen.getByText("No data.")).toBeTruthy();
  });
});
