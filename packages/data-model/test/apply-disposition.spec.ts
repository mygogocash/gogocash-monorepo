import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  applyDisposition,
  BSON_TYPE,
  BsonWalkError,
  DispositionError,
  DispositionRegisterError,
  parseDispositionRegister,
  sensitivePatternIds,
  UnregisteredFieldError,
  validateDocument,
  walkDocument,
  type DispositionRegister,
} from "../src";
import {
  arr,
  ascii,
  binary,
  code,
  codeWithScope,
  concat,
  doc,
  double,
  int32,
  int64,
  nul,
  objectId,
  patchInt32,
  str,
  sub,
  symbol,
  undef,
} from "./fixtures/raw-bson-writer";

// Planted in every value below. An error, or an error property, that carries
// any of these has leaked a value.
const CANARY = "PAYLOAD";
const LEAKS = [
  CANARY,
  "5041594c4f4144", // the canary as hex
  "UEFZTE9BRA", // the canary as base64
];
// Field names that are really values (the list in no-values.spec.ts).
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
const OID = ascii(`${CANARY}12345`);
// Synthetic, low-entropy keys: check:hidden-code and gitleaks scan this file.
const KEY = new Uint8Array(32).fill(0x07);
const OTHER_KEY = new Uint8Array(32).fill(0x08);

// A synthetic register in the shape of docs/migration/disposition-register.json:
// a subset of the lint's patterns and exemptions, copied as the export writes
// them (regex source and flags).
const PATTERNS = [
  {
    id: "national-id",
    dataClass: "national-id",
    scope: "segment",
    regex: "idcard|nationalid|citizenid|passport|taxid|idnumber",
    flags: "",
  },
  {
    id: "password",
    dataClass: "password",
    scope: "segment",
    regex: "password|passwd|passcode",
    flags: "",
  },
  {
    id: "bearer-token",
    dataClass: "bearer-token",
    scope: "segment",
    regex: "token(?!hash)|apikey|accesskey",
    flags: "",
  },
  {
    id: "raw-payload",
    dataClass: "raw-payload",
    scope: "segment",
    regex: "(?<!d)raw|payload",
    flags: "",
  },
  {
    id: "payout-wallet",
    dataClass: "payout-account",
    scope: "path",
    regex: "^(?:user_identities|partner_event_receipts)\\.externaluserid$",
    flags: "",
  },
];
const EXEMPTIONS = [
  { id: "fencing-token", patterns: ["bearer-token"], segments: ["leasetoken"] },
  {
    id: "firebase-password-uid",
    patterns: ["password"],
    paths: ["users.id_password"],
  },
  {
    id: "outbox-projection",
    patterns: ["raw-payload"],
    paths: ["analytics_outbox.payload"],
  },
];

interface RowInput {
  readonly path: string;
  readonly decision: string;
  readonly dataClass?: string;
  readonly source?: string;
}

const row = ({
  path,
  decision,
  dataClass = "raw-payload",
  source = "code",
}: RowInput) => ({ path, source, dataClass, decision, status: "proposed" });

function exportOf(
  rows: readonly RowInput[],
  {
    patterns = PATTERNS as readonly unknown[],
    exemptions = EXEMPTIONS as readonly unknown[],
  } = {},
): Record<string, unknown> {
  return {
    version: 1,
    register: "docs/migration/disposition-register.md",
    rows: rows.map(row),
    sensitive: { patterns, exemptions },
  };
}

const REGISTER: DispositionRegister = parseDispositionRegister(
  exportOf([
    {
      path: "users.id_card",
      decision: "purge-before-migrate",
      dataClass: "national-id",
      source: "legacy",
    },
    {
      path: "users.passport",
      decision: "purge-before-migrate",
      dataClass: "national-id",
      source: "legacy",
    },
    { path: "spend_import_jobs.payload", decision: "exclude-from-transform" },
    { path: "conversions.raw", decision: "keep-restricted" },
    {
      path: "partner_event_receipts.external_user_id",
      decision: "hmac",
      dataClass: "payout-account",
    },
    { path: "c.a.b", decision: "exclude-from-transform" },
    { path: "c.list.*.drop", decision: "exclude-from-transform" },
    { path: "c.keep_me", decision: "keep" },
  ]),
);

