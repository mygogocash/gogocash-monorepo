import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { sha256Hex } from "./sha256-hex.mjs";

test("sha256Hex matches FIPS 180-4 vectors and node:crypto", () => {
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  );
  for (const sample of ["hello-world", "gogocash-public-firebase-app-id-1234567890", "unicode-ไทย-🚀"]) {
    assert.equal(
      sha256Hex(sample),
      createHash("sha256").update(sample).digest("hex"),
    );
  }
});
