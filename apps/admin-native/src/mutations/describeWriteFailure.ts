/**
 * What to tell an operator when a write fails.
 *
 * The client threw `Request failed (403).` for everything, which on a money
 * screen conflates the two things that matter most and are not the same
 * question:
 *
 *   DID NOT HAPPEN   the server refused. Nothing changed. Retrying is safe and
 *                    usually pointless.
 *   UNKNOWN          the request may have reached the server and been applied
 *                    before the connection dropped or the gateway gave up.
 *                    Retrying may APPLY IT TWICE.
 *
 * On `/withdraw/[id]` and the grant screens, "unknown" means the operator does
 * not know whether a wallet was credited. Telling them "failed" would be a
 * claim nobody can support, and it invites the retry that double-credits.
 */
import { AdminApiError } from "@admin/api/client";

export type WriteFailureCertainty = "did-not-happen" | "unknown";

export type WriteFailure = {
  certainty: WriteFailureCertainty;
  message: string;
  /** Shown only on the money path, where a duplicate is expensive. */
  retryWarning?: string;
};

export const NATIVE_WRITES_DISABLED_MESSAGE =
  "Writing is switched off for native admin clients. Nothing was changed.";

/** A local preflight proved that no network request was made. */
export class WriteNotSentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriteNotSentError";
  }
}

export function describeWriteFailure(
  error: unknown,
  band: "catalog" | "money-path",
): WriteFailure {
  const status = error instanceof AdminApiError ? error.status : 0;
  const code = error instanceof AdminApiError ? error.code : undefined;

  if (error instanceof WriteNotSentError) {
    return { certainty: "did-not-happen", message: error.message };
  }

  if (code === "ADMIN_SESSION_IDENTITY_CHANGED") {
    return {
      certainty: "did-not-happen",
      message:
        "The signed-in admin changed before the request was sent. Nothing was changed.",
    };
  }

  if (code === "ADMIN_NATIVE_WRITES_DISABLED") {
    return {
      certainty: "did-not-happen",
      message: NATIVE_WRITES_DISABLED_MESSAGE,
    };
  }

  // The server answered and said no. Nothing was applied.
  if (status === 401) {
    return {
      certainty: "did-not-happen",
      message: "Your session expired. Sign in again — nothing was changed.",
    };
  }
  if (status === 403) {
    return {
      certainty: "did-not-happen",
      message: "Your role cannot do this. Nothing was changed.",
    };
  }
  if (status === 404) {
    return {
      certainty: "did-not-happen",
      message: "That record no longer exists. Nothing was changed.",
    };
  }
  if (status === 409) {
    return {
      certainty: "did-not-happen",
      message:
        "Someone else changed this first. Reload before trying again — nothing was changed.",
    };
  }
  if (status === 422 || status === 400) {
    return {
      certainty: "did-not-happen",
      message: "The server rejected these values. Nothing was changed.",
    };
  }

  // Everything else — 5xx, a timeout, a dropped connection, status 0 — leaves
  // the outcome genuinely unknown. The request may have been applied.
  const unknown: WriteFailure = {
    certainty: "unknown",
    message:
      status >= 500
        ? "The server did not confirm this. It may or may not have been applied."
        : "This did not complete. It may or may not have been applied.",
  };
  if (band === "money-path") {
    unknown.retryWarning =
      "Check whether it went through before trying again — retrying could apply it twice.";
  }
  return unknown;
}
