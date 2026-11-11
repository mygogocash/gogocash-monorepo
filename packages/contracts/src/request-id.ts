/**
 * The correlation id (#5710 E2): one id per API request, so a problem an
 * admin reports can be matched to the server's log for it without any
 * personal data.
 *
 * The API sets it on every response as `x-request-id` and writes it on its
 * log lines for that request. It reuses an id sent to it only from the admin
 * proxy (proven by the admin forwarder credential, #5862 A-1) and only when
 * the id is a UUID (8-4-4-4-12 hex digits, 36 characters in all); otherwise
 * a new random UUID is made. So the id can never carry a line break, markup
 * or free text into a log line, and it can never be a name, an email address
 * or a phone number. The admin proxy makes a new id for every call (never
 * the browser's), passes the API's back, and the admin's error kit shows it
 * as "Ref: <id>" under the support code.
 */
export const REQUEST_ID_HEADER = "x-request-id";

/** A UUID is 36 characters; the length is checked before anything else. */
export const REQUEST_ID_LENGTH = 36;

const REQUEST_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The id as the API sends and logs it (lowercase), or null when the value is
 * not a UUID: missing, not a string, the wrong length, or any other
 * character.
 */
export function normalizeRequestId(value: unknown): string | null {
  if (typeof value !== "string" || value.length !== REQUEST_ID_LENGTH) {
    return null;
  }
  const id = value.toLowerCase();
  return REQUEST_ID_PATTERN.test(id) ? id : null;
}
