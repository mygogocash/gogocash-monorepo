import { REQUEST_ID_HEADER, normalizeRequestId } from "@gogocash/contracts";

import { isResourceNotFoundUnauthorized } from "@/lib/axios/sessionRedirect";
import { friendlyStatusMessage } from "@/lib/getApiErrorMessage";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";

import { isRefusal, refusalWords } from "./refusal";

/**
 * The error kit's model (#5710 E1): every failure a redesign page meets, read
 * into one of the card's nine cases, each with one copy rule. `ErrorLine`
 * draws a case under the page's own action and `ToastStack` draws it for a
 * background event; both read it from here, so the words never drift apart.
 *
 * | Case            | The admin reads                                 | Offered                    |
 * | --------------- | ----------------------------------------------- | -------------------------- |
 * | validation      | the field and the server's words; focus moves   | fix and send again         |
 * | refused (403)   | the server's own words (`refusalWords`)         | nothing: no Try again      |
 * | notFound (404)  | it was moved or removed                         | back to the list           |
 * | conflict (409)  | someone changed it since you opened it          | reload, then decide        |
 * | rateLimited     | trying again in N seconds, counted down         | an automatic retry         |
 * | server (5xx)    | "Not done. Nothing was saved." (see below)      | Try again                  |
 * | noAnswer        | "It may have been saved." The request key stays | check, then Try again      |
 * | offline         | you are offline                                 | a retry when back online   |
 * | sessionExpired  | sign in again; the draft stays on the page      | sign in                    |
 *
 * A write is "Not done. Nothing was saved." only when the 5xx carries a code
 * that is sent before anything is written (`REFUSED_BEFORE_WRITE`). Every
 * other 5xx on a write may have saved (rule 9 of the redesign checklist): the
 * API answers 500 for a media write that committed and then could not read
 * its record back, and the error filter's "Internal server error" stands in
 * for any unhandled throw, one after the commit included. Such a 5xx, a 409
 * that says the request is still running (`IN_FLIGHT`,
 * `OPERATION_IN_PROGRESS`) and a 409 that says its write was saved but not
 * read back (`REQUEST_ALREADY_SAVED`) read as no answer: check first, and the
 * retry keeps the request key; already saved offers no Try again, which would
 * only meet the same answer. When an earlier try under the same key got no
 * clear answer (`DescribeOptions.scope`), a refusal made before writing, a
 * plain conflict and a missing record say "Not done this time. An earlier try
 * may have been saved." instead of "Nothing was saved", "Someone changed it"
 * or "moved or removed": a path that does not replay its key answers the
 * retry with what its own earlier try did. A 409 that says the key went out
 * before with other details (`REQUEST_KEY_REUSED`, `IDEMPOTENCY_KEY_REUSED`,
 * `BRAND_JOIN_REQUEST_REUSED`), or that its earlier run under the same id did
 * not finish (`OPERATION_FAILED_EARLIER`), is a conflict with the admin's own
 * earlier try, not someone else's change.
 *
 * A read never mentions saving: a 5xx the server wrote on a read, a 502 or a
 * 504 for a partner that did not answer included, reads "Could not load. The
 * server had a problem." with the server's words.
 *
 * Every case carries a support code under the words ("HTTP 409 ·
 * OFFER_CHANGED", "No answer · timed out"), and none ever reads "Something
 * went wrong" or axios's own English ("Request failed with status code 500"):
 * a raw axios error is read by its `response` only, and `apiClient`'s
 * stand-in for an empty body is not taken for the server's words.
 *
 * The three shapes read here: the admin client rejects with the response
 * itself (`status`, `data` and `headers` on top, `lib/axios/client.ts`); a raw
 * axios error carries them on `response`; `apiClient` throws an Error with
 * `status` on top and the server's words as its message (`lib/api.ts`). A
 * page hands the kit the error as it came; anything with no HTTP status
 * (a timeout, no connection, an error the page threw itself) is read as no
 * answer, because the server never said it did nothing.
 */
export type ErrorCaseKind =
  | "validation"
  | "refused"
  | "notFound"
  | "conflict"
  | "rateLimited"
  | "server"
  | "noAnswer"
  | "offline"
  | "sessionExpired";

/** `write`: the admin asked for a change. `read`: a list, a panel or a refresh. */
export type ErrorOp = "write" | "read";

