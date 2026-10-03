// K5 (#3017): the dead-man heartbeat. The night pings it only after a
// COUNTING or FAIL verdict has been recorded, so a crash, a wait, a refusal
// or a VOID night stays silent and the heartbeat's own timeout pages: a
// compare that stops producing verdicts is noticed even when nothing throws.
//
// The URL is a credential (it can carry a token), so it never appears in a
// return value, a log line or an error; pingDeadman never throws.

import type { NightOutcome } from "./night.ts";

const DEFAULT_TIMEOUT_MS = 10_000;

/** True only for a recorded verdict that counts toward, or fails, the exit. */
export function shouldPing(outcome: NightOutcome): boolean {
  return (
    outcome.kind === "verdict" &&
    (outcome.verdict.kind === "COUNTING" || outcome.verdict.kind === "FAIL")
  );
}

function isHttps(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * One GET to the heartbeat: PASS on a 2xx answer within the timeout, FAIL
 * otherwise (including any URL that is not https, which is never sent, and
 * any redirect, which is never followed).
 */
export async function pingDeadman(
  url: string,
  options?: { readonly fetch?: typeof fetch; readonly timeoutMs?: number },
): Promise<"PASS" | "FAIL"> {
  if (!isHttps(url)) return "FAIL";
  const send = options?.fetch ?? fetch;
  try {
    const response = await send(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(options?.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    return response.ok ? "PASS" : "FAIL";
  } catch {
    return "FAIL";
  }
}
