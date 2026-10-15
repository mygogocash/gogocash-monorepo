import { describe, expect, it } from "vitest";

import { diffResponse, goldenBody, goldenHeaders, goldenRequest, goldenRequestBodyBytes, goldenResponse, type GoldenResponse } from "../src/index.ts";

describe("goldenHeaders", () => {
  it("drops only the transport headers Node's server adds, lowercases names, joins repeats and sorts", () => {
    expect(
      goldenHeaders([
        ["Vary", "Origin"],
        ["Date", "Mon, 21 Sep 2026 13:33:20 GMT"],
        ["Connection", "keep-alive"],
        ["Keep-Alive", "timeout=5"],
        ["Content-Type", "application/json; charset=utf-8"],
        ["vary", "Accept"],
      ]),
    ).toEqual({ "content-type": "application/json; charset=utf-8", vary: "Origin, Accept" });
  });
});

describe("goldenBody and goldenResponse", () => {
  it("keeps valid UTF-8 as text and anything else as base64", () => {
    expect(goldenBody(new TextEncoder().encode('{"a":"é"}'))).toEqual({ text: '{"a":"é"}' });
    expect(goldenBody(Uint8Array.from([0xc3, 0x28]))).toEqual({ base64: "wyg=" });
  });

  it("reads a Worker's Response into the fixture's shape", async () => {
    const response = new Response('{"ok":true}', { status: 201, headers: { "Content-Type": "application/json; charset=utf-8", ETag: 'W/"b-x"' } });
    expect(await goldenResponse(response)).toEqual({ status: 201, headers: { "content-type": "application/json; charset=utf-8", etag: 'W/"b-x"' }, body: { text: '{"ok":true}' } });
  });
});

describe("goldenRequest", () => {
  it("rebuilds the recorded request and mints its admin token for the scenario clock", () => {
    const request = goldenRequest({ method: "GET", path: "/admin/countries?x=1", headers: { origin: "https://admin.gogocash.co" }, auth: { admin: { sub: "64f0c0ffee0000000000a001" } } }, 1_790_000_000_000);
    expect(request.method).toBe("GET");
    expect(new URL(request.url).pathname + new URL(request.url).search).toBe("/admin/countries?x=1");
    expect(request.headers.get("origin")).toBe("https://admin.gogocash.co");
    expect(request.headers.get("authorization")).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  });
});

describe("goldenRequestBodyBytes", () => {
  it("builds the exact bytes of text, base64 and repeated parts", () => {
    expect(goldenRequestBodyBytes({ text: "é" })).toEqual(Uint8Array.from([0xc3, 0xa9]));
    expect(goldenRequestBodyBytes({ base64: "wyg=" })).toEqual(Uint8Array.from([0xc3, 0x28]));
    const bytes = goldenRequestBodyBytes({ parts: [{ text: '{"a":"' }, { repeat: "x", count: 262_137 }, { text: '"}' }] });
    expect(bytes.length).toBe(262_145);
    expect([...bytes.subarray(0, 6)]).toEqual([...new TextEncoder().encode('{"a":"')]);
    expect(bytes[6]).toBe(0x78);
    expect([...bytes.subarray(-2)]).toEqual([...new TextEncoder().encode('"}')]);
  });

  it("builds the empty body as zero bytes", () => {
    expect(goldenRequestBodyBytes({ text: "" }).length).toBe(0);
  });
});

describe("goldenRequest with a body", () => {
  const NOW_MS = Date.parse("2026-09-21T13:33:20.000Z");

  it("sends the recorded bytes and the recorded content-length, and adds no content-type", async () => {
    const request = goldenRequest({ method: "PUT", path: "/countries", headers: { "content-length": "2" }, body: { text: "{}" } }, NOW_MS);
    expect(request.method).toBe("PUT");
    expect(request.headers.get("content-length")).toBe("2");
    expect(request.headers.get("content-type")).toBeNull();
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(new TextEncoder().encode("{}"));
  });

  it("has a null body when the recording had none", () => {
    expect(goldenRequest({ method: "GET", path: "/countries", headers: {} }, NOW_MS).body).toBeNull();
    expect(goldenRequest({ method: "POST", path: "/countries", headers: { "content-length": "0" } }, NOW_MS).headers.get("content-length")).toBe("0");
  });
});

describe("diffResponse", () => {
  const recorded: GoldenResponse = { status: 200, headers: { etag: "a", vary: "Origin" }, body: { text: "{}" } };
  it("is empty for the same answer", () => {
    expect(diffResponse(recorded, structuredClone(recorded))).toEqual([]);
  });
  it("names every difference: the status, a changed, missing or extra header, and the body", () => {
    expect(diffResponse(recorded, { status: 500, headers: { etag: "b", "x-extra": "1" }, body: { text: "[]" } })).toEqual([
      "status 500, recorded 200",
      'header etag: "b", recorded "a"',
      'header vary: null, recorded "Origin"',
      'header x-extra: "1", recorded null',
      'body {"text":"[]"}, recorded {"text":"{}"}',
    ]);
  });
});
