import { describe, expect, it } from "vitest";

import { BodyTypeError, mediaTypeMatches, parseContentType } from "../../src/http/content-type.ts";
import { nestContentType, nestTypeIs } from "./nest-body-oracle.ts";

// The Content-Type port (design S3, §3.3) against the copies body-parser
// resolves: content-type 2.0.0's parse and type-is 2.1.0's typeis. A
// difference here is a difference in which body Nest parses.

const LISTED: readonly string[] = [
  "application/json",
  "application/json; charset=utf-8",
  "application/json;charset=UTF-8",
  'APPLICATION/JSON; CHARSET="utf-8"',
  "application/json;",
  "application/json; ",
  "application/json ; charset = utf-8",
  "application/json\t; charset=utf-8",
  "\tapplication/json\t",
  "application/json\u0000",
  ";",
  "; charset=utf-8",
  " ;",
  "",
  " ",
  "\t",
  "application/x-www-form-urlencoded; charset=iso-8859-1",
  "application/x-www-form-urlencoded",
  "text/plain",
  "text/json",
  "*/*",
  "*/json",
  "application/json, text/plain",
  "application/jsonx",
  "application/vnd.api+json",
  "application/json; __proto__=x",
  "application/json; __proto__=x; __proto__=y",
  "application/json; constructor=c; constructor=d",
  "application/json; hasOwnProperty=1",
  'application/json; charset="utf-8"; charset=latin1',
  'application/json; charset="utf-8',
  'application/json; charset="utf-8\\"x"',
  'application/json; x="a\\\\b"',
  'application/json; x=""',
  "application/json; x",
  "application/json; x=",
  "application/json; =x",
  "application/json; x=1;y=2",
  "application/json; charset=utf-8; ",
  "a/b; c=d",
  "a/b;c",
  "a b/c",
  "a/b/c",
  "a/b c",
  "application/json; charset=utf-8, text/plain",
  "application/json; charset=\"utf-8\" x",
  'application/json; charset="utf-8" ; x=1',
  "application/json; x=y; x=z",
  "application/json; X=Y",
  "application/json;;;;",
  "application/json; ;charset=utf-8",
  "application/json; charset=utf-8\"",
  "application/json; charset=\"\"",
  "application/json; charset=\"a;b\"",
  "application/json; charset=utf-8 ; ; x",
  "application/json\t;\tcharset\t=\tutf-8",
  "APPLICATION/x-WWW-form-URLENCODED",
  "application/x-www-form-urlencoded;charset=UTF-8",
  "+json",
  "/",
  "a/",
  "/b",
];

/** Seeded headers over the characters content-type's grammar cares about (design S3). */
function seededHeaders(seed: number, count: number): string[] {
  let state = seed >>> 0;
  const random = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const alphabet = [";", "=", '"', "\\", ",", " ", "/", "\t", "a", "A", "+", "*", "-", "`"];
  const headers: string[] = [];
  for (let n = 0; n < count; n++) {
    let header = random() < 0.5 ? "application/json" : "";
    const length = Math.floor(random() * 24);
    for (let i = 0; i < length; i++) header += alphabet[Math.floor(random() * alphabet.length)];
    headers.push(header);
  }
  return headers;
}

const SEEDED = seededHeaders(0x5eed, 500);

/** The parse result as a list, so a null-prototype object and an own `__proto__` key compare as plain data. */
function listed(parsed: { type: string; parameters: Record<string, string> }): { type: string; parameters: [string, string][] } {
  return { type: parsed.type, parameters: Object.keys(parsed.parameters).map((key) => [key, parsed.parameters[key] as string]) };
}

describe("parseContentType: content-type 2.0.0's parse", () => {
  it("matches content-type 2.0.0 on each listed header, parameters in order and the first value kept", () => {
    for (const header of LISTED) {
      expect(listed(parseContentType(header)), JSON.stringify(header)).toEqual(listed(nestContentType.parse(header)));
    }
  });

  it("matches content-type 2.0.0 on 500 seeded headers", () => {
    for (const header of SEEDED) {
      expect(listed(parseContentType(header)), JSON.stringify(header)).toEqual(listed(nestContentType.parse(header)));
    }
  });

  it("parses the type alone with parameters: false, and gives an empty null-prototype parameters object", () => {
    const parsed = parseContentType("Application/JSON; charset=utf-8", { parameters: false });
    expect(parsed.type).toBe("application/json");
    expect(Object.keys(parsed.parameters)).toEqual([]);
    expect(Object.getPrototypeOf(parsed.parameters)).toBeNull();
    expect(listed(parsed)).toEqual(listed(nestContentType.parse("Application/JSON; charset=utf-8", { parameters: false })));
  });

  it("keeps a __proto__ or constructor parameter as an own key, and never touches Object.prototype", () => {
    const parsed = parseContentType("x/y; __proto__=1; constructor=2");
    expect(Object.keys(parsed.parameters)).toEqual(["__proto__", "constructor"]);
    expect(Object.getPrototypeOf(parsed.parameters)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "x")).toBe(false);
  });
});

describe("mediaTypeMatches: type-is's typeis for the two body types", () => {
  const TYPES = ["application/json", "application/x-www-form-urlencoded"] as const;

  /** type-is's answer for one header: a boolean, or the name of the error it throws. */
  const typeIsAnswer = (header: string, type: string): boolean | "throws" => {
    try {
      return nestTypeIs.is(header, [type]) !== false;
    } catch {
      return "throws";
    }
  };

  /** Our answer for one header: a boolean, or "throws" when it throws BodyTypeError (and only then). */
  const portAnswer = (header: string | null, type: (typeof TYPES)[number]): boolean | "throws" => {
    try {
      return mediaTypeMatches(header, type);
    } catch (error) {
      expect(error).toBeInstanceOf(BodyTypeError);
      return "throws";
    }
  };

  it("agrees with type-is on each listed header, for both body types", () => {
    for (const header of LISTED) {
      for (const type of TYPES) {
        expect(portAnswer(header, type), `${JSON.stringify(header)} as ${type}`).toBe(typeIsAnswer(header, type));
      }
    }
  });

  it("agrees with type-is on 500 seeded headers, for both body types", () => {
    for (const header of SEEDED) {
      for (const type of TYPES) {
        expect(portAnswer(header, type), `${JSON.stringify(header)} as ${type}`).toBe(typeIsAnswer(header, type));
      }
    }
  });

  it("gives false for no header and for an empty header, which type-is never reads", () => {
    expect(mediaTypeMatches(null, "application/json")).toBe(false);
    expect(mediaTypeMatches("", "application/json")).toBe(false);
  });

  it("throws BodyTypeError where media-typer throws on an empty media type", () => {
    for (const header of [";", "; charset=utf-8", " ;"]) {
      expect(typeIsAnswer(header, "application/json")).toBe("throws");
      expect(() => mediaTypeMatches(header, "application/json")).toThrow(BodyTypeError);
    }
  });

  it("matches the body types exactly, case-insensitively, and not by prefix or wildcard", () => {
    expect(mediaTypeMatches("application/json;", "application/json")).toBe(true);
    expect(mediaTypeMatches("APPLICATION/JSON", "application/json")).toBe(true);
    expect(mediaTypeMatches("application/jsonx", "application/json")).toBe(false);
    expect(mediaTypeMatches("application/vnd.api+json", "application/json")).toBe(false);
    expect(mediaTypeMatches("text/json", "application/json")).toBe(false);
    expect(mediaTypeMatches("*/*", "application/json")).toBe(false);
    expect(mediaTypeMatches("application/json, text/plain", "application/json")).toBe(false);
  });
});
