// @vitest-environment happy-dom
/**
 * The shared scale is the reason this component exists, so most of these tests are
 * about arithmetic rather than markup.
 *
 * Two independently-scaled bar charts each normalise to their own peak, which makes
 * a payout series render at the same visual length as the GMV it is a fraction of —
 * the charts look alike precisely when the margin is worth looking at. Everything
 * below pins the behaviour that prevents that, plus the "no data is not zero" rule
 * on a money series.
 */

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";

import type { StatisticsPoint } from "@admin/api/dashboardApi";
import { barWidths } from "@admin/charts/BarChart";
import {
  MoneyOverTime,
  payoutRatioPct,
  sharedScaleMax,
  shortBucketLabel,
} from "@admin/charts/MoneyOverTime";

function point(over: Partial<StatisticsPoint> = {}): StatisticsPoint {
  return {
    date: "2026-08-08",
    clicks: null,
    conversions: null,
    saleAmount: null,
    payout: null,
    ...over,
  };
}

describe("sharedScaleMax", () => {
  it("takes the largest value across BOTH series, not each separately", () => {
    expect(
      sharedScaleMax([
        point({ saleAmount: 900, payout: 45 }),
        point({ saleAmount: 1800, payout: 90 }),
      ]),
    ).toBe(1800);
  });

  it("ignores nulls rather than treating them as zero", () => {
    expect(sharedScaleMax([point({ saleAmount: null, payout: 45 })])).toBe(45);
  });

  it("returns 0 when there is nothing real to scale against", () => {
    expect(sharedScaleMax([point(), point()])).toBe(0);
    expect(sharedScaleMax([])).toBe(0);
  });
});

describe("the shared scale, end to end", () => {
  it("draws payout SHORTER than GMV — the comparison the two charts exist for", () => {
    const points = [
      point({ saleAmount: 1000, payout: 100 }),
      point({ date: "2026-08-09", saleAmount: 800, payout: 80 }),
    ];
    const scaleMax = sharedScaleMax(points);

    const gmvBars = barWidths(
      points.map((p) => ({ label: p.date, value: p.saleAmount })),
      scaleMax,
    );
    const payoutBars = barWidths(
      points.map((p) => ({ label: p.date, value: p.payout })),
      scaleMax,
    );

    expect(gmvBars).toEqual([100, 80]);
    // 10% of GMV, drawn as 10% — this is the assertion that fails if the shared
    // scale is dropped.
    expect(payoutBars).toEqual([10, 8]);
  });

  it("shows how misleading the UNSHARED scale is — payout would look identical", () => {
    // Same data, each series scaled to its own maximum: payout renders full-length,
    // exactly as if the business paid out every baht of GMV.
    const points = [
      point({ saleAmount: 1000, payout: 100 }),
      point({ date: "2026-08-09", saleAmount: 800, payout: 80 }),
    ];
    const unsharedGmv = barWidths(
      points.map((p) => ({ label: p.date, value: p.saleAmount })),
    );
    const unsharedPayout = barWidths(
      points.map((p) => ({ label: p.date, value: p.payout })),
    );
    expect(unsharedPayout).toEqual(unsharedGmv);
  });

  it("falls back to the series maximum when the shared scale is unusable", () => {
    // A 0 scaleMax would divide every bar to nothing and render an empty chart.
    const data = [{ label: "a", value: 50 }];
    expect(barWidths(data, 0)).toEqual([100]);
    expect(barWidths(data, Number.NaN)).toEqual([100]);
    expect(barWidths(data, -10)).toEqual([100]);
  });

  it("clamps a value that exceeds the shared scale to the track", () => {
    expect(barWidths([{ label: "a", value: 200 }], 100)).toEqual([100]);
  });
});

