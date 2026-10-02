import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DigestConfirmationError,
  assertDigestConfirmed,
  canonicalJson,
  computeInputsSha256,
  computePlanDigest,
  normalizeConfirmedDigest,
  type DigestInput,
} from "../src/digest.ts";

const BASE: DigestInput = {
  step: "images-on",
  step_version: 1,
  target: "mongo-a:27017,mongo-b:27017/test",
  image_sha: "local",
  inputs_sha256: computeInputsSha256(null, null),
  g4_run_id: "drill-2026-09-28",
  environment: "preview",
  plan: [
    { ns: "test.offers", enabled: true },
    { ns: "test.users", enabled: true },
  ],
};

test("the digest is 16 lower-case hex characters", () => {
  assert.match(computePlanDigest(BASE), /^[0-9a-f]{16}$/);
});

test("one changed live-state field gives a different digest", () => {
  const flipped = {
    ...BASE,
    plan: [
      { ns: "test.offers", enabled: false },
      { ns: "test.users", enabled: true },
    ],
  };
  assert.notEqual(computePlanDigest(flipped), computePlanDigest(BASE));
});

test("key order never changes the digest, at any depth", () => {
  const reordered: DigestInput = {
    plan: [
      { enabled: true, ns: "test.offers" },
      { enabled: true, ns: "test.users" },
    ],
    environment: BASE.environment,
    g4_run_id: BASE.g4_run_id,
    inputs_sha256: BASE.inputs_sha256,
    image_sha: BASE.image_sha,
    target: BASE.target,
    step_version: BASE.step_version,
    step: BASE.step,
  };
  assert.equal(computePlanDigest(reordered), computePlanDigest(BASE));
  assert.equal(canonicalJson({ b: { d: 1, c: 2 }, a: [3] }), '{"a":[3],"b":{"c":2,"d":1}}');
});

test("array order is part of the plan, so steps must sort it", () => {
  const reversed = { ...BASE, plan: [...(BASE.plan as unknown[])].reverse() };
  assert.notEqual(computePlanDigest(reversed), computePlanDigest(BASE));
});

test("the digest covers step, version, target, image, inputs, the G4 run id and the environment", () => {
  const variants: Array<[string, DigestInput]> = [
    ["step", { ...BASE, step: "images-off" }],
    ["step_version", { ...BASE, step_version: 2 }],
    ["target", { ...BASE, target: "mongo-a:27017,mongo-b:27017/other" }],
    ["image_sha", { ...BASE, image_sha: "a".repeat(40) }],
    ["inputs_sha256", { ...BASE, inputs_sha256: computeInputsSha256(null, "dumps/preview-2026-10-02") }],
    ["g4_run_id", { ...BASE, g4_run_id: "drill-2026-10-05" }],
    ["g4_run_id null", { ...BASE, g4_run_id: null }],
    // A preview dry-run digest must never confirm a production apply.
    ["environment", { ...BASE, environment: "production" }],
    ["environment null", { ...BASE, environment: null }],
  ];
  const base = computePlanDigest(BASE);
  for (const [field, variant] of variants) {
    assert.notEqual(computePlanDigest(variant), base, `${field} must change the digest`);
  }
});

test("inputs_sha256 binds the step inputs and the pre-apply dump key", () => {
  const none = computeInputsSha256(null, null);
  assert.match(none, /^[0-9a-f]{64}$/);
  assert.notEqual(computeInputsSha256({ ns: "users" }, null), none);
  assert.notEqual(computeInputsSha256(null, "dumps/a"), none);
  assert.notEqual(computeInputsSha256(null, "dumps/a"), computeInputsSha256(null, "dumps/b"));
  assert.equal(computeInputsSha256({ b: 1, a: 2 }, "k"), computeInputsSha256({ a: 2, b: 1 }, "k"));
});

test("a plan that is not plain JSON is refused rather than hashed lossily", () => {
  for (const plan of [
    { at: new Date(0) },
    { n: Number.NaN },
    { n: Number.POSITIVE_INFINITY },
    { u: undefined },
    [undefined],
    { big: 1n },
    { fn: () => 1 },
    new Map([["a", 1]]),
  ]) {
    assert.throws(() => computePlanDigest({ ...BASE, plan }), TypeError);
  }
});

test("the operator's digest is trimmed and lower-cased", () => {
  assert.equal(normalizeConfirmedDigest("  0123456789ABCDEF \n"), "0123456789abcdef");
  assert.equal(normalizeConfirmedDigest(undefined), undefined);
});

test("assertDigestConfirmed accepts only the fresh digest", () => {
  const fresh = computePlanDigest(BASE);
  assert.doesNotThrow(() => assertDigestConfirmed(fresh, fresh));
  assert.doesNotThrow(() => assertDigestConfirmed(` ${fresh.toUpperCase()} `, fresh));

  const cases: Array<[string | undefined, DigestConfirmationError["reason"]]> = [
    [undefined, "missing"],
    ["", "missing"],
    ["   ", "missing"],
    ["0123", "malformed"],
    ["0123456789abcdefg", "malformed"],
    ["z123456789abcdef", "malformed"],
    [fresh === "0123456789abcdef" ? "fedcba9876543210" : "0123456789abcdef", "mismatch"],
  ];
  for (const [confirmed, reason] of cases) {
    assert.throws(
      () => assertDigestConfirmed(confirmed, fresh),
      (error: unknown) =>
        error instanceof DigestConfirmationError &&
        error.reason === reason &&
        error.freshDigest === fresh &&
        error.message.includes(fresh),
      `${String(confirmed)} must be refused as ${reason}`,
    );
  }
});

test("a mismatch names every digest input, so the operator knows what to compare", () => {
  assert.throws(
    () => assertDigestConfirmed("0123456789abcdef", "fedcba9876543210"),
    (error: unknown) => {
      assert.ok(error instanceof DigestConfirmationError);
      for (const input of ["live state", "image", "G4 run", "environment", "pre-apply dump key"]) {
        assert.ok(error.message.includes(input), `the mismatch message must name ${input}`);
      }
      assert.match(error.message, /fedcba9876543210/);
      return true;
    },
  );
});
