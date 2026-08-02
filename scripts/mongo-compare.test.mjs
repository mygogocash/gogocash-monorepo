import assert from "node:assert/strict";
import { test } from "node:test";

import { dbNameFromUri, redactUri } from "./mongo-compare.mjs";

// The safety-critical property: this tool prints the URI it connected to, so a
// password must NEVER survive redaction — not in normal output and not in the
// error path. These run without a database.
test("redactUri > given credentials in the URI > then the password never appears", () => {
  const uri =
    "mongodb+srv://gogocash_admin:sup3r-s3cret-p4ss@cluster0.abcd1.mongodb.net/gogocash?retryWrites=true";
  const redacted = redactUri(uri);

  assert.ok(!redacted.includes("sup3r-s3cret-p4ss"), "password leaked");
  assert.ok(!redacted.includes("gogocash_admin"), "username leaked");
  assert.equal(
    redacted,
    "mongodb+srv://<user>:<redacted>@cluster0.abcd1.mongodb.net/gogocash",
  );
});

test("redactUri > given a credential-less URI > then host and db are kept", () => {
  assert.equal(
    redactUri("mongodb://mongo.railway.internal:27017/gogocash"),
    "mongodb://mongo.railway.internal:27017/gogocash",
  );
});

test("redactUri > given the query string > then it is dropped", () => {
  // Query params can carry auth material (e.g. authSource, tlsCertificateKeyFile).
  const redacted = redactUri(
    "mongodb://u:p@host:27017/db?replicaSet=rs0&authSource=admin",
  );
  assert.ok(!redacted.includes("replicaSet"));
  assert.ok(!redacted.includes("authSource"));
});

test("redactUri > given an unparseable value > then it does not throw or echo input", () => {
  const redacted = redactUri("not-a-uri-with-s3cret");
  assert.equal(redacted, "<unparseable uri>");
  assert.ok(!redacted.includes("s3cret"));
});

// Mongoose silently defaults to the `test` database when the URI has no path —
// a documented staging footgun, so the tool must detect and surface it.
test("dbNameFromUri > given a database path > then it is returned", () => {
  assert.equal(dbNameFromUri("mongodb://host:27017/gogocash"), "gogocash");
});

test("dbNameFromUri > given no database path > then null signals the driver default", () => {
  assert.equal(dbNameFromUri("mongodb://host:27017"), null);
  assert.equal(dbNameFromUri("mongodb://host:27017/"), null);
});

test("dbNameFromUri > given a path plus query > then only the db name is returned", () => {
  assert.equal(
    dbNameFromUri("mongodb://host:27017/gogocash?replicaSet=rs0"),
    "gogocash",
  );
});
