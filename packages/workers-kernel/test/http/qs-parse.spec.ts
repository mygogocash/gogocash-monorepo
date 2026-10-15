import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
  "a[99][99]=x&a[99][0]=y&a[0][99]=z",
  "a[99]=x&a[0]=y&a[]=z",
  "a[99]=x&a[99]=y&a=scalar",
  "a[99]=x&a[key]=y&a[0]=z",
  "a[key]=x&a[99]=y&a[0]=z",
  "a[99][key]=x&a[99][0]=y&a[99][]=z",
  "a[]=x&a[99]=y&a[0]=z",
  "a[99]=x&a[0][key]=y&a[0][0]=z",
  "a[constructor][prototype]=x&a[99]=y&a[__proto__]=z",
  "a[999][999]=x&a[0][999]=y&a[999][0]=z&a[]=tail",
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
    for (const arrayLimit of [1, 2, 100, 101, 1000]) {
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

  it("compacts sparse indices in numeric order at each level", () => {
    expect(parseQsBody("a[99][99]=x&a[0][1]=y", { charset: "utf-8", arrayLimit: 100 })).toEqual({ a: [["y"], ["x"]] });
    expect(parseQsBody("a[99]=x&a[99]=y", { charset: "utf-8", arrayLimit: 100 })).toEqual({ a: [["x", "y"]] });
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

  it("matches qs on 2,000 forms with nested sparse indices, collisions and prototype keys", () => {
    const before = OBJECT_PROTOTYPE_KEYS();
    let state = 0x9a51;
    const random = (limit: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 4294967296) * limit);
    };
    const parents = ["a", "b", "constructor", "__proto__", "toString"];
    const segments = ["", "0", "1", "99", "100", "101", "999", "x", "constructor", "prototype", "__proto__"];
    for (let iteration = 0; iteration < 2000; iteration++) {
      const pairs: string[] = [];
      const count = 2 + random(11);
      for (let pair = 0; pair < count; pair++) {
        let key = parents[random(parents.length)]!;
        const depth = random(6);
        for (let level = 0; level < depth; level++) key += `[${segments[random(segments.length)]}]`;
        pairs.push(`${key}=${random(3) === 0 ? "" : pair}`);
      }
      const text = pairs.join("&");
      const arrayLimit = [1, 2, 100, 1000][random(4)]!;
      for (const charset of ["utf-8", "iso-8859-1"] as const) {
        expect(run(() => parseQsBody(text, { charset, arrayLimit })), text).toEqual(run(() => nestQsParse(text, charset, arrayLimit)));
      }
    }
    expect(OBJECT_PROTOTYPE_KEYS()).toEqual(before);
  });
});

describe("readNestBody: sparse form resource bound", () => {
  // This fails if sparse indices allocate their holes before compaction: the
  // valid 166,889-byte body used over 380 MiB with the original port. The child
  // parses through the public body reader and validates every compacted leaf;
  // it deliberately does not run the equally amplifying upstream qs on this input.
  it("parses 1000 deeply nested sparse keys inside a 96 MiB heap", () => {
    const child = spawnSync(process.execPath, ["--max-old-space-size=96", fileURLToPath(new URL("../support/qs-resource-probe.mjs", import.meta.url))], {
      encoding: "utf8",
      timeout: 20_000,
      maxBuffer: 64 * 1024,
    });
    expect({ status: child.status, signal: child.signal, error: child.error?.message }, child.stderr.slice(0, 300)).toEqual({
      status: 0,
      signal: null,
      error: undefined,
    });
    expect(JSON.parse(child.stdout)).toMatchObject({ bytes: 166_889, keys: 1000, depth: 32 });
  }, 30_000);
});