export type DescribeOptions = {
  /** Default `write`. A read never says anything about saving. */
  op?: ErrorOp;
  /**
   * The fields the page draws, as the server names them, with the label the
   * admin sees: `{ nickname: "Nickname" }`. A validation answer that names
   * one of them puts that field in `field` and its label in the title.
   */
  fields?: Readonly<Record<string, string>>;
  /** Whether the browser is online; read from `navigator.onLine` when not given. */
  online?: boolean;
  /**
   * The request key's scope, when the write sent `requestKey(scope)`. A
   * refusal made before writing, a plain conflict or a missing record then
   * says "Not done this time" when an earlier try under the same key got no
   * clear answer, instead of "Nothing was saved", "Someone changed it" or
   * "moved or removed".
   */
  scope?: string;
};

export type ErrorCase = {
  kind: ErrorCaseKind;
  /** One plain sentence: what happened. Sentence case, ends with a full stop. */
  title: string;
  /** What to do next, or the server's own words; null when the title says it all. */
  detail: string | null;
  /** For support, drawn under the words: "HTTP 409 · OFFER_CHANGED", "No answer · timed out". */
  code: string;
  /**
   * The API's correlation id for the failed request (`x-request-id`, #5710
   * E2), drawn as "Ref: <id>" under the support code; null when no answer
   * came or it carried no valid id.
   */
  requestId: string | null;
  /** Validation only: the server's name for the field to fix, when the page draws it. */
  field: string | null;
  /** Rate limited only: whole seconds to wait before the retry, 1 to 300. */
  retryAfterSeconds: number | null;
  /**
   * The admin must decide what happens next, so the message stays until it
   * is dismissed (`role="alert"`). False for a wait the kit ends itself, a
   * rate limit or being offline (`role="status"`).
   */
  needsDecision: boolean;
  /**
   * A retry must send the same request key: the server may have acted on it
   * (no answer, a 5xx) or never acted at all (rate limited, offline, signed
   * out). False when the admin changes what is sent before sending again.
   */
  keepsRequestKey: boolean;
  /**
   * Try again is drawn when the page gives `onRetry`: a 5xx, no answer, the
   * request still running, and signed out. False for every other case, and
   * for a write the server says is already saved
   * (`REQUEST_ALREADY_SAVED`), which the same key only meets again until its
   * record reads back.
   */
  offersTryAgain: boolean;
};

/**
 * A 200 that came back empty where the page needed an answer: the server may
 * have done it, so the kit reads it as no answer. The page throws it from its
 * own request function with the response it got:
 * `if (!res.data) throw new EmptyAnswerError(res);`. The response's
 * `x-request-id` stays on it as `requestId` (#5710 E2), so "It may have been
 * saved" shows the Ref support needs to find the request in the server's log.
 */
export class EmptyAnswerError extends Error {
  /** The API's correlation id from the empty answer; null when it carried none. */
  readonly requestId: string | null;

  constructor(answer?: { headers?: unknown } | null) {
    super("The server sent an empty answer.");
    this.name = "EmptyAnswerError";
    this.requestId = normalizeRequestId(
      headerValue(answer?.headers, REQUEST_ID_HEADER),
    );
  }
}

/** Default wait when a 429 names none; the API's rate limits run per minute. */
const DEFAULT_RETRY_AFTER_SECONDS = 30;
const MAX_RETRY_AFTER_SECONDS = 300;

/** The filter's stand-in for an exception it will not describe: not words for the admin. */
const UNDESCRIBED_5XX = new Set(["Internal server error", "Request failed"]);

/**
 * 5xx codes sent only by a refusal made before anything is written, so the
 * kit may say "Nothing was saved." Add a code only when every path that sends
 * it refuses before its first write, and name the place.
 */
const REFUSED_BEFORE_WRITE: ReadonlySet<string> = new Set([
  // The admin proxy, before it calls the API (`upstreamMisconfiguredResponse`).
  "ADMIN_UPSTREAM_MISSING",
  "ADMIN_UPSTREAM_UNSAFE_PUBLIC",
  // Give rewards switched off, before any row is planned or written
  // (`apps/api/src/admin/rewards/reward-list.service.ts`).
  "REWARD_BATCH_DISABLED",
  "REWARD_SCHEDULE_DISABLED",
]);

