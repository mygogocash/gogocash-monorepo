import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// Plan section 0.1 bans these in transforms and comparators. The scan is
// textual, so src/ comments must not name them either.

interface Hit {
  readonly file: string;
  readonly rule: string;
}

const EVERYWHERE: readonly [string, RegExp][] = [
  // Any use of JSON except JSON.parse: aliasing or destructuring JSON is how
  // stringify would slip past a call-shaped pattern.
  [
    "JSON.stringify",
    /\bJSON\b(?!\s*(?:\?\.|\.)\s*parse\b|\s*(?:\?\.)?\s*\[\s*['"`]parse['"`]\s*\])/,
  ],
  ["stableValue", /\bstableValue\b/],
  ["checksumRows", /\bchecksumRows\b/],
  ["bsonDocumentChecksum", /\bbsonDocumentChecksum\b/],
  // EJSON is relaxed unless told otherwise, so only `relaxed: false` passes.
  ["relaxed EJSON", /\brelaxed\s*:\s*true\b/],
  // Destructuring or aliasing EJSON, or indexing it, hides the call's options.
  [
    "relaxed EJSON",
    /=\s*EJSON\b(?!\s*\.)|\bEJSON\s*(?:\?\.)?\s*\[|\bEJSON\s+as\b/,
  ],
];

// The relation itself reads bytes only: no parser, no decoder. Other src/
// modules (an archive reader, canonical EJSON writers) may need both.
const RELATION_FILES = new Set(["bson-walk.ts", "equivalence.ts"]);
const RELATION_ONLY: readonly [string, RegExp][] = [
  ["relation file imports bson or mongodb", /['"](?:bson|mongodb)['"]/],
  ["relation file decodes", /\bTextDecoder\b|\bdeserialize\s*\(/],
  // A sibling module could decode on the relation's behalf.
  [
    "relation file imports outside bson-walk",
    /['"]\.\.?\/(?!bson-walk(?:\.ts)?['"])[^'"]*['"]/,
  ],
];

const EJSON_CALL =
  /\bEJSON\s*\??\.\s*(?:stringify|serialize|parse|deserialize)\s*\(/g;
const RELAXED_FALSE = /\brelaxed\s*:\s*false\b/;

/** The argument text of the call whose '(' sits at `open`, or null if unclosed. */
function callArguments(text: string, open: number): string | null {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

function scanSource(text: string, file: string): string[] {
  const rules = RELATION_FILES.has(file)
    ? [...EVERYWHERE, ...RELATION_ONLY]
    : EVERYWHERE;
  const hits = rules
    .filter(([, pattern]) => pattern.test(text))
    .map(([rule]) => rule);
  for (const call of text.matchAll(EJSON_CALL)) {
    const args = callArguments(text, call.index + call[0].length - 1);
    if (args === null || !RELAXED_FALSE.test(args)) hits.push("relaxed EJSON");
  }
  return [...new Set(hits)];
}

const TYPESCRIPT = /\.[cm]?tsx?$/;

function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return allFiles(path);
    return entry.isFile() ? [path] : [];
  });
}

function scanDirectory(dir: string): { files: number; hits: Hit[] } {
  const files = allFiles(dir);
  const hits = files.flatMap((path) => {
    const file = relative(dir, path);
    // tsc and the bundler compile .tsx/.mts/.cts too; anything else is never scanned.
    if (!TYPESCRIPT.test(file)) {
      return [{ file, rule: "non-TypeScript file in src" }];
    }
    return scanSource(readFileSync(path, "utf8"), file).map((rule) => ({
      file,
      rule,
    }));
  });
  return { files: files.length, hits };
}

const SRC = fileURLToPath(new URL("../src", import.meta.url));

describe("banned-API scanner", () => {
  const planted = mkdtempSync(join(tmpdir(), "data-model-banned-"));
  afterAll(() => rmSync(planted, { recursive: true, force: true }));

  const PLANTED: readonly [string, string, string][] = [
    ["json.ts", "export const s = JSON.stringify(doc);", "JSON.stringify"],
    [
      "json-spaced.ts",
      "export const s = JSON . stringify(doc);",
      "JSON.stringify",
    ],
    [
      "json-computed.ts",
      "export const s = JSON['stringify'](doc);",
      "JSON.stringify",
    ],
    ["stable.ts", "export const v = stableValue(doc);", "stableValue"],
    ["rows.ts", "export const c = checksumRows(rows);", "checksumRows"],
    [
      "bson-sum.ts",
      "export const c = bsonDocumentChecksum(doc);",
      "bsonDocumentChecksum",
    ],
    [
      "ejson-default.ts",
      "export const s = EJSON.stringify(doc);",
      "relaxed EJSON",
    ],
    ["ejson-parse.ts", "export const d = EJSON.parse(text);", "relaxed EJSON"],
    [
      "ejson-relaxed.ts",
      "export const s = EJSON.serialize(doc, { relaxed: true });",
      "relaxed EJSON",
    ],
    [
      "ejson-options.ts",
      "export const d = EJSON.deserialize(doc, options);",
      "relaxed EJSON",
    ],
    [
      "ejson-alias.ts",
      "const { stringify } = EJSON;\nexport const s = stringify(doc);",
      "relaxed EJSON",
    ],
    [
      "ejson-computed.ts",
      "export const s = EJSON['stringify'](doc);",
      "relaxed EJSON",
    ],
    [
      "relaxed-true.ts",
      "export const options = { relaxed: true };",
      "relaxed EJSON",
    ],
    [
      "ejson-as.ts",
      "import { EJSON as E } from 'bson';\nexport const s = E.stringify(doc);",
      "relaxed EJSON",
    ],
    [
      "ejson-optional.ts",
      "export const s = EJSON?.stringify(doc);",
      "relaxed EJSON",
    ],
    [
      "json-alias.ts",
      "const J = JSON;\nexport const s = J.stringify(doc);",
      "JSON.stringify",
    ],
    [
      "json-destructure.ts",
      "const { stringify } = JSON;\nexport const s = stringify(doc);",
      "JSON.stringify",
    ],
    [
      "json-optional.ts",
      "export const s = JSON?.stringify(doc);",
      "JSON.stringify",
    ],
    ["helper.tsx", "export const s = JSON.stringify(doc);", "JSON.stringify"],
    ["helper.mts", "export const s = JSON.stringify(doc);", "JSON.stringify"],
    [
      "equivalence.ts",
      "import { decode } from './decode';",
      "relation file imports outside bson-walk",
    ],
    [
      "nested/deep.ts",
      "export const s = JSON.stringify(doc);",
      "JSON.stringify",
    ],
    [
      "bson-walk.ts",
      "import { deserialize } from 'bson';",
      "relation file imports bson or mongodb",
    ],
    [
      "equivalence.ts",
      "const text = new TextDecoder().decode(bytes);",
      "relation file decodes",
    ],
    [
      "equivalence.ts",
      "export const d = BSON.deserialize(bytes);",
      "relation file decodes",
    ],
  ];

  it.each(PLANTED)("flags %s", (file, text, rule) => {
    expect(scanSource(text, file)).toContain(rule);
  });

  it("flags every planted token when scanning a directory", () => {
    const dirs = PLANTED.map(([file, text], index) => {
      const dir = join(planted, String(index));
      mkdirSync(join(dir, "nested"), { recursive: true });
      writeFileSync(join(dir, file), text);
      return dir;
    });
    PLANTED.forEach(([file, , rule], index) => {
      expect(scanDirectory(dirs[index]!).hits).toContainEqual({ file, rule });
    });
  });

  it("allows canonical EJSON, and parsers outside the relation files", () => {
    for (const text of [
      "export const s = EJSON.stringify(doc, undefined, undefined, { relaxed: false });",
      "export const d = EJSON.parse(text, { relaxed: false });",
      "export const d = EJSON.serialize(doc, { relaxed : false });",
      "export const d = BSON.deserialize(bytes, { promoteValues: false });",
      "import { EJSON } from 'bson';",
      "export const n = stableValues + checksumRowsCount;",
      "export const p = JSON['parse'](text);",
      "export const p = JSON.parse(text);",
      "export const p = JSON?.parse(text);",
    ]) {
      expect(scanSource(text, "archive/reader.ts")).toEqual([]);
    }
    for (const text of [
      "import { walkDocument } from './bson-walk';",
      'import type { BsonElement } from "./bson-walk";',
    ]) {
      expect(scanSource(text, "equivalence.ts")).toEqual([]);
    }
  });

  it("flags a src/ file that is not TypeScript, so the scan cannot be skipped", () => {
    const dir = join(planted, "non-ts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "helper.js"), "export const s = 1;");
    expect(scanDirectory(dir).hits).toContainEqual({
      file: "helper.js",
      rule: "non-TypeScript file in src",
    });
  });
});

describe("src/", () => {
  it("uses none of the banned APIs", () => {
    const { files, hits } = scanDirectory(SRC);
    // Not vacuous: bson-walk.ts, equivalence.ts and index.ts at least.
    expect(files).toBeGreaterThanOrEqual(3);
    expect(hits).toEqual([]);
  });
});
