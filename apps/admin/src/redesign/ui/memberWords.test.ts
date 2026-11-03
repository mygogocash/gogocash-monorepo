import { describe, expect, it } from "vitest";

import { memberWords } from "./memberWords";

describe("memberWords (D3, #3667)", () => {
  it("names a member by username, else the user ID, else 'the member'; never the email", () => {
    expect(memberWords("somchai.p", "66f1c2a9e4b07d3a1c5e8f20")).toBe(
      "somchai.p",
    );
    expect(memberWords("  ", "66f1c2a9e4b07d3a1c5e8f20")).toBe(
      "66f1c2a9e4b07d3a1c5e8f20",
    );
    expect(memberWords(null, null)).toBe("the member");
    expect(memberWords(undefined, " ")).toBe("the member");
  });
});
