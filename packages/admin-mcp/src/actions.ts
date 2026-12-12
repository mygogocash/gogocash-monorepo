/**
 * Money, admin-access and member-outreach actions for the hosted Admin MCP.
 *
 * The route catalog lists these routes (kind money, access, outreach), and
 * admin_write refuses them. They run only through two tools and a person:
 *
 * 1. admin_action_prepare: the model names the route, its path params and
 *    body. The Worker checks the action's switch (GOGOCASH_ADMIN_MCP_ACTIONS),
 *    that the API is preview or staging, and any amount cap, then stores the
 *    exact call for 10 minutes and returns an approval link.
 * 2. The operator opens the link. It signs them in with Cloudflare Access
 *    again, checks they are the admin who asked, and shows the exact call:
 *    action, route, amount, body. Only their Approve, posted from that page,
 *    marks it approved (approval-page.ts).
 * 3. admin_action_execute: the Worker signs an approval token over the action,
 *    method, path, body hash and email with ADMIN_MCP_APPROVAL_SECRET, and
 *    calls the API once. The API's gate (apps/api/src/admin/payout-mcp-gate)
 *    checks the same switch, deployment and token before the route's own
 *    RBAC, Accountant-only and two-person rules run.
 *
 * A model cannot approve: approval needs the operator's own Access sign-in
 * and a click on this origin, so text injected into a tool result cannot move
 * money. Everything is off until each action's switch is set on both the
 * Worker and the API.
 */
import { z } from "zod/v4";
import {
  buildPath,
  CatalogInputError,
  CATALOG_LIMITS,
} from "./catalog-tools.js";
import type { AdminMcpClient } from "./client.js";
import { redactWithdrawalDetail } from "./redact.js";
import {
  findAdminRoute,
  isSensitiveRoute,
  type AdminRoute,
} from "./route-catalog.js";
import { scrubPersonalData } from "./scrub.js";

export const APPROVAL_PREFIX = "admin-mcp-approval:";
const APPROVAL_TTL_SECONDS = 600;
export const APPROVAL_HEADER = "x-admin-mcp-approval";
/** The reviewed-actor header the reward and money-grant routes check. */
const EXPECTED_ADMIN_HEADER = "x-expected-admin-id";
const ADMIN_ID = /^[A-Za-z0-9_-]{1,128}$/;
export const APPROVAL_SECRET_MIN_LENGTH = 32;

const APPROVAL_ID = /^[a-f0-9]{64}$/;

/** Actions whose amount the Worker reads from the withdrawal itself. */
const WITHDRAWAL_AMOUNT_ACTIONS: ReadonlySet<string> = new Set([
  "withdraw_approve",
  "withdraw_mark_paid",
]);

/** Actions whose call must carry an amount under the action's cap. */
const CAPPED_BODY_ACTIONS: ReadonlySet<string> = new Set([
  "wallet_adjust",
  "conversion_add",
  "points_grant",
  "rewards_give",
]);

type BodyAmount =
  | { kind: "none" }
  | { kind: "amount"; value: string; micro: bigint }
  | { kind: "missing" };

const DECIMAL = /^-?\d{1,15}(?:\.\d{1,6})?$/;

/**
 * A decimal amount (number or string, up to 6 decimals) as an exact count of
 * millionths, its sign dropped. Null for anything else. Both sides of the
 * approval flow compare amounts this way, never as floats (the API gate has
 * the same parser).
 */
export function amountMicro(value: unknown): bigint | null {
  const text =
    typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : "";
  if (!DECIMAL.test(text)) return null;
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
}

