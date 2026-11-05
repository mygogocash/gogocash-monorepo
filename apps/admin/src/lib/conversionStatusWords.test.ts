import { describe, expect, it } from "vitest";

import { conversionStatusWords } from "./conversionStatusWords";

/** #5503: the classic displays name a stored status as the list does (#5456). */
describe("conversionStatusWords", () => {
  it.each(["yet to consume", " Yet To Consume ", "YET TO CONSUME"])(
    "names %j Waiting for the stay",
    (stored) => {
      expect(conversionStatusWords(stored)).toBe("Waiting for the stay");
    },
  );

  it("leaves every other stored word as it was", () => {
    expect(conversionStatusWords("approved")).toBe("approved");
    expect(conversionStatusWords("provider_mystery")).toBe("provider_mystery");
  });
});
