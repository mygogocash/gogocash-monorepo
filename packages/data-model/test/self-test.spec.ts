import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BSON, BSONRegExp, Double, Int32, Long } from "bson";
import { describe, expect, it } from "vitest";

import { READ_OPTIONS } from "../src/transform/read-options.ts";
import { selfTest } from "../src/transform/self-test.ts";

const EXPECTED_TYPES = [
  "Int32",
  "Double",
  "Double(-0)",
  "Double(NaN)",
  "Long",
  "BSONRegExp",
  "Binary(4)",
];

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const MANIFEST = fileURLToPath(new URL("../package.json", import.meta.url));
// A variable specifier: the drivers are apps' dependencies, not this
// package's, and are reached through their own manifests' resolution.
const DRIVER = "mongodb";

/** The directory of the bson package that `require` resolves. */
function bsonPackageDir(require: NodeJS.Require): string {
  // bson's exports map hides package.json; its entry points sit in lib/.
  return resolve(dirname(require.resolve("bson")), "..");
}

const pinned = (
  JSON.parse(readFileSync(MANIFEST, "utf8")) as {
    dependencies: Record<string, string>;
  }
).dependencies.bson;

describe("READ_OPTIONS", () => {
  it("is frozen and promotes nothing", () => {
    expect(Object.isFrozen(READ_OPTIONS)).toBe(true);
    expect({ ...READ_OPTIONS }).toEqual({
      promoteValues: false,
      promoteLongs: false,
      promoteBuffers: false,
      bsonRegExp: true,
    });
  });
});

describe("selfTest", () => {
  it("decodes every fixture to its own class and re-serializes byte for byte", () => {
    expect(selfTest()).toEqual({ ok: true, types: EXPECTED_TYPES });
  });

  it("control: the default options collapse Int32 5 and Double 5.0 and lose the regex flags", () => {
    const bytes = BSON.serialize({
      int: new Int32(5),
      double: new Double(5),
      regex: new BSONRegExp("a", "sx"),
    });
    const promoted = BSON.deserialize(bytes);
    expect(typeof promoted.int).toBe("number");
    expect(promoted.int).toBe(promoted.double);
    expect(promoted.regex).toBeInstanceOf(RegExp);
    expect((promoted.regex as RegExp).flags).not.toBe("sx");
    // Re-serialized, the Double comes back as an Int32: the bytes differ.
    expect(Buffer.from(BSON.serialize(promoted)).equals(bytes)).toBe(false);

    const kept = BSON.deserialize(bytes, READ_OPTIONS);
    expect(kept.int).toBeInstanceOf(Int32);
    expect(kept.double).toBeInstanceOf(Double);
    expect(kept.regex).toBeInstanceOf(BSONRegExp);
    expect((kept.regex as BSONRegExp).options).toBe("sx");
    expect(Buffer.from(BSON.serialize(kept)).equals(bytes)).toBe(true);
  });

  it("fails, and names what it saw, when the decoder promotes", () => {
    const promoting = {
      ...BSON,
      deserialize: (bytes: Uint8Array) => BSON.deserialize(bytes),
    } as typeof BSON;
    const result = selfTest(promoting);
    expect(result.ok).toBe(false);
    expect(result.types).toHaveLength(EXPECTED_TYPES.length);
    expect(result.types[0]).toBe("number");
    expect(result.types[5]).toBe("RegExp");
  });

  it("fails when re-serializing changes a byte", () => {
    const lossy = {
      ...BSON,
      // Writes every Long as a Double: the class check still passes.
      serialize: (doc: Record<string, unknown>) =>
        BSON.serialize(
          Object.fromEntries(
            Object.entries(doc).map(([key, value]) => [
              key,
              value instanceof Long ? new Double(value.toNumber()) : value,
            ]),
          ),
        ),
    } as typeof BSON;
    expect(selfTest(lossy)).toEqual({ ok: false, types: EXPECTED_TYPES });
  });
});

describe("both mongodb driver copies", () => {
  const dataModelRequire = createRequire(MANIFEST);
  const dataModelBsonDir = bsonPackageDir(dataModelRequire);

  it("data-model's bson is the version it pins", () => {
    const version = (
      JSON.parse(
        readFileSync(join(dataModelBsonDir, "package.json"), "utf8"),
      ) as { version: string }
    ).version;
    expect(version).toBe(pinned);
  });

  it.each([
    ["root", "package.json", "7.5.0"],
    ["apps/api", "apps/api/package.json", "7.6.0"],
  ])(
    "the %s driver runs on data-model's bson and passes the self-test",
    (_label, manifest, version) => {
      const require = createRequire(join(REPO, manifest));
      expect(
        (require(`${DRIVER}/package.json`) as { version: string }).version,
      ).toBe(version);
      // Resolve bson from inside the driver, as the driver itself does.
      const driverRequire = createRequire(require.resolve(DRIVER));
      expect(
        bsonPackageDir(driverRequire),
        `mongodb ${version} resolves its own bson copy: a lockfile bump split bson from data-model's pinned ${pinned}`,
      ).toBe(dataModelBsonDir);
      const driver = require(DRIVER) as { BSON: typeof BSON };
      expect(driver.BSON).toBe(dataModelRequire("bson").BSON);
      expect(selfTest(driver.BSON)).toEqual({
        ok: true,
        types: EXPECTED_TYPES,
      });
    },
  );

  it("values a driver decodes re-serialize byte for byte through data-model's bson", () => {
    // Node loads bson's CommonJS build for the drivers and its ESM build for
    // this package: two module instances of one package. Serialization checks
    // bson's version tag, not instanceof, so values cross between them intact.
    const driver = createRequire(join(REPO, "apps/api/package.json"))(
      DRIVER,
    ) as { BSON: typeof BSON };
    const bytes = BSON.serialize({
      int: new Int32(5),
      long: Long.fromBigInt(2n ** 53n + 1n),
      regex: new BSONRegExp("a", "sx"),
    });
    const decoded = driver.BSON.deserialize(bytes, READ_OPTIONS);
    expect(Buffer.from(BSON.serialize(decoded)).equals(bytes)).toBe(true);
  });
});
