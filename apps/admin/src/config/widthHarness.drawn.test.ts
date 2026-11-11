import { describe, expect, it } from "vitest";

import {
  compareMockGaps,
  mockCallOf,
  mockCallsInText,
  statusProblem,
} from "../../e2e/width-harness/drawn";

/**
 * How the width harness (#5705 S8) tells a page it drew from one it did not
 * (review round 1, M1): a 404 or a failed mock read is never measured as a
 * pass under the page's name.
 */

const ORIGIN = "http://localhost:3105";

describe("width harness: did the page draw", () => {
  it("names a read of this admin's mock by method and path, without the query", () => {
    expect(
      mockCallOf(
        `${ORIGIN}/api/mock/admin/brand-grouping?country=TH`,
        "get",
        ORIGIN,
      ),
    ).toBe("GET /admin/brand-grouping");
    expect(mockCallOf(`${ORIGIN}/api/mock/brand`, "GET", ORIGIN)).toBe(
      "GET /brand",
    );
  });

  it("ignores requests that are not to this admin's mock", () => {
    expect(mockCallOf(`${ORIGIN}/api/auth/session`, "GET", ORIGIN)).toBeNull();
    expect(
      mockCallOf("http://localhost:9999/api/mock/brand", "GET", ORIGIN),
    ).toBeNull();
    expect(mockCallOf("data:image/png;base64,AA", "GET", ORIGIN)).toBeNull();
    expect(mockCallOf("not a url", "GET", ORIGIN)).toBeNull();
  });

  it("reads the mock's not-found messages a page shows", () => {
    expect(
      mockCallsInText(
        "Could not load no-offer brands Mock endpoint not found: GET /brand Try again\n" +
          "Mock endpoint not found: GET /admin/programme-rules/offer/o1",
      ),
    ).toEqual(["GET /brand", "GET /admin/programme-rules/offer/o1"]);
    expect(mockCallsInText("Could not load the list. Try again")).toEqual([]);
  });

  it("separates failed reads nobody declared from declared gaps the mock now answers", () => {
    expect(
      compareMockGaps(["GET /brand"], ["GET /brand", "GET /admin/x"]),
    ).toEqual({ undeclared: ["GET /admin/x"], answered: [] });
    expect(compareMockGaps(["GET /brand"], [])).toEqual({
      undeclared: [],
      answered: ["GET /brand"],
    });
    expect(compareMockGaps([], new Set<string>())).toEqual({
      undeclared: [],
      answered: [],
    });
  });

  it("refuses a page that answered 4xx or 5xx, and a 404 page that answered 200", () => {
    expect(statusProblem(200)).toBeNull();
    expect(statusProblem(304)).toBeNull();
    expect(statusProblem(404)).toBe("the page answered HTTP 404");
    expect(statusProblem(500)).toBe("the page answered HTTP 500");
    expect(statusProblem(null)).toBe("the page gave no HTTP answer");
    expect(statusProblem(404, 404)).toBeNull();
    expect(statusProblem(200, 404)).toBe("the page answered HTTP 200, not 404");
  });
});
