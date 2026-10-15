import { describe, expect, it } from "vitest";

import { parseQsBody } from "../../src/http/qs-parse.ts";
import { canonical, nestQsParse } from "./nest-body-oracle.ts";

// parseQsBody (W1 S4, design §3.5) against qs 6.16.0, the copy body-parser
// resolves, called with body-parser's own options. A difference here is a
// difference in the parsed body Nest hands to its handlers, so every result is
// compared canonically, with prototypes and holes, and a thrown RangeError must
// be thrown where qs throws it.

type Result = { readonly value: ReturnType<typeof canonical> } | { readonly throws: string };

/** The canonical value of `read`, or the name of the error it throws. */
function run(read: () => unknown): Result {
  try {
    return { value: canonical(read()) };
  } catch (error) {
    return { throws: (error as Error).name };
  }
}

const CORPUS: readonly string[] = [
  "__proto__[x]=1",
  "__proto__=1",
  "a[__proto__]=3",
  "constructor[prototype][p]=1",
  "toString=2",
  "hasOwnProperty=1",
  `a${"[b]".repeat(32)}=1`,
  `a${"[b]".repeat(33)}=1`,
  "a[[]b=1",
  "a]=1",
  "a[]=1&a[]=2",
  "a[1]=y&a[0]=x",
  "a[100]=x",
  "a[101]=x",
  "a[]=1&a=2",
  "a[b]=1&a=2",
  "a=1&a[b]=2",
  "a=1&a=2&a=3",
  "%5Ba%5D=1",
  "%5ba%5d=1",
  "a+b=c+d",
  "a=%E0%A4%A",
  "=",
  "&&",
  "a",
  "a=",
  "=b",
  "a]=b=c",
  "a=%E9",
  "a=%u00E9",
  "a[0][0][0]=x&a[0][0][1]=y&a[1]=z",
  "a[]=&a[]=",
];

const SEEDED_ALPHABET = ["a", " ", "b", "[", "]", "=", "&", "%", "5", "B", "D", "0", "1", "+", "_", "p", "r", "o", "t", ".", "E", "9"];

/** A seeded string of the given length, over the characters the corpus is made of. */
function seededStrings(seed: number, count: number): string[] {
  let state = seed >>> 0;
  const random = (): number => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const strings: string[] = [];
  for (let n = 0; n < count; n++) {
    let text = "";
    const length = Math.floor(random() * 24);
    for (let i = 0; i < length; i++) text += SEEDED_ALPHABET[Math.floor(random() * SEEDED_ALPHABET.length)];
    strings.push(text);
  }
  return strings;
}

/** body-parser's arrayLimit: max(100, the parameter count), where the count is one more than the '&' count. */
const arrayLimitFor = (text: string): number => Math.max(100, text.split("&").length);

const OBJECT_PROTOTYPE_KEYS = (): string[] => Object.getOwnPropertyNames(Object.prototype).sort();

describe("parseQsBody: the corpus against qs 6.16.0", () => {
  for (const charset of ["utf-8", "iso-8859-1"] as const) {
    for (const arrayLimit of [1, 2, 100, 101]) {
      it(`matches qs on every corpus string as ${charset}, at arrayLimit ${arrayLimit}`, () => {
        for (const text of CORPUS) {
          expect(run(() => parseQsBody(text, { charset, arrayLimit })), `${JSON.stringify(text)}`).toEqual(
            run(() => nestQsParse(text, charset, arrayLimit)),
          );
        }
      });
    }
  }

  it("throws a RangeError at a depth of 33 and parses one of 32, as qs does", () => {
    expect(() => parseQsBody(`a${"[b]".repeat(33)}=1`, { charset: "utf-8", arrayLimit: 100 })).toThrow(RangeError);
    expect(run(() => parseQsBody(`a${"[b]".repeat(32)}=1`, { charset: "utf-8", arrayLimit: 100 }))).toHaveProperty("value");
  });

  it("never sets Object.prototype through a __proto__ key", () => {
    const before = OBJECT_PROTOTYPE_KEYS();
    parseQsBody("__proto__[x]=1&a[__proto__][y]=2&__proto__=3", { charset: "utf-8", arrayLimit: 100 });
    expect(OBJECT_PROTOTYPE_KEYS()).toEqual(before);
  });
});

describe("parseQsBody: seeded strings against qs 6.16.0", () => {
  it("matches qs on 5,000 seeded strings, at body-parser's arrayLimit", () => {
    const before = OBJECT_PROTOTYPE_KEYS();
    for (const text of seededStrings(0x51, 5000)) {
      const arrayLimit = arrayLimitFor(text);
      expect(run(() => parseQsBody(text, { charset: "utf-8", arrayLimit })), JSON.stringify(text)).toEqual(
        run(() => nestQsParse(text, "utf-8", arrayLimit)),
      );
    }
    expect(OBJECT_PROTOTYPE_KEYS()).toEqual(before);
  });

  it("matches qs on 1,000 seeded strings as iso-8859-1, at a small arrayLimit that forces overflow", () => {
    for (const text of seededStrings(0x1517, 1000)) {
      expect(run(() => parseQsBody(text, { charset: "iso-8859-1", arrayLimit: 2 })), JSON.stringify(text)).toEqual(
        run(() => nestQsParse(text, "iso-8859-1", 2)),
      );
    }
  });
});
