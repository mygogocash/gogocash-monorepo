/**
 * The paid date and time as `pay_at` text (#4373 slice 2b): the viewer's
 * wall time with that instant's offset, in the contract's exact form. Proved
 * in named zones from one run (both sides of the date line, a zone that
 * changes its clocks, an offset with minutes), plus the viewer's own zone.
 */
import { describe, expect, it } from "vitest";

import { adminV2RewardPayAtMs } from "@gogocash/contracts";

import { payAtText, viewerTimeZone } from "./rewardPayAt";

/** [zone, date, time, the text, the instant the contract reads, why] */
const WRITTEN: ReadonlyArray<[string, string, string, string, string, string]> =
  [
    [
      "Asia/Bangkok",
      "2026-11-20",
      "10:00",
      "2026-11-20T10:00:00+07:00",
      "2026-11-20T03:00:00.000Z",
      "Bangkok, where the admins work",
    ],
    [
      "Asia/Bangkok",
      "2026-11-05",
      "03:00",
      "2026-11-05T03:00:00+07:00",
      "2026-11-04T20:00:00.000Z",
      "an early hour that is the day before in UTC",
    ],
    [
      "UTC",
      "2026-11-20",
      "10:00",
      "2026-11-20T10:00:00+00:00",
      "2026-11-20T10:00:00.000Z",
      "UTC, written +00:00",
    ],
    [
      "America/Los_Angeles",
      "2026-11-20",
      "20:00",
      "2026-11-20T20:00:00-08:00",
      "2026-11-21T04:00:00.000Z",
      "an evening that is the day after in UTC, winter time",
    ],
    [
      "America/Los_Angeles",
      "2026-07-01",
      "10:00",
      "2026-07-01T10:00:00-07:00",
      "2026-07-01T17:00:00.000Z",
      "summer time",
    ],
    [
      "America/Los_Angeles",
      "2026-11-01",
      "01:30",
      "2026-11-01T01:30:00-07:00",
      "2026-11-01T08:30:00.000Z",
      "the hour the clocks repeat: the earlier one",
    ],
    [
      "Europe/London",
      "2026-10-25",
      "01:30",
      "2026-10-25T01:30:00+01:00",
      "2026-10-25T00:30:00.000Z",
      "east of UTC, the hour the clocks repeat: the earlier one",
    ],
    [
      "Australia/Sydney",
      "2027-04-04",
      "02:30",
      "2027-04-04T02:30:00+11:00",
      "2027-04-03T15:30:00.000Z",
      "the southern hemisphere, the hour the clocks repeat: the earlier one",
    ],
    [
      "America/Los_Angeles",
      "2026-11-01",
      "02:30",
      "2026-11-01T02:30:00-08:00",
      "2026-11-01T10:30:00.000Z",
      "just after the clocks go back",
    ],
    [
      "America/Los_Angeles",
      "2026-03-08",
      "03:30",
      "2026-03-08T03:30:00-07:00",
      "2026-03-08T10:30:00.000Z",
      "just after the clocks go forward",
    ],
    [
      "Pacific/Kiritimati",
      "2026-11-20",
      "10:00",
      "2026-11-20T10:00:00+14:00",
      "2026-11-19T20:00:00.000Z",
      "west of the date line, the largest offset",
    ],
    [
      "Pacific/Pago_Pago",
      "2026-11-20",
      "20:00",
      "2026-11-20T20:00:00-11:00",
      "2026-11-21T07:00:00.000Z",
      "east of the date line",
    ],
    [
      "Asia/Kathmandu",
      "2026-11-20",
      "10:00",
      "2026-11-20T10:00:00+05:45",
      "2026-11-20T04:15:00.000Z",
      "an offset with minutes",
    ],
  ];

/** [zone, date, time, why] */
const REFUSED: ReadonlyArray<[string, string, string, string]> = [
  ["America/Los_Angeles", "2026-03-08", "02:30", "the hour the clocks skip"],
  [
    "Europe/London",
    "2027-03-28",
    "01:30",
    "east of UTC, the hour the clocks skip",
  ],
  ["Asia/Bangkok", "2026-02-29", "10:00", "29 February in a common year"],
  ["Asia/Bangkok", "2026-13-01", "10:00", "month 13"],
  ["Asia/Bangkok", "2026-11-20", "24:00", "24:00"],
  ["Asia/Bangkok", "2026-11-20", "9:00", "an hour without two digits"],
  ["Asia/Bangkok", "", "10:00", "no date"],
  ["Mars/Olympus_Mons", "2026-11-20", "10:00", "a zone that does not exist"],
];

describe("payAtText (#4373 slice 2b)", () => {
  it.each(WRITTEN)(
    "%s %s %s is %s, read back as %s (%s)",
    (zone, date, time, text, instant) => {
      expect(payAtText(date, time, zone)).toBe(text);
      expect(adminV2RewardPayAtMs(text)).toBe(Date.parse(instant));
    },
  );

  it.each(REFUSED)("%s %s %s is refused: %s", (zone, date, time) => {
    expect(payAtText(date, time, zone)).toBeNull();
  });

  it("the viewer's zone reads a typed time as this browser's Date does", () => {
    const text = payAtText("2026-11-20", "10:00", viewerTimeZone());
    expect(text).toMatch(/^2026-11-20T10:00:00[+-]\d{2}:\d{2}$/);
    expect(adminV2RewardPayAtMs(text ?? "")).toBe(
      new Date(2026, 10, 20, 10, 0).getTime(),
    );
  });
});
