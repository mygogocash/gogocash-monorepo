import { within } from "@testing-library/react";

/**
 * What the admin client rejects with when the server answers: the response
 * itself, with its status on top and the API's error body under `data`
 * (`lib/axios/client.ts`). Pass `headers` for a failure that carries a request
 * id (`{ "x-request-id": REF }`), which the kit draws as "Ref: <id>".
 *
 * Every call makes a new object, as every real failed request does; the kit
 * reads a new object as a new line.
 */
export function httpFailure(
  status: number,
  message: string,
  headers?: Record<string, string>,
) {
  return {
    status,
    data: { statusCode: status, message },
    headers,
  };
}

/**
 * The buttons and links the error kit draws under an alert (Try again, Reload,
 * Back to the list, Sign in): the row that follows the alert's own box.
 */
export function kitActions(alert: HTMLElement) {
  const row = alert.parentElement?.parentElement;
  if (!row) throw new Error("missing kit actions");
  return within(row);
}