/**
 * 409 codes that say the request is still running: no answer yet, so the key
 * stays and the admin checks first. `IN_FLIGHT`: a durable media write (brand,
 * offer, policy, quest) or an admin invite. `OPERATION_IN_PROGRESS`: a money
 * operation (`admin-money-operations.service.ts`), either this request id
 * still running, or another admin's run on the same record, which a retry
 * under the same key cannot run twice.
 */
const STILL_RUNNING: ReadonlySet<string> = new Set([
  "IN_FLIGHT",
  "OPERATION_IN_PROGRESS",
]);

/**
 * A 409 that says this request key's write was saved, but its record could
 * not be read back (`policy-media-write.service.ts`). The key stays: a new key
 * would save it a second time.
 */
const ALREADY_SAVED = "REQUEST_ALREADY_SAVED";

/**
 * 409 codes that say this request key went out before with other details: a
 * durable media write or a member merge (`REQUEST_KEY_REUSED`), a money
 * operation or a Customer Inbox send (`IDEMPOTENCY_KEY_REUSED`), a brand
 * join (`BRAND_JOIN_REQUEST_REUSED`, `brand-join.service.ts`).
 */
const KEY_REUSED: ReadonlySet<string> = new Set([
  "REQUEST_KEY_REUSED",
  "IDEMPOTENCY_KEY_REUSED",
  "BRAND_JOIN_REQUEST_REUSED",
]);

/**
 * A 409 that says this request id's earlier run stopped or failed, so the same
 * id cannot run again (a money operation's `replay()`): the next try is a new
 * request.
 */
const FAILED_EARLIER = "OPERATION_FAILED_EARLIER";

const CHECK_FIRST = "Check whether it was saved before you try again.";

type HttpAnswer = {
  status: number;
  /** The response body as it came: our API's envelope, an edge page, or nothing. */
  body: unknown;
  headers: unknown;
  /** `apiClient`'s Error: its message and field errors stand in for the body. */
  thrown: {
    message?: unknown;
    errors?: unknown;
    code?: unknown;
    requestId?: unknown;
  } | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHttpStatus(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
  );
}

/** The HTTP answer behind the error, in any of the three shapes; null when none came. */
function httpAnswer(error: unknown): HttpAnswer | null {
  if (!isObject(error)) return null;
  const response = error.response;
  if (isObject(response) && isHttpStatus(response.status)) {
    return {
      status: response.status,
      body: response.data,
      headers: response.headers,
      thrown: null,
    };
  }
  if (!isHttpStatus(error.status)) return null;
  if ("data" in error) {
    return {
      status: error.status,
      body: error.data,
      headers: error.headers,
      thrown: null,
    };
  }
  return {
    status: error.status,
    body: undefined,
    headers: undefined,
    thrown: error,
  };
}

function joinedMessage(message: unknown): string | null {
  if (typeof message === "string") return message.trim() || null;
  if (Array.isArray(message)) {
    const parts = message.filter(
      (part): part is string => typeof part === "string" && part.trim() !== "",
    );
    return parts.length > 0
      ? parts.map((part) => part.trim()).join(", ")
      : null;
  }
  return null;
}

/**
 * The server's own words: the envelope's `message`, or `apiClient`'s message
 * unless it is the client's own stand-in for an empty body. Never axios's
 * English: a raw axios error is read by its response body only.
 */
function serverWords(answer: HttpAnswer): string | null {
  if (answer.thrown) {
    const words = joinedMessage(answer.thrown.message);
    return words === friendlyStatusMessage(answer.status) ? null : words;
  }
  return isObject(answer.body) ? joinedMessage(answer.body.message) : null;
}

/**
 * The words the server itself sent with a refusal, or null when it sent none
 * (or only the client's own generic line). For a caller that shows the server's
 * words whatever the case: the kit drops them for a rate limit, and a route
 * that wrote its own plain refusal (Send to Super Admin, #5710 E7) wants them.
 */
export function serverWordsOf(error: unknown): string | null {
  const answer = httpAnswer(error);
  return answer ? serverWords(answer) : null;
}

/** The API's own code, kept for support: the envelope's or `apiClient`'s `code`. */
function serverCode(answer: HttpAnswer): string | null {
  const code = answer.thrown
    ? answer.thrown.code
    : isObject(answer.body)
      ? answer.body.code
      : undefined;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code)
    ? code
    : null;
}

/**
 * The server wrote this answer itself: our API's envelope (or the admin
 * proxy's own JSON), as opposed to an edge page or an empty body, which means
 * the request may never have finished on the server.
 */
