/**
 * Credential URLs for the operations hooks: the paging webhook
 * (SYNC_BRIDGE_PAGE_URL) and the dead-man check (SYNC_BRIDGE_DEADMAN_URL),
 * plan §7.5.
 *
 * Either URL can carry a token in its userinfo, path or query, so it is
 * treated as a credential:
 *
 * - only https is accepted;
 * - the parsed `href` is non-enumerable, so JSON.stringify and util.inspect
 *   of a CredentialUrl never show it;
 * - no error message, report code or result ever contains it, and an error
 *   from the URL parser (which carries the input) is never chained as a cause;
 * - a request never follows a redirect, so a 3xx is a failure and the
 *   credential is never replayed to another host.
 *
 * A username and password in the URL are sent as Basic authorization and
 * removed from the request URL: the global fetch refuses a URL that carries
 * them, so they would otherwise never be delivered.
 */

export type OpsConfigErrorCode = "PAGE_URL_INVALID" | "PAGE_URL_NOT_HTTPS" | "DEADMAN_URL_INVALID" | "DEADMAN_URL_NOT_HTTPS";

/** A refused ops configuration. The message names the variable and the rule only. */
export class OpsConfigError extends Error {
  readonly code: OpsConfigErrorCode;

  constructor(code: OpsConfigErrorCode, message: string) {
    super(message);
    this.name = "OpsConfigError";
    this.code = code;
  }
}

export interface CredentialUrl {
  /** Which variable the URL came from. */
  readonly which: "page" | "deadman";
  /** The normalised https URL. Non-enumerable. */
  readonly href: string;
}

export type PostResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

const VARIABLES = {
  page: { env: "SYNC_BRIDGE_PAGE_URL", invalid: "PAGE_URL_INVALID", notHttps: "PAGE_URL_NOT_HTTPS" },
  deadman: { env: "SYNC_BRIDGE_DEADMAN_URL", invalid: "DEADMAN_URL_INVALID", notHttps: "DEADMAN_URL_NOT_HTTPS" },
} as const;

const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const UNEXPECTED = "unexpected-error";
const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * Null when the variable is unset or blank. Throws OpsConfigError when it is
 * not a URL (*_INVALID) or not https (*_NOT_HTTPS).
 */
export function parseCredentialUrl(raw: string | undefined, which: "page" | "deadman"): CredentialUrl | null {
  const variable = VARIABLES[which];
  const trimmed = raw?.trim() ?? "";
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // The parser's TypeError carries the input; it is dropped, not chained.
    throw new OpsConfigError(variable.invalid, `${variable.env} is not a valid URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new OpsConfigError(variable.notHttps, `${variable.env} must use https`);
  }
  if (basicAuthorization(parsed) === undefined) {
    throw new OpsConfigError(variable.invalid, `${variable.env} has a username or password that is not valid percent-encoding`);
  }
  const url = { which } as CredentialUrl;
  Object.defineProperty(url, "href", { value: parsed.href, enumerable: false });
  // Even util.inspect with showHidden prints the variable name only.
  Object.defineProperty(url, INSPECT, { value: () => `CredentialUrl(${variable.env})`, enumerable: false });
  return Object.freeze(url);
}

/**
 * The Basic authorization value for the URL's username and password, null
 * when it has neither, or undefined when either is not valid percent-encoding.
 */
function basicAuthorization(url: URL): string | null | undefined {
  if (url.username === "" && url.password === "") return null;
  try {
    const pair = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
    return `Basic ${Buffer.from(pair, "utf8").toString("base64")}`;
  } catch {
    // The URIError is dropped: callers report a fixed code instead.
    return undefined;
  }
}

function errorCode(error: unknown): string {
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : UNEXPECTED;
}

/** The parsed URL when it is https, otherwise null. */
function httpsUrl(href: unknown): URL | null {
  if (typeof href !== "string") return null;
  try {
    const url = new URL(href);
    return url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * One POST to the credential URL. Resolves within about timeoutMs (or when
 * `signal` aborts) and never throws. A failure is `status-<nnn>` for a non-2xx
 * answer (a redirect included), 'timeout', the error's name, or
 * 'unexpected-error' when the thrown value has no plain name. A target that
 * is not https is refused with 'not-https', and one whose username or
 * password is not valid percent-encoding with 'invalid-credentials', before
 * any request.
 */
export async function postToCredentialUrl(
  target: CredentialUrl,
  request: { readonly body?: string; readonly contentType?: string },
  options: { readonly fetch: typeof fetch; readonly timeoutMs: number; readonly signal?: AbortSignal },
): Promise<PostResult> {
  try {
    const url = httpsUrl(target.href);
    if (url === null) return { ok: false, code: "not-https" };
    const authorization = basicAuthorization(url);
    if (authorization === undefined) return { ok: false, code: "invalid-credentials" };
    url.username = "";
    url.password = "";

    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    const aborted = (): PostResult => ({ ok: false, code: timeout.aborted ? "timeout" : errorCode(signal.reason) });
    if (signal.aborted) return aborted();

    // Settles when the signal aborts, so the wait stays bounded even if
    // fetch, or reading its answer, ignores the signal.
    let onAbort: () => void = () => {};
    const abortedPromise = new Promise<PostResult>((resolve) => {
      onAbort = () => resolve(aborted());
      signal.addEventListener("abort", onAbort, { once: true });
    });

    const attempt = (async (): Promise<PostResult> => {
      const headers: Record<string, string> = {};
      if (request.contentType !== undefined) headers["content-type"] = request.contentType;
      if (authorization !== null) headers.authorization = authorization;
      const init: RequestInit = { method: "POST", redirect: "error", signal, headers };
      if (request.body !== undefined) init.body = request.body;
      const response = await options.fetch(url.href, init);
      // The answer is never read: it could echo the URL.
      await response.body?.cancel().catch(() => {});
      return response.ok ? { ok: true } : { ok: false, code: `status-${response.status}` };
    })().catch((error: unknown): PostResult => (signal.aborted ? aborted() : { ok: false, code: errorCode(error) }));

    try {
      return await Promise.race([attempt, abortedPromise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    return { ok: false, code: errorCode(error) };
  }
}
