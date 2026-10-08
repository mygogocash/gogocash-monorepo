// K16 (#3017): the PlanetScale REST implementation of PitrBranchApi.
//
// Decision 11 (provisional, founder-delegated 2026-10-08): a service token
// scoped to one database, held only by the compare service. Token scoping is
// still UNVERIFIED at G3; this client never prints the token, a password or a
// connection string. Decision 17: pg stays in this workspace only.
//
// Env (compare service; values never echoed):
//   COMPARE_PLANETSCALE_ORG
//   COMPARE_PLANETSCALE_DATABASE
//   COMPARE_PLANETSCALE_TOKEN_ID
//   COMPARE_PLANETSCALE_TOKEN          — or COMPARE_PLANETSCALE_TOKEN_FILE
//   COMPARE_PLANETSCALE_PARENT_BRANCH  — default "main"
//   COMPARE_PLANETSCALE_CLUSTER_SIZE   — optional; omit to inherit parent size
//   COMPARE_PLANETSCALE_API_BASE       — default https://api.planetscale.com
//   COMPARE_PLANETSCALE_SSLROOTCERT    — optional absolute path for verify-full
//
// PlanetScale generates role passwords (create/reset); the preferred password
// the provider passes in is ignored and the API-returned password is used.

import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { connectPg } from "../sql/pg.ts";
import type { PgConnection } from "../sql/session.ts";
import {
  secretText,
  type PitrBranchApi,
  type SecretText,
} from "./planetscale.ts";

const DEFAULT_API_BASE = "https://api.planetscale.com";
const DEFAULT_PARENT = "main";
const READY_POLL_MS = 2_000;
const READY_TIMEOUT_MS = 1_800_000;
const ROLE_TTL_SECONDS = 86_400;
const SLUG = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const NAME_PART = /^[a-z][a-z0-9_-]*$/;

export type PlanetScaleApiErrorCode =
  | "config-missing"
  | "config-invalid"
  | "http-failed"
  | "response-invalid"
  | "not-ready"
  | "role-missing"
  | "connect-invalid";

/** Value-free: the message is the code alone, never a body, URL or secret. */
export class PlanetScaleApiError extends Error {
  readonly code: PlanetScaleApiErrorCode;

  constructor(code: PlanetScaleApiErrorCode) {
    super(code);
    this.name = "PlanetScaleApiError";
    this.code = code;
  }
}

export interface PlanetScaleApiConfig {
  readonly organization: string;
  readonly database: string;
  readonly tokenId: string;
  readonly token: SecretText;
  readonly parentBranch: string;
  readonly clusterSize: string | null;
  readonly apiBase: string;
  readonly sslRootCert: string | null;
}

type Env = Readonly<Record<string, string | undefined>>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") throw new PlanetScaleApiError("config-missing");
  return value;
}

function optional(env: Env, name: string): string | null {
  const value = env[name];
  return value === undefined || value === "" ? null : value;
}

/** Reads the compare service's PlanetScale token and target from the environment. */
export function planetScaleApiConfigFromEnv(env: Env): PlanetScaleApiConfig {
  const organization = required(env, "COMPARE_PLANETSCALE_ORG");
  const database = required(env, "COMPARE_PLANETSCALE_DATABASE");
  const tokenId = required(env, "COMPARE_PLANETSCALE_TOKEN_ID");
  if (!SLUG.test(organization) || !SLUG.test(database) || !SLUG.test(tokenId)) {
    throw new PlanetScaleApiError("config-invalid");
  }
  const tokenFile = optional(env, "COMPARE_PLANETSCALE_TOKEN_FILE");
  const tokenInline = optional(env, "COMPARE_PLANETSCALE_TOKEN");
  if ((tokenFile === null) === (tokenInline === null)) {
    throw new PlanetScaleApiError("config-missing");
  }
  let tokenValue: string;
  if (tokenFile !== null) {
    if (!isAbsolute(tokenFile)) throw new PlanetScaleApiError("config-invalid");
    try {
      const text = readFileSync(tokenFile, "utf8").trim();
      if (text === "") throw new PlanetScaleApiError("config-missing");
      tokenValue = text;
    } catch (error) {
      if (error instanceof PlanetScaleApiError) throw error;
      throw new PlanetScaleApiError("config-invalid");
    }
  } else {
    tokenValue = tokenInline!;
  }
  const parentBranch = optional(env, "COMPARE_PLANETSCALE_PARENT_BRANCH") ?? DEFAULT_PARENT;
  if (!NAME_PART.test(parentBranch)) throw new PlanetScaleApiError("config-invalid");
  const clusterSize = optional(env, "COMPARE_PLANETSCALE_CLUSTER_SIZE");
  if (clusterSize !== null && !NAME_PART.test(clusterSize) && !/^[A-Z0-9._-]+$/i.test(clusterSize)) {
    throw new PlanetScaleApiError("config-invalid");
  }
  const apiBase = (optional(env, "COMPARE_PLANETSCALE_API_BASE") ?? DEFAULT_API_BASE).replace(/\/$/, "");
  try {
    const url = new URL(apiBase);
    if (url.protocol !== "https:") throw new PlanetScaleApiError("config-invalid");
  } catch (error) {
    if (error instanceof PlanetScaleApiError) throw error;
    throw new PlanetScaleApiError("config-invalid");
  }
  const sslRootCert = optional(env, "COMPARE_PLANETSCALE_SSLROOTCERT");
  if (sslRootCert !== null && !isAbsolute(sslRootCert)) {
    throw new PlanetScaleApiError("config-invalid");
  }
  return {
    organization,
    database,
    tokenId,
    token: secretText(tokenValue),
    parentBranch,
    clusterSize,
    apiBase,
    sslRootCert,
  };
}

