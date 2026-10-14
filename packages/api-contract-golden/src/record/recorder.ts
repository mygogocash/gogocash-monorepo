// Records a suite against the real API (README.md, "Recording"):
//
// 1. Start a local mongod 8.0.28 replica set and the API on it, its clock
//    frozen; wait for /health/ready, then for the boot seeders to finish
//    (the whole database's dbHash unchanged across one second).
// 2. Per scenario, twice: empty every collection, insert the scenario's
//    documents, check Mongo stored exactly their bytes, set the clock, then
//    send each request over plain HTTP (only the suite's headers, plus a
//    minted admin token) and record status, headers and body bytes. A
//    request that changed any of the scenario's collections, or the auth
//    collections, fails the recording: a read that writes cannot be replayed.
// 3. The two runs must be byte-identical, or the recording fails.
import type { ChildProcess } from "node:child_process";
import { request as httpRequest } from "node:http";

import { BSON, MongoClient, type Db } from "mongodb";

import {
  GOLDEN_FIXTURE_SCHEMA,
  type GoldenExchange,
  type GoldenFixture,
  type GoldenRequest,
  type GoldenResponse,
  type GoldenScenario,
  type GoldenSuite,
} from "../fixture.ts";
import { goldenHeaders } from "../headers.ts";
import { documentBytes } from "../document-bytes.ts";
import { goldenBody } from "../replay.ts";
import { mintAdminToken } from "../tokens.ts";
import { startLocalMongod } from "./mongod.ts";
import { startLocalNest, type LocalNest } from "./nest.ts";
import { sleep, stopChild } from "./process.ts";

const DB_NAME = "gogocash-golden";
/** Read by every admin request, whatever the op: a write to them fails the recording too. */
const AUTH_COLLECTIONS = ["useradmins", "admin_roles", "admin_regions"];

function send(port: number, sent: GoldenRequest, authorization: string | null): Promise<GoldenResponse> {
  const headers: Record<string, string> = { ...sent.headers };
  if (authorization !== null) headers.authorization = authorization;
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, path: sent.path, method: sent.method, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        const pairs: [string, string][] = [];
        for (let index = 0; index < response.rawHeaders.length; index += 2) pairs.push([response.rawHeaders[index]!, response.rawHeaders[index + 1]!]);
        resolve({ status: response.statusCode ?? 0, headers: goldenHeaders(pairs), body: goldenBody(new Uint8Array(Buffer.concat(chunks))) });
      });
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function hashes(db: Db, collections: readonly string[]): Promise<string> {
  const result = await db.command({ dbHash: 1, collections: [...collections] });
  return JSON.stringify(result.collections ?? {});
}

async function quiesce(db: Db): Promise<void> {
  let previous = "";
  for (let attempt = 0; attempt < 60; attempt++) {
    const current = JSON.stringify((await db.command({ dbHash: 1 })).collections ?? {});
    if (current === previous) return;
    previous = current;
    await sleep(1_000);
  }
  throw new Error("golden: the API kept writing after boot");
}

async function runScenario(db: Db, nest: LocalNest, scenario: GoldenSuite["scenarios"][number]): Promise<GoldenScenario> {
  for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
    if (!name.startsWith("system.")) await db.collection(name).deleteMany({});
  }
  for (const [collection, documents] of Object.entries(scenario.collections)) {
    if (documents.length === 0) continue;
    // Canonical EJSON keeps every BSON type (an Int32 stays an Int32), so Mongo stores the bytes replay will load.
    await db.collection(collection).insertMany(documents.map((document) => BSON.EJSON.deserialize(document as Record<string, unknown>, { relaxed: false })));
    const stored = await db.collection(collection).find({}, { raw: true }).toArray();
    documents.forEach((document, index) => {
      if (!Buffer.from(stored[index] as unknown as Uint8Array).equals(Buffer.from(documentBytes(document)))) {
        throw new Error(`golden: ${scenario.name}: Mongo stored ${collection}[${index}] as other bytes`);
      }
    });
  }
  const nowMs = Date.parse(scenario.now);
  await nest.setClock(nowMs);
  const watched = [...new Set([...Object.keys(scenario.collections), ...AUTH_COLLECTIONS])];
  const exchanges: GoldenExchange[] = [];
  for (const [index, wanted] of scenario.requests.entries()) {
    const headers = Object.fromEntries(
      Object.entries(wanted.headers ?? {}).map(([name, value]) => [
        name,
        value.replace(/\{\{etag:(\d+)\}\}/g, (_, at: string) => {
          const etag = exchanges[Number(at)]?.response.headers.etag;
          if (etag === undefined) throw new Error(`golden: ${scenario.name} request ${index}: exchange ${at} has no ETag`);
          return etag;
        }),
      ]),
    );
    const sent: GoldenRequest = { method: wanted.method, path: wanted.path, headers, ...(wanted.auth ? { auth: wanted.auth } : {}) };
    const before = await hashes(db, watched);
    const response = await send(nest.port, sent, wanted.auth ? `Bearer ${mintAdminToken(wanted.auth.admin, nowMs)}` : null);
    if ((await hashes(db, watched)) !== before) throw new Error(`golden: ${scenario.name}: ${wanted.method} ${wanted.path} wrote to Mongo`);
    exchanges.push({ request: sent, response });
  }
  return { name: scenario.name, now: scenario.now, collections: scenario.collections, exchanges };
}

/** Records `suite` from the API in `apiDir` (this checkout's apps/api). `log` gets progress lines only. */
export async function recordSuite(suite: GoldenSuite, apiDir: string, log: (line: string) => void = () => undefined): Promise<GoldenFixture> {
  const children: ChildProcess[] = [];
  const killAll = () => {
    for (const child of children) child.kill("SIGKILL");
  };
  process.once("exit", killAll);
  const mongod = await startLocalMongod(DB_NAME, children);
  let client: MongoClient | undefined;
  let nest: LocalNest | undefined;
  try {
    log("mongod 8.0.28 replica set ready");
    nest = await startLocalNest({ apiDir, mongoUri: mongod.uri, nowMs: Date.parse(suite.scenarios[0]!.now), env: suite.env ?? {}, children });
    log(`API ready on 127.0.0.1:${nest.port}`);
    client = await MongoClient.connect(mongod.uri);
    const db = client.db(DB_NAME);
    await quiesce(db);
    const scenarios: GoldenScenario[] = [];
    for (const scenario of suite.scenarios) {
      const first = await runScenario(db, nest, scenario);
      const second = await runScenario(db, nest, scenario);
      if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error(`golden: ${scenario.name}: two recordings differ`);
      scenarios.push(first);
      log(`recorded: ${scenario.name}`);
    }
    return { schema: GOLDEN_FIXTURE_SCHEMA, op: suite.op, env: suite.env ?? {}, scenarios };
  } finally {
    await client?.close();
    if (nest) await nest.stop();
    await mongod.stop();
    for (const child of children) await stopChild(child);
    process.removeListener("exit", killAll);
  }
}