const bytesOf = (value: Uint8Array): number[] => Array.from(value);

function names(bytes: Uint8Array): string[] {
  return walkDocument(bytes).map((el) =>
    String.fromCharCode(...bytes.subarray(el.nameStart, el.nameEnd)),
  );
}

function thrown(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error("expected a throw");
}

/** Every text an error exposes: message, String() and its own properties. */
function exposed(error: Error): string {
  return `${error.message}\n${String(error)}\n${JSON.stringify(error)}`;
}

function expectValueFree(error: Error): void {
  const text = exposed(error).toLowerCase();
  for (const leak of [...LEAKS, ...VALUE_LIKE_NAMES]) {
    expect(text).not.toContain(leak.toLowerCase());
  }
}

// The column is text (declared null|string), so the digest travels as hex.
const hexOf = (digest: Uint8Array): string => Buffer.from(digest).toString("hex");

function hmacOf(key: Uint8Array, type: number, content: Uint8Array | number[]) {
  return new Uint8Array(
    createHmac("sha256", key)
      .update(Uint8Array.of(type))
      .update(Uint8Array.from(content))
      .digest(),
  );
}

const int32Le = (value: number): number[] => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, true);
  return Array.from(out);
};

describe("exclude-from-transform", () => {
  it("removes spend_import_jobs.payload and keeps every other element byte for byte, in order", () => {
    const kept = [
      objectId("_id", OID),
      str("status", `${CANARY}-queued`),
      int32("rows", 3),
      sub("meta", str("file", CANARY)),
      arr("tags", (i) => str(i, CANARY)),
    ];
    const input = doc(
      kept[0]!,
      kept[1]!,
      binary("payload", 0, ascii(CANARY)),
      kept[2]!,
      kept[3]!,
      kept[4]!,
    );
    const out = applyDisposition(input, REGISTER, {
      collection: "spend_import_jobs",
    });
    expect(bytesOf(out)).toEqual(bytesOf(doc(...kept)));
    expect(() => validateDocument(out)).not.toThrow();
    expect(new DataView(out.buffer, out.byteOffset).getInt32(0, true)).toBe(
      out.length,
    );
    expect(names(out)).toEqual(["_id", "status", "rows", "meta", "tags"]);
  });

  it("a nested exclude rewrites the length of every enclosing document", () => {
    const input = doc(
      int32("before", 1),
      sub("a", str("x", CANARY), str("b", CANARY), sub("y", str("b", CANARY))),
      arr(
        "list",
        (i) => sub(i, str("drop", CANARY), int32("n", 1)),
        (i) => sub(i, int32("n", 2), binary("drop", 0, ascii(CANARY))),
      ),
      int32("after", 3),
    );
    const out = applyDisposition(input, REGISTER, { collection: "c" });
    const expected = doc(
      int32("before", 1),
      sub("a", str("x", CANARY), sub("y", str("b", CANARY))),
      arr(
        "list",
        (i) => sub(i, int32("n", 1)),
        (i) => sub(i, int32("n", 2)),
      ),
      int32("after", 3),
    );
    expect(bytesOf(out)).toEqual(bytesOf(expected));
    expect(() => validateDocument(out)).not.toThrow();
  });

  it("returns an equal copy, not the input, when nothing changes", () => {
    const input = doc(int32("before", 1), str("keep_me", CANARY));
    const out = applyDisposition(input, REGISTER, { collection: "c" });
    expect(bytesOf(out)).toEqual(bytesOf(input));
    out[4] = 0x7f;
    expect(input[4]).toBe(BSON_TYPE.int);
  });
});

