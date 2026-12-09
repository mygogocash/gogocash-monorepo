import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  HoldStoreDurableObject,
  createHoldStoreDoClient,
} from "./hold-store-do.mjs";
import defaultWorker, {
  HoldStoreDurableObject as ReexportedDO,
  createCallbackHoldHandler,
} from "./worker.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function stripJsonc(raw) {
  return raw.replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1");
}

function makeTestKeyBase64() {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = (i * 11 + 5) & 0xff;
  }
  return Buffer.from(bytes).toString("base64");
}

function makeFakeDurableObjectStorage() {
  const data = new Map();
  let txChain = Promise.resolve();

  const makeApi = () => ({
    async get(key) {
      return data.get(key);
    },
    async put(key, value) {
      data.set(key, structuredClone(value));
    },
    async delete(key) {
      return data.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const out = new Map();
      const sorted = [...data.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b));
      for (const [k, v] of sorted) {
        out.set(k, structuredClone(v));
      }
      return out;
    },
  });

  const api = makeApi();
  return {
    raw: data,
    ...api,
    transaction(fn) {
      const run = txChain.then(() => fn(makeApi()));
      txChain = run.catch(() => {});
      return run;
    },
  };
}

function makeDurableObjectBinding(storage) {
  const instances = new Map();
  return {
    idFromName(name) {
      return { name };
    },
    get(id) {
      if (!instances.has(id.name)) {
        instances.set(id.name, new HoldStoreDurableObject({ storage }, {}));
      }
      const instance = instances.get(id.name);
      return {
        fetch(requestOrUrl, init) {
          const req =
            requestOrUrl instanceof Request
              ? requestOrUrl
              : new Request(requestOrUrl, init);
          return instance.fetch(req);
        },
      };
    },
  };
}

test("worker.mjs re-exports HoldStoreDurableObject and exports default handler", () => {
  assert.equal(ReexportedDO, HoldStoreDurableObject);
  assert.equal(typeof defaultWorker?.fetch, "function");
});

test("HoldStoreDurableObject + DO client enforce monotonic nextSeq, sorted list, count, and key safety", async () => {
  const storage = makeFakeDurableObjectStorage();
  const doBinding = makeDurableObjectBinding(storage);
  const client = createHoldStoreDoClient(
    doBinding.get(doBinding.idFromName("global-hold")),
  );

  const seqs = await Promise.all([
    client.nextSeq(),
    client.nextSeq(),
    client.nextSeq(),
  ]);
  assert.deepEqual(seqs, [1, 2, 3]);
  assert.equal(await client.count(), 0);

  // Store out of seq order and confirm list() returns ascending seq order
  await client.put("hold:000000000003", { seq: 3, route: "r3" });
  await client.put("hold:000000000001", { seq: 1, route: "r1" });
  await client.put("hold:000000000002", { seq: 2, route: "r2" });

  assert.equal(await client.count(), 3);
  const listed = await client.list();
  assert.deepEqual(
    listed.map((e) => e.value.seq),
    [1, 2, 3],
  );

  await client.delete("hold:000000000002");
  assert.equal(await client.count(), 2);

  await assert.rejects(
    () => client.put("__meta:seq", { seq: 999 }),
    /invalid hold key/i,
  );
  await assert.rejects(() => client.delete("__meta:seq"), /invalid hold key/i);
});