describe("payoutRatioPct", () => {
  it("expresses payout as a percentage of GMV over the window", () => {
    expect(
      payoutRatioPct([
        point({ saleAmount: 1000, payout: 100 }),
        point({ saleAmount: 1000, payout: 200 }),
      ]),
    ).toBe(15);
  });

  it("returns null, not 0, when there is no GMV to divide by", () => {
    // "0% paid out" is a claim about the business; "nothing to divide by" is not.
    expect(payoutRatioPct([point({ saleAmount: 0, payout: 0 })])).toBeNull();
    expect(payoutRatioPct([])).toBeNull();
  });

  it("skips null buckets instead of counting them as zero", () => {
    expect(
      payoutRatioPct([
        point({ saleAmount: 1000, payout: 100 }),
        point({ saleAmount: null, payout: null }),
      ]),
    ).toBe(10);
  });
});

describe("shortBucketLabel", () => {
  it("renders a daily bucket as dd/mm, not the ISO order", () => {
    expect(shortBucketLabel("2026-08-09")).toBe("09/08");
  });

  it("passes non-daily buckets through rather than mangling them", () => {
    expect(shortBucketLabel("2026-08")).toBe("2026-08");
    expect(shortBucketLabel("2026-Q3")).toBe("2026-Q3");
    expect(shortBucketLabel("2026")).toBe("2026");
    expect(shortBucketLabel("")).toBe("—");
  });
});

describe("MoneyOverTime — rendering", () => {
  it("renders both series with the currency as an ISO suffix", () => {
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 900, payout: 45 })]}
      />,
    );
    expect(screen.getByText("GMV (sale amount)")).toBeTruthy();
    expect(screen.getByText("Payout (estimated earnings)")).toBeTruthy();
    expect(screen.getByText("900 THB")).toBeTruthy();
    expect(screen.getByText("45 THB")).toBeTruthy();
  });

  it("does not render float noise as a settled figure", () => {
    // Observed on the first render: a payout of 124 * 0.07 printed as
    // "86.80000000000001 THB". Interpolating the raw number presents 15 decimal
    // places of binary-float artefact as though it were an exact amount.
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 1240, payout: 1240 * 0.07 })]}
      />,
    );
    expect(screen.getByText("86.80 THB")).toBeTruthy();
    expect(screen.queryByText(/86\.8000/)).toBeNull();
  });

  it("groups thousands, so a six-figure GMV is readable at a glance", () => {
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 1234567, payout: 1000 })]}
      />,
    );
    expect(screen.getByText("1,234,567 THB")).toBeTruthy();
  });

  it("states the payout share, so the relationship is not left to the eye", () => {
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 1000, payout: 100 })]}
      />,
    );
    expect(screen.getByText(/Payout share: 10% of GMV/)).toBeTruthy();
  });

  it("says WHY the share is unavailable rather than printing 0%", () => {
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 0, payout: 0 })]}
      />,
    );
    expect(screen.getByText(/no settled GMV in this period/)).toBeTruthy();
  });

  it("renders an absent value as an em dash, never as a bar of zero", () => {
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 900, payout: null })]}
      />,
    );
    // The payout bucket has no data; a 0-height bar would be indistinguishable
    // from a real zero.
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("08/08: no data")).toBeTruthy();
  });

  it("labels the money series as settled-THB-only", () => {
    // Without this, a bucket showing conversions elsewhere on the screen but no
    // money here reads as broken arithmetic — and the tempting fix is wrong.
    render(
      <MoneyOverTime
        currency="THB"
        points={[point({ saleAmount: 900, payout: 45 })]}
      />,
    );
    expect(screen.getByText(/Settled THB conversions only/)).toBeTruthy();
  });

  it("distinguishes an empty period from a missing data source", () => {
    render(<MoneyOverTime currency="THB" points={[]} />);
    expect(
      screen.getByText(/real answer from the API, not a missing data source/),
    ).toBeTruthy();
  });

  it("shows only the most recent buckets", () => {
    const points = Array.from({ length: 40 }, (_, i) =>
      point({
        date: `2026-08-${String((i % 28) + 1).padStart(2, "0")}`,
        saleAmount: 100,
        payout: 10,
      }),
    );
    render(<MoneyOverTime currency="THB" maxBuckets={3} points={points} />);
    expect(screen.getByText(/over these 3 buckets/)).toBeTruthy();
  });
});