function serverWroteIt(answer: HttpAnswer): boolean {
  return serverWords(answer) !== null || serverCode(answer) !== null;
}

/** One header, by name in any case: axios's `AxiosHeaders` (`get`) or a plain object. */
function headerValue(headers: unknown, name: string): string | null {
  if (!isObject(headers)) return null;
  const read =
    typeof headers.get === "function"
      ? (headers.get as (n: string) => unknown).call(headers, name)
      : Object.entries(headers).find(
          ([key]) => key.toLowerCase() === name,
        )?.[1];
  if (typeof read === "number") return String(read);
  return typeof read === "string" ? read : null;
}

/**
 * The API's correlation id for this answer (#5710 E2): its `x-request-id`
 * header, or the `requestId` `apiClient` or `EmptyAnswerError` kept from it.
 * Only a UUID is drawn (`normalizeRequestId`), so a header from an edge or a
 * proxy can never put free text on the screen.
 */
function requestIdOf(error: unknown, answer: HttpAnswer | null): string | null {
  if (error instanceof EmptyAnswerError) return error.requestId;
  if (!answer) return null;
  return normalizeRequestId(
    answer.thrown
      ? answer.thrown.requestId
      : headerValue(answer.headers, REQUEST_ID_HEADER),
  );
}

function clampWait(seconds: number): number {
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.ceil(seconds)));
}

/** Seconds from `Retry-After` (seconds or an HTTP date), else the body's `retry_after_seconds`. */
function retryAfter(answer: HttpAnswer): number {
  const header = headerValue(answer.headers, "retry-after")?.trim();
  if (header) {
    if (/^\d+$/.test(header)) return clampWait(Number(header));
    const at = Date.parse(header);
    if (!Number.isNaN(at)) return clampWait((at - Date.now()) / 1000);
  }
  const body = isObject(answer.body)
    ? answer.body.retry_after_seconds
    : undefined;
  if (typeof body === "number" && Number.isFinite(body)) return clampWait(body);
  return DEFAULT_RETRY_AFTER_SECONDS;
}

/** Field errors keyed by field: `apiClient`'s `errors`. */
function fieldErrorKeys(answer: HttpAnswer): string[] {
  const errors = answer.thrown?.errors;
  return isObject(errors) ? Object.keys(errors) : [];
}

/**
 * The first field the page draws that the server's words name. class-validator
 * starts each message with the property ("nickname must be ...", "property
 * extra should not exist"), and the filter joins several with ", ".
 */
