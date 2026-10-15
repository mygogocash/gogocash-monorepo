// Replay: a recorded request rebuilt for a Worker, and the Worker's answer in
// the fixture's shape, compared field by field.
import type { GoldenBody, GoldenRequest, GoldenResponse } from "./fixture.ts";
import { goldenHeaders } from "./headers.ts";
import { goldenRequestBodyBytes } from "./request-body.ts";
import { mintAdminToken } from "./tokens.ts";

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A body as the fixture stores it: text when its bytes are valid UTF-8, else base64. */
export function goldenBody(bytes: Uint8Array): GoldenBody {
  try {
    return { text: STRICT_UTF8.decode(bytes) };
  } catch {
    return { base64: Buffer.from(bytes).toString("base64") };
  }
}

/**
 * The recorded request as the Worker receives it, its admin token minted for the scenario's
 * clock, and its body as the exact recorded bytes. The headers are the recorded ones, framing
 * included, so the Worker sees the content-length the recording sent.
 */
export function goldenRequest(request: GoldenRequest, nowMs: number, origin = "https://admin-api.invalid"): Request {
  const headers = new Headers(request.headers);
  if (request.auth) headers.set("authorization", `Bearer ${mintAdminToken(request.auth.admin, nowMs)}`);
  const body = request.body === undefined ? undefined : goldenRequestBodyBytes(request.body);
  return new Request(`${origin}${request.path}`, { method: request.method, headers, body });
}

/** A Worker's answer in the fixture's shape. */
export async function goldenResponse(response: Response): Promise<GoldenResponse> {
  return {
    status: response.status,
    headers: goldenHeaders(response.headers),
    body: goldenBody(new Uint8Array(await response.arrayBuffer())),
  };
}

/** Every difference between the recorded answer and the replayed one; empty when they are the same bytes. */
export function diffResponse(recorded: GoldenResponse, replayed: GoldenResponse): string[] {
  const problems: string[] = [];
  if (recorded.status !== replayed.status) problems.push(`status ${replayed.status}, recorded ${recorded.status}`);
  const names = [...new Set([...Object.keys(recorded.headers), ...Object.keys(replayed.headers)])].sort();
  for (const name of names) {
    if (recorded.headers[name] !== replayed.headers[name]) {
      problems.push(`header ${name}: ${JSON.stringify(replayed.headers[name] ?? null)}, recorded ${JSON.stringify(recorded.headers[name] ?? null)}`);
    }
  }
  if (JSON.stringify(recorded.body) !== JSON.stringify(replayed.body)) {
    problems.push(`body ${JSON.stringify(replayed.body).slice(0, 400)}, recorded ${JSON.stringify(recorded.body).slice(0, 400)}`);
  }
  return problems;
}