test("admin routes /__hold/status and /__hold/replay fail closed on missing token, bad auth, or wrong method", async () => {
  const storage = makeFakeDurableObjectStorage();
  const doBinding = makeDurableObjectBinding(storage);
  let forwarded = 0;
  const handler = createCallbackHoldHandler({
    fetchImpl: async () => {
      forwarded += 1;
      return new Response("ok", { status: 200 });
    },
  });

  // 503 when HOLD_ADMIN_TOKEN is unset
  const noTokenEnv = {
    ORIGIN_URL: "https://api-origin.example.invalid",
    HOLD_STORE_DO: doBinding,
    HOLD_ENCRYPTION_KEY: makeTestKeyBase64(),
  };
  const r503Status = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/status"),
    noTokenEnv,
  );
  assert.equal(r503Status.status, 503);

  const r503Replay = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/replay", {
      method: "POST",
    }),
    noTokenEnv,
  );
  assert.equal(r503Replay.status, 503);

  // 401 on missing / wrong / Basic / different-length Bearer tokens
  const authedEnv = {
    ...noTokenEnv,
    HOLD_ADMIN_TOKEN: "admin-secret-token-32bytes-exact!",
  };
  for (const authHeader of [
    undefined,
    "",
    "Basic YWRtaW46cGFzcw==",
    "Bearer ",
    "Bearer wrong-short",
    "Bearer admin-secret-token-32bytes-wrong!",
  ]) {
    const headers =
      authHeader === undefined ? {} : { authorization: authHeader };
    const unauthStatus = await handler.fetch(
      new Request("https://hold.example.invalid/__hold/status", { headers }),
      authedEnv,
    );
    assert.equal(
      unauthStatus.status,
      401,
      `expected 401 for ${JSON.stringify(authHeader)}`,
    );
    const unauthReplay = await handler.fetch(
      new Request("https://hold.example.invalid/__hold/replay", {
        method: "POST",
        headers,
      }),
      authedEnv,
    );
    assert.equal(unauthReplay.status, 401);
  }

  // 405 on wrong HTTP method even when authenticated
  const wrongMethod = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/status", {
      method: "POST",
      headers: { authorization: `Bearer ${authedEnv.HOLD_ADMIN_TOKEN}` },
    }),
    authedEnv,
  );
  assert.equal(wrongMethod.status, 405);

  const wrongReplayMethod = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/replay", {
      method: "GET",
      headers: { authorization: `Bearer ${authedEnv.HOLD_ADMIN_TOKEN}` },
    }),
    authedEnv,
  );
  assert.equal(wrongReplayMethod.status, 405);
  assert.equal(forwarded, 0);
});