describe("purge-before-migrate", () => {
  it("passes a document without users.id_card or users.passport", () => {
    const input = doc(objectId("_id", OID), str("email", CANARY));
    const out = applyDisposition(input, REGISTER, { collection: "users" });
    expect(bytesOf(out)).toEqual(bytesOf(input));
  });

  it.each([
    ["a string", str("id_card", `${CANARY}-1234567890123`), "users.id_card"],
    ["an explicit null", nul("id_card"), "users.id_card"],
    ["an object", sub("passport", str("no", CANARY)), "users.passport"],
  ])("throws purged-path-present for %s", (_label, field, path) => {
    const input = doc(objectId("_id", OID), field);
    const error = thrown(() =>
      applyDisposition(input, REGISTER, { collection: "users" }),
    );
    expect(error).toBeInstanceOf(DispositionError);
    expect(error).toMatchObject({
      code: "purged-path-present",
      collection: "users",
      path,
    });
    expect(error.message).toContain(path);
    expectValueFree(error);
  });
});

describe("hmac", () => {
  const options = { collection: "partner_event_receipts", hmacKey: KEY };
  const receipt = (field: Uint8Array) =>
    doc(objectId("_id", OID), field, int32("n", 1));

  it("replaces the value with the lowercase hex HMAC-SHA-256 of the type byte and the content, as a string", () => {
    const value = `${CANARY}-u1`;
    const out = applyDisposition(
      receipt(str("external_user_id", value)),
      REGISTER,
      options,
    );
    const digest = hmacOf(KEY, BSON_TYPE.string, ascii(value));
    expect(bytesOf(out)).toEqual(
      bytesOf(receipt(str("external_user_id", hexOf(digest)))),
    );
    expect(() => validateDocument(out)).not.toThrow();
  });

  it.each([
    [
      "symbol",
      symbol("external_user_id", CANARY),
      BSON_TYPE.symbol,
      ascii(CANARY),
    ],
    [
      "javascript",
      code("external_user_id", CANARY),
      BSON_TYPE.javascript,
      ascii(CANARY),
    ],
    ["int32", int32("external_user_id", 1), BSON_TYPE.int, int32Le(1)],
    [
      "int64",
      int64("external_user_id", 7n),
      BSON_TYPE.long,
      [7, 0, 0, 0, 0, 0, 0, 0],
    ],
    [
      "binary",
      binary("external_user_id", 4, ascii(CANARY)),
      BSON_TYPE.binData,
      [...int32Le(CANARY.length), 4, ...ascii(CANARY)],
    ],
    [
      "object",
      sub("external_user_id", str("v", CANARY)),
      BSON_TYPE.object,
      Array.from(doc(str("v", CANARY))),
    ],
  ])(
    "hashes a %s by its type byte and content bytes",
    (_label, field, type, content) => {
      const out = applyDisposition(receipt(field), REGISTER, options);
      expect(bytesOf(out)).toEqual(
        bytesOf(
          receipt(
            str(
              "external_user_id",
              hexOf(hmacOf(KEY, type, Uint8Array.from(content))),
            ),
          ),
        ),
      );
    },
  );

  it("is deterministic, keyed, and type-separated", () => {
    const apply = (field: Uint8Array, hmacKey = KEY) =>
      bytesOf(
        applyDisposition(receipt(field), REGISTER, {
          collection: "partner_event_receipts",
          hmacKey,
        }),
      );
    const value = str("external_user_id", CANARY);
    expect(apply(value)).toEqual(apply(value));
    expect(apply(value)).not.toEqual(apply(value, OTHER_KEY));
    expect(apply(str("external_user_id", "1"))).not.toEqual(
      apply(int32("external_user_id", 1)),
    );
  });

  it("passes null, undefined and a missing value through unchanged", () => {
    for (const input of [
      receipt(nul("external_user_id")),
      receipt(undef("external_user_id")),
      doc(objectId("_id", OID), int32("n", 1)),
    ]) {
      expect(bytesOf(applyDisposition(input, REGISTER, options))).toEqual(
        bytesOf(input),
      );
    }
  });

  it.each([
    ["no key", undefined, "hmac-key-missing"],
    ["a 16-byte key", new Uint8Array(16).fill(0x07), "hmac-key-invalid"],
  ])("throws with %s", (_label, hmacKey, codeName) => {
    const error = thrown(() =>
      applyDisposition(receipt(str("external_user_id", CANARY)), REGISTER, {
        collection: "partner_event_receipts",
        hmacKey,
      }),
    );
    expect(error).toBeInstanceOf(DispositionError);
    expect(error).toMatchObject({
      code: codeName,
      collection: "partner_event_receipts",
    });
    expectValueFree(error);
  });

  it("needs a key for a collection with an hmac row even when the document lacks the field", () => {
    const error = thrown(() =>
      applyDisposition(doc(int32("n", 1)), REGISTER, {
        collection: "partner_event_receipts",
      }),
    );
    expect(error).toMatchObject({ code: "hmac-key-missing" });
  });
});

