import { describe, it, expect } from "vitest";
import {
  localTodayIso,
  upsizeDateBounds,
  withUpsizeStartDate,
} from "@/lib/upsizeSchedule";

const TODAY = "2026-11-15";

describe("localTodayIso", () => {
  it("given a moment > then returns that local calendar day as YYYY-MM-DD", () => {
    expect(localTodayIso(new Date(2026, 10, 15, 23, 30))).toBe("2026-11-15");
    expect(localTodayIso(new Date(2026, 0, 5, 0, 1))).toBe("2026-01-05");
  });
});

describe("upsizeDateBounds", () => {
  it("given an old upsize that ended (1–14 Nov) > then the start can be moved to today or later", () => {
    const b = upsizeDateBounds(
      {
        startDate: null,
        savedStartDate: "2026-11-01",
        savedEndDate: "2026-11-14",
      },
      TODAY,
    );
    // Today onwards, with no cap at the old end date: 15 Nov and later are pickable.
    expect(b).toEqual({ startMinDate: TODAY, endMinDate: TODAY });
  });

  it("given a new upsize > then past days are not offered for the start", () => {
    const b = upsizeDateBounds(
      { startDate: null, savedStartDate: null },
      TODAY,
    );
    expect(b.startMinDate).toBe(TODAY);
    expect(b.endMinDate).toBe(TODAY);
  });

  it("given a running upsize that started in the past > then its saved start stays valid so it still shows", () => {
    const b = upsizeDateBounds(
      {
        startDate: "2026-11-10",
        savedStartDate: "2026-11-10",
      },
      TODAY,
    );
    expect(b.startMinDate).toBe("2026-11-10");
  });

  it("given a saved period that has already ended > then its old days are not offered again", () => {
    const b = upsizeDateBounds(
      {
        startDate: null,
        savedStartDate: "2026-11-01",
        savedEndDate: "2026-11-14",
      },
      TODAY,
    );
    expect(b.startMinDate).toBe(TODAY);
    expect(b.endMinDate).toBe(TODAY);
  });

  it("given an ended upsize whose start moved to 20 Nov > then the end cannot be before 20 Nov", () => {
    const b = upsizeDateBounds(
      {
        startDate: "2026-11-20",
        savedStartDate: "2026-11-01",
        savedEndDate: "2026-11-14",
      },
      TODAY,
    );
    expect(b.endMinDate).toBe("2026-11-20");
  });

  it("given a future start > then the end cannot be before the start", () => {
    const b = upsizeDateBounds(
      { startDate: "2026-12-01", savedStartDate: null },
      TODAY,
    );
    expect(b.endMinDate).toBe("2026-12-01");
  });
});

describe("withUpsizeStartDate", () => {
  it("given a new start after the current end > then the old end is cleared to be picked again", () => {
    expect(
      withUpsizeStartDate(
        { upsize_start_date: "2026-11-01", upsize_end_date: "2026-11-14" },
        "2026-11-20",
      ),
    ).toEqual({ upsize_start_date: "2026-11-20", upsize_end_date: null });
  });

  it("given a new start on or before the end > then the end is kept", () => {
    expect(
      withUpsizeStartDate(
        { upsize_start_date: "2026-11-01", upsize_end_date: "2026-11-30" },
        "2026-11-20",
      ),
    ).toEqual({
      upsize_start_date: "2026-11-20",
      upsize_end_date: "2026-11-30",
    });
  });

  it("given the start is cleared > then it becomes null and the end is kept", () => {
    expect(
      withUpsizeStartDate(
        { upsize_start_date: "2026-11-01", upsize_end_date: "2026-11-30" },
        "",
      ),
    ).toEqual({ upsize_start_date: null, upsize_end_date: "2026-11-30" });
  });
});
