// The value-free reporter (#3029, plan §14.1): a census record may carry only
// namespaces, normalised path segments, BSON type names, declared labels,
// non-negative integer counts and HMAC ids. Everything else throws, and the
// error names the location, never the offending value.
import assert from "node:assert/strict";
import test from "node:test";

import {
  BASE_VOCABULARY,
  ValueFreeError,
  assertValueFree,
  renderReport,
} from "../lib/reporter.mjs";

const HMAC = `hmac:${"ab".repeat(32)}`;
const FIXTURE_EMAIL = "canary.person@example.invalid";

function cleanRecord() {
  return {
    schema: "migration-census/v1",
    namespaces: [
      {
        ns: "gogocash.users",
        documents: 5,
        paths: [
          {
            path: ["profile", "*", "<key:email>", "<map>"],
            types: { string: 3, objectId: 1 },
            presence: { missing: 2, null: 1, value: 3 },
          },
        ],
        ids: [HMAC],
      },
    ],
  };
}

function rejects(record, code, options) {
  assert.throws(
    () => assertValueFree(record, options),
    (error) => {
      assert.ok(error instanceof ValueFreeError, "a ValueFreeError");
      assert.equal(error.code, code);
      return true;
    },
  );
}

test("a record of namespace, path, BSON types, counts and HMAC ids passes", () => {
  assert.doesNotThrow(() => assertValueFree(cleanRecord()));
  // An undeclared name of a contracted collection, and the root level's
  // empty path, as the edge census reports a top-level collision.
  const undeclared = cleanRecord();
  undeclared.namespaces[0].paths[0].path = ["<key:undeclared>", "<map>"];
  undeclared.namespaces[0].paths.push({ path: [], types: {} });
  assert.doesNotThrow(() => assertValueFree(undeclared));
});

test("a fixture email as a leaf throws, and the error never repeats it", () => {
  const record = cleanRecord();
  record.namespaces[0].paths[0].example = FIXTURE_EMAIL;
  assert.throws(
    () => assertValueFree(record),
    (error) => {
      assert.ok(error instanceof ValueFreeError);
      assert.ok(!error.message.includes(FIXTURE_EMAIL));
      assert.ok(!String(error.stack).includes(FIXTURE_EMAIL));
      return true;
    },
  );
  // As a value under a known key, too.
  const asLabel = cleanRecord();
  asLabel.namespaces[0].paths[0].types = { [FIXTURE_EMAIL]: 1 };
  rejects(asLabel, "key");
  const asString = cleanRecord();
  asString.schema = FIXTURE_EMAIL;
  rejects(asString, "string");
});

test("a value-like path segment throws: the walker should have normalised it", () => {
  for (const segment of [
    FIXTURE_EMAIL,
    "cafe0000cafe0000cafe0000",
    "+66812345678",
    "123456789",
    "2026-10-02",
    "a1b2c3d4-0000-4000-8000-000000000001",
    "kX9qZ2mN7pL4",
    "<key:not-a-type>",
    "",
  ]) {
    const record = cleanRecord();
    record.namespaces[0].paths[0].path = ["profile", segment];
    rejects(record, "segment");
  }
});

test("only non-negative safe integers pass as numbers", () => {
  for (const value of [-1, 1.5, Number.NaN, Infinity, 2 ** 60]) {
    const record = cleanRecord();
    record.namespaces[0].documents = value;
    rejects(record, "number");
  }
});

test("booleans, null, bigints, bytes and dates throw", () => {
  for (const value of [true, null, 5n, new Uint8Array([1]), new Date(0)]) {
    const record = cleanRecord();
    record.namespaces[0].documents = value;
    rejects(record, "leaf");
  }
});

test("an unknown key or label throws unless a scan declared it", () => {
  const record = cleanRecord();
  record.namespaces[0].paths[0].money_bucket = "le_1e_7";
  rejects(record, "key");
  const vocabulary = new Set([...BASE_VOCABULARY, "money_bucket", "le_1e_7"]);
  assert.doesNotThrow(() => assertValueFree(record, { vocabulary }));
});

test("a namespace that is not a plain name throws", () => {
  for (const ns of ["gogocash.canary person", "nodot", "gogocash.a\u0000b", ""]) {
    const record = cleanRecord();
    record.namespaces[0].ns = ns;
    rejects(record, "namespace");
  }
});

test("an HMAC id must be the full hmac:<64 hex> shape", () => {
  for (const id of ["hmac:abc", `${"ab".repeat(32)}`, `hmac:${"AB".repeat(32)}`]) {
    const record = cleanRecord();
    record.namespaces[0].ids = [id];
    rejects(record, "string");
  }
});

test("the error location is built from validated keys and indices only", () => {
  const record = cleanRecord();
  record.namespaces[0].paths[0].types.string = FIXTURE_EMAIL;
  assert.throws(
    () => assertValueFree(record),
    (error) => {
      assert.equal(error.at, "$.namespaces[0].paths[0].types.string");
      return true;
    },
  );
});

test("renderReport checks the record and renders JSON and markdown", () => {
  const { json, markdown } = renderReport(cleanRecord());
  assert.deepEqual(JSON.parse(json), cleanRecord());
  assert.ok(json.endsWith("\n"));
  assert.match(markdown, /^# Migration census/m);
  assert.match(markdown, /gogocash\.users/);
  assert.match(markdown, /\| path \|/);
  assert.match(markdown, /`\/profile\/\*\/<key:email>\/<map>`/);

  const leaky = cleanRecord();
  leaky.namespaces[0].note = FIXTURE_EMAIL;
  assert.throws(() => renderReport(leaky), ValueFreeError);
});
