import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { mongodBinary } from "../src/record/mongod.ts";
import { suiteEnv } from "../src/record/nest.ts";

const CLOCK = fileURLToPath(new URL("../src/record/nest-clock.cjs", import.meta.url));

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
