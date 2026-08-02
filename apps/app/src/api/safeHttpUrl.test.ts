import { describe, expect, it } from "vitest";

import { safeHttpUrl } from "./safeHttpUrl";

describe("safeHttpUrl", () => {
  it("given an https url > returns it", () => {
    expect(safeHttpUrl("https://shopee.co.th/x")).toBe("https://shopee.co.th/x");
  });

  it("given an http url > returns it", () => {
    expect(safeHttpUrl("http://shopee.co.th/x")).toBe("http://shopee.co.th/x");
  });

  it("given surrounding whitespace > trims before validating", () => {
    expect(safeHttpUrl("  https://shopee.co.th/x  ")).toBe("https://shopee.co.th/x");
  });

  it("given an android intent url > rejects it", () => {
    expect(safeHttpUrl("intent://evil#Intent;scheme=http;end")).toBeNull();
  });

  it("given a javascript url > rejects it", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
  });

  it("given a url with embedded credentials > rejects it", () => {
    expect(safeHttpUrl("https://user:pw@shopee.co.th/x")).toBeNull();
  });

  it("given a relative path > rejects it", () => {
    expect(safeHttpUrl("/relative/path")).toBeNull();
  });

  it("given empty or non-string input > rejects it", () => {
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl("   ")).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(42)).toBeNull();
  });
});