describe("keep and keep-restricted", () => {
  it("passes a keep-restricted conversions.raw subtree with token- and payload-named children", () => {
    const input = doc(
      objectId("_id", OID),
      sub(
        "raw",
        str("access_token", CANARY),
        sub("payload", str("password", CANARY)),
        arr("tokens", (i) => str(i, CANARY)),
        codeWithScope("fn", CANARY, doc(str("api_key", CANARY))),
      ),
      double("amount", 5.5),
    );
    const out = applyDisposition(input, REGISTER, {
      collection: "conversions",
    });
    expect(bytesOf(out)).toEqual(bytesOf(input));
  });
});

describe("unregistered sensitive fields", () => {
  it("throws UnregisteredFieldError for users.provider_api_key", () => {
    const error = thrown(() =>
      applyDisposition(
        doc(objectId("_id", OID), str("provider_api_key", CANARY)),
        REGISTER,
        { collection: "users" },
      ),
    );
    expect(error).toBeInstanceOf(UnregisteredFieldError);
    expect(error).toMatchObject({
      code: "unregistered-field",
      collection: "users",
      paths: ["users.provider_api_key"],
      patterns: ["bearer-token"],
    });
    expectValueFree(error);
  });

  it("reports every unregistered path once, after the walk, with the patterns in register order", () => {
    const error = thrown(() =>
      applyDisposition(
        doc(
          str("provider_api_key", CANARY),
          sub("profile", str("passport_no", CANARY)),
          arr(
            "devices",
            (i) => sub(i, str("push_token", CANARY)),
            (i) => sub(i, str("push_token", CANARY)),
          ),
        ),
        REGISTER,
        { collection: "users" },
      ),
    ) as UnregisteredFieldError;
    expect(error.paths).toEqual([
      "users.provider_api_key",
      "users.profile.passport_no",
      "users.devices.*.push_token",
    ]);
    expect(error.patterns).toEqual(["national-id", "bearer-token"]);
  });

  it("renders a value-like name as <key:i>", () => {
    // A value-like key above a sensitive leaf is part of the reported path,
    // so it prints as its position.
    const error = thrown(() =>
      applyDisposition(
        doc(
          sub(
            "sessions_by_id",
            int32("ok", 1),
            str("token_5f1d7c3e9b1e8a0012345678", CANARY),
          ),
          sub(
            "devices_by_id",
            ...VALUE_LIKE_NAMES.map((name) =>
              sub(name, str("push_token", CANARY)),
            ),
          ),
        ),
        REGISTER,
        { collection: "users" },
      ),
    ) as UnregisteredFieldError;
    expect(error.paths).toEqual([
      "users.sessions_by_id.<key:1>",
      ...VALUE_LIKE_NAMES.map(
        (_name, i) => `users.devices_by_id.<key:${i}>.push_token`,
      ),
    ]);
    expectValueFree(error);
    expect(exposed(error)).not.toContain("5f1d7c3e9b1e8a0012345678");
  });

  it("reports only the shallowest path of an unregistered field, so keys below it never print", () => {
    // Once `social_tokens` is tagged, every key below it is tagged through
    // it. Those keys may be values (member names pass schemaLike), and the
    // parent alone already fails the document, so nothing below is reported.
    const error = thrown(() =>
      applyDisposition(
        doc(
          sub(
            "social_tokens",
            str("somchai", CANARY),
            str("nattapong", CANARY),
            sub("profile", str("passport_no", CANARY)),
            ...VALUE_LIKE_NAMES.map((name) => str(name, CANARY)),
          ),
          str("provider_api_key", CANARY),
        ),
        REGISTER,
        { collection: "users" },
      ),
    ) as UnregisteredFieldError;
    expect(error).toBeInstanceOf(UnregisteredFieldError);
    expect(error.paths).toEqual([
      "users.social_tokens",
      "users.provider_api_key",
    ]);
    expect(error.patterns).toEqual(["bearer-token"]);
    for (const key of ["somchai", "nattapong", "profile", "passport"]) {
      expect(exposed(error)).not.toContain(key);
    }
    expectValueFree(error);
  });

  it("still applies a row below an unregistered field", () => {
    // The walk goes on below a tagged field, so a purge row there still
    // refuses the document before the unregistered field is reported.
    const register = parseDispositionRegister(
      exportOf([
        {
          path: "users.raw_events.legacy_card",
          decision: "purge-before-migrate",
          dataClass: "national-id",
          source: "legacy",
        },
      ]),
    );
    const error = thrown(() =>
      applyDisposition(
        doc(sub("raw_events", str("legacy_card", CANARY))),
        register,
        { collection: "users" },
      ),
    );
    expect(error).toBeInstanceOf(DispositionError);
    expect(error).toMatchObject({
      code: "purged-path-present",
      path: "users.raw_events.legacy_card",
    });
  });

  it("tags a name with invalid UTF-8 by its ASCII part and renders it as <key:i>", () => {
    const name = [...ascii("token"), 0xff];
    const error = thrown(() =>
      applyDisposition(doc(int32("ok", 1), str(name, CANARY)), REGISTER, {
        collection: "users",
      }),
    ) as UnregisteredFieldError;
    expect(error.paths).toEqual(["users.<key:1>"]);
    expect(error.patterns).toEqual(["bearer-token"]);
  });

  it("passes exempted names: users.id_password and a lease_token segment", () => {
    for (const [collection, input] of [
      ["users", doc(str("id_password", CANARY))],
      ["jobs", doc(sub("lock", str("lease_token", CANARY)))],
    ] as const) {
      expect(
        bytesOf(applyDisposition(input, REGISTER, { collection })),
      ).toEqual(bytesOf(input));
    }
  });

  it("passes the children of a path exemption and still tags a sensitive child by its own name", () => {
    // outbox-projection lifts raw-payload for analytics_outbox.payload, a
    // Mixed field: its children are reached through the exempted `payload`
    // segment, which must not tag them again.
    const outbox = (payload: Uint8Array) =>
      doc(objectId("_id", OID), payload, int32("attempts", 0));
    const input = outbox(
      sub(
        "payload",
        str("event", CANARY),
        sub("properties", str("a", CANARY)),
        arr("items", (i) => sub(i, str("name", CANARY))),
      ),
    );
    expect(
      bytesOf(
        applyDisposition(input, REGISTER, { collection: "analytics_outbox" }),
      ),
    ).toEqual(bytesOf(input));

    const error = thrown(() =>
      applyDisposition(
        outbox(
          sub(
            "payload",
            str("event", CANARY),
            str("access_token", CANARY),
            sub("meta", str("raw_body", CANARY)),
          ),
        ),
        REGISTER,
        { collection: "analytics_outbox" },
      ),
    ) as UnregisteredFieldError;
    expect(error).toBeInstanceOf(UnregisteredFieldError);
    expect(error.paths).toEqual([
      "analytics_outbox.payload.access_token",
      "analytics_outbox.payload.meta.raw_body",
    ]);
    expect(error.patterns).toEqual(["bearer-token", "raw-payload"]);
    // The field name `payload` is reported, so the canary (the values) is
    // checked case-sensitively rather than with expectValueFree.
    for (const leak of LEAKS) expect(exposed(error)).not.toContain(leak);
  });

  it("lifts a path exemption only at and below that exact path", () => {
    for (const [collection, input, paths] of [
      [
        "push_outbox",
        doc(sub("payload", str("title", CANARY))),
        ["push_outbox.payload"],
      ],
      [
        "analytics_outbox",
        doc(sub("meta", sub("payload", str("event", CANARY)))),
        ["analytics_outbox.meta.payload"],
      ],
    ] as const) {
      const error = thrown(() =>
        applyDisposition(input, REGISTER, { collection }),
      ) as UnregisteredFieldError;
      expect(error).toBeInstanceOf(UnregisteredFieldError);
      expect(error.paths).toEqual(paths);
      expect(error.patterns).toEqual(["raw-payload"]);
    }
  });

  it("lifts a path-scope pattern for a path exemption's exact path only", () => {
    // No committed exemption targets a path-scope pattern yet, so this one is
    // synthetic: the exact-path check is the only branch that can lift it.
    const register = parseDispositionRegister(
      exportOf([], {
        exemptions: [
          ...EXEMPTIONS,
          {
            id: "fixture-wallet",
            patterns: ["payout-wallet"],
            paths: ["user_identities.external_user_id"],
          },
        ],
      }),
    );
    expect(
      sensitivePatternIds("user_identities.external_user_id", register),
    ).toEqual([]);
    // Another path the pattern names, and another spelling of the exempted
    // path, are still tagged.
    expect(
      sensitivePatternIds("partner_event_receipts.external_user_id", register),
    ).toEqual(["payout-wallet"]);
    expect(
      sensitivePatternIds("user_identities.externalUserId", register),
    ).toEqual(["payout-wallet"]);

    const input = doc(objectId("_id", OID), str("external_user_id", CANARY));
    expect(
      bytesOf(
        applyDisposition(input, register, { collection: "user_identities" }),
      ),
    ).toEqual(bytesOf(input));
    const error = thrown(() =>
      applyDisposition(
        doc(objectId("_id", OID), str("externalUserId", CANARY)),
        register,
        { collection: "user_identities" },
      ),
    ) as UnregisteredFieldError;
    expect(error).toBeInstanceOf(UnregisteredFieldError);
    expect(error.paths).toEqual(["user_identities.externalUserId"]);
    expect(error.patterns).toEqual(["payout-wallet"]);
    expectValueFree(error);
  });

  it("does not descend into a code-with-scope scope", () => {
    const input = doc(codeWithScope("fn", CANARY, doc(str("api_key", CANARY))));
    expect(
      bytesOf(applyDisposition(input, REGISTER, { collection: "users" })),
    ).toEqual(bytesOf(input));
  });
});

