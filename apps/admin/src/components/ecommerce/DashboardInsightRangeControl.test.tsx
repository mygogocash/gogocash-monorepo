// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presetRangeDates } from "@/lib/insightRange";
import { DashboardInsightRangeControl } from "./DashboardInsightRangeControl";

/** Zones a day either side of Bangkok. */
const VIEWER_ZONES = [
  "UTC",
  "Asia/Bangkok",
  "America/Los_Angeles",
  "Pacific/Auckland",
] as const;

function inZone<T>(zone: string, run: () => T): T {
  const saved = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
}

/** The From and To the control shows. */
function shown(): [string, string] {
  return [
    (screen.getByTestId("dashboard-insight-from-date") as HTMLInputElement)
      .value,
    (screen.getByTestId("dashboard-insight-to-date") as HTMLInputElement).value,
  ];
}

vi.mock("@/components/form/date-picker", () => ({
  default: ({
    id,
    value,
    onValueChange,
    ariaLabel,
  }: {
    id: string;
    value?: string;
    onValueChange?: (value: string) => void;
    ariaLabel?: string;
  }) => (
    <input
      aria-label={ariaLabel}
      data-datepicker-component="true"
      data-testid={id}
      value={value ?? ""}
      onChange={(event) => onValueChange?.(event.currentTarget.value)}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DashboardInsightRangeControl", () => {
  it("renders custom dashboard dates with the shared date picker component", () => {
    render(<DashboardInsightRangeControl value="30d" onChange={() => {}} />);

    expect(screen.getByTestId("dashboard-insight-from-date")).toHaveAttribute(
      "data-datepicker-component",
      "true",
    );
    expect(screen.getByTestId("dashboard-insight-to-date")).toHaveAttribute(
      "data-datepicker-component",
      "true",
    );
  });

  it("emits a custom range when picker dates change to a valid range", () => {
    const onChange = vi.fn();
    render(<DashboardInsightRangeControl value="30d" onChange={onChange} />);

    fireEvent.change(screen.getByTestId("dashboard-insight-from-date"), {
      target: { value: "2026-06-01" },
    });
    fireEvent.change(screen.getByTestId("dashboard-insight-to-date"), {
      target: { value: "2026-06-17" },
    });

    expect(onChange).toHaveBeenCalledWith("custom:2026-06-01:2026-06-17");
  });

  it("fills From and To with the API's whole Bangkok days for 7d, 30d, 90d and All, on every viewer's clock (#5540)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 00:30 and 23:30 on 15/10/2026 in Bangkok: UTC and Los Angeles still
    // read 14/10 at the first, Auckland already reads 16/10 at the second.
    for (const clock of [
      "2026-10-14T17:30:00.000Z",
      "2026-10-15T16:30:00.000Z",
    ]) {
      vi.setSystemTime(new Date(clock));
      for (const zone of VIEWER_ZONES) {
        inZone(zone, () => {
          const seen: [string, string][] = [];
          const { rerender } = render(
            <DashboardInsightRangeControl value="30d" onChange={() => {}} />,
          );
          seen.push(shown());
          for (const value of ["7d", "90d", "all"] as const) {
            rerender(
              <DashboardInsightRangeControl
                value={value}
                onChange={() => {}}
              />,
            );
            seen.push(shown());
          }
          expect([zone, clock, seen]).toEqual([
            zone,
            clock,
            [
              ["2026-09-16", "2026-10-15"],
              ["2026-10-09", "2026-10-15"],
              ["2026-07-18", "2026-10-15"],
              ["", "2026-10-15"],
            ],
          ]);
          cleanup();
        });
      }
    }
  });

  it("shows the dates its caller passes: Missing orders' presetRangeDates stays N days back on the viewer's calendar (#5540)", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const zone of VIEWER_ZONES) {
      inZone(zone, () => {
        // Noon on 15/10/2026 on the viewer's own clock.
        vi.setSystemTime(new Date(2026, 9, 15, 12, 0, 0));
        render(
          <DashboardInsightRangeControl
            value="30d"
            onChange={() => {}}
            presetDates={presetRangeDates}
          />,
        );
        expect([zone, shown()]).toEqual([zone, ["2026-09-15", "2026-10-15"]]);
        cleanup();
      });
    }
  });
});
