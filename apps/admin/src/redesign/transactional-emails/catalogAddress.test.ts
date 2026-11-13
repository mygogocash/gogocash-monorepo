// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { messageCorrection, messageHref } from "./catalogAddress";

const params = (query: string) => new URLSearchParams(query);
const KNOWN = ["cashback.tracked", "security.new_sign_in"];

describe("the open transactional email in the address", () => {
  it("keeps a known message and leaves a bad open to the kit", () => {
    expect(
      messageCorrection(
        params("tab=catalog&message=cashback.tracked&open=ada%40example.com"),
        KNOWN,
      ),
    ).toEqual({});
  });

  it("drops a message the catalog does not have", () => {
    expect(
      messageCorrection(params("tab=catalog&message=not-in-catalog"), KNOWN),
    ).toEqual({ message: null });
  });

  it("waits to drop an unknown message until the catalog has loaded", () => {
    expect(
      messageCorrection(params("tab=catalog&message=not-in-catalog"), null),
    ).toEqual({});
  });

  it("drops an empty message at once", () => {
    expect(messageCorrection(params("tab=catalog&message="), null)).toEqual({
      message: null,
    });
    expect(messageCorrection(params("tab=catalog"), KNOWN)).toEqual({});
  });

  it("patches the current address so the route tab survives", () => {
    window.history.replaceState(null, "", "/notifications?tab=catalog&kept=1");
    expect(messageHref("cashback.tracked")).toBe(
      "/notifications?tab=catalog&kept=1&message=cashback.tracked",
    );
    expect(messageHref(null)).toBe("/notifications?tab=catalog&kept=1");
  });
});