test("DO-backed hold + authenticated replay preserves arrival order, halts on 5xx, and drains to 0", async () => {
  const storage = makeFakeDurableObjectStorage();
  const doBinding = makeDurableObjectBinding(storage);
  const adminToken = "hold-admin-test-token-123456";
  const keyBase64 = makeTestKeyBase64();

  const upstreamRequests = [];
  let failSecondCall = true;
  const handler = createCallbackHoldHandler({
    fetchImpl: async (url, init = {}) => {
      const headers = new Headers(init.headers);
      const body = init.body ? Buffer.from(init.body).toString("utf8") : "";
      upstreamRequests.push({
        url: String(url),
        method: init.method,
        replayId: headers.get("x-gogocash-replay-id"),
        auth: headers.get("authorization"),
        gogoSig: headers.get("x-gogo-signature"),
        body,
      });
      if (upstreamRequests.length === 2 && failSecondCall) {
        failSecondCall = false;
        return new Response("temporary outage", { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  const env = {
    FREEZE_HOLD_ACTIVE: "1",
    ORIGIN_URL: "https://api-origin.example.invalid",
    HOLD_STORE_DO: doBinding,
    HOLD_ENCRYPTION_KEY: keyBase64,
    HOLD_ADMIN_TOKEN: adminToken,
  };

  // Hold 2 callbacks
  const h1 = await handler.fetch(
    new Request(
      "https://hold.example.invalid/involve/postback?tx=tx-100&secret=super-secret-val",
      {
        method: "GET",
      },
    ),
    env,
  );
  assert.equal(h1.status, 202);
  assert.deepEqual(await h1.json(), {
    status: "held",
    seq: 1,
    route: "involve-postback",
  });

  const h2 = await handler.fetch(
    new Request("https://hold.example.invalid/v1/partner/events", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer partner-tok-xyz",
        "x-gogo-signature": "sig-abc",
      },
      body: JSON.stringify({ event: "order_confirmed", userId: "u_secret_99" }),
    }),
    env,
  );
  assert.equal(h2.status, 202);
  assert.deepEqual(await h2.json(), {
    status: "held",
    seq: 2,
    route: "sponsor-v1-partner-events",
  });

  // Ensure DO storage never stores plaintext secrets
  const dumped = JSON.stringify([...storage.raw.entries()]);
  assert.equal(dumped.includes("super-secret-val"), false);
  assert.equal(dumped.includes("partner-tok-xyz"), false);
  assert.equal(dumped.includes("u_secret_99"), false);

  // Authenticated status shows 2 held items
  const status1 = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/status", {
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  );
  assert.equal(status1.status, 200);
  assert.deepEqual(await status1.json(), {
    freezeHoldActive: true,
    heldCount: 2,
  });

  // First replay halts on 503 after replaying seq 1
  const replay1 = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/replay", {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  );
  assert.equal(replay1.status, 502);
  const replay1Body = await replay1.json();
  assert.equal(replay1Body.replayed, 1);
  assert.equal(replay1Body.remaining, 1);
  assert.equal(replay1Body.haltedOnStatus, 503);
  assert.equal(JSON.stringify(replay1Body).includes("partner-tok-xyz"), false);
  assert.equal(JSON.stringify(replay1Body).includes("super-secret-val"), false);

  // Second replay drains seq 2
  const replay2 = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/replay", {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  );
  assert.equal(replay2.status, 200);
  const replay2Body = await replay2.json();
  assert.deepEqual(replay2Body, {
    replayed: 1,
    remaining: 0,
    haltedOnStatus: null,
  });

  // Status now shows 0 held items
  const status2 = await handler.fetch(
    new Request("https://hold.example.invalid/__hold/status", {
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  );
  assert.deepEqual(await status2.json(), {
    freezeHoldActive: true,
    heldCount: 0,
  });

  // Verify upstream received seq 1 -> failed seq 2 -> retried seq 2
  assert.equal(upstreamRequests.length, 3);
  assert.match(upstreamRequests[0].url, /\/involve\/postback\?tx=tx-100/);
  assert.equal(
    upstreamRequests[2].url,
    "https://api-origin.example.invalid/v1/partner/events",
  );
  assert.equal(upstreamRequests[2].auth, "Bearer partner-tok-xyz");
  assert.equal(upstreamRequests[2].gogoSig, "sig-abc");
  assert.match(upstreamRequests[2].replayId, /^hold-2-/);
});

test("wrangler.jsonc configures HOLD_STORE_DO with v1 sqlite migration and zero forbidden deploy keys", () => {
  const raw = readFileSync(join(HERE, "wrangler.jsonc"), "utf8");
  const cfg = JSON.parse(stripJsonc(raw));

  assert.equal(cfg.name, "gogocash-callback-hold");
  assert.equal(cfg.main, "worker.mjs");
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.preview_urls, false);
  assert.equal(cfg.vars?.FREEZE_HOLD_ACTIVE, "0");
  assert.equal(cfg.vars?.ORIGIN_URL, "https://api-origin.example.invalid");

  for (const forbidden of [
    "routes",
    "route",
    "account_id",
    "zone_id",
    "secrets",
    "kv_namespaces",
    "custom_domain",
    "triggers",
  ]) {
    assert.equal(
      Object.hasOwn(cfg, forbidden),
      false,
      `forbidden key ${forbidden}`,
    );
  }

  assert.deepEqual(cfg.durable_objects?.bindings, [
    { name: "HOLD_STORE_DO", class_name: "HoldStoreDurableObject" },
  ]);
  assert.deepEqual(cfg.migrations, [
    { tag: "v1", new_sqlite_classes: ["HoldStoreDurableObject"] },
  ]);
});
