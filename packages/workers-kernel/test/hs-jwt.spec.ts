import { createHmac } from "node:crypto";

import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { verifyNestHs } from "../src/hs-jwt.ts";

/**
 * JWT cross-verification (migration program P2/W0 exit): every token below
 * goes to jsonwebtoken 9.0.3, the library the API verifies with, and to the
 * kernel. Both must accept or reject it, and accept it with the same claims.
 */
const T = 1_800_000_000; // a fixed clock, in seconds
const SECRETS = ["synthetic-jwt-secret-not-real", " padded secret ", "ünïcödé-sécret", "x"];
const ALGS = ["HS256", "HS384", "HS512"] as const;

function b64url(input: string | Uint8Array, encoding: BufferEncoding = "utf8"): string {
  return (typeof input === "string" ? Buffer.from(input, encoding) : Buffer.from(input)).toString("base64url");
}

function sign(input: string, secret: string, alg: string): string {
  const bits = alg.slice(2);
  return createHmac(`sha${bits}`, Buffer.from(secret)).update(input).digest("base64url");
}

/** A token from raw header and payload segments, signed over exactly those. */
function craft(headerSegment: string, payloadSegment: string, secret: string, alg = "HS256"): string {
  return `${headerSegment}.${payloadSegment}.${sign(`${headerSegment}.${payloadSegment}`, secret, alg)}`;
}

function oracle(token: string, secret: string): { ok: boolean; header?: unknown; payload?: unknown } {
  try {
    const { header, payload } = jwt.verify(token, secret, { clockTimestamp: T, complete: true });
    return { ok: true, header, payload };
  } catch {
    return { ok: false };
  }
}

async function kernel(token: string, secret: string): Promise<{ ok: boolean; header?: unknown; payload?: unknown }> {
  const result = await verifyNestHs(token, secret, T * 1000 + 999);
  return result.ok ? { ok: true, header: result.header, payload: result.payload } : { ok: false };
}