function fieldNamed(
  answer: HttpAnswer,
  words: string | null,
  fields: Readonly<Record<string, string>> | undefined,
): string | null {
  if (!fields) return null;
  const has = (name: string) => Object.hasOwn(fields, name);
  for (const key of fieldErrorKeys(answer)) if (has(key)) return key;
  for (const clause of (words ?? "").split(/,\s+/)) {
    const named = /^(?:property\s+)?([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s/.exec(
      clause.trim(),
    )?.[1];
    if (named && has(named)) return named;
  }
  return null;
}

function kindOf(answer: HttpAnswer, op: ErrorOp): ErrorCaseKind {
  const { status } = answer;
  const code = serverCode(answer);
  if (isRefusal({ status })) return "refused";
  if (status === 401) {
    return isResourceNotFoundUnauthorized(answer.body) ||
      isResourceNotFoundUnauthorized({ message: answer.thrown?.message })
      ? "notFound"
      : "sessionExpired";
  }
  if (status === 404 || status === 410) return "notFound";
  if (status === 409 || status === 412) {
    return code !== null && (STILL_RUNNING.has(code) || code === ALREADY_SAVED)
      ? "noAnswer"
      : "conflict";
  }
  if (status === 429) return "rateLimited";
  if (status === 408) return "noAnswer";
  if (status >= 500) {
    if (code !== null && REFUSED_BEFORE_WRITE.has(code)) return "server";
    // A read saves nothing, so a 5xx the server wrote, a 502 or a 504 the API
    // sends for a partner that did not answer included, is only its problem.
    if (op === "read" && serverWroteIt(answer)) return "server";
    return "noAnswer";
  }
  if (status >= 400) return "validation";
  // A 1xx to 3xx handed to the error kit is an answer the page could not use.
  return "noAnswer";
}

/** The server's words as one sentence, ending with a full stop. */
function sentence(words: string): string {
  return /[.!?]$/.test(words) ? words : `${words}.`;
}

/**
 * The words for an answer that does not say whether the write landed: the
 * request still running, its write saved but not read back, or a 5xx the
 * server wrote on a write that names no refusal made before writing. Null
 * when no such answer came, so the kit says no answer came back.
 */
function unsettledWords(
  answer: HttpAnswer,
  op: ErrorOp,
  words: string | null,
  code: string,
):
  | (Pick<ErrorCase, "title" | "detail" | "code"> & {
      offersTryAgain?: false;
    })
  | null {
  if (answer.status === 409 || answer.status === 412) {
    if (op === "read") {
      return {
        title: "Could not load yet. The server is still working on it.",
        detail: null,
        code,
      };
    }
    // The server's words say what is running and when to look again: this
    // request, or another admin's run on the same record.
    // Already saved: Try again would send the same key and meet the same
    // answer, so the admin checks it instead.
    return serverCode(answer) === ALREADY_SAVED
      ? {
          title: "It was already saved.",
          detail: words
            ? sentence(words)
            : "Reload to see it before you send it again.",
          code,
          offersTryAgain: false,
        }
      : {
          title: "It is still running.",
          detail: words ? sentence(words) : CHECK_FIRST,
          code,
        };
  }
  // A read's 5xx the server wrote is `server` (`kindOf`): never "may have been saved".
  if (answer.status < 500 || !serverWroteIt(answer)) return null;
  const described = words && !UNDESCRIBED_5XX.has(words) ? words : null;
  return {
    title: "The server had a problem. It may have been saved.",
    detail: described ? `${sentence(described)} ${CHECK_FIRST}` : CHECK_FIRST,
    code,
  };
}

/**
 * This try did not do it, but an earlier try under the same key got no clear
 * answer and may have (`DescribeOptions.scope`): the server's words, then
 * check first.
 */
function earlierTryWords(
  words: string | null,
  code: string,
): Pick<ErrorCase, "title" | "detail" | "code"> {
  return {
    title: "Not done this time. An earlier try may have been saved.",
    detail: words ? `${sentence(words)} ${CHECK_FIRST}` : CHECK_FIRST,
    code,
  };
}

/** Why no answer came, for the support line. */
function noAnswerReason(error: unknown): string {
  if (error instanceof EmptyAnswerError) return "No answer · empty reply";
  const code = isObject(error) ? error.code : undefined;
  const status = httpAnswer(error)?.status;
  if (status === 408 || status === 504) return "No answer · timed out";
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") {
    return "No answer · timed out";
  }
  const message = isObject(error) ? error.message : undefined;
  if (typeof message === "string" && /\btimed out\b/i.test(message)) {
    return "No answer · timed out";
  }
  if (isHttpStatus(status)) return `No answer · HTTP ${status}`;
  return "No answer";
}

function isOnline(online: boolean | undefined): boolean {
  if (typeof online === "boolean") return online;
  const nav = (globalThis as { navigator?: { onLine?: unknown } }).navigator;
  return nav?.onLine !== false;
}

function supportCode(answer: HttpAnswer): string {
  const code = serverCode(answer);
  return code ? `HTTP ${answer.status} · ${code}` : `HTTP ${answer.status}`;
}

const KEEPS_KEY: ReadonlySet<ErrorCaseKind> = new Set([
  "rateLimited",
  "server",
  "noAnswer",
  "offline",
  "sessionExpired",
]);

const WAITS: ReadonlySet<ErrorCaseKind> = new Set(["rateLimited", "offline"]);

/** The cases a Try again can change. A refusal, a conflict or a missing record never changes by sending again. */
const TRY_AGAIN: ReadonlySet<ErrorCaseKind> = new Set([
  "server",
  "noAnswer",
  "sessionExpired",
]);

function finish(
  kind: ErrorCaseKind,
  words: Pick<ErrorCase, "title" | "detail" | "code"> &
    Partial<Pick<ErrorCase, "field" | "retryAfterSeconds">> & {
      offersTryAgain?: false;
    },
): Omit<ErrorCase, "requestId"> {
  return {
    kind,
    field: null,
    retryAfterSeconds: null,
    ...words,
    needsDecision: !WAITS.has(kind),
    keepsRequestKey: KEEPS_KEY.has(kind),
    offersTryAgain: words.offersTryAgain ?? TRY_AGAIN.has(kind),
  };
}

/**
 * Read any failure into one of the nine cases, with its words (see the table
 * above) and the API's correlation id, drawn as "Ref: <id>" under the support
 * code.
 */
export function describeError(
  error: unknown,
  options: DescribeOptions = {},
): ErrorCase {
  const answer = httpAnswer(error);
  return {
    ...caseOf(error, answer, options),
    requestId: requestIdOf(error, answer),
  };
}

function caseOf(
  error: unknown,
  answer: HttpAnswer | null,
  options: DescribeOptions,
): Omit<ErrorCase, "requestId"> {
  const op = options.op ?? "write";

  if (!answer) {
    if (!isOnline(options.online)) {
      return finish("offline", {
        title: "You are offline.",
        detail: "It tries again when you are back online.",
        code: "Offline",
      });
    }
    return finish("noAnswer", noAnswerWords(op, noAnswerReason(error)));
  }

  const kind = kindOf(answer, op);
  const words = serverWords(answer);
  const code = supportCode(answer);
  switch (kind) {
    case "refused":
      return finish(kind, { title: refusalWords(error), detail: null, code });
    case "sessionExpired":
      return finish(kind, {
        title: "Your session ended.",
        // A read has no draft to keep.
        detail:
          op === "read"
            ? "Sign in again."
            : "Sign in again. Your draft stays on this page.",
        code,
      });
    case "notFound":
      if (op === "write" && earlierTryMayHaveSaved(options.scope)) {
        // The earlier try with no clear answer may have removed it.
        return finish(kind, earlierTryWords(words, code));
      }
      return finish(kind, {
        title: "It was moved or removed.",
        detail: words,
        code,
      });
    case "conflict": {
      const own = serverCode(answer);
      if (own !== null && KEY_REUSED.has(own)) {
        // The admin's own earlier try, which may have saved: never someone else.
        return finish(kind, {
          title: "Not done: an earlier try sent other details.",
          detail: "Reload to see whether that was saved, then send again.",
          code,
        });
      }
      if (own === FAILED_EARLIER) {
        // The admin's own earlier try under this id: it cannot run again.
        return finish(kind, {
          title: "An earlier try of this change did not finish.",
          detail: words ?? "Check the record, then start again.",
          code,
        });
      }
      if (op === "write" && earlierTryMayHaveSaved(options.scope)) {
        // A path that does not replay its key answers the retry with the
        // conflict its own earlier try made ("A brand with this name already
        // exists"): that try may have saved, so never someone else.
        return finish(kind, earlierTryWords(words, code));
      }
      return finish(kind, {
        title: "Someone changed it since you opened it.",
        detail: words ?? "Reload to see the change, then decide.",
        code,
      });
    }
    case "rateLimited":
      return finish(kind, {
        title: "Too many requests right now.",
        detail: null,
        code,
        retryAfterSeconds: retryAfter(answer),
      });
    case "server": {
      const described = words && !UNDESCRIBED_5XX.has(words) ? words : null;
      if (op === "write" && earlierTryMayHaveSaved(options.scope)) {
        // This try was refused before writing, but the try before it got no
        // clear answer, so "Nothing was saved" would be true of this try only.
        return finish("noAnswer", earlierTryWords(described, code));
      }
      return finish(kind, {
        title:
          op === "read"
            ? "Could not load. The server had a problem."
            : "Not done. Nothing was saved.",
        detail: described,
        code,
      });
    }
    case "noAnswer":
      return finish(
        kind,
        unsettledWords(answer, op, words, code) ??
          noAnswerWords(op, noAnswerReason(error)),
      );
    case "validation": {
      const field =
        op === "write" ? fieldNamed(answer, words, options.fields) : null;
      const label = field ? options.fields?.[field] : undefined;
      return finish(kind, {
        title:
          op === "read"
            ? "Could not load. The server did not accept the request."
            : label
              ? `Not done: ${label} needs a fix.`
              : "Not done: the server did not accept what was sent.",
        detail: words,
        code,
        field,
      });
    }
    case "offline":
      // Offline is read before any answer; an answer means the server was reached.
      return finish("noAnswer", noAnswerWords(op, code));
  }
}

/**
 * A correlation id's shape, narrow on purpose because the report prints it
 * unredacted: a UUID (what E2's server sends), or `req_` and 16 to 52
 * characters of base32 (A to Z and 2 to 7). Neither fits a phone, an
 * ObjectId or a name, which the old "any letters and digits" shape let through.
 */
const REQUEST_ID =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|req_[a-z2-7]{16,52})$/i;

