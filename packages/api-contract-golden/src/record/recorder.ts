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
  type GoldenSuiteRequest,
} from "../fixture.ts";
import { GoldenFixtureError } from "../errors.ts";
import { goldenHeaders } from "../headers.ts";
import { documentBytes } from "../document-bytes.ts";
import { goldenRequestBodyBytes, normaliseGoldenRequestBody } from "../request-body.ts";
import { goldenBody } from "../replay.ts";
import { mintAdminToken } from "../tokens.ts";
import { startLocalMongod } from "./mongod.ts";
import { startLocalNest, type LocalNest } from "./nest.ts";
import { sleep, stopChild } from "./process.ts";

const DB_NAME = "gogocash-golden";
/** Read by every admin request, whatever the op: a write to them fails the recording too. */
const AUTH_COLLECTIONS = ["useradmins", "admin_roles", "admin_regions"];

const FRAMING_HEADERS: ReadonlySet<string> = new Set(["content-length", "transfer-encoding"]);
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);
/** How much of a chunked body goes out in one write (design D7). */
const CHUNK_BYTES = 64 * 1024;

/**
 * The request as the recorder sends and stores it (design D7): the suite's headers, in
 * their order, with the framing header its body needs appended after them. A POST, PUT
 * or PATCH with no body gets content-length 0, as Node sends it. Throws before anything
 * is sent when the suite's own framing would not match its body.
 */
export function recordedRequest(wanted: GoldenSuiteRequest, resolvedHeaders: Readonly<Record<string, string>>): GoldenRequest {
  const where = `${wanted.method} ${wanted.path}`;
  const headers: Record<string, string> = { ...resolvedHeaders };
  for (const name of Object.keys(headers)) {
    if (FRAMING_HEADERS.has(name.toLowerCase()) && name !== name.toLowerCase()) {
      throw new GoldenFixtureError(`${where}: framing header names are lowercase (${name})`);
    }
  }
  const body = wanted.body === undefined ? undefined : normaliseGoldenRequestBody(wanted.body, where);
  const length = headers["content-length"];
  const chunked = headers["transfer-encoding"];
  if (body === undefined) {
    if (chunked !== undefined) throw new GoldenFixtureError(`${where}: a bodiless request has no transfer-encoding`);
    if (length === undefined) {
      if (BODY_METHODS.has(wanted.method)) headers["content-length"] = "0";
    } else if (length !== "0") {
      throw new GoldenFixtureError(`${where}: a bodiless request has content-length 0 or none`);
    }
  } else {
    if (wanted.method === "GET" || wanted.method === "HEAD") throw new GoldenFixtureError(`${where}: ${wanted.method} has no body`);
    const bytes = goldenRequestBodyBytes(body).length;
    if (chunked !== undefined) {
      if (chunked !== "chunked" || length !== undefined) {
        throw new GoldenFixtureError(`${where}: a body needs exactly one of content-length or transfer-encoding: chunked`);
      }
    } else if (length === undefined) {
      headers["content-length"] = String(bytes);
    } else if (length !== String(bytes)) {
      throw new GoldenFixtureError(`${where}: content-length ${length} is not the body's ${bytes} bytes`);
    }
  }
  return {
    method: wanted.method,
    path: wanted.path,
    headers,
    ...(wanted.auth ? { auth: wanted.auth } : {}),
    ...(body === undefined ? {} : { body }),
  };
}

/**
 * Sends a recorded request over plain HTTP, with exactly its headers (plus the minted
 * token, when there is one) and the body's exact bytes, and resolves with the answer once
 * the response ends. A chunked body goes out in 64 KiB writes. A socket error after the
 * response ends is ignored (the server may reset while the client still writes); one before
 * it fails the request, naming `row`.
 */
export function sendGoldenRequest(port: number, sent: GoldenRequest, authorization: string | null, row: string): Promise<GoldenResponse> {
  const headers: Record<string, string> = { ...sent.headers };
  if (authorization !== null) headers.authorization = authorization;
  const bytes = sent.body === undefined ? undefined : goldenRequestBodyBytes(sent.body);
  return new Promise((resolve, reject) => {
    let ended = false;
    const outgoing = httpRequest({ host: "127.0.0.1", port, path: sent.path, method: sent.method, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", (error: Error) => reject(new Error(`${row}: ${error.message}`)));
      response.on("end", () => {
        ended = true;
        const pairs: [string, string][] = [];
        for (let index = 0; index < response.rawHeaders.length; index += 2) pairs.push([response.rawHeaders[index]!, response.rawHeaders[index + 1]!]);
        resolve({ status: response.statusCode ?? 0, headers: goldenHeaders(pairs), body: goldenBody(new Uint8Array(Buffer.concat(chunks))) });
      });
    });
    outgoing.on("error", (error: Error) => {
      if (!ended) reject(new Error(`${row}: ${error.message}`));
    });
    if (bytes === undefined) {
      outgoing.end();
    } else if (headers["transfer-encoding"] === "chunked") {
      for (let at = 0; at < bytes.length; at += CHUNK_BYTES) outgoing.write(bytes.subarray(at, at + CHUNK_BYTES));
      outgoing.end();
    } else {
      outgoing.end(bytes);
    }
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
    const sent = recordedRequest(wanted, headers);
    const before = await hashes(db, watched);
    const row = `golden: ${scenario.name} request ${index} (${wanted.method} ${wanted.path})`;
    const response = await sendGoldenRequest(nest.port, sent, wanted.auth ? `Bearer ${mintAdminToken(wanted.auth.admin, nowMs)}` : null, row);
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
