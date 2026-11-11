// @vitest-environment happy-dom
/**
 * The shapes the masked screenshot covers without a `data-personal` mark
 * (#5710 E4, review of #6098: F1 to F3 and H3). Each case is a value an admin
 * page can show; the controls are words, prices, dates and icon paths that
 * must stay drawn, so a shape that grows too wide fails here too.
 */
import { describe, expect, it } from "vitest";

import { formatPhoneDisplay } from "@/utils/helper";

import {
  containsPersonalShape,
  isIdCopy,
  personalRanges,
} from "./maskedCaptureShapes";

/** The covered parts of `text`, joined: what a reader of the picture would not see. */
function covered(text: string, place: "text" | "markup" = "text"): string {
  const hidden = Array.from({ length: text.length }, () => false);
  for (const [from, to] of personalRanges(text, place)) {
    for (let i = from; i < to; i += 1) hidden[i] = true;
  }
  return text
    .split("")
    .map((char, i) => (hidden[i] ? char : " "))
    .join("")
    .trim();
}

describe("personalRanges in drawn text", () => {
  it.each([
    ["an email", "ops@gogocash.co"],
    ["an email cut short on screen", "somchai@gogo…"],
    ["a Thai mobile", "081-234-5678"],
    ["a Thai mobile with no separators", "0812345678"],
    ["a number with its country code", "+66 81 234 5678"],
    ["a US number", "+1 415 555 0134"],
    ["an ObjectId", "66f1c2a9e4b07d3a1c5e8f20"],
    ["a UUID in capitals", "0B1F4D1E-6F0A-4A63-9A48-3F1D2C9A7B10"],
    ["a long id", "1234567890120001"],
    ["an IdCopy code", "AGD-90031275"],
    ["a Thai national id with dashes", "1-2345-67890-12-3"],
    ["a Thai national id with spaces", "1 2345 67890 12 3"],
    ["a Thai national id with no separators", "1234567890123"],
    ["a bank account with dashes", "123-4-56789-0"],
    ["a bank account with no separators", "1234567890"],
    ["a landline", "02-123-4567"],
    ["a phone written without its plus", "66812345678"],
    ["an IP address", "203.0.113.7"],
    ["a wallet address", "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV"],
  ])("covers %s whole", (_kind, value) => {
    expect(covered(`Seen: ${value}.`)).toBe(value.replace(/…$/, ""));
  });

  it("covers a phone the way the admin's own formatter writes it", () => {
    // `formatPhoneDisplay` is what the MyCashback pages show. The value is the
    // formatter's, not a literal, so a change to its output is judged here.
    for (const raw of ["+66812345678", "+14155550134", "0812345678"]) {
      const shown = formatPhoneDisplay(raw);
      expect(shown).not.toBe("");
      expect(covered(`Phone ${shown} saved`)).toBe(shown);
    }
  });

  it.each([
    ["words", "Order paid to Shopee"],
    ["a price", "฿12,345,678.90 paid"],
    ["a date in words and in ISO form", "11 Nov 2026 (2026-11-11)"],
    ["a date and a time", "2026-11-11 16:39:05"],
    ["a date with slashes and a time", "10/11/2026 09:15"],
    ["a count", "Rows 1–25 of 1,234"],
    ["a version and a build", "v1.0.13 build 37e5a262fa"],
    ["a page number", "Page 1 of 10"],
  ])("leaves %s drawn", (_kind, text) => {
    expect(personalRanges(text)).toEqual([]);
    expect(containsPersonalShape(text)).toBe(false);
  });
});

describe("personalRanges in an icon's markup", () => {
  it("still finds an email, a phone or an id in an attribute", () => {
    expect(covered('<circle title="lee@gogocash.co" r="1"/>', "markup")).toBe(
      "lee@gogocash.co",
    );
    expect(
      containsPersonalShape('<g aria-label="+66 81 234 5678"></g>', "markup"),
    ).toBe(true);
    expect(
      containsPersonalShape('<g id="66f1c2a9e4b07d3a1c5e8f20"></g>', "markup"),
    ).toBe(true);
  });

  it("does not read an icon's path data as a bank account or an IP address", () => {
    for (const markup of [
      '<svg><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z"/></svg>',
      '<svg viewBox="0 0 24 24"><path d="M3 7 9 11 2 4 6 8 10 12"/></svg>',
      '<svg><path d="M1.5.5.5.5l3 3"/></svg>',
    ]) {
      expect(containsPersonalShape(markup, "markup")).toBe(false);
    }
  });
});

describe("isIdCopy", () => {
  it("is the mono id span in either size, and nothing else", () => {
    const span = (className: string) => {
      const el = document.createElement("span");
      el.className = className;
      return el;
    };
    expect(isIdCopy(span("font-ggc-mono text-ggc-id"))).toBe(true);
    expect(isIdCopy(span("font-ggc-mono text-ggc-id-body"))).toBe(true);
    expect(isIdCopy(span("font-ggc-mono"))).toBe(false);
    expect(isIdCopy(span("text-ggc-id"))).toBe(false);
  });
});