export type ErrorFacts = {
  /** The HTTP status, or null when no answer came. */
  status: number | null;
  /** The API's own error code (`OFFER_CHANGED`), or null when it sent none. */
  code: string | null;
  /** The answer's `x-request-id` (#5710 E2), or null when it carried none in that shape. */
  requestId: string | null;
};

/**
 * The correlation id as the failure carries it, before the shape check: the
 * answer's `x-request-id` header, else the `requestId` `apiClient`'s Error or
 * `EmptyAnswerError` kept from it once the headers were gone (#5710 E2), so
 * the report carries the same id the line shows as "Ref".
 */
function rawRequestIdOf(
  error: unknown,
  answer: HttpAnswer | null,
): string | null {
  if (error instanceof EmptyAnswerError) return error.requestId;
  if (!answer) return null;
  if (answer.thrown) {
    const kept = answer.thrown.requestId;
    return typeof kept === "string" ? kept : null;
  }
  return headerValue(answer.headers, REQUEST_ID_HEADER);
}

/**
 * The plain facts of a failure for a problem report (#5710 E3), read from any
 * of the three shapes `describeError` reads: the status, the API's code and
 * the correlation id. Never the server's words or the body.
 */
export function errorFacts(error: unknown): ErrorFacts {
  const answer = httpAnswer(error);
  const id = rawRequestIdOf(error, answer)?.trim() ?? null;
  const requestId = id !== null && REQUEST_ID.test(id) ? id : null;
  if (!answer) return { status: null, code: null, requestId };
  return {
    status: answer.status,
    code: serverCode(answer),
    requestId,
  };
}