interface RoleConnection {
  readonly username: string;
  readonly password: SecretText;
  readonly host: string;
  readonly databaseName: string;
}

interface HttpJson {
  readonly status: number;
  readonly body: unknown;
}

export interface PlanetScaleHttp {
  request(input: {
    readonly method: string;
    readonly path: string;
    readonly body?: unknown;
  }): Promise<HttpJson>;
  sleep(ms: number): Promise<void>;
  nowMs(): number;
}

function defaultHttp(config: PlanetScaleApiConfig): PlanetScaleHttp {
  return {
    async request({ method, path, body }) {
      const authorization = `${config.tokenId}:${config.token.reveal()}`;
      let response: Response;
      try {
        response = await fetch(`${config.apiBase}${path}`, {
          method,
          headers: {
            Authorization: authorization,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new PlanetScaleApiError("http-failed");
      }
      let parsed: unknown = null;
      const text = await response.text().catch(() => "");
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      return { status: response.status, body: parsed };
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    nowMs: () => Date.now(),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : null;
}

/** Microseconds since the epoch → ISO-8601 UTC with millisecond precision. */
export function restorePointIso(pointInTimeUs: bigint): string {
  const ms = pointInTimeUs / 1000n;
  if (ms < 0n || ms > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new PlanetScaleApiError("config-invalid");
  }
  return new Date(Number(ms)).toISOString();
}

function hostOfAccessUrl(accessHostUrl: string): string {
  if (/^postgres(ql)?:\/\//i.test(accessHostUrl)) {
    try {
      return new URL(accessHostUrl).hostname;
    } catch {
      throw new PlanetScaleApiError("response-invalid");
    }
  }
  const host = accessHostUrl.replace(/^\/\//, "").split("/")[0]?.split(":")[0] ?? "";
  if (host === "" || host.includes("@")) throw new PlanetScaleApiError("response-invalid");
  return host;
}

function connectionStringOf(
  role: RoleConnection,
  sslRootCert: string | null,
): string {
  const user = encodeURIComponent(role.username);
  const password = encodeURIComponent(role.password.reveal());
  const database = encodeURIComponent(role.databaseName);
  const params = new URLSearchParams({ sslmode: "verify-full" });
  if (sslRootCert !== null) params.set("sslrootcert", sslRootCert);
  return `postgresql://${user}:${password}@${role.host}:5432/${database}?${params.toString()}`;
}

function roleConnectionOf(body: unknown): RoleConnection {
  if (!isRecord(body)) throw new PlanetScaleApiError("response-invalid");
  const username = stringField(body, "username") ?? stringField(body, "base_username");
  const password = stringField(body, "password");
  const access = stringField(body, "access_host_url");
  const databaseName = stringField(body, "database_name") ?? "postgres";
  if (username === null || password === null || access === null) {
    throw new PlanetScaleApiError("response-invalid");
  }
  return {
    username,
    password: secretText(password),
    host: hostOfAccessUrl(access),
    databaseName,
  };
}

/**
 * PlanetScale PitrBranchApi. `branchId` is the branch name (API paths use the
 * name). Role credentials are cached per branch for connect().
 */
export function planetScaleBranchApi(
  config: PlanetScaleApiConfig,
  http: PlanetScaleHttp = defaultHttp(config),
): PitrBranchApi {
  const roles = new Map<string, RoleConnection>();
  const base = `/v1/organizations/${encodeURIComponent(config.organization)}/databases/${encodeURIComponent(config.database)}`;

  async function getBranch(name: string): Promise<{ ready: boolean; schemaReady: boolean }> {
    const { status, body } = await http.request({ method: "GET", path: `${base}/branches/${encodeURIComponent(name)}` });
    if (status !== 200 || !isRecord(body)) throw new PlanetScaleApiError("http-failed");
    return {
      ready: body.ready === true,
      schemaReady: body.schema_ready === true || body.schema_ready === undefined,
    };
  }

  async function listRoleId(branch: string, roleName: string): Promise<string | null> {
    const { status, body } = await http.request({
      method: "GET",
      path: `${base}/branches/${encodeURIComponent(branch)}/roles`,
    });
    if (status !== 200) throw new PlanetScaleApiError("http-failed");
    const rows = isRecord(body) && Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : null;
    if (rows === null) throw new PlanetScaleApiError("response-invalid");
    for (const row of rows) {
      if (!isRecord(row)) continue;
      if (stringField(row, "name") === roleName) return stringField(row, "id");
    }
    return null;
  }

  return {
    async createBranchAt(input) {
      if (!NAME_PART.test(input.name)) throw new PlanetScaleApiError("config-invalid");
      const body: Record<string, unknown> = {
        name: input.name,
        parent_branch: config.parentBranch,
        restore_point: restorePointIso(input.pointInTimeUs),
      };
      if (config.clusterSize !== null) body.cluster_size = config.clusterSize;
      const { status, body: response } = await http.request({
        method: "POST",
        path: `${base}/branches`,
        body,
      });
      if ((status !== 200 && status !== 201) || !isRecord(response)) {
        throw new PlanetScaleApiError("http-failed");
      }
      const name = stringField(response, "name") ?? input.name;
      return { branchId: name };
    },

    async waitReady(branchId) {
      const deadline = http.nowMs() + READY_TIMEOUT_MS;
      for (;;) {
        const state = await getBranch(branchId);
        if (state.ready && state.schemaReady) return;
        if (http.nowMs() >= deadline) throw new PlanetScaleApiError("not-ready");
        await http.sleep(READY_POLL_MS);
      }
    },

    async setRolePassword(input) {
      // PlanetScale generates the password; the provider's preferred value is
      // ignored so SecretText never travels in a request body.
      void input.password;
      const path = `${base}/branches/${encodeURIComponent(input.branchId)}/roles`;
      let role: RoleConnection;
      const created = await http.request({
        method: "POST",
        path,
        body: {
          name: input.role,
          ttl: ROLE_TTL_SECONDS,
          inherited_roles: ["pg_read_all_data"],
        },
      });
      if (created.status === 200 || created.status === 201) {
        role = roleConnectionOf(created.body);
      } else {
        const id = await listRoleId(input.branchId, input.role);
        if (id === null) throw new PlanetScaleApiError("role-missing");
        const reset = await http.request({
          method: "POST",
          path: `${path}/${encodeURIComponent(id)}/reset`,
        });
        if (reset.status !== 200) throw new PlanetScaleApiError("http-failed");
        role = roleConnectionOf(reset.body);
      }
      roles.set(input.branchId, role);
      return { password: role.password };
    },

    async connect(input) {
      const role = roles.get(input.branchId);
      if (role === undefined) throw new PlanetScaleApiError("role-missing");
      if (role.password.reveal() !== input.password.reveal()) {
        throw new PlanetScaleApiError("connect-invalid");
      }
      const connectionString = connectionStringOf(role, config.sslRootCert);
      return connectPg(connectionString, {
        readOnly: true,
        applicationName: "migration-compare-pitr",
      });
    },

    async deleteBranch(branchId) {
      roles.delete(branchId);
      const { status } = await http.request({
        method: "DELETE",
        path: `${base}/branches/${encodeURIComponent(branchId)}`,
      });
      if (status !== 200 && status !== 204) throw new PlanetScaleApiError("http-failed");
    },
  };
}

/** Config from env plus the live HTTP client. */
export function planetScaleBranchApiFromEnv(env: Env): PitrBranchApi {
  return planetScaleBranchApi(planetScaleApiConfigFromEnv(env));
}
