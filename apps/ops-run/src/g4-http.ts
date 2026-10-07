/**
 * Injected HTTP for G4 adapters. Tests record requests; bin wires `g4Fetch`.
 * Errors never include the URL, body or Authorization value: those can hold
 * a token or an internal hostname.
 */
import { G4EvidenceError } from "./g4.ts";

export const G4_HTTP_TIMEOUT_MS = 10_000;

export interface G4HttpRequest {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface G4HttpResponse {
  readonly status: number;
  readonly body: string;
}

export type G4Http = (request: G4HttpRequest) => Promise<G4HttpResponse>;

export function httpErrorCode(prefix: "G4_DEPOT" | "G4_GITHUB" | "G4_BUCKET", status: number): string {
  if (Number.isInteger(status) && status >= 100 && status <= 599) return `${prefix}_HTTP_${status}`;
  return "G4_EVIDENCE_UNREADABLE";
}

export function parseJsonValue(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the drill evidence was not JSON");
  }
}

export function asJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new G4EvidenceError("G4_EVIDENCE_MALFORMED", "the drill evidence was not a JSON object");
  }
  return value as Record<string, unknown>;
}

export async function g4Fetch(request: G4HttpRequest): Promise<G4HttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), G4_HTTP_TIMEOUT_MS);
  try {
    const response = await fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      redirect: "error",
      signal: controller.signal,
    });
    return { status: response.status, body: await response.text() };
  } catch {
    throw new G4EvidenceError("G4_EVIDENCE_UNREADABLE", "the drill evidence could not be read");
  } finally {
    clearTimeout(timer);
  }
}