function noAnswerWords(
  op: ErrorOp,
  code: string,
): Pick<ErrorCase, "title" | "detail" | "code"> {
  return op === "read"
    ? { title: "Could not load. No answer came back.", detail: null, code }
    : {
        title: "No answer came back. It may have been saved.",
        detail: CHECK_FIRST,
        code,
      };
}

/**
 * Request keys (#5710): one per action, kept across remounts, so a retry after
 * no answer sends the same key and the server can tell it is the same request
 * (rule 3 of the redesign page checklist). A page reads `requestKey(scope)`
 * when it sends and calls `settleRequestKey(scope, error?)` with the outcome.
 * The scope names the action and its record: `"merge:" + memberId`.
 */
const requestKeys = new Map<
  string,
  {
    key: string;
    /** A send under this key got no clear answer, so it may have saved. */
    mayHaveSaved: boolean;
  }
>();
const MAX_SCOPES = 200;

/** An earlier send under this scope's kept key got no clear answer. */
function earlierTryMayHaveSaved(scope: string | undefined): boolean {
  return scope !== undefined && requestKeys.get(scope)?.mayHaveSaved === true;
}

function newKey(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `${Date.now().toString(36)}-${cryptoRandomBase36(8)}`;
}

/** The key to send now: the same one on every send until the outcome settles it. */
export function requestKey(scope: string): string {
  const kept = requestKeys.get(scope);
  if (kept) return kept.key;
  if (requestKeys.size >= MAX_SCOPES) {
    const oldest = requestKeys.keys().next().value;
    if (oldest !== undefined) requestKeys.delete(oldest);
  }
  const key = newKey();
  requestKeys.set(scope, { key, mayHaveSaved: false });
  return key;
}

/**
 * The send's outcome: no error is a success, and the next send is a new
 * request. An error whose case keeps the key (no answer, a 5xx, a rate limit,
 * offline, signed out) leaves it for the retry, and one with no clear answer
 * is remembered, so a later refusal under the key does not say nothing was
 * saved (`DescribeOptions.scope`). Any other error drops the key, since the
 * admin changes what is sent before sending again.
 */
export function settleRequestKey(scope: string, error?: unknown): void {
  if (error !== undefined) {
    const shown = describeError(error, { scope });
    if (shown.keepsRequestKey) {
      const kept = requestKeys.get(scope);
      if (kept && shown.kind === "noAnswer") kept.mayHaveSaved = true;
      return;
    }
  }
  requestKeys.delete(scope);
}
