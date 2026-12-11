// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { problemLogWanted } from "./problemLog";

afterEach(() => vi.unstubAllEnvs());

describe("problemLogWanted", () => {
  it.each([
    ["", false],
    ["none", false],
    // Motion alone draws no page, so nothing can report a problem.
    ["motion-extras", false],
    ["frame", true],
    ["frame,motion-extras", true],
    ["all", true],
  ])("given the design mix %j > then %s", (mix, wanted) => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
    expect(problemLogWanted()).toBe(wanted);
  });
});
