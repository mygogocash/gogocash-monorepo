import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The Postgres URL rules in parsePgUrl (src/config.ts) are a deliberate copy
// of verifiedPgUrlFromEnv in apps/migration-compare/src/sql/pg-url.ts (#3024):
// the two workspaces never import each other, and a shared package is a later
// refactor. This test reads the compare's file as text, never as a module, and
// fails when a constant the rules depend on, or the order of the checks,
// differs between the copies, so a change to one of those constants or to the
// check order must be made in both. It compares those parts only, not every
// line of the two functions, so a review of both copies is still needed for
// any other change. ci.yml and pre-push run this suite when either file
// changes. The bridge's own rules (a single host, an explicit database) are
// not part of the copy and are not compared.
const BRIDGE = new URL("../src/config.ts", import.meta.url);
const COMPARE = new URL("../../migration-compare/src/sql/pg-url.ts", import.meta.url);

/** [constant in src/config.ts, constant in pg-url.ts]: the initialisers must be identical. */
const CONSTANTS: readonly (readonly [string, string])[] = [
  ["PG_SHAPE", "PG_SHAPE"],
  ["PG_PARAMETERS", "PG_PARAMETERS"],
  ["PG_FILE_PARAMETERS", "FILE_PARAMETERS"],
  ["SPACE_OR_CONTROL", "SPACE_OR_CONTROL"],
  ["MALFORMED_ESCAPE", "MALFORMED_ESCAPE"],
  ["NODE_TLS_SWITCH", "NODE_TLS_SWITCH"],
];

/**
 * The shared checks, in the order both copies must run them. Local variable
 * names differ between the copies, so they are matched as \w+.
 */
const CHECKS: readonly RegExp[] = [
  /\bPG_SHAPE\.exec\(url\)/g,
  /\bSPACE_OR_CONTROL\.test\(url\) \|\| MALFORMED_ESCAPE\.test\(url\)/g,
  /\.slice\(1\)\.split\("&"\)/g,
  /!PG_PARAMETERS\.has\(\w+\)/g,
  /if \(\w+\.has\(\w+\)\) throw /g,
  /\.get\("sslmode"\) !== "verify-full"/g,
  /if \(!\w*FILE_PARAMETERS\.has\(\w+\)\) continue;/g,
  /new URLSearchParams\(`v=\$\{rawValue\}`\)\.get\("v"\)/g,
  /!isAbsolute\(path\)/g,
  /\benv\[NODE_TLS_SWITCH\] === "0"/g,
];

/** The initialiser of the top-level `const <name> = ...;` in `source`. */
function constant(source: string, name: string, file: string): string {
  const matches = [...source.matchAll(new RegExp(`^const ${name} = (.+);$`, "gm"))];
  assert.equal(matches.length, 1, `${file} must declare ${name} exactly once, on one line`);
  return matches[0]![1]!;
}

/** The text of the function that starts with `signature`, up to its closing brace. */
function functionBody(source: string, signature: string, file: string): string {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `${file} must define ${signature.trim()}`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${file}: ${signature.trim()} has no closing brace at column 0`);
  return source.slice(start, end);
}

/** The offset of each check in `body`; each must appear exactly once. */
function checkOffsets(body: string, file: string): number[] {
  return CHECKS.map((check) => {
    const matches = [...body.matchAll(check)];
    assert.equal(matches.length, 1, `${file} must run ${check.source} exactly once`);
    return matches[0]!.index;
  });
}

test("the Postgres URL constants match apps/migration-compare/src/sql/pg-url.ts exactly", () => {
  const bridge = readFileSync(BRIDGE, "utf8");
  const compare = readFileSync(COMPARE, "utf8");
  for (const [bridgeName, compareName] of CONSTANTS) {
    assert.equal(
      constant(bridge, bridgeName, "src/config.ts"),
      constant(compare, compareName, "pg-url.ts"),
      `${bridgeName} drifted from ${compareName} in apps/migration-compare/src/sql/pg-url.ts; change both copies together`,
    );
  }
});

test("parsePgUrl runs the shared checks in the same order as verifiedPgUrlFromEnv", () => {
  const bridge = functionBody(readFileSync(BRIDGE, "utf8"), "\nfunction parsePgUrl(", "src/config.ts");
  const compare = functionBody(readFileSync(COMPARE, "utf8"), "\nexport function verifiedPgUrlFromEnv(", "pg-url.ts");
  for (const [file, offsets] of [
    ["src/config.ts", checkOffsets(bridge, "src/config.ts")],
    ["pg-url.ts", checkOffsets(compare, "pg-url.ts")],
  ] as const) {
    for (let i = 1; i < offsets.length; i += 1) {
      assert.ok(
        offsets[i - 1]! < offsets[i]!,
        `${file} runs ${CHECKS[i]!.source} before ${CHECKS[i - 1]!.source}; both copies keep the same order`,
      );
    }
  }
});
