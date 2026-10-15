import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { goldenRequestBodyBytes } from "../src/index.ts";
import { recordedRequest, sendGoldenRequest } from "../src/record/recorder.ts";
import { checkMongodBinary, mongodBinary } from "../src/record/mongod.ts";
import { setNestClock, startLocalNest, suiteEnv } from "../src/record/nest.ts";

const CLOCK = fileURLToPath(new URL("../src/record/nest-clock.cjs", import.meta.url));
const PACKAGE = fileURLToPath(new URL("../", import.meta.url));
const RECORD = fileURLToPath(new URL("../bin/record.ts", import.meta.url));
const COUNTRIES_SUITE = fileURLToPath(new URL("../../../apps/customer-api/test/golden/countries.suite.ts", import.meta.url));
const COUNTRIES_FIXTURE = fileURLToPath(new URL("../../../apps/customer-api/test/golden/countries.golden.json", import.meta.url));

/** bin/record.ts with no real mongod: GOLDEN_MONGOD_BINARY points nowhere unless a test says otherwise. */
function record(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [RECORD, ...args], {
    env: { PATH: process.env.PATH, GOLDEN_MONGOD_BINARY: "/nonexistent/mongod", ...env },
    encoding: "utf8",
  });
}

/** A fake mongod: a shell script with the given body, in a fresh directory. */
function fakeMongod(body: string, mode = 0o755): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "golden-mongod-test-"));
  const path = join(dir, "mongod");
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode });
  chmodSync(path, mode);
  return { dir, path };
}