function microText(micro: bigint): string {
  const whole = micro / 1_000_000n;
  const fraction = (micro % 1_000_000n)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/**
 * The amount a capped call moves, read per route (the API's gate reads the
 * same). A route that moves no money (cancel, key release) has none; a route
 * whose amount is not in its body (approving a stored grant) is missing and
 * stays closed. A reward batch is capped on its total in one currency; a
 * batch that mixes currencies stays closed.
 */
export function bodyAmount(
  route: Pick<AdminRoute, "method" | "path">,
  body: Record<string, unknown>,
): BodyAmount {
  const single = (value: unknown): BodyAmount => {
    const micro = amountMicro(value);
    return micro === null
      ? { kind: "missing" }
      : { kind: "amount", value: microText(micro), micro };
  };
  switch (`${route.method} ${route.path}`) {
    case "POST /admin/wallets/:userId/adjust":
      return single(body.amount);
    case "POST /admin/add-conversion":
      return single(body.sale_amount);
    case "POST /point/admin-create-point":
      return single(body.point_amount);
    case "POST /admin/rewards/give": {
      const rows = body.rows;
      if (!Array.isArray(rows) || rows.length === 0) return { kind: "missing" };
      let total = 0n;
      const currencies = new Set<string>();
      for (const row of rows) {
        const record =
          row && typeof row === "object"
            ? (row as Record<string, unknown>)
            : {};
        const micro = amountMicro(record.amount);
        if (micro === null) return { kind: "missing" };
        currencies.add(String(record.currency ?? "").toUpperCase());
        total += micro;
      }
      if (currencies.size !== 1) return { kind: "missing" };
      return { kind: "amount", value: microText(total), micro: total };
    }
    case "POST /admin/rewards/key-release":
    case "POST /admin/rewards/scheduled/:id/cancel":
      return { kind: "none" };
    default:
      return { kind: "missing" };
  }
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "used";

export type ApprovalRecord = {
  id: string;
  email: string;
  route: string;
  action: string;
  kind: string;
  method: string;
  path: string;
  body: Record<string, unknown>;
  summary: Record<string, unknown>;
  status: ApprovalStatus;
  created_at: number;
  expires_at: number;
  decided_at?: number;
  /** The API admin id that prepared the call, sent as X-Expected-Admin-Id. */
  admin_id?: string;
  /** Random value written by the execute call that used this approval. */
  claim?: string;
};

export type ApprovalKv = {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
};

export type ActionRuntime = {
  /** Action keys switched on for this Worker. */
  enabled: ReadonlySet<string>;
  /** The Access-verified email of the admin using this MCP session. */
  operatorEmail: string;
  kv: ApprovalKv;
  /** Public origin of this Worker, for the approval link. */
  origin: string;
  secret: string;
  /** Per-action amount caps read from GOGOCASH_ADMIN_MCP_MAX_<ACTION>. */
  caps: Readonly<Record<string, number>>;
  /** False when the API is production: actions never run there. */
  apiAllowsActions: boolean;
  now?: () => number;
};

const prepareInput = z
  .object({
    route: z.string().regex(/^[a-z0-9_]{1,64}$/),
    path_params: z
      .record(z.string(), z.union([z.string(), z.number()]))
      .optional(),
    body: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const executeInput = z
  .object({ approval_id: z.string().regex(APPROVAL_ID) })
  .strict();

export function parseEnabledActions(value: string | undefined): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => /^[a-z0-9_]{1,64}$/.test(item)),
  );
}

export function parseActionCaps(
  env: Record<string, unknown>,
): Record<string, number> {
  const caps: Record<string, number> = {};
  for (const [key, value] of Object.entries(env)) {
    const match = /^GOGOCASH_ADMIN_MCP_MAX_([A-Z0-9_]+)$/.exec(key);
    if (!match || typeof value !== "string") continue;
    const text = value.trim();
    const cap = Number(text);
    // A cap is kept only when it is positive and the number holds it exactly;
    // anything else (a sign, more digits than a double keeps) stays closed.
    const exact = amountMicro(text);
    if (
      !text.startsWith("-") &&
      exact !== null &&
      exact > 0n &&
      amountMicro(cap) === exact
    ) {
      caps[match[1].toLowerCase()] = cap;
    }
  }
  return caps;
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return [...buffer].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** JSON with object keys sorted at every depth; the API hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** The token the API's gate verifies: `v1.<claims>.<hmac>`. */
async function signApproval(
  record: ApprovalRecord,
  secret: string,
  nowSeconds: number,
): Promise<string> {
  const claims = {
    a: record.action,
    m: record.method,
    p: record.path,
    h: await sha256Hex(canonicalJson(record.body)),
    e: record.email,
    x: Math.min(record.expires_at, nowSeconds + APPROVAL_TTL_SECONDS),
    // The approval's own id: every token for one approval carries the same
    // nonce, so the API refuses a second use of it.
    n: record.id,
  };
  const payload = base64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`v1.${payload}`),
    ),
  );
  return `v1.${payload}.${base64Url(signature)}`;
}

