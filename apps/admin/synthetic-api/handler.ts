/**
 * The admin preview's synthetic API (preview runbook D2, approved 2026-10-10).
 *
 * A Worker reached only through the admin Worker's ADMIN_SYNTHETIC_API
 * service binding: no route, no `workers_dev`, and no outbound call to any
 * real system. It answers the NestJS paths the admin uses from the same
 * fixtures as `/api/mock` (`handleMockApiRequest`), so the Cloudflare preview
 * can be tested end to end with synthetic data only.
 *
 * - Sign-in: `POST /admin/login` checks the `SYNTHETIC_ADMIN_PASSWORD` secret
 *   (at least 16 characters; unset refuses every sign-in) for a fixture
 *   admin's email. The mock's fixed password is never accepted.
 * - Every other path needs the bearer that sign-in returned, except the
 *   BFF's public recovery paths. The caller's role comes from that admin.
 *   The bearer names the admin and is not a secret: this Worker's only
 *   caller is the admin Worker, which takes it from the encrypted NextAuth
 *   session and strips any browser Authorization header. Exposing this
 *   Worker directly would expose fixtures only.
 * - Fixture writes live in module state, so they last only as long as the
 *   isolate: synthetic UI evidence, not backend-contract evidence.
 */
import { mockAdminUsers } from "../src/app/api/mock/data";
import { isPublicBackendPath } from "../src/lib/backendProxy";
import { handleMockApiRequest } from "../src/lib/mockApiCore";

export interface SyntheticApiEnv {
  SYNTHETIC_ADMIN_PASSWORD?: string;
}

export const SYNTHETIC_TOKEN_PREFIX = "synthetic-admin.";
export const MIN_SYNTHETIC_PASSWORD_LENGTH = 16;

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function json(status: number, body: unknown): Response {
  const headers = { "Cache-Control": "no-store" };
  if (NULL_BODY_STATUSES.has(status))
    return new Response(null, { status, headers });
  return Response.json(body, { status, headers });
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return new Uint8Array(digest);
}

/** Compares digests in constant time, so timing reveals nothing about the secret. */
async function samePassword(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function activeAdmin(
  predicate: (admin: (typeof mockAdminUsers)[number]) => boolean,
) {
  return mockAdminUsers.find(
    (admin) => admin.status !== "pending" && predicate(admin),
  );
}

async function signIn(
  request: Request,
  env: SyntheticApiEnv,
): Promise<Response> {
  const expected = env.SYNTHETIC_ADMIN_PASSWORD ?? "";
  if (expected.length < MIN_SYNTHETIC_PASSWORD_LENGTH) {
    return json(503, { message: "Synthetic sign-in is not configured." });
  }
  const body = (await request.json().catch(() => null)) as {
    email?: unknown;
    password?: unknown;
  } | null;
  const email =
    typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const admin = activeAdmin(
    (candidate) => candidate.email.toLowerCase() === email,
  );
  const passwordOk = await samePassword(password, expected);
  if (!admin || !passwordOk)
    return json(401, { message: "Invalid credentials" });
  return json(200, {
    _id: admin._id,
    username: admin.username,
    email: admin.email,
    password: "hashed",
    createdAt: admin.createdAt,
    updatedAt: admin.updatedAt,
    __v: 0,
    role: admin.role,
    scope: admin.scope ?? { kind: "hq" },
    countrySet: admin.countrySet ?? "all",
    token: `${SYNTHETIC_TOKEN_PREFIX}${admin._id}`,
  });
}

function adminFromBearer(authorization: string | null) {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
  const token = match?.[1] ?? "";
  if (!token.startsWith(SYNTHETIC_TOKEN_PREFIX)) return undefined;
  const id = token.slice(SYNTHETIC_TOKEN_PREFIX.length);
  return activeAdmin((candidate) => candidate._id === id);
}

/** JSON bodies as objects; multipart fields as strings, files as fixture paths (as `/api/mock` does). */
async function readBody(request: Request, path: string[]): Promise<unknown> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const fields: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") fields[key] = value;
      else if (value.size > 0) {
        fields[key] =
          `uploads/${path.join("/")}/${key}/${value.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      }
    }
    return fields;
  }
  const text = await request.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function handleSyntheticRequest(
  request: Request,
  env: SyntheticApiEnv,
): Promise<Response> {
  const url = new URL(request.url);
  let path: string[];
  try {
    path = url.pathname
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return json(400, { message: "Bad path" });
  }
  const method = request.method.toUpperCase();

  if (method === "POST" && path.join("/") === "admin/login")
    return signIn(request, env);
  // The dashboard client calls /admin/dashboard/* on the real API and
  // /dashboard/* on the mock (src/lib/api/client/dashboard.ts); both decode
  // the same shape, so serve the real path from the mock's handlers.
  if (path[0] === "admin" && path[1] === "dashboard") path = path.slice(1);

  const admin = adminFromBearer(request.headers.get("authorization"));
  if (!admin && !isPublicBackendPath(path)) {
    return json(401, { message: "Unauthorized" });
  }

  const result = await handleMockApiRequest({
    method,
    path,
    searchParams: url.searchParams,
    body: await readBody(request, path),
    role: admin?.role ?? "viewer",
  });
  return json(result.status, result.body);
}