describe("raw bytes", () => {
  it("keeps duplicate names and invalid-UTF-8 names", () => {
    const input = doc(
      str("note", `${CANARY}-a`),
      binary("payload", 0, ascii(CANARY)),
      str("note", `${CANARY}-b`),
      int32([0xff, 0xfe], 1),
      binary("payload", 0, ascii(CANARY)),
    );
    const out = applyDisposition(input, REGISTER, {
      collection: "spend_import_jobs",
    });
    expect(bytesOf(out)).toEqual(
      bytesOf(
        doc(
          str("note", `${CANARY}-a`),
          str("note", `${CANARY}-b`),
          int32([0xff, 0xfe], 1),
        ),
      ),
    );
  });

  it.each([
    ["a bad string length", patchInt32(doc(str("s", CANARY)), 7, 90)],
    ["truncated bytes", doc(str("s", CANARY)).subarray(0, 12)],
    ["trailing bytes", concat(doc(str("s", CANARY)), [0])],
  ])("throws BsonWalkError for %s, value-free", (_label, input) => {
    const error = thrown(() =>
      applyDisposition(input, REGISTER, { collection: "c" }),
    );
    expect(error).toBeInstanceOf(BsonWalkError);
    expectValueFree(error);
  });

  it("rejects anything but raw bytes and a plain collection name", () => {
    expect(() =>
      applyDisposition([5, 0, 0, 0, 0] as unknown as Uint8Array, REGISTER, {
        collection: "c",
      }),
    ).toThrow(TypeError);
    for (const collection of ["", "a.b", `${CANARY} x`]) {
      const error = thrown(() =>
        applyDisposition(doc(), REGISTER, { collection }),
      );
      expect(error).toBeInstanceOf(TypeError);
      expectValueFree(error);
    }
  });
});

