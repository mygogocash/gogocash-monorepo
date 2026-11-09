import { describe, expect, it } from "vitest";

import {
  contactShapedQueryValues,
  looksLikeEmailOrPhone,
} from "@/lib/addressBarContact";

describe("looksLikeEmailOrPhone", () => {
  it.each([
    ["an email", "nok.s@example.com"],
    ["a plus-tagged email", "somchai+th@example.com"],
    ["a phone with spaces", "+66 81 234 5678"],
    ["a national phone", "0812345678"],
    ["a dashed phone", "081-234-5678"],
  ])("names %s as contact-shaped", (_label, value) => {
    expect(looksLikeEmailOrPhone(value)).toBe(true);
  });

  it.each([
    ["a 24-hex member id", "66f1c2a9e4b07d3a1c5e8f20"],
    ["a tap id", "t_66f1c2a9e4b07d3a1c5e8f40"],
    ["a short digit run", "5001"],
    ["a name", "Somchai Jaidee"],
    ["an order number", "LZD-555"],
    ["empty", "   "],
  ])("leaves %s alone", (_label, value) => {
    expect(looksLikeEmailOrPhone(value)).toBe(false);
  });
});

describe("contactShapedQueryValues", () => {
  it("flags the pre-#5887 Members and MyCashback address leftovers", () => {
    expect(
      contactShapedQueryValues("/users?search=nok.s%40example.com"),
    ).toEqual(["nok.s@example.com"]);
    expect(
      contactShapedQueryValues("/users/mycashback?search=0812345678"),
    ).toEqual(["0812345678"]);
    expect(
      contactShapedQueryValues("/ops-search?q=somchai%2Bth%40example.com"),
    ).toEqual(["somchai+th@example.com"]);
  });

  it("accepts an exact ID in ?search= / ?q=, and a parked ?ref=", () => {
    expect(
      contactShapedQueryValues("/users?search=66f1c2a9e4b07d3a1c5e8f20"),
    ).toEqual([]);
    expect(
      contactShapedQueryValues("/ops-search?q=t_66f1c2a9e4b07d3a1c5e8f40"),
    ).toEqual([]);
    expect(
      contactShapedQueryValues("/users?ref=0123456789abcdef"),
    ).toEqual([]);
  });

  it("flags a withdraw link that put the member's email in ?name=", () => {
    expect(
      contactShapedQueryValues(
        "/withdraw/66f1c2a9e4b07d3a1c5e8f20?from=users&name=nok.s%40example.com",
      ),
    ).toEqual(["nok.s@example.com"]);
  });
});
