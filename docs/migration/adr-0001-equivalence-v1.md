# ADR-0001: Equivalence relation v1 over raw BSON

- **Status:** Proposed. It becomes Accepted when the Founder signs relation v1
  (decision 6, #3036). The signature is recorded through the ledger once #3043
  lands. Finance co-signs R3 waivers; finance is the Founder unless an
  accountant is named.
- **Issue:** #3049, part of the Mongo to Neon zero-data-loss epic #3009.
- **Plan:** section 0.1 of the zero-loss migration plan (committed to this
  directory by #3048).
- **Code:** [`packages/data-model`](../../packages/data-model/src/index.ts).

## Context

Invariant I2 (field fidelity) is only as strong as the comparator that checks
it. D2, D3, the nightly compare, every flip verify and the reverse-mirror tests
all ask the same question: is this Postgres-derived document the Mongo document
we started from? One implementation answers it, and the Founder signs it.

Comparing parsed JavaScript objects cannot answer that question honestly:

- a parser folds Int32, Int64 and Double into one `number`, turns an
  out-of-range Date into an Invalid Date, and either throws on invalid UTF-8
  or replaces it with U+FFFD;
- an object cannot hold two fields with the same name, and key order depends
  on the parser;
- the existing checksum helpers in
  `apps/api/src/admin/missing-orders/missing-orders.migration.ts:109-167` sort
  keys, drop `undefined` and turn Dates into ISO strings. Reusing them would
  hide exactly the losses I2 exists to catch.

## Decision

`equivalentV1(a, b, options)` compares two raw BSON documents (`Uint8Array`)
without ever parsing them. Both are walked in stored order and compared element
by element.

### Rules

- **R1: presence is exact.** A missing field, `null`, `undefined`, `''`, `[]`
  and `{}` are all different.
- **R2: non-numeric types are exact.** The BSON type byte must match: ObjectId
  is not a string, a Date is not a string, a Timestamp is not a Date. A Binary
  must have the same subtype byte, and a regex the same flag bytes in the same
  order (`/a/sx` is not `/a/xs`).
- **R3: numeric subtypes compare by exact value only on normalized paths.**
  - On a path listed in `numericNormalizedPaths`, Int32, Int64 and Double
    compare by exact real value: Int32 5, Int64 5 and Double 5.0 are equal.
    Integers compare as BigInt, so Int64 2^53+1 is not Double 2^53. A Double
    that is NaN, infinite or fractional never equals an integer.
  - Everywhere else, Int32, Int64 and Double are different types.
  - Decimal128 is never normalized.
  - −0 is not +0, on any path, unless the path is listed in
    `negativeZeroWaivedPaths`.
  - NaN equals NaN, whatever its payload bits (see the decisions below).
- **R4: order.** Arrays are exact: length, order and the stored index keys.
  Key order counts at every level. `topLevelKeyOrderWaived` ignores key order
  in the root document only. Duplicate names pair up by occurrence (the first
  `a` with the first `a`), so even a waived document cannot swap two of them.
- **R5: strings are byte-exact.** Strings, symbols and code are compared as
  stored bytes, including invalid UTF-8 and interior NUL bytes. Unicode
  normalization forms and case are never folded.
- **R6: nothing else is normalized.** Every other value (Date, Timestamp,
  Decimal128, ObjectId, bool, dbPointer, code-with-scope, MinKey, MaxKey and
  any Double on any path) is compared by its bytes, with only the R3
  exceptions.

### Options

| Option                    | Default | Meaning                                                           |
| ------------------------- | ------- | ----------------------------------------------------------------- |
| `numericNormalizedPaths`  | `[]`    | R3 paths, for contract fields marked `numeric_subtype_normalized` |
| `negativeZeroWaivedPaths` | `[]`    | Paths where Double −0 equals +0, a per-field finance waiver       |
| `topLevelKeyOrderWaived`  | `false` | Ignore key order in the root document                             |

Option paths use the grammar `name(.name)*`, where each name matches
`[A-Za-z_$][A-Za-z0-9_$-]*` and may be followed by `[]`, meaning every element
of that array (for example `balance[].amount`). A path names one location
exactly: `amount` does not match `nested.amount`. A path matches every
occurrence of a duplicated name. A field whose name the grammar cannot spell,
and everything below it, can never be normalized or waived. An option entry
outside the grammar throws a `TypeError` that names its index, not its text.

Waiving key order for a collection needs a recorded grep showing no
whole-subdocument equality queries and no dependence on `$objectToArray`
order. Keeping that record is the caller's responsibility; the relation only
applies the flag.

### Result

```ts
{ relation: 'v1', equal: boolean, diffs: { path, kind, aType, bType }[] }
```

`equal` is true exactly when `diffs` is empty. Diffs come in a deterministic
order: document fields in the order of `a`, then the fields only `b` holds,
depth first. A container-level diff (`key-order`, `array-length`) comes
before the diffs inside it.

| Kind             | Meaning                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `missing`        | Present on one side only. The absent side's type is `missing`        |
| `type`           | Different BSON types, outside the R3 exception                       |
| `value`          | Same type, different bytes                                           |
| `binary-subtype` | Two Binary values with different subtype bytes                       |
| `regex-flags`    | Two regexes with the same pattern and different flag bytes           |
| `numeric-value`  | Different real values on an R3 path, across Int32, Int64 and Double  |
| `negative-zero`  | −0 against +0 (or against integer 0 on an R3 path), not waived       |
| `key-order`      | The fields both sides hold appear in a different order               |
| `array-length`   | Arrays of different length. The common prefix is still compared      |
| `array-index`    | Array elements at the same position with different stored index keys |
| `malformed`      | Either input is not exactly one well-formed BSON document            |

Type names are the Mongo `$type` aliases (`double`, `string`, `object`,
`array`, `objectId`, `int`, `long`, `decimal` and so on). A Binary is reported
as `binData:<subtype>`, so a subtype diff says which subtypes differ.

### Value-free output

A diff carries a path, a kind and two type names, never a value. Paths are
built so that field names which are really values do not leak either:

- The root document is the empty path `''`.
- A schema-like name is written as itself, joined with `.`. A name is
  schema-like when all of these hold:
  - it is an identifier of at most 64 characters matching
    `[A-Za-z_$][A-Za-z0-9_$-]*`;
  - it has fewer than four digits;
  - with `-` and `_` removed, it has no run of 12 or more hex characters;
  - no word of 8 or more characters between `-`, `_` and `$` looks random.
    A word looks random when it switches between lower case, upper case and
    digits at 45% or more of its character boundaries (35% for words of 20 or
    more characters), or when fewer than a fifth of its letters are vowels
    (`aeiouy`).
- The second and later occurrences of a duplicated name get a `~k` suffix:
  `a`, `a~2`, `a~3`.
- An array position is written `[i]`, from its position, not its stored key.
- Every other name is written `<key:i>`, where `i` is the field's position in
  its document. This covers digits, `@` or `.`, non-ASCII, invalid UTF-8,
  ObjectIds, UUIDs, LINE user ids and phone numbers (with or without a
  prefix), and random tokens such as Firebase uids and nanoids. The position
  is taken from `a` when both sides hold the field, and from the side that
  holds it otherwise.

The schema-like test is a heuristic, and it errs towards `<key:i>`. When this
ADR was written it kept all 1468 property names declared in
`apps/api/src/**/*.schema.ts` readable. Its tests pin real schema names and
identifier shapes. A value that reads like a
word can still print, for example a short referral code or a lowercase handle.
Treat diff paths as operational metadata, not as proof that no identifier is
present.

Walker errors carry an error code and a byte offset only.

### Malformed input

Both documents are checked in full, at every depth, before any comparison. If
either fails, the result is a single `malformed` diff at the root, with type
`malformed` for each failing side and `object` for a well-formed one. Two
byte-identical malformed inputs are not equal.

The walker (`src/bson-walk.ts`) does its own integrity checks and never relies
on a library parser for them. It rejects: input shorter than its declared
length, impossible length prefixes, a missing or early 0x00 terminator, an
unknown type byte, an unterminated name, a string whose length is below 1 or
whose last byte is not 0x00, a boolean byte other than 0 or 1, any value that
runs past its enclosing document, a code-with-scope whose parts do not fill its
declared total, bytes after the top-level document, and nesting deeper than 256
below the root.

### Banned APIs

`test/banned-apis.spec.ts` scans every file under `packages/data-model/src`.
It bans:

- everywhere in `src/`: `JSON.stringify`, `stableValue`, `checksumRows`,
  `bsonDocumentChecksum`, and relaxed EJSON. Relaxed EJSON means
  `relaxed: true`, any EJSON call without `relaxed: false` in its arguments
  (EJSON is relaxed by default), and aliasing or indexing `EJSON`. Canonical
  EJSON (`relaxed: false`) and bson's parsers stay available to other modules
  in the package;
- in `src/bson-walk.ts` and `src/equivalence.ts` only: importing `bson` or
  `mongodb`, `TextDecoder`, and any `deserialize(` call. The relation reads
  bytes only.

The scan is textual, so comments in `src/` must not name the banned APIs
either.

## Decisions to settle at signing (decision 6)

| Question                    | Shipped default                                  | Alternative                                    | Why the default                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NaN payload bits            | Payload-insensitive: every NaN equals every NaN  | Bit-exact: NaNs with different payloads differ | R3 says NaN = NaN. JavaScript treats every NaN as one value, and a Postgres `numeric` holding the shortest round-trip decimal has a single NaN, so a bit-exact rule would fail on a difference no application read can see. |
| −0 waiver                   | Optional `negativeZeroWaivedPaths`, default `[]` | No option; add it later                        | Decision 12 may waive −0 per money field. Having the option in v1 means that waiver is a caller option, not a relation change that re-runs the full-snapshot D2.                                                            |
| bson placement              | `dependencies`, pinned exactly to `7.3.1`        | `devDependencies`                              | The relation files import nothing from bson today; the tests use it for fixtures and as a differential oracle. The transforms that land next (#3025) serialize with it, and the pin is part of what is signed.              |
| bson's `onDemand` parser    | Not used by the relation; a test oracle only     | Build the walker on it                         | It is marked experimental and not for production use, and it validates less: it never checks a string's terminator and measures lengths against the whole document instead of the bytes left.                               |
| Typed-subdocument key order | Not waivable in v1 (top level only)              | A per-path key-order waiver                    | The plan allows it per collection with a recorded grep. Nothing needs it yet; adding it is a relation change.                                                                                                               |

## Consequences

- Relation-affecting changes: any edit to `src/bson-walk.ts` or
  `src/equivalence.ts`, the bson pin, or the bans as they apply to those two
  files. Each one re-runs the full-snapshot D2 and needs a new signature. Other
  files in the package (fixtures, future modules and their own bans) are not
  part of the relation.
- Dependabot's weekly npm group can propose a bson bump. Merging it is a
  relation-affecting change, not routine maintenance.
- The walker allocates one small object per element and walks each document
  twice (validation, then comparison). The cost is linear in document size,
  and Mongo caps a document at 16 MiB.
- Callers pass per-collection policy as options on every call. The relation
  holds no configuration of its own.