describe("sensitivePatternIds", () => {
  it.each([
    ["users.buyer_token", ["bearer-token"]],
    ["users.BUYER-TOKEN", ["bearer-token"]],
    ["users.buyerToken", ["bearer-token"]],
    ["metrics.lease_token", []],
    ["metrics.lease_token.refresh_token", ["bearer-token"]],
    ["users.id_password", []],
    ["users.profile.id_password", ["password"]],
    ["partner_event_receipts.external_user_id", ["payout-wallet"]],
    ["other.external_user_id", []],
    ["withdraws.withdraw", []],
    ["admintokens.tokenHash", []],
    ["users.raw.*.payload", ["raw-payload"]],
    ["analytics_outbox.payload", []],
    ["analytics_outbox.payload.event", []],
    ["analytics_outbox.payload.*.event", []],
    ["analytics_outbox.payload.access_token", ["bearer-token"]],
    ["analytics_outbox.payload.raw_body", ["raw-payload"]],
    ["analytics_outbox.payload.*.payload", ["raw-payload"]],
    ["analytics_outbox.meta.payload", ["raw-payload"]],
    ["push_outbox.payload.title", ["raw-payload"]],
    ["users.id_password.hint", []],
  ])("%s → %j", (path, ids) => {
    expect(sensitivePatternIds(path, REGISTER)).toEqual(ids);
  });
});

