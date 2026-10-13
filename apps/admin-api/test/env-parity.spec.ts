import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// env-parity.json against the code and the Nest sources: every setting the
// Worker reads is listed, each Nest name is found where the manifest says
// Nest reads it, and the preview config stays inert (no route, no binding,
// no secret as a var).

const read = (url: URL) => readFileSync(url, "utf8");
const parity = JSON.parse(read(new URL("../env-parity.json", import.meta.url))) as {
  schema: string;
  bindings: { name: string }[];
  secrets: { name: string; nest: string; source: string }[];
  vars: { name: string; nest: string; source: string }[];
};

/** The Nest sources the manifest cites, each read by a literal path so the CI walk sees it. */
const NEST_SOURCES: Readonly<Record<string, URL>> = {
  "apps/api/src/admin/jwt-auth-admin.guard.ts": new URL("../../api/src/admin/jwt-auth-admin.guard.ts", import.meta.url),
  "apps/api/src/common/maintenance-mode.ts": new URL("../../api/src/common/maintenance-mode.ts", import.meta.url),
  "apps/api/src/admin/session/admin-native-session.ts": new URL("../../api/src/admin/session/admin-native-session.ts", import.meta.url),
  "apps/api/src/admin/admin-native-write-capability.ts": new URL("../../api/src/admin/admin-native-write-capability.ts", import.meta.url),
  "apps/api/src/admin/session/admin-mcp-session.ts": new URL("../../api/src/admin/session/admin-mcp-session.ts", import.meta.url),
  "apps/api/src/admin/admin-mcp-write.ts": new URL("../../api/src/admin/admin-mcp-write.ts", import.meta.url),
  "apps/api/src/main.ts": new URL("../../api/src/main.ts", import.meta.url),
};

/** The env interfaces the Worker's code reads its settings through. */
const ENV_DECLARATIONS = [
  new URL("../src/env.ts", import.meta.url),
  new URL("../../../packages/workers-kernel/src/nest-claims.ts", import.meta.url),
  new URL("../../../packages/workers-kernel/src/admin/operation-allowed.ts", import.meta.url),
  new URL("../../../packages/workers-kernel/src/admin/maintenance.ts", import.meta.url),
  new URL("../../../packages/workers-kernel/src/http/router.ts", import.meta.url),
];
const INTERFACES = /(?:interface (?:AdminApiEnv|AdminSessionEnv|AdminWriteEnv|MaintenanceEnv)\b[^{]*|type HttpBindings = )\{([^}]*)\}/g;

function declaredSettings(): string[] {
  const names = new Set<string>();
  for (const url of ENV_DECLARATIONS) {
    for (const [, body] of read(url).matchAll(INTERFACES)) {
      for (const [, name] of body!.matchAll(/^\s*([A-Z][A-Z0-9_]+)\??:/gm)) names.add(name!);
    }
  }
  return [...names].sort();
}

function jsonc(text: string): Record<string, unknown> {
  return JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;
}

describe("env-parity.json", () => {
  it("lists exactly the settings the Worker's code declares", () => {
    expect(parity.schema).toBe("gogocash.worker-env-parity.v1");
    const listed = [...parity.bindings, ...parity.secrets, ...parity.vars].map((entry) => entry.name).sort();
    expect(listed).toEqual(declaredSettings());
  });

  it("names, for each var and secret, the Nest source that reads the same name", () => {
    for (const entry of [...parity.secrets, ...parity.vars]) {
      const source = NEST_SOURCES[entry.source];
      expect(source, `${entry.name}: ${entry.source} is not in NEST_SOURCES`).toBeDefined();
      expect(read(source!), `${entry.name} in ${entry.source}`).toContain(entry.nest);
    }
  });
});

describe("wrangler.preview.jsonc", () => {
  const config = jsonc(read(new URL("../wrangler.preview.jsonc", import.meta.url)));

  it("has no route, no workers.dev, no preview URLs, no Hyperdrive yet and no observability", () => {
    expect(config).toMatchObject({ main: "./src/worker.ts", workers_dev: false, preview_urls: false, observability: { enabled: false }, placement: { region: "aws:ap-southeast-1" } });
    for (const key of ["route", "routes", "hyperdrive", "services", "durable_objects", "kv_namespaces", "r2_buckets"]) expect(config, key).not.toHaveProperty(key);
    expect(config.compatibility_flags).toContain("nodejs_compat");
  });

  it("sets only listed vars, and never a secret as a var", () => {
    const vars = Object.keys((config.vars ?? {}) as object);
    const allowed = new Set(parity.vars.map((entry) => entry.name));
    for (const name of vars) expect(allowed.has(name), name).toBe(true);
    for (const secret of parity.secrets) expect(vars).not.toContain(secret.name);
  });
});
