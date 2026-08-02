import assert from "node:assert/strict";
import test from "node:test";

import {
  assertExpoTokenPresent,
  evaluateEasCapability,
  parseWhoamiHandle,
  redactSecret,
} from "./eas-agent-capability.mjs";

test("eas agent capability > given empty EXPO_TOKEN > then fails closed", () => {
  assert.equal(assertExpoTokenPresent({ EXPO_TOKEN: "" }).ok, false);
  assert.equal(assertExpoTokenPresent({ EXPO_TOKEN: "   " }).ok, false);
  assert.equal(assertExpoTokenPresent({}).ok, false);
});

test("eas agent capability > given a present EXPO_TOKEN > then passes the token gate", () => {
  const result = assertExpoTokenPresent({ EXPO_TOKEN: "expo-secret" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test("eas agent capability > given whoami handle line > then extracts it", () => {
  assert.deepEqual(parseWhoamiHandle("gogocash\n"), {
    ok: true,
    handle: "gogocash",
    errors: [],
  });
});

test("eas agent capability > given multi-word diagnostic > then rejects as not-a-handle", () => {
  const result = parseWhoamiHandle("Not logged in\n");
  assert.equal(result.ok, false);
  assert.equal(result.handle, null);
});

test("eas agent capability > given empty whoami output > then reports no output", () => {
  const result = parseWhoamiHandle("   \n");
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /no output/);
});

test("eas agent capability > given the token in text > then redacts every occurrence", () => {
  assert.equal(redactSecret("token=abc123 abc123", "abc123"), "token=*** ***");
  assert.equal(redactSecret("nothing here", ""), "nothing here");
});

test("eas agent capability > given token + logged-in whoami > then PASS with handle only, no token", () => {
  const result = evaluateEasCapability({
    env: { EXPO_TOKEN: "super-secret-token" },
    runWhoami: () => ({ code: 0, stdout: "gogocash\n", stderr: "" }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.loggedIn, true);
  assert.equal(result.handle, "gogocash");
  assert.ok(!JSON.stringify(result).includes("super-secret-token"));
});

test("eas agent capability > given no token > then never invokes whoami", () => {
  let invoked = false;
  const result = evaluateEasCapability({
    env: {},
    runWhoami: () => {
      invoked = true;
      return { code: 0, stdout: "gogocash\n", stderr: "" };
    },
  });
  assert.equal(invoked, false);
  assert.equal(result.ok, false);
  assert.match(result.errors.join("\n"), /EXPO_TOKEN/);
});

test("eas agent capability > given whoami non-zero exit > then FAIL and redacts token from stderr", () => {
  const token = "leaky-token-value";
  const result = evaluateEasCapability({
    env: { EXPO_TOKEN: token },
    runWhoami: () => ({
      code: 1,
      stdout: "",
      stderr: `Invalid token ${token}`,
    }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.loggedIn, false);
  const joined = result.errors.join("\n");
  assert.ok(!joined.includes(token), "token must be redacted from errors");
  assert.match(joined, /exit 1/);
});

test("eas agent capability > given token but whoami not-logged-in string > then FAIL", () => {
  const result = evaluateEasCapability({
    env: { EXPO_TOKEN: "present" },
    runWhoami: () => ({ code: 0, stdout: "Not logged in\n", stderr: "" }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.loggedIn, false);
});
