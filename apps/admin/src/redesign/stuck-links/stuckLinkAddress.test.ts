/**
 * The stuck-links frame in the address (#5707 S13).
 *
 * Only `frame=clearable` and `frame=review` are a view. The unfiltered list
 * writes nothing. `stuck`, a different case, spaces and any other word read
 * as every link and are stripped. This page has no search, no Show size, no
 * page number and no open record, so those keys are not this module's.
 */
import { describe, expect, it } from "vitest";

import {
  parseStuckFrame,
  stuckFrameCorrection,
  stuckFrameHref,
  stuckFramePatch,
} from "./stuckLinkAddress";

const PATH = "/stuck-reservations";

describe("stuck link frame in the address", () => {
  it("reads clearable and review exactly, and everything else as every link", () => {
    expect(parseStuckFrame(new URLSearchParams("frame=clearable"))).toBe(
      "clearable",
    );
    expect(parseStuckFrame(new URLSearchParams("frame=review"))).toBe("review");
    expect(parseStuckFrame(new URLSearchParams())).toBeNull();
    for (const raw of [
      "stuck",
      "Review",
      " clearable",
      "clearable ",
      "nope",
      "",
    ]) {
      expect(parseStuckFrame(new URLSearchParams(`frame=${raw}`))).toBeNull();
    }
  });

  it("writes only a pressed frame, and omits the unfiltered list", () => {
    expect(stuckFrameHref("clearable")).toBe(`${PATH}?frame=clearable`);
    expect(stuckFrameHref("review")).toBe(`${PATH}?frame=review`);
    expect(stuckFrameHref(null)).toBe(PATH);
    expect(stuckFramePatch("clearable")).toEqual({ frame: "clearable" });
    expect(stuckFramePatch("review")).toEqual({ frame: "review" });
    expect(stuckFramePatch(null)).toEqual({ frame: null });
  });

  it("strips a frame that is not exactly clearable or review, and leaves a good one", () => {
    expect(stuckFrameCorrection(new URLSearchParams("frame=stuck"))).toEqual({
      frame: null,
    });
    expect(stuckFrameCorrection(new URLSearchParams("frame=Review"))).toEqual({
      frame: null,
    });
    expect(
      stuckFrameCorrection(new URLSearchParams("frame=clearable%20")),
    ).toEqual({ frame: null });
    expect(stuckFrameCorrection(new URLSearchParams("frame=nope"))).toEqual({
      frame: null,
    });
    expect(
      stuckFrameCorrection(new URLSearchParams("frame=clearable")),
    ).toEqual({});
    expect(stuckFrameCorrection(new URLSearchParams("frame=review"))).toEqual(
      {},
    );
    expect(stuckFrameCorrection(new URLSearchParams())).toEqual({});
    expect(
      stuckFrameCorrection(
        new URLSearchParams("frame=clearable&page=2&size=50&open=rsv_longest"),
      ),
    ).toEqual({});
  });
});
