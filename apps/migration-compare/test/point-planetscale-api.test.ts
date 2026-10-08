import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  PlanetScaleApiError,
  planetScaleApiConfigFromEnv,
  planetScaleBranchApi,
  restorePointIso,
  type PlanetScaleHttp,
} from "../src/point/planetscale-api.ts";
import { planetScalePitrProvider, secretText } from "../src/point/planetscale.ts";
import type { ComparePoint } from "../src/point/select.ts";
import type { PgConnection, SqlRows } from "../src/sql/session.ts";

const POINT: ComparePoint = {
  t0Key: (100n << 32n) | 5n,
  expectedSeq: 42n,
  nextSeq: 43n,
  nextLsnBefore: "0/3000",
  notBeforeUs: 1_791_244_810_000_000n,
  beforeUs: 1_791_244_820_000_000n,
  targetUs: 1_791_244_819_999_000n,
};

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function baseEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    COMPARE_PLANETSCALE_ORG: "gogocash",
    COMPARE_PLANETSCALE_DATABASE: "gogocash-preview",
    COMPARE_PLANETSCALE_TOKEN_ID: "tokenid",
    COMPARE_PLANETSCALE_TOKEN: "tokensecret-value-long-enough",
    ...overrides,
  };
}

test("restorePointIso formats microseconds as UTC ISO", () => {
  assert.equal(restorePointIso(1_791_244_819_999_000n), "2026-10-06T00:00:19.999Z");
  assert.equal(restorePointIso(0n), "1970-01-01T00:00:00.000Z");
});

test("planetScaleApiConfigFromEnv refuses missing or invalid names without echoing values", () => {
  assert.throws(() => planetScaleApiConfigFromEnv({}), (error) => {
    assert.ok(error instanceof PlanetScaleApiError);
    assert.equal(error.code, "config-missing");
    assert.equal(error.message, "config-missing");
    return true;
  });
  assert.throws(
    () => planetScaleApiConfigFromEnv(baseEnv({ COMPARE_PLANETSCALE_ORG: "bad/org" })),
    (error) => error instanceof PlanetScaleApiError && error.code === "config-invalid",
  );
  assert.throws(
    () =>
      planetScaleApiConfigFromEnv(
        baseEnv({ COMPARE_PLANETSCALE_TOKEN: undefined, COMPARE_PLANETSCALE_TOKEN_FILE: undefined }),
      ),
    (error) => error instanceof PlanetScaleApiError && error.code === "config-missing",
  );
});

test("planetScaleApiConfigFromEnv reads a token file and never exposes the token", () => {
  const dir = mkdtempSync(join(tmpdir(), "ps-token-"));
  dirs.push(dir);
  const file = join(dir, "token");
  writeFileSync(file, "file-token-secret-value\n", { mode: 0o600 });
  const config = planetScaleApiConfigFromEnv(
    baseEnv({ COMPARE_PLANETSCALE_TOKEN: undefined, COMPARE_PLANETSCALE_TOKEN_FILE: file }),
  );
  assert.equal(config.token.reveal(), "file-token-secret-value");
  assert.equal(String(config.token), "[redacted]");
  assert.equal(JSON.stringify(config.token), '"[redacted]"');
});

function recordingHttp(handlers: {
  readonly onRequest: (input: { method: string; path: string; body?: unknown }) => { status: number; body: unknown };
}): PlanetScaleHttp & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async request(input) {
      calls.push(`${input.method} ${input.path}`);
      return handlers.onRequest(input);
    },
    sleep: async () => {},
    nowMs: () => 0,
  };
}

test("planetScaleBranchApi creates a restore branch, waits, creates a role and deletes", async () => {
  const BRANCH = `compare-42-${POINT.targetUs}`;
  const PASSWORD = "api-generated-password-value-xxxxxxxx";
  let readyPolls = 0;
  const http = recordingHttp({
    onRequest({ method, path, body }) {
      if (method === "POST" && path.endsWith("/branches")) {
        assert.deepEqual(body, {
          name: BRANCH,
          parent_branch: "main",
          restore_point: restorePointIso(POINT.targetUs),
        });
        return { status: 201, body: { name: BRANCH, id: "br-1" } };
      }
      if (method === "GET" && path.endsWith(`/branches/${BRANCH}`)) {
        readyPolls += 1;
        return {
          status: 200,
          body: { ready: readyPolls >= 2, schema_ready: readyPolls >= 2 },
        };
      }
      if (method === "POST" && path.endsWith(`/branches/${BRANCH}/roles`)) {
        assert.equal((body as { name: string }).name, "verify_ro");
        return {
          status: 201,
          body: {
            id: "role-1",
            name: "verify_ro",
            username: "verify_ro",
            password: PASSWORD,
            access_host_url: "aws-ap-southeast-1.connect.psdb.cloud",
            database_name: "postgres",
          },
        };
      }
      if (method === "DELETE" && path.endsWith(`/branches/${BRANCH}`)) {
        return { status: 204, body: null };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  });

  const api = planetScaleBranchApi(
    planetScaleApiConfigFromEnv(baseEnv()),
    {
      ...http,
      // connect is not exercised here: open would call connectPg. Instead
      // wrap connect to a fake session after setRolePassword.
    },
  );

  // Replace connect for this unit test so we never open a real socket.
  const original = api.connect.bind(api);
  api.connect = async (input) => {
    assert.equal(input.password.reveal(), PASSWORD);
    void original;
    const session: PgConnection = {
      async query<Row extends Record<string, unknown>>(): Promise<SqlRows<Row>> {
        return { rows: [{ seq: POINT.expectedSeq } as unknown as Row], rowCount: 1 };
      },
      async end() {},
    };
    return session;
  };

  const provider = planetScalePitrProvider(api, {
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  });
  const opened = await provider.open(POINT);
  assert.equal(opened.label, `planetscale-pitr:${BRANCH}`);
  assert.ok(readyPolls >= 2);
  assert.ok(http.calls.includes(`POST /v1/organizations/gogocash/databases/gogocash-preview/branches`));
  assert.ok(http.calls.some((call) => call.startsWith("GET ") && call.endsWith(`/branches/${BRANCH}`)));
  await opened.close();
  assert.ok(http.calls.includes(`DELETE /v1/organizations/gogocash/databases/gogocash-preview/branches/${BRANCH}`));
  for (const call of http.calls) {
    assert.ok(!call.includes(PASSWORD));
    assert.ok(!call.includes("tokensecret"));
  }
});

test("setRolePassword falls back to reset when create conflicts", async () => {
  const BRANCH = "compare-1-1";
  const http = recordingHttp({
    onRequest({ method, path }) {
      if (method === "POST" && path.endsWith("/roles")) {
        return { status: 422, body: { message: "exists" } };
      }
      if (method === "GET" && path.endsWith("/roles")) {
        return { status: 200, body: { data: [{ id: "role-9", name: "verify_ro" }] } };
      }
      if (method === "POST" && path.endsWith("/roles/role-9/reset")) {
        return {
          status: 200,
          body: {
            username: "verify_ro",
            password: "reset-password-value-yyyyyyyyyyyy",
            access_host_url: "host.example",
            database_name: "postgres",
          },
        };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  });
  const api = planetScaleBranchApi(planetScaleApiConfigFromEnv(baseEnv()), http);
  const { password } = await api.setRolePassword({
    branchId: BRANCH,
    role: "verify_ro",
    password: secretText("preferred-ignored"),
  });
  assert.equal(password.reveal(), "reset-password-value-yyyyyyyyyyyy");
  assert.equal(String(password), "[redacted]");
});
