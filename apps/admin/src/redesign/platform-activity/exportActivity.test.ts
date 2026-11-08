import { afterEach, describe, expect, it, vi } from "vitest";

const csv = vi.hoisted(() => ({ downloadCsv: vi.fn() }));

vi.mock("@/lib/csvExport", () => ({ downloadCsv: csv.downloadCsv }));
vi.mock("@/lib/axios/client", () => ({ default: { get: vi.fn() } }));

import { downloadPlatformActivityCsv } from "./exportActivity";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("downloadPlatformActivityCsv", () => {
  it("names the file by the Bangkok day, the clock the page's rows and day headers are on", () => {
    vi.useFakeTimers();
    // 20:30 UTC on 1 Nov is 03:30 on 2 Nov in Bangkok.
    vi.setSystemTime(new Date("2026-11-01T20:30:00.000Z"));
    downloadPlatformActivityCsv("a,b\n1,2");
    expect(csv.downloadCsv).toHaveBeenCalledWith(
      "platform-activity-2026-11-02.csv",
      "﻿a,b\n1,2",
    );
  });
});
