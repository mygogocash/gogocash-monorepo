"use client";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";

const NO_ANSWER = "The server did not answer. Try again in a moment.";

/**
 * A read that failed, with the API's own words. A refusal (403) cannot
 * change on a second try, so it is drawn without Try again, as on the
 * Referral offer page; any other failure offers Try again.
 */
export default function ReadProblem({
  what,
  error,
  onRetry,
}: {
  /** After "Could not load": "subscriptions". */
  what: string;
  error: unknown;
  /** Null for a refusal: nothing to try again. */
  onRetry: (() => void) | null;
}) {
  const reason = getApiErrorMessage(error, NO_ANSWER);
  if (!onRetry) {
    return (
      <div role="alert">
        <Notice tone="rule">
          <strong className="font-bold">{`Could not load ${what}`}</strong>
          <br />
          {reason}
        </Notice>
      </div>
    );
  }
  return (
    <StateBlock variant="error" what={what} reason={reason} onRetry={onRetry} />
  );
}

/**
 * A read again that failed while what was read before is still shown (after
 * a save or a cancel): the page stays, with this note and the API's words,
 * never board 1F over data the admin can still use.
 */
export function RefreshProblem({
  what,
  error,
}: {
  /** After "Could not refresh": "payments". */
  what: string;
  error: unknown;
}) {
  return (
    <div role="status">
      <Notice tone="rule">
        <strong className="font-bold">{`Could not refresh ${what}`}</strong>
        <br />
        {getApiErrorMessage(error, NO_ANSWER)}
        <br />
        This shows the last read.
      </Notice>
    </div>
  );
}
