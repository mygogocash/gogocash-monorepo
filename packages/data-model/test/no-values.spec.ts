import { Decimal128 } from "bson";
import { describe, expect, it } from "vitest";

import {
  BsonWalkError,
  equivalentV1,
  validateDocument,
  type EquivalenceOptionsV1,
} from "../src";
import {
  arr,
  ascii,
  binary,
  code,
  codeWithScope,
  date,
  dbPointer,
  decimal128,
  doc,
  double,
  int32,
  int64,
  objectId,
  patchInt32,
  regex,
  str,
  sub,
  symbol,
} from "./fixtures/raw-bson-writer";

// Planted in every string and binary payload below. A diff, or an error, that
// carries any of these has leaked a value.
const CANARY = "PAYLOAD";
const LEAKS = [
  CANARY,
  "5041594c4f4144", // the canary as hex
  "UEFZTE9BRA", // the canary as base64
  "9007199254740993",
  "424242.5",
  "1234567890123",
];
// Field names that are really values: an email, phone numbers, hex ids with
// and without a prefix, a UUID, a LINE user id, a Firebase-style uid, a nanoid
// and a Stripe-style id.
const VALUE_LIKE_NAMES = [
  "alice@example.test",
  "0812345678",
  "c0812345678",
  "5f1d7c3e9b1e8a0012345678",
  "user_5f1d7c3e9b1e8a0012345678",
  "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "U4af4980629aaaabbbbccccddddeeee00",
  "Xq3kP9vLmN2bR7tY8wZ1aB4cD5eF",
  "V1StGXR8_Z5jdHi6B-myT",
  "cus_NffrFeUfNV2Hib",
];
// Real GoGoCash schema names, which must still print as themselves.
const SCHEMA_NAMES = [
  "joinedStairSequenceBonusAt",
  "isRedirectedFromBrowser",
  "conflictedMyCashbackIds",
  "payout_correction_previous_account_number",
  "verified_phone_e164",
  "body_sha256",
  "mycashback_id",
  "dateOfBirth",
  "isReSeller",
];

const MONEY: EquivalenceOptionsV1 = { numericNormalizedPaths: ["amount"] };

const PAIRS: readonly [
  string,
  Uint8Array,
  Uint8Array,
  EquivalenceOptionsV1?,
][] = [
  ["string", doc(str("s", `${CANARY}-a`)), doc(str("s", `${CANARY}-b`))],
  ["missing string", doc(str("s", CANARY)), doc()],
  [
    "string vs binary",
    doc(str("s", CANARY)),
    doc(binary("s", 0, ascii(CANARY))),
  ],
  [
    "binary bytes",
    doc(binary("b", 0, ascii(CANARY))),
    doc(binary("b", 0, ascii(`${CANARY}!`))),
  ],
  [
    "binary subtype",
    doc(binary("b", 4, ascii(CANARY))),
    doc(binary("b", 0, ascii(CANARY))),
  ],
  ["symbol", doc(symbol("s", CANARY)), doc(symbol("s", `${CANARY}!`))],
  ["code", doc(code("c", CANARY)), doc(code("c", `${CANARY}!`))],
  [
    "code with scope",
    doc(codeWithScope("c", CANARY, doc(str("v", CANARY)))),
    doc(codeWithScope("c", CANARY, doc(str("v", `${CANARY}!`)))),
  ],
  [
    "regex pattern",
    doc(regex("r", CANARY, "i")),
    doc(regex("r", `${CANARY}S`, "i")),
  ],
  ["regex flags", doc(regex("r", CANARY, "i")), doc(regex("r", CANARY, "m"))],
  [
    "dbPointer",
    doc(dbPointer("p", `${CANARY}.c`, ascii("ABCDEFGHIJKL"))),
    doc(dbPointer("p", "x.c", ascii("ABCDEFGHIJKL"))),
  ],
  [
    "objectId",
    doc(objectId("_id", ascii(`${CANARY}12345`))),
    doc(objectId("_id", ascii(`${CANARY}54321`))),
  ],
  ["long", doc(int64("n", 9007199254740993n)), doc(int64("n", 1n))],
  [
    "long vs double",
    doc(int64("amount", 9007199254740993n)),
    doc(double("amount", 2 ** 53)),
    MONEY,
  ],
  ["double", doc(double("d", 424242.5)), doc(double("d", 424242.25))],
  [
    "double vs int",
    doc(double("amount", 424242.5)),
    doc(int32("amount", 424242)),
    MONEY,
  ],
  ["date", doc(date("at", 1234567890123n)), doc(date("at", 1234567890124n))],
  [
    "decimal128",
    doc(decimal128("m", Decimal128.fromString("424242.5").bytes)),
    doc(decimal128("m", Decimal128.fromString("424242.50").bytes)),
  ],
  [
    "array",
    doc(
      arr(
        "xs",
        (i) => str(i, CANARY),
        (i) => int64(i, 9007199254740993n),
      ),
    ),
    doc(arr("xs", (i) => str(i, `${CANARY}!`))),
  ],
  [
    "nested",
    doc(sub("o", str("s", CANARY))),
    doc(sub("o", int64("s", 9007199254740993n))),
  ],
  ...VALUE_LIKE_NAMES.map((name): [string, Uint8Array, Uint8Array] => [
    `value-like name ${name}`,
    doc(sub("byKey", int32(name, 1))),
    doc(sub("byKey", int32(name, 2))),
  ]),
];