function corpus(): Array<{ name: string; token: string; secret: string }> {
  const cases: Array<{ name: string; token: string; secret: string }> = [];
  const add = (name: string, token: string, secret: string) => cases.push({ name, token, secret });
  const member = { userId: "66f000000000000000000001", firebaseId: "uid-1", session_version: 3 };

  for (const secret of SECRETS) {
    for (const algorithm of ALGS) {
      add(`valid ${algorithm}`, jwt.sign({ ...member, iat: T - 10, exp: T + 100 }, secret, { algorithm, noTimestamp: true }), secret);
      add(`no exp ${algorithm}`, jwt.sign({ ...member, iat: T - 10 }, secret, { algorithm, noTimestamp: true }), secret);
    }
    const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const p = (claims: object) => b64url(JSON.stringify(claims));
    add("exp == now", craft(h, p({ ...member, exp: T }), secret), secret);
    add("exp == now + 1", craft(h, p({ ...member, exp: T + 1 }), secret), secret);
    add("exp fractional", craft(h, p({ ...member, exp: T + 0.5 }), secret), secret);
    add("exp string", craft(h, p({ ...member, exp: String(T + 100) }), secret), secret);
    add("exp null", craft(h, p({ ...member, exp: null }), secret), secret);
    add("nbf == now", craft(h, p({ ...member, nbf: T }), secret), secret);
    add("nbf == now + 1", craft(h, p({ ...member, nbf: T + 1 }), secret), secret);
    add("nbf string", craft(h, p({ ...member, nbf: "0" }), secret), secret);
    add("refresh typ", craft(h, p({ ...member, typ: "refresh", exp: T + 100 }), secret), secret);
    add("wrong secret", craft(h, p(member), `${secret}!`), secret);
    add("empty payload object", craft(h, p({}), secret), secret);
    add("payload array", craft(h, b64url("[1,2]"), secret), secret);
    add("payload number", craft(h, b64url("42"), secret), secret);
    add("payload null with typ JWT", craft(h, b64url("null"), secret), secret);
    add("payload invalid JSON with typ JWT", craft(h, b64url("{nope"), secret), secret);
    add("payload JSON string of JSON with typ JWT", craft(h, b64url(JSON.stringify(JSON.stringify(member))), secret), secret);
    const plain = b64url(JSON.stringify({ alg: "HS256" }));
    add("payload null without typ", craft(plain, b64url("null"), secret), secret);
    add("payload text without typ", craft(plain, b64url("hello"), secret), secret);
    add("payload JSON string of JSON without typ", craft(plain, b64url(JSON.stringify(JSON.stringify(member))), secret), secret);
    add("unicode claims", craft(h, p({ ...member, name: "ทดสอบ 🚀" }), secret), secret);
    add("invalid utf-8 in payload", craft(plain, b64url(Uint8Array.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0xfe, 0x22, 0x7d])), secret), secret);
    add("latin1 header bytes", craft(b64url(Uint8Array.from([...Buffer.from('{"alg":"HS256","x":"'), 0xe9, ...Buffer.from('"}')])), p(member), secret), secret);

    // Header shapes
    add("alg none unsigned", `${b64url(JSON.stringify({ alg: "none" }))}.${p(member)}.`, secret);
    add("alg none signed", craft(b64url(JSON.stringify({ alg: "none" })), p(member), secret), secret);
    add("alg RS256 with HMAC", craft(b64url(JSON.stringify({ alg: "RS256" })), p(member), secret), secret);
    add("alg lowercase", craft(b64url(JSON.stringify({ alg: "hs256" })), p(member), secret), secret);
    add("alg missing", craft(b64url(JSON.stringify({ typ: "JWT" })), p(member), secret), secret);
    add("header array", craft(b64url("[]"), p(member), secret), secret);
    add("header zero", craft(b64url("0"), p(member), secret), secret);
    add("header one", craft(b64url("1"), p(member), secret), secret);
    add("header not JSON", craft(b64url("not json"), p(member), secret), secret);
    add("HS384 header, HS256 signature", craft(b64url(JSON.stringify({ alg: "HS384" })), p(member), secret, "HS256"), secret);

    // Encoding edges
    add("header with a lone trailing digit", craft(`${h}A`, p(member), secret), secret);
    add("payload with a lone trailing digit", craft(h, `${p(member)}Q`, secret), secret);
    const nonCanonicalHeader = h.slice(0, -1) + String.fromCharCode(h.charCodeAt(h.length - 1) ^ 1);
    add("header with non-canonical final digit", craft(nonCanonicalHeader, p(member), secret), secret);
    const valid = craft(h, p(member), secret);
    const [vh, vp, vs] = valid.split(".");
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(vs[vs.length - 1]);
    const twin = alphabet[(last & ~0b1111) | ((last + 1) & 0b1111)];
    add("signature with non-canonical final digit", `${vh}.${vp}.${vs.slice(0, -1)}${twin}`, secret);
    add("signature with padding", `${valid}=`, secret);
    add("base64 plus in signature", `${vh}.${vp}.${vs.slice(0, -1)}+`, secret);
    add("four parts", `${valid}.x`, secret);
    add("two parts", `${vh}.${vp}`, secret);
    add("leading space", ` ${valid}`, secret);
    add("trailing newline", `${valid}\n`, secret);
    add("empty", "", secret);
  }
  return cases;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("verifyNestHs against jsonwebtoken 9.0.3", () => {
  it("gives the same verdict and claims for every crafted token", async () => {
    const mismatches: string[] = [];
    const verdicts = { accepted: 0, rejected: 0 };
    for (const { name, token, secret } of corpus()) {
      const expected = oracle(token, secret);
      const actual = await kernel(token, secret);
      verdicts[expected.ok ? "accepted" : "rejected"] += 1;
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        mismatches.push(`${name} [${JSON.stringify(secret)}]: jsonwebtoken ${JSON.stringify(expected)} kernel ${JSON.stringify(actual)}`);
      }
    }
    expect(mismatches).toEqual([]);
    expect(verdicts.accepted).toBeGreaterThan(40);
    expect(verdicts.rejected).toBeGreaterThan(80);
  });

  it("gives the same verdict for 4,000 random mutations of valid tokens", async () => {
    const random = mulberry32(3436);
    const pool = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.+/= ";
    const secret = SECRETS[0];
    const seeds = ALGS.map((algorithm) =>
      jwt.sign({ userId: "66f000000000000000000001", session_version: 0, exp: T + 100 }, secret, { algorithm, noTimestamp: true }),
    );
    const mismatches: string[] = [];
    for (let round = 0; round < 4000; round += 1) {
      let token = seeds[round % seeds.length];
      const edits = 1 + Math.floor(random() * 3);
      for (let edit = 0; edit < edits; edit += 1) {
        const at = Math.floor(random() * token.length);
        const kind = random();
        const char = pool[Math.floor(random() * pool.length)];
        token = kind < 0.6 ? token.slice(0, at) + char + token.slice(at + 1) : kind < 0.8 ? token.slice(0, at) + token.slice(at + 1) : token.slice(0, at) + char + token.slice(at);
      }
      const expected = oracle(token, secret);
      const actual = await kernel(token, secret);
      if (JSON.stringify(actual) !== JSON.stringify(expected)) mismatches.push(`${JSON.stringify(token)}: ${JSON.stringify(expected)} vs ${JSON.stringify(actual)}`);
    }
    expect(mismatches.slice(0, 10)).toEqual([]);
  });
});

describe("verifyNestHs clock", () => {
  it("given a clock that is not epoch milliseconds > then it throws, so no exp check is skipped", async () => {
    const secret = SECRETS[0];
    const token = jwt.sign({ iat: T - 10, exp: T - 1 }, secret, { noTimestamp: true });
    for (const nowMs of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, T]) {
      await expect(verifyNestHs(token, secret, nowMs), String(nowMs)).rejects.toThrow(/epoch milliseconds/);
    }
    // With a real millisecond clock the same token is expired, as jsonwebtoken says.
    expect(await verifyNestHs(token, secret, T * 1000)).toEqual({ ok: false, reason: "expired" });
  });
});
