// The real API, booted from this checkout's apps/api exactly as `npm start`
// boots it (src/main.ts: helmet, body parsers, the exception filter, the
// validation pipe, CORS), with the golden clock preloaded (nest-clock.cjs).
//
// Its environment is built here from scratch, never inherited: the fixed
// public test secrets, the local replica set, TZ=UTC, NODE_ENV unset (the
// E2E stack's mode, scripts/e2e-stack.sh) and the suite's own flags. A
// developer's shell secrets therefore never reach it.
import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { fileURLToPath } from "node:url";

import { GOLDEN_ADMIN_SECRET } from "../tokens.ts";
import { freeLoopbackPort, sleep, stopChild } from "./process.ts";

/** JWT_SECRET for a recording: public, signs nothing a golden request sends. */
const GOLDEN_MEMBER_SECRET = "golden-member-secret-do-not-use";
const CLOCK = fileURLToPath(new URL("./nest-clock.cjs", import.meta.url));
/** A suite may set flags, never the recorder's own keys or anything shaped like a credential or an address. */
const SUITE_ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
const RESERVED = /(^(PATH|HOME|TZ|LANG|PORT|NODE_ENV|NODE_OPTIONS|GOLDEN_NOW_MS)$)|SECRET|TOKEN|PASSWORD|KEY|URI|URL|HOST|DSN/;

export interface LocalNest {
  readonly port: number;
  /** Moves the API's frozen clock; resolves once the API acknowledged it. */
  setClock(nowMs: number): Promise<void>;
  stop(): Promise<void>;
  /** The last 64 KB the API printed, for a failed boot. */
  logTail(): string;
}

export function suiteEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  for (const name of Object.keys(env)) {
    if (!SUITE_ENV_NAME.test(name) || RESERVED.test(name)) throw new Error(`golden: a suite may not set ${name}`);
  }
  return { ...env };
}

function get(port: number, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path, method: "GET", agent: false }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    sent.on("error", reject);
    sent.end();
  });
}

export async function startLocalNest(options: {
  readonly apiDir: string;
  readonly mongoUri: string;
  readonly nowMs: number;
  readonly env: Readonly<Record<string, string>>;
  readonly children: ChildProcess[];
}): Promise<LocalNest> {
  const port = await freeLoopbackPort();
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    TZ: "UTC",
    LANG: "C",
    PORT: String(port),
    MONGO_URI: options.mongoUri,
    JWT_SECRET: GOLDEN_MEMBER_SECRET,
    JWT_ADMIN_SECRET: GOLDEN_ADMIN_SECRET,
    STRIPE_BILLING_ENABLED: "false",
    GOLDEN_NOW_MS: String(options.nowMs),
    ...suiteEnv(options.env),
  };
  const nest = spawn(process.execPath, ["-r", CLOCK, "-r", "./scripts/register-swc-runtime.cjs", "src/main.ts"], {
    cwd: options.apiDir,
    env,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  options.children.push(nest);
  let tail = "";
  const keep = (chunk: Buffer) => {
    tail = (tail + chunk.toString("utf8")).slice(-65_536);
  };
  nest.stdout?.on("data", keep);
  nest.stderr?.on("data", keep);
  for (let attempt = 0; attempt < 300 && nest.exitCode === null; attempt++) {
    try {
      if ((await get(port, "/health/ready")) === 200) {
        return {
          port,
          logTail: () => tail,
          stop: () => stopChild(nest),
          setClock: (nowMs) =>
            new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error("golden: the API did not acknowledge the clock")), 5_000);
              nest.once("message", (message: { goldenNowAck?: number }) => {
                clearTimeout(timer);
                if (message?.goldenNowAck === nowMs) resolve();
                else reject(new Error("golden: the API acknowledged another clock"));
              });
              nest.send({ goldenNowMs: nowMs });
            }),
        };
      }
    } catch {
      // Not listening yet.
    }
    await sleep(500);
  }
  await stopChild(nest);
  throw new Error(`golden: the API did not become ready\n${tail}`);
}
