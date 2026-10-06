import { describe, expect, it } from "vitest";

import {
  countModelCalls,
  measureSpikeModules,
  PLAN_MODEL_CALLS,
  reprojectRouteB,
} from "../src/route-b/estimate.ts";

describe("Route B calibration estimate (#3021 §13a)", () => {
  it("counts Mongoose model calls, not prose", () => {
    expect(
      countModelCalls("this.documentModel.create([\n], { session })"),
    ).toBe(1);
    expect(countModelCalls("create a document in prose")).toBe(0);
  });

  it("re-projects from the two spiked modules", () => {
    const measured = measureSpikeModules();
    expect(measured).toEqual({ legal: 23, countries: 5, total: 28 });
    const projected = reprojectRouteB(measured.total);
    expect(projected.p50).toBe(83.1);
    expect(projected.p90).toBe(124.6);
    expect(PLAN_MODEL_CALLS).toBe(1745);
  });
});
