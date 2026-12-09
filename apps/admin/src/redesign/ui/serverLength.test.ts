import { describe, expect, it } from "vitest";

import { serverLength } from "./serverLength";

// The counts validator 13.15's isLength gives (checked against it in node):
// the admin app does not depend on validator, so they are written out.
describe("serverLength", () => {
  it.each([
    ["", 0],
    ["January quest", 13],
    // Each Thai mark is its own unit: 6, though a reader sees 4.
    ["สวัสดี", 6],
    // A surrogate pair is one.
    ["🎉", 1],
    // A symbol with its emoji presentation mark is one.
    ["\u263A\uFE0F", 1],
    // A presentation mark with nothing before it counts.
    ["\uFE0F", 1],
    // Decomposed Vietnamese counts each mark.
    ["Vie\u0323\u0302t", 6],
  ])("%j is %i, as the API's isLength counts it", (text, count) => {
    expect(serverLength(text)).toBe(count);
  });
});
