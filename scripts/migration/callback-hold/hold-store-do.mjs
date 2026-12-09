const HOLD_KEY_PREFIX = "hold:";
const SEQ_META_KEY = "__meta:seq";

function assertHoldKey(key) {
  if (
    typeof key !== "string" ||
    !key.startsWith(HOLD_KEY_PREFIX) ||
    key.length <= HOLD_KEY_PREFIX.length
  ) {
    throw new Error(`Invalid hold key: expected "${HOLD_KEY_PREFIX}<seq>"`);
  }
}

function normalizeListEntries(raw) {
  const pairs =
    raw instanceof Map
      ? [...raw.entries()]
      : Array.isArray(raw)
        ? raw
        : Object.entries(raw || {});

  return pairs
    .map(([key, value]) => ({ key, value }))
    .sort((a, b) => {
      const seqDiff = Number(a.value?.seq ?? 0) - Number(b.value?.seq ?? 0);
      if (seqDiff !== 0) return seqDiff;
      return a.key.localeCompare(b.key);
    });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

export class HoldStoreDurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.storage = ctx?.storage;
    this.env = env;
    this._seqLock = Promise.resolve();
  }

  async nextSeq() {
    if (typeof this.storage.transaction === "function") {
      return this.storage.transaction(async (txn) => {
        const current = Number((await txn.get(SEQ_META_KEY)) ?? 0);
        const next = current + 1;
        await txn.put(SEQ_META_KEY, next);
        return next;
      });
    }

    const run = this._seqLock.then(async () => {
      const current = Number((await this.storage.get(SEQ_META_KEY)) ?? 0);
      const next = current + 1;
      await this.storage.put(SEQ_META_KEY, next);
      return next;
    });
    this._seqLock = run.catch(() => {});
    return run;
  }

  async put(key, value) {
    assertHoldKey(key);
    await this.storage.put(key, value);
  }

  async list() {
    const raw = await this.storage.list({ prefix: HOLD_KEY_PREFIX });
    return normalizeListEntries(raw);
  }

  async delete(key) {
    assertHoldKey(key);
    await this.storage.delete(key);
  }

  async count() {
    const entries = await this.list();
    return entries.length;
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (request.method === "POST" && url.pathname === "/__do/next-seq") {
        const seq = await this.nextSeq();
        return jsonResponse({ seq }, 200);
      }
      if (request.method === "POST" && url.pathname === "/__do/put") {
        const { key, value } = await request.json();
        await this.put(key, value);
        return jsonResponse({ ok: true }, 200);
      }
      if (request.method === "GET" && url.pathname === "/__do/list") {
        const entries = await this.list();
        return jsonResponse({ entries }, 200);
      }
      if (request.method === "POST" && url.pathname === "/__do/delete") {
        const { key } = await request.json();
        await this.delete(key);
        return jsonResponse({ ok: true }, 200);
      }
      if (request.method === "GET" && url.pathname === "/__do/count") {
        const count = await this.count();
        return jsonResponse({ count }, 200);
      }
      return jsonResponse({ error: "DO_ROUTE_NOT_FOUND" }, 404);
    } catch (error) {
      return jsonResponse(
        { error: error instanceof Error ? error.message : "DO_STORAGE_ERROR" },
        400,
      );
    }
  }
}

export function createHoldStoreDoClient(stub) {
  async function callDo(pathname, { method = "GET", body } = {}) {
    const response = await stub.fetch(
      `https://hold-store.internal${pathname}`,
      {
        method,
        headers:
          body !== undefined
            ? { "content-type": "application/json" }
            : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
    );
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data?.error || `DO store error (${response.status})`);
    }
    return data;
  }

  return {
    async nextSeq() {
      const data = await callDo("/__do/next-seq", { method: "POST", body: {} });
      return data.seq;
    },
    async put(key, value) {
      await callDo("/__do/put", { method: "POST", body: { key, value } });
    },
    async list() {
      const data = await callDo("/__do/list", { method: "GET" });
      return data.entries;
    },
    async delete(key) {
      await callDo("/__do/delete", { method: "POST", body: { key } });
    },
    async count() {
      const data = await callDo("/__do/count", { method: "GET" });
      return data.count;
    },
  };
}