describe("parseDispositionRegister", () => {
  const good = () =>
    exportOf([{ path: "users.id_card", decision: "purge-before-migrate" }]);
  const withRows = (...rows: unknown[]) => ({ ...good(), rows });
  const goodRow = row({ path: "users.a", decision: "keep" });

  it.each([
    ["not an object", `${CANARY}`, "bad-shape"],
    ["version 2", { ...good(), version: 2 }, "bad-version"],
    ["version '1'", { ...good(), version: "1" }, "bad-version"],
    ["an extra top-level key", { ...good(), notes: CANARY }, "bad-shape"],
    ["a row with notes", withRows({ ...goodRow, notes: CANARY }), "bad-row"],
    [
      "a bad decision",
      withRows({ ...goodRow, decision: `shred-${CANARY}` }),
      "bad-decision",
    ],
    ["a bad path", withRows({ ...goodRow, path: `${CANARY} x` }), "bad-path"],
    [
      "a path without a field",
      withRows({ ...goodRow, path: "users" }),
      "bad-path",
    ],
    ["a duplicate row", withRows(goodRow, goodRow), "duplicate-row"],
    [
      "overlapping rows",
      withRows(goodRow, { ...goodRow, path: "users.a.b" }),
      "overlapping-rows",
    ],
    [
      "an exclude row ending in *",
      withRows({
        ...goodRow,
        path: "users.list.*",
        decision: "exclude-from-transform",
      }),
      "exclude-array-element",
    ],
    [
      "a bad regex",
      exportOf([], {
        patterns: [{ ...PATTERNS[0], regex: `(${CANARY}` }],
        exemptions: [],
      }),
      "bad-regex",
    ],
    [
      "a stateful regex flag",
      exportOf([], {
        patterns: [{ ...PATTERNS[0], flags: "g" }],
        exemptions: [],
      }),
      "bad-regex",
    ],
    [
      "a bad pattern scope",
      exportOf([], {
        patterns: [{ ...PATTERNS[0], scope: CANARY }],
        exemptions: [],
      }),
      "bad-pattern",
    ],
    [
      "an exemption for an unknown pattern",
      exportOf([], {
        exemptions: [{ id: "x", patterns: [CANARY], segments: ["a"] }],
      }),
      "bad-exemption",
    ],
    [
      "an exemption with no segments or paths",
      exportOf([], { exemptions: [{ id: "x", patterns: ["password"] }] }),
      "bad-exemption",
    ],
    [
      "an exemption segment that is not normalised",
      exportOf([], {
        exemptions: [
          { id: "x", patterns: ["password"], segments: ["Lease_Token"] },
        ],
      }),
      "bad-exemption",
    ],
  ])("rejects %s without echoing it", (_label, data, codeName) => {
    const error = thrown(() => parseDispositionRegister(data));
    expect(error).toBeInstanceOf(DispositionRegisterError);
    expect(error).toMatchObject({ code: codeName });
    expectValueFree(error);
    expect(exposed(error)).not.toContain("shred");
  });

  it("names the index of the offending row", () => {
    const error = thrown(() =>
      parseDispositionRegister(
        withRows(goodRow, { ...goodRow, path: "users.b", decision: "x" }),
      ),
    );
    expect(error).toMatchObject({ code: "bad-decision", index: 1 });
  });

  it("does not alias its input", () => {
    const data = good();
    const register = parseDispositionRegister(data);
    (data.rows as { path: string }[])[0]!.path = "users.passport";
    expect(register.rows[0]!.path).toBe("users.id_card");
  });
});

