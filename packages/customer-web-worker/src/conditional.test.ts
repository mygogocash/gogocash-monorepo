import assert from "node:assert/strict";
import { test } from "node:test";
import {
  conditionalResponse,
  notModified,
  parseEntityTags,
  weakMatch,
} from "./conditional.ts";

test("parseEntityTags parses strong, weak, wildcard, and skips malformed entries linearly", () => {
  assert.deepEqual(parseEntityTags('"a", W/"b", *'), ['"a"', 'W/"b"', "*"]);
  assert.deepEqual(parseEntityTags('  W/"v1" ,  "v2" '), ['W/"v1"', '"v2"']);
  assert.deepEqual(parseEntityTags('bad-token, "good", W/unterminated'), [
    '"good"',
  ]);
});

test("parseEntityTags handles pathological input in linear time", () => {
  const pathological = `${"W/".repeat(25_000)}not-a-quote`;
  const start = Date.now();
  assert.deepEqual(parseEntityTags(pathological), []);
  assert.ok(Date.now() - start < 200);
});

test("weakMatch implements weak ETag comparison", () => {
  assert.equal(weakMatch('W/"abc"', '"abc"'), true);
  assert.equal(weakMatch('"abc"', 'W/"abc"'), true);
  assert.equal(weakMatch('W/"abc"', 'W/"abc"'), true);
  assert.equal(weakMatch('"abc"', '"def"'), false);
});

test("notModified checks method, status, If-None-Match precedence, and If-Modified-Since", () => {
  const headers = {
    etag: '"v1"',
    "last-modified": "Wed, 15 Nov 2026 00:00:00 GMT",
  };
  const baseRes = () => new Response("body", { status: 200, headers });

  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        method: "POST",
        headers: { "if-none-match": '"v1"' },
      }),
      baseRes(),
    ),
    false,
  );
  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        headers: { "if-none-match": '"v1"' },
      }),
      new Response("missing", { status: 404, headers }),
    ),
    false,
  );
  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        headers: { "if-none-match": 'W/"v1"' },
      }),
      baseRes(),
    ),
    true,
  );
  // RFC 9110: If-None-Match present ignores If-Modified-Since.
  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        headers: {
          "if-none-match": '"other"',
          "if-modified-since": "Thu, 16 Nov 2026 00:00:00 GMT",
        },
      }),
      baseRes(),
    ),
    false,
  );
  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        headers: { "if-modified-since": "Wed, 15 Nov 2026 00:00:00 GMT" },
      }),
      baseRes(),
    ),
    true,
  );
  assert.equal(
    notModified(
      new Request("https://app.example.test/a", {
        headers: { "if-modified-since": "Tue, 14 Nov 2026 00:00:00 GMT" },
      }),
      baseRes(),
    ),
    false,
  );
});

test("conditionalResponse returns 304 without body headers while keeping cache and security headers", async () => {
  const res = new Response("hello", {
    status: 200,
    headers: {
      etag: '"v1"',
      "last-modified": "Wed, 15 Nov 2026 00:00:00 GMT",
      "cache-control": "public, immutable",
      "content-type": "application/javascript",
      "content-length": "5",
      "content-encoding": "br",
      "x-content-type-options": "nosniff",
      vary: "Accept-Encoding",
    },
  });
  const out = conditionalResponse(
    new Request("https://app.example.test/_expo/a.js", {
      headers: { "if-none-match": '"v1"' },
    }),
    res,
  );
  assert.equal(out.status, 304);
  assert.equal(await out.text(), "");
  assert.equal(out.headers.get("etag"), '"v1"');
  assert.equal(out.headers.get("cache-control"), "public, immutable");
  assert.equal(out.headers.get("x-content-type-options"), "nosniff");
  assert.equal(out.headers.get("vary"), "Accept-Encoding");
  assert.equal(out.headers.get("content-type"), null);
  assert.equal(out.headers.get("content-length"), null);
  assert.equal(out.headers.get("content-encoding"), null);
});