describe("the recording clock (src/record/nest-clock.cjs)", () => {
  it("freezes Date at GOLDEN_NOW_MS, keeps real Date instances named Date, moves on IPC, and binds servers to loopback", () => {
    const probe = `
      const http = require('node:http');
      const fixed = new Date();
      const out = { now: Date.now(), iso: fixed.toISOString(), name: Date.name, real: fixed instanceof Date, parsed: new Date(0).getTime(), str: typeof Date() };
      const server = http.createServer(() => undefined).listen(0, () => {
        out.host = server.address().address;
        server.close();
        process.send = (message) => { out.ack = message.goldenNowAck; return true; };
        process.emit('message', { goldenNowMs: 1790086400000 });
        out.moved = new Date().toISOString();
        console.log(JSON.stringify(out));
        process.exit(0);
      });`;
    const run = spawnSync(process.execPath, ["-r", CLOCK, "-e", probe], {
      env: { PATH: process.env.PATH, GOLDEN_NOW_MS: "1790000000000" },
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim())).toEqual({
      now: 1_790_000_000_000,
      iso: "2026-09-21T14:13:20.000Z",
      name: "Date",
      real: true,
      parsed: 0,
      str: "string",
      host: "127.0.0.1",
      ack: 1_790_086_400_000,
      moved: "2026-09-22T14:13:20.000Z",
    });
  });

  it("refuses to load without an epoch-millisecond GOLDEN_NOW_MS", () => {
    const run = spawnSync(process.execPath, ["-r", CLOCK, "-e", "0"], { env: { PATH: process.env.PATH }, encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("GOLDEN_NOW_MS");
  });
});

describe("the recorder's API environment", () => {
  it("takes a suite's flags and refuses its own keys, credentials and addresses", () => {
    expect(suiteEnv({ FLASH_SALE_ENABLED: "1" })).toEqual({ FLASH_SALE_ENABLED: "1" });
    for (const name of ["JWT_ADMIN_SECRET", "MONGO_URI", "PORT", "NODE_OPTIONS", "R2_PUBLIC_BASE_URL", "API_KEY", "lowercase"]) {
      expect(() => suiteEnv({ [name]: "x" }), name).toThrow(/may not set/);
    }
  });

  it("finds mongod at GOLDEN_MONGOD_BINARY, else in mongodb-memory-server's cache", () => {
    expect(mongodBinary({ GOLDEN_MONGOD_BINARY: "/opt/mongod" })).toBe("/opt/mongod");
    expect(mongodBinary({})).toMatch(/\.cache\/mongodb-binaries\/mongod-.+-8\.0\.28$/);
  });
});

describe("bin/record.ts exit codes: 1 is drift, 2 is usage or an unreadable committed fixture, 3 is a recording that failed", () => {
  it("--check without a committed fixture exits 2 before recording", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-record-"));
    try {
      const run = record(["--suite", COUNTRIES_SUITE, "--out", join(dir, "missing.json"), "--check"]);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toContain("no committed fixture to check");
      expect(run.stderr).not.toContain("recording failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--check against a file that is not JSON exits 2", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-record-"));
    try {
      writeFileSync(join(dir, "bad.json"), "{not json");
      const run = record(["--suite", COUNTRIES_SUITE, "--out", join(dir, "bad.json"), "--check"]);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toContain("not a golden fixture:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--check against JSON that is not a golden fixture exits 2", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-record-"));
    try {
      writeFileSync(join(dir, "other.json"), '{"schema":"other"}');
      const run = record(["--suite", COUNTRIES_SUITE, "--out", join(dir, "other.json"), "--check"]);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stderr).toContain("not a golden fixture: schema: expected gogocash.golden-http.v1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a recording that cannot start exits 3, not 1", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-record-"));
    try {
      copyFileSync(COUNTRIES_FIXTURE, join(dir, "countries.golden.json"));
      const run = record(["--suite", COUNTRIES_SUITE, "--out", join(dir, "countries.golden.json"), "--check"]);
      expect(run.status, run.stderr).toBe(3);
      expect(run.stderr).toContain("golden: recording failed: golden: no mongod at /nonexistent/mongod");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an error that escapes the recording exits 3, not 1 (1 is DRIFT to the --all check)", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "golden-record-"));
    const mongod = fakeMongod('echo "db version v8.0.28"');
    try {
      // A timer throws while the recording waits on mongod: nothing awaits it, so only a process-level handler can map it.
      writeFileSync(join(dir, "timer.suite.mjs"), 'setTimeout(() => { throw new Error("escaped the recording"); }, 100);\nexport default { op: "GET /x", scenarios: [] };\n');
      copyFileSync(COUNTRIES_FIXTURE, join(dir, "countries.golden.json"));
      const run = record(["--suite", join(dir, "timer.suite.mjs"), "--out", join(dir, "countries.golden.json"), "--check"], {
        GOLDEN_MONGOD_BINARY: mongod.path,
      });
      expect(run.status, run.stderr).toBe(3);
      expect(run.stderr).toContain("golden: recording failed: escaped the recording");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(mongod.dir, { recursive: true, force: true });
    }
  });

  it("usage errors exit 2, never 1", { timeout: 30_000 }, () => {
    for (const args of [
      ["--suite", COUNTRIES_SUITE],
      ["--all"],
      ["--all", "--list", "--check"],
      ["--suite", COUNTRIES_SUITE, "--out", "b.json", "--summary", "s.md"],
      ["--bogus"],
    ]) {
      const run = record(args);
      expect(run.status, args.join(" ")).toBe(2);
      expect(run.stderr, args.join(" ")).toMatch(/^usage:/);
    }
  });
});

describe("the recorder's API process (src/record/nest.ts)", () => {
  it("rejects a clock move once the API has exited, instead of an unhandled 'error' event", { timeout: 30_000 }, async () => {
    const child = spawn(process.execPath, ["-e", "0"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    await once(child, "exit");
    await expect(setNestClock(child, 1_790_086_400_000)).rejects.toMatchObject({ code: "ERR_IPC_CHANNEL_CLOSED" });
  });

  it("fails the boot at once, naming the spawn error, when the API cannot start", { timeout: 30_000 }, async () => {
    const missing = join(tmpdir(), `golden-no-such-api-dir-${process.pid}`);
    await expect(
      startLocalNest({ apiDir: missing, mongoUri: "mongodb://127.0.0.1:1/golden", nowMs: 0, env: {}, children: [] }),
    ).rejects.toThrow(/golden: the API did not start: spawn .* ENOENT/);
  });
});

describe("checkMongodBinary (src/record/mongod.ts)", () => {
  it("refuses a missing binary", () => {
    expect(() => checkMongodBinary("/nonexistent/mongod")).toThrow(/no mongod at \/nonexistent\/mongod; set GOLDEN_MONGOD_BINARY/);
  });

  it("refuses another version", () => {
    const fake = fakeMongod('echo "db version v7.0.14"');
    try {
      expect(() => checkMongodBinary(fake.path)).toThrow(/is not mongod 8\.0\.28/);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });

  it("names a binary that cannot run", () => {
    const fake = fakeMongod('echo "mongod: error while loading shared libraries: libcurl.so.4: cannot open shared object file" >&2\nexit 127');
    try {
      expect(() => checkMongodBinary(fake.path)).toThrow(/does not run: mongod: error while loading shared libraries: libcurl\.so\.4/);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });

  it("names a file it may not execute", () => {
    const fake = fakeMongod('echo "db version v8.0.28"', 0o644);
    try {
      expect(() => checkMongodBinary(fake.path)).toThrow(/does not run: EACCES/);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });

  it("accepts 8.0.28 and passes the SERVER-121912 tunable", () => {
    const fake = fakeMongod('[ "$GLIBC_TUNABLES" = "glibc.pthread.rseq=1" ] || { echo "no rseq tunable" >&2; exit 3; }\necho "db version v8.0.28"\necho "Build Info: {}"');
    try {
      expect(checkMongodBinary(fake.path)).toBe(fake.path);
    } finally {
      rmSync(fake.dir, { recursive: true, force: true });
    }
  });
});

describe("the recorder's import closure", () => {
  it("stays inside the package and never reaches src/load.ts (which loads the sync bridge)", () => {
    const reached = new Set<string>();
    const queue = [RECORD];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (reached.has(file)) continue;
      reached.add(file);
      if (!file.startsWith(PACKAGE)) continue;
      for (const [, specifier] of readFileSync(file, "utf8").matchAll(/(?:\bfrom\s+|\bimport\(\s*)"(\.{1,2}\/[^"]+)"/g)) {
        queue.push(resolve(dirname(file), specifier));
      }
    }
    expect([...reached].filter((file) => !file.startsWith(PACKAGE))).toEqual([]);
    expect([...reached]).not.toContain(resolve(PACKAGE, "src/load.ts"));
  });
});

type SeenRequest = { readonly method: string; readonly rawHeaders: readonly string[]; readonly body: Buffer };

/** A loopback server that records each request's raw header pairs and body bytes, then answers 200 "ok". */
async function recordingServer(): Promise<{ port: number; seen: SeenRequest[]; close(): Promise<void> }> {
  const seen: SeenRequest[] = [];
  const server = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ method: request.method ?? "", rawHeaders: request.rawHeaders, body: Buffer.concat(chunks) });
      response.end("ok");
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
  return {
    port: (server.address() as AddressInfo).port,
    seen,
    close: () =>
      new Promise<void>((closed) => {
        server.closeAllConnections();
        server.close(() => closed());
      }),
  };
}

/** The lowercase names of a server's raw header pairs, in the order they arrived. */
const names = (rawHeaders: readonly string[]): string[] => rawHeaders.filter((_, index) => index % 2 === 0).map((name) => name.toLowerCase());

/** The value of one header in a server's raw header pairs, or undefined. */
const valueOf = (rawHeaders: readonly string[], name: string): string | undefined => {
  const at = names(rawHeaders).indexOf(name);
  return at === -1 ? undefined : rawHeaders[at * 2 + 1];
};

describe("request bodies on the wire (src/record/recorder.ts)", () => {
  it("sends no framing header for GET, HEAD, OPTIONS or DELETE without a body, and records exactly the suite's headers", async () => {
    const headers = { origin: "https://admin-preview.gogocash.co" };
    const server = await recordingServer();
    try {
      for (const method of ["GET", "HEAD", "OPTIONS", "DELETE"]) {
        const sent = recordedRequest({ method, path: "/admin/countries", headers }, headers);
        expect(sent.headers, method).toEqual(headers);
        expect(sent, method).not.toHaveProperty("body");
        await sendGoldenRequest(server.port, sent, null, `row ${method}`);
      }
      expect(server.seen.map((request) => request.method)).toEqual(["GET", "HEAD", "OPTIONS", "DELETE"]);
      for (const request of server.seen) {
        expect(names(request.rawHeaders), request.method).not.toContain("content-length");
        expect(names(request.rawHeaders), request.method).not.toContain("transfer-encoding");
        expect(request.body.length, request.method).toBe(0);
      }
    } finally {
      await server.close();
    }
  });

  it("sends and records content-length 0 for a bodiless POST", async () => {
    const server = await recordingServer();
    try {
      const sent = recordedRequest({ method: "POST", path: "/admin/countries", headers: {} }, {});
      expect(sent.headers).toEqual({ "content-length": "0" });
      await sendGoldenRequest(server.port, sent, null, "row POST");
      expect(valueOf(server.seen[0]!.rawHeaders, "content-length")).toBe("0");
      expect(server.seen[0]!.body.length).toBe(0);
    } finally {
      await server.close();
    }
  });

  it("sends a text body's exact bytes, and records content-length after the suite's own headers", async () => {
    const headers = { "content-type": "application/json", origin: "https://admin-preview.gogocash.co" };
    const server = await recordingServer();
    try {
      const sent = recordedRequest({ method: "PUT", path: "/admin/home-layout", headers, body: { text: '{"a":"é"}' } }, headers);
      expect(Object.keys(sent.headers)).toEqual(["content-type", "origin", "content-length"]);
      expect(sent.headers["content-length"]).toBe(String(Buffer.byteLength('{"a":"é"}')));
      await sendGoldenRequest(server.port, sent, null, "row PUT");
      expect(server.seen[0]!.body.equals(Buffer.from('{"a":"é"}', "utf8"))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("sends a 262145-byte parts body exactly, on OPTIONS", async () => {
    const body = { parts: [{ text: '{"a":"' }, { repeat: "x", count: 262_137 }, { text: '"}' }] };
    const server = await recordingServer();
    try {
      const sent = recordedRequest({ method: "OPTIONS", path: "/admin/home-layout", headers: {}, body }, {});
      expect(sent.headers["content-length"]).toBe("262145");
      await sendGoldenRequest(server.port, sent, null, "row OPTIONS");
      expect(server.seen[0]!.body.equals(Buffer.from(goldenRequestBodyBytes(body)))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("sends a body with transfer-encoding chunked as chunks: no content-length, and the exact bytes", async () => {
    const body = { parts: [{ text: '{"a":"' }, { repeat: "x", count: 200_000 }, { text: '"}' }] };
    const headers = { "transfer-encoding": "chunked" };
    const server = await recordingServer();
    try {
      const sent = recordedRequest({ method: "PUT", path: "/admin/app-open-popups", headers, body }, headers);
      expect(sent.headers).toEqual({ "transfer-encoding": "chunked" });
      await sendGoldenRequest(server.port, sent, null, "row chunked");
      expect(names(server.seen[0]!.rawHeaders)).toContain("transfer-encoding");
      expect(names(server.seen[0]!.rawHeaders)).not.toContain("content-length");
      expect(server.seen[0]!.body.equals(Buffer.from(goldenRequestBodyBytes(body)))).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("refuses, before sending, a suite whose content-length is not the body's length or whose framing name is not lowercase", () => {
    expect(() => recordedRequest({ method: "PUT", path: "/x", headers: { "content-length": "3" }, body: { text: "{}" } }, { "content-length": "3" })).toThrow(
      /content-length/,
    );
    expect(() => recordedRequest({ method: "PUT", path: "/x", headers: { "Content-Length": "2" }, body: { text: "{}" } }, { "Content-Length": "2" })).toThrow(
      /lowercase/,
    );
    expect(() => recordedRequest({ method: "POST", path: "/x", headers: { "content-length": "5" } }, { "content-length": "5" })).toThrow(/content-length/);
  });

  it("records the answer when the server replies and then resets the connection during a chunked body, and ignores the later socket error", async () => {
    // The server answers at once and stops reading, so the client is still writing when the reset arrives.
    const server = createNetServer((socket) => {
      let head = "";
      let answered = false;
      socket.on("data", (chunk: Buffer) => {
        if (answered) return;
        head += chunk.toString("latin1");
        if (!head.includes("\r\n\r\n")) return;
        answered = true;
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok", () => {
          socket.pause();
          setTimeout(() => socket.resetAndDestroy(), 50);
        });
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
    try {
      const port = (server.address() as AddressInfo).port;
      const body = { parts: [{ repeat: "x", count: 1_048_576 }] };
      const sent = recordedRequest({ method: "PUT", path: "/x", headers: { "transfer-encoding": "chunked" }, body }, { "transfer-encoding": "chunked" });
      const answer = await sendGoldenRequest(port, sent, null, "row reset");
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({ text: "ok" });
    } finally {
      server.close();
    }
  });

  it("fails the recording, naming the row, when the connection dies before any answer", async () => {
    const server = createNetServer((socket) => {
      socket.on("data", () => socket.resetAndDestroy());
      socket.on("error", () => undefined);
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", () => listening()));
    try {
      const port = (server.address() as AddressInfo).port;
      const sent = recordedRequest({ method: "GET", path: "/x", headers: {} }, {});
      await expect(sendGoldenRequest(port, sent, null, "scenario one request 3")).rejects.toThrow(/scenario one request 3/);
    } finally {
      server.close();
    }
  });
});