describe("the committed register export", () => {
  const committed = parseDispositionRegister(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../docs/migration/disposition-register.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );

  it("applies the pre-filled rows", () => {
    expect(
      bytesOf(
        applyDisposition(
          doc(objectId("_id", OID), binary("payload", 0, ascii(CANARY))),
          committed,
          { collection: "spend_import_jobs" },
        ),
      ),
    ).toEqual(bytesOf(doc(objectId("_id", OID))));
    for (const field of ["id_card", "passport"]) {
      expect(() =>
        applyDisposition(doc(str(field, CANARY)), committed, {
          collection: "users",
        }),
      ).toThrow(DispositionError);
    }
    const receipt = applyDisposition(
      doc(str("external_user_id", CANARY)),
      committed,
      { collection: "partner_event_receipts", hmacKey: KEY },
    );
    expect(walkDocument(receipt)[0]!.type).toBe(BSON_TYPE.string);
  });

  it("still catches a new credential name", () => {
    expect(() =>
      applyDisposition(doc(str("provider_api_key", CANARY)), committed, {
        collection: "users",
      }),
    ).toThrow(UnregisteredFieldError);
  });

  it("passes the exempted outbox payloads, object or string, and tags a credential inside one", () => {
    for (const collection of [
      "analytics_outbox",
      "push_outbox",
      "quest_outbox",
    ]) {
      for (const payload of [
        sub(
          "payload",
          str("event", CANARY),
          str("title", CANARY),
          str("type", CANARY),
          sub("properties", str("a", CANARY)),
        ),
        str("payload", CANARY),
      ]) {
        const input = doc(objectId("_id", OID), payload);
        expect(
          bytesOf(applyDisposition(input, committed, { collection })),
        ).toEqual(bytesOf(input));
      }
      const error = thrown(() =>
        applyDisposition(
          doc(sub("payload", str("access_token", CANARY))),
          committed,
          { collection },
        ),
      ) as UnregisteredFieldError;
      expect(error).toBeInstanceOf(UnregisteredFieldError);
      expect(error.paths).toEqual([`${collection}.payload.access_token`]);
    }
  });
});
