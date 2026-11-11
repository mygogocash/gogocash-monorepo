import { describe, expect, it } from "vitest";

import {
  FRAME_KEY,
  parseProgramRuleFrame,
  programRulesFrameCorrection,
  programRulesHref,
} from "./programRulesAddress";

const params = (query: string) => new URLSearchParams(query);

describe("parseProgramRuleFrame", () => {
  it("reads a known frame and treats a missing word as the default", () => {
    expect(parseProgramRuleFrame(params(""))).toBe("prohibit-cashback");
    expect(parseProgramRuleFrame(params("frame=terms-changed"))).toBe(
      "terms-changed",
    );
    expect(parseProgramRuleFrame(params("frame=no-rules-yet"))).toBe(
      "no-rules-yet",
    );
    expect(parseProgramRuleFrame(params("frame=check-again"))).toBe(
      "check-again",
    );
  });

  it("does not guess a word it does not know, including another case", () => {
    expect(parseProgramRuleFrame(params("frame=prohibit-cashback"))).toBe(
      "prohibit-cashback",
    );
    expect(parseProgramRuleFrame(params("frame=not-a-frame"))).toBe(
      "prohibit-cashback",
    );
    expect(parseProgramRuleFrame(params("frame=Terms-changed"))).toBe(
      "prohibit-cashback",
    );
    expect(parseProgramRuleFrame(params("frame="))).toBe("prohibit-cashback");
  });
});

describe("programRulesHref", () => {
  it("writes no query for the default frame", () => {
    expect(programRulesHref("prohibit-cashback")).toBe(
      "/brands/programme-rules",
    );
    expect(programRulesHref("terms-changed")).toBe(
      "/brands/programme-rules?frame=terms-changed",
    );
    expect(programRulesHref("no-rules-yet")).toBe(
      "/brands/programme-rules?frame=no-rules-yet",
    );
    expect(programRulesHref("check-again")).toBe(
      "/brands/programme-rules?frame=check-again",
    );
  });
});

describe("programRulesFrameCorrection", () => {
  it("drops a default or unknown frame and leaves a real one", () => {
    expect(programRulesFrameCorrection(params(""))).toBeUndefined();
    expect(
      programRulesFrameCorrection(params("frame=terms-changed")),
    ).toBeUndefined();
    expect(
      programRulesFrameCorrection(params("frame=prohibit-cashback&kept=1")),
    ).toEqual({ frame: null });
    expect(programRulesFrameCorrection(params("frame=not-a-frame"))).toEqual({
      frame: null,
    });
    expect(programRulesFrameCorrection(params("frame=Terms-changed"))).toEqual({
      frame: null,
    });
  });

  it("does not name open, so a bad open stays the kit's to strip", () => {
    const correction = programRulesFrameCorrection(
      params("frame=terms-changed&open=ada%40example.com"),
    );
    expect(correction).toBeUndefined();
    expect(FRAME_KEY).toBe("frame");
  });
});