const MALFORMED: readonly Uint8Array[] = [
  doc(str("s", CANARY)).subarray(0, 12),
  patchInt32(doc(str("s", CANARY)), 7, 90),
  patchInt32(doc(str(ascii("alice@example.test"), CANARY)), 0, 4),
];

describe("value-free output", () => {
  it.each(PAIRS)("a %s diff reports no value", (_label, a, b, options) => {
    const result = equivalentV1(a, b, options);
    expect(result.equal).toBe(false);
    const serialized = JSON.stringify(result);
    for (const leak of [...LEAKS, ...VALUE_LIKE_NAMES]) {
      expect(serialized.toLowerCase()).not.toContain(leak.toLowerCase());
    }
  });

  it("malformed input reports no value, in the result or in the walker error", () => {
    for (const bytes of MALFORMED) {
      const serialized = JSON.stringify(equivalentV1(bytes, bytes));
      let message = "";
      try {
        validateDocument(bytes);
      } catch (error) {
        expect(error).toBeInstanceOf(BsonWalkError);
        message = `${String(error)} ${JSON.stringify(error)}`;
      }
      expect(message).not.toBe("");
      for (const leak of [...LEAKS, ...VALUE_LIKE_NAMES]) {
        expect(serialized).not.toContain(leak);
        expect(message).not.toContain(leak);
      }
    }
  });

  it("renders a value-like name as its position, and keeps schema-like names", () => {
    expect(
      equivalentV1(doc(int32("0812345678", 1)), doc(int32("0812345678", 2)))
        .diffs,
    ).toEqual([{ path: "<key:0>", kind: "value", aType: "int", bType: "int" }]);
    expect(
      equivalentV1(
        doc(sub("byEmail", int32("ok", 1), int32("alice@example.test", 1))),
        doc(sub("byEmail", int32("ok", 1), int32("alice@example.test", 2))),
      ).diffs,
    ).toEqual([
      { path: "byEmail.<key:1>", kind: "value", aType: "int", bType: "int" },
    ]);
    // All-hex names of 16+ characters are ids even when they start with a
    // letter; names past 64 characters and non-ASCII names are never schema.
    for (const name of ["deadbeefdeadbeef", "z".repeat(65), [0xc3, 0xa9]]) {
      expect(
        equivalentV1(doc(int32(name, 1)), doc(int32(name, 2))).diffs[0]?.path,
      ).toBe("<key:0>");
    }
    for (const name of ["user_id", ...SCHEMA_NAMES]) {
      expect(
        equivalentV1(doc(int32(name, 1)), doc(int32(name, 2))).diffs[0]?.path,
      ).toBe(name);
    }
    expect(
      equivalentV1(doc(int32("$date", 1)), doc(int32("$date", 2))).diffs[0]
        ?.path,
    ).toBe("$date");
  });

  it("a missing value-like name reports the position on the side that holds it", () => {
    expect(
      equivalentV1(
        doc(int32("a", 1)),
        doc(int32("a", 1), int32("0812345678", 2)),
      ).diffs,
    ).toEqual([
      { path: "<key:1>", kind: "missing", aType: "missing", bType: "int" },
    ]);
  });
});