export async function loadApproval(
  kv: ApprovalKv,
  id: unknown,
): Promise<ApprovalRecord | null> {
  if (typeof id !== "string" || !APPROVAL_ID.test(id)) return null;
  const raw = await kv.get(`${APPROVAL_PREFIX}${id}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ApprovalRecord;
  } catch {
    return null;
  }
}

export async function saveApproval(
  kv: ApprovalKv,
  record: ApprovalRecord,
  nowSeconds: number,
): Promise<void> {
  const ttl = Math.max(60, record.expires_at - nowSeconds + 60);
  await kv.put(`${APPROVAL_PREFIX}${record.id}`, JSON.stringify(record), {
    expirationTtl: ttl,
  });
}

function nowSeconds(runtime: ActionRuntime): number {
  return Math.floor((runtime.now ?? Date.now)() / 1000);
}

function sensitiveRoute(id: string): AdminRoute {
  const route = findAdminRoute(id);
  if (!route)
    throw new CatalogInputError(`Unknown route: ${id}. Use admin_catalog.`);
  if (!isSensitiveRoute(route) || !route.action) {
    throw new CatalogInputError(
      `${id} is not a money, access or outreach route. Use admin_read or admin_write.`,
    );
  }
  return route;
}

/** What the person approving sees, besides the exact body. */
async function summarize(
  client: AdminMcpClient,
  route: AdminRoute,
  params: Record<string, string | number> | undefined,
  body: Record<string, unknown>,
  caps: Readonly<Record<string, number>>,
): Promise<Record<string, unknown>> {
  const action = route.action ?? "";
  const summary: Record<string, unknown> = {
    action,
    kind: route.kind,
    what: route.summary,
    route: `${route.method} ${route.path}`,
  };
  if (WITHDRAWAL_AMOUNT_ACTIONS.has(action)) {
    const id = String(params?.id ?? "");
    const detail = redactWithdrawalDetail(
      await client.request(`/admin/withdrawals/${encodeURIComponent(id)}`),
    ) as Record<string, unknown> | null;
    const amount = amountMicro(detail?.amount_total);
    if (!detail || amount === null) {
      throw new CatalogInputError(
        "Could not read that withdrawal's amount, so it cannot be prepared.",
      );
    }
    const cap = caps[action];
    if (cap === undefined) {
      throw new CatalogInputError(
        `${action} has no amount limit set (GOGOCASH_ADMIN_MCP_MAX_${action.toUpperCase()}), so it stays closed.`,
      );
    }
    if (amount > (amountMicro(cap) ?? 0n)) {
      throw new CatalogInputError(
        `This withdrawal is over the admin MCP limit for ${action}. Approve it in the admin panel.`,
      );
    }
    summary.withdrawal = {
      id: detail.id,
      status: detail.status,
      market: detail.market,
      currency: detail.currency,
      amount_total: detail.amount_total,
      amount_net: detail.amount_net,
      fee: detail.fee,
    };
    summary.limit = cap;
  }
  if (CAPPED_BODY_ACTIONS.has(action)) {
    const amount = bodyAmount(route, body);
    if (amount.kind === "missing") {
      throw new CatalogInputError(
        `This ${action} call has no amount the admin MCP limit can check. Do it in the admin panel.`,
      );
    }
    if (amount.kind === "amount") {
      const cap = caps[action];
      if (cap === undefined) {
        throw new CatalogInputError(
          `${action} has no amount limit set (GOGOCASH_ADMIN_MCP_MAX_${action.toUpperCase()}), so it stays closed.`,
        );
      }
      if (amount.micro > (amountMicro(cap) ?? 0n)) {
        throw new CatalogInputError(
          `The amount is over the admin MCP limit for ${action}. Do it in the admin panel.`,
        );
      }
      summary.amount = amount.value;
      summary.limit = cap;
    }
  }
  return summary;
}

/** The signed-in admin's API id, from the profile the API returns. */
async function readAdminId(client: AdminMcpClient): Promise<string> {
  const profile = (await client.request("/admin/profile")) as Record<
    string,
    unknown
  > | null;
  const inner =
    profile && typeof profile.data === "object" && profile.data !== null
      ? (profile.data as Record<string, unknown>)
      : profile;
  const id = inner?.id ?? inner?._id;
  if (typeof id !== "string" || !ADMIN_ID.test(id)) {
    throw new CatalogInputError(
      "Could not read your admin id, so the action cannot be prepared.",
    );
  }
  return id;
}

export async function prepareAction(
  client: AdminMcpClient,
  runtime: ActionRuntime | undefined,
  input: unknown,
): Promise<unknown> {
  const parsed = prepareInput.parse(input ?? {});
  const route = sensitiveRoute(parsed.route);
  const action = route.action as string;
  if (!runtime) {
    throw new CatalogInputError(
      "Money, access and outreach actions are not set up on this server.",
    );
  }
  if (!runtime.apiAllowsActions) {
    throw new CatalogInputError(
      "Money, access and outreach actions never run against the production API.",
    );
  }
  if (!runtime.enabled.has(action)) {
    throw new CatalogInputError(
      `The ${action} action is switched off. Do it in the admin panel, or ask the founder to switch it on.`,
    );
  }
  const path = buildPath(route, parsed.path_params);
  const body = parsed.body ?? {};
  if (
    new TextEncoder().encode(JSON.stringify(body)).length >
    CATALOG_LIMITS.bodyBytes
  ) {
    throw new CatalogInputError("The request body is too large.");
  }
  const summary = await summarize(
    client,
    route,
    parsed.path_params,
    body,
    runtime.caps,
  );
  const adminId = await readAdminId(client);
  const now = nowSeconds(runtime);
  const record: ApprovalRecord = {
    id: randomHex(32),
    email: runtime.operatorEmail,
    route: route.id,
    action,
    kind: route.kind,
    method: route.method,
    path,
    body,
    summary,
    status: "pending",
    created_at: now,
    expires_at: now + APPROVAL_TTL_SECONDS,
    admin_id: adminId,
  };
  await saveApproval(runtime.kv, record, now);
  return {
    approval_id: record.id,
    approval_url: `${runtime.origin}/approve/${record.id}`,
    expires_in_seconds: APPROVAL_TTL_SECONDS,
    summary,
    next: "Give the operator approval_url and ask them to open it and press Approve. Nothing happens until they do. Then call admin_action_execute with approval_id.",
  };
}

/**
 * Check the approved amount against the cap in force now, not only the one
 * at prepare time: a cap lowered after approval still stops the call.
 */
function overLimitNow(
  record: ApprovalRecord,
  caps: Readonly<Record<string, number>>,
): void {
  const route = findAdminRoute(record.route);
  let micro: bigint | null = null;
  if (WITHDRAWAL_AMOUNT_ACTIONS.has(record.action)) {
    const withdrawal = (
      record.summary as { withdrawal?: { amount_total?: unknown } }
    ).withdrawal;
    micro = amountMicro(withdrawal?.amount_total);
  } else if (route && CAPPED_BODY_ACTIONS.has(record.action)) {
    const amount = bodyAmount(route, record.body);
    if (amount.kind === "none") return;
    micro = amount.kind === "amount" ? amount.micro : null;
  } else {
    return;
  }
  const cap = caps[record.action];
  if (micro === null || cap === undefined || micro > (amountMicro(cap) ?? 0n)) {
    throw new CatalogInputError(
      `The ${record.action} limit no longer covers this approval. Nothing was sent; do it in the admin panel.`,
    );
  }
}

export async function executeAction(
  client: AdminMcpClient,
  runtime: ActionRuntime | undefined,
  input: unknown,
): Promise<unknown> {
  const { approval_id } = executeInput.parse(input ?? {});
  if (!runtime || !runtime.apiAllowsActions) {
    throw new CatalogInputError(
      "Money, access and outreach actions are not set up on this server.",
    );
  }
  const record = await loadApproval(runtime.kv, approval_id);
  const now = nowSeconds(runtime);
  if (!record || record.email !== runtime.operatorEmail) {
    throw new CatalogInputError(
      "No such approval for you. Prepare the action again.",
    );
  }
  if (record.expires_at <= now) {
    throw new CatalogInputError(
      "This approval has expired. Prepare the action again.",
    );
  }
  if (record.status === "pending") {
    return {
      approval_id,
      status: "pending",
      next: "The operator has not approved it yet. Ask them to open the approval link and press Approve.",
    };
  }
  if (record.status !== "approved") {
    throw new CatalogInputError(
      record.status === "used"
        ? "This approval was already used."
        : "The operator rejected this action.",
    );
  }
  if (!runtime.enabled.has(record.action)) {
    throw new CatalogInputError(`The ${record.action} action is switched off.`);
  }
  overLimitNow(record, runtime.caps);
  // Claim the approval, then read it back: of two overlapping calls only the
  // one whose claim is stored goes on. KV has no compare-and-set, so the API
  // also refuses a second token for the same approval id (its nonce).
  const claim = randomHex(16);
  await saveApproval(
    runtime.kv,
    { ...record, status: "used", decided_at: now, claim },
    now,
  );
  const claimed = await loadApproval(runtime.kv, approval_id);
  if (!claimed || claimed.status !== "used" || claimed.claim !== claim) {
    throw new CatalogInputError("This approval was already used.");
  }
  const token = await signApproval(record, runtime.secret, now);
  const response = await client.request(record.path, {
    method: record.method,
    body: JSON.stringify(record.body),
    headers: {
      [APPROVAL_HEADER]: token,
      // Routes that take one (wallet adjust) make a retry of this approval a
      // no-op; the reward and grant routes check the reviewed admin.
      "idempotency-key": record.id,
      ...(record.admin_id ? { [EXPECTED_ADMIN_HEADER]: record.admin_id } : {}),
    },
  });
  const { data } = scrubPersonalData(response);
  return { approval_id, action: record.action, done: true, data };
}
