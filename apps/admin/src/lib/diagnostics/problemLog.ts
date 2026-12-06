import type { AxiosInstance } from "axios";

import {
  resolveAdminDesignMix,
  type AdminDesignMixPiece,
} from "@/config/adminDesignMix";

import { personalValuesOnPage, redactForReport, routeTemplate } from "./redact";

/**
 * Pieces that draw no redesign page, so no "Report this problem" either:
 * motion alone never turns the logs on.
 */
const DRAWS_NO_PAGE: ReadonlySet<AdminDesignMixPiece> = new Set([
  "motion-extras",
]);

/**
 * Whether the logs run in this tab: in the browser, with at least one
 * redesign piece on that draws a page. Only the redesign's error kit reads
 * them, so the classic admin (the design mix unset, or only `motion-extras`)
 * keeps console.error and its clients untouched.
 */
export function problemLogWanted(): boolean {
  if (typeof window === "undefined") return false;
  const on = resolveAdminDesignMix(process.env.NEXT_PUBLIC_ADMIN_DESIGN_MIX);
  return [...on].some((piece) => !DRAWS_NO_PAGE.has(piece));
}

/**
 * The two short logs "Copy for AI" reads (#5710 E3), kept in this tab's
 * memory only and never sent anywhere:
 *
 * - the last API calls through the admin's axios clients: method, route
 *   template, status (or why no answer came) and duration. Never a body, a
 *   header, a query value or a raw id;
 * - the last console errors (and uncaught errors and unhandled rejections):
 *   the first line of each, redacted whole and then cut to at most 200
 *   characters at a word, with anything that is not a string, a number or an
 *   Error kept as `[object]`.
 *
 * Both are redacted as they are kept (`redactForReport`, with the values the
 * page marks as personal at that moment), and the report redacts them again
 * with the values marked when it is copied. A name the page marked at either
 * moment is removed; a name no page marked is not (names have no shape).
 */

export type LoggedCall = {
  /** When it settled, in epoch ms. */
  at: number;
  /** GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS, or OTHER. */
  method: string;
  /** The route template: `/admin/members/:id?phone=…`. */
  route: string;
  /** The HTTP status, or null when no answer came. */
  status: number | null;
  /** Why no answer came ("timed out", "no connection", "cancelled", "no answer"); null with a status. */
  outcome: string | null;
  /** From the request leaving the client to its settling, in whole ms. */
  durationMs: number | null;
};

export type LoggedConsoleError = {
  at: number;
  /** Redacted, one line, at most 200 characters. */
  message: string;
  /** The same message in a row counts up instead of filling the log. */
  count: number;
};

/** Kept per log; the report shows the last 5. */
const MAX_KEPT = 20;
const MAX_MESSAGE = 200;
/** Of a longer first line, only this much is redacted, which bounds the work. */
const MAX_READ = 1000;
/**
 * Marks where a line longer than `MAX_READ` was cut before redaction. A
 * private-use character: no pattern matches it, so it survives the redaction
 * unless a match swallowed it (a credential header, a URL or a query value),
 * and then the part before it was removed with that match.
 */
const READ_CUT = "\uE000";
/** Text this close before the read cut may be a value cut in half: it is dropped. */
const READ_CUT_MARGIN = 64;
const METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

const calls: LoggedCall[] = [];
const consoleErrors: LoggedConsoleError[] = [];
const startedAt = new WeakMap<object, number>();
/** Each kept call by the axios config that made it (`loggedCallFor`). */
let callByConfig = new WeakMap<object, LoggedCall>();
const attached = new WeakSet<object>();
/** Once per tab: a second install would keep every message twice. */
let consoleLogInstalled = false;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function keep<T>(log: T[], entry: T) {
  log.push(entry);
  if (log.length > MAX_KEPT) log.splice(0, log.length - MAX_KEPT);
}

function clock(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function methodOf(method: unknown): string {
  const upper = typeof method === "string" ? method.toUpperCase() : "GET";
  return METHODS.has(upper) ? upper : "OTHER";
}

/** Why a call got no HTTP answer, from axios's error code. */
function outcomeOf(error: unknown): string {
  const code = isObject(error) ? error.code : undefined;
  if (code === "ERR_CANCELED") return "cancelled";
  if (code === "ECONNABORTED" || code === "ETIMEDOUT") return "timed out";
  if (code === "ERR_NETWORK") return "no connection";
  return "no answer";
}

function isHttpStatus(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
  );
}

function recordCall(
  instance: Pick<AxiosInstance, "getUri">,
  config: unknown,
  status: unknown,
  error: unknown,
) {
  if (!isObject(config)) return;
  const started = startedAt.get(config);
  let uri = "";
  try {
    uri = instance.getUri(config);
  } catch {
    uri = typeof config.url === "string" ? config.url : "";
  }
  const answered = isHttpStatus(status);
  const entry: LoggedCall = {
    at: Date.now(),
    method: methodOf(config.method),
    route: redactForReport(routeTemplate(uri), {
      personal: personalValuesOnPage(),
    }),
    status: answered ? status : null,
    outcome: answered ? null : outcomeOf(error),
    durationMs:
      started === undefined ? null : Math.max(0, Math.round(clock() - started)),
  };
  keep(calls, entry);
  callByConfig.set(config, entry);
}

/**
 * The call that failed with `error`, when the log kept it: read from the
 * axios config on the error (an AxiosError) or on the answer the shared
 * client rejects with (an AxiosResponse). Null for an error that carries no
 * config, such as the client's own "Request timed out." Error.
 */
export function loggedCallFor(error: unknown): LoggedCall | null {
  const config = isObject(error) ? error.config : undefined;
  if (!isObject(config)) return null;
  const entry = callByConfig.get(config);
  return entry ? { ...entry } : null;
}

/**
 * Logs every call `instance` makes. Attach it before the client's own
 * response interceptors, so it sees axios's error before they turn it into
 * something else; it hands every answer and error on unchanged. Once per
 * instance.
 */
export function attachCallLog(
  instance: Pick<AxiosInstance, "interceptors" | "getUri">,
): void {
  if (attached.has(instance)) return;
  attached.add(instance);
  // `synchronous`: an instance with no other request interceptor (axios's
  // default one, which `apiClient` uses) keeps sending in the same tick.
  instance.interceptors.request.use(
    (config) => {
      startedAt.set(config, clock());
      return config;
    },
    undefined,
    { synchronous: true },
  );
  instance.interceptors.response.use(
    (response) => {
      try {
        recordCall(instance, response.config, response.status, null);
      } catch {
        // The log never changes what the page gets.
      }
      return response;
    },
    (error: unknown) => {
      try {
        const response = isObject(error) ? error.response : undefined;
        recordCall(
          instance,
          isObject(error) ? error.config : undefined,
          isObject(response) ? response.status : undefined,
          error,
        );
      } catch {
        // The log never changes what the page gets.
      }
      return Promise.reject(error);
    },
  );
}

/** One argument of a console call, as words: an object's contents are never read. */
function partWords(part: unknown): string {
  if (typeof part === "string") return part;
  if (
    typeof part === "number" ||
    typeof part === "boolean" ||
    part === null ||
    part === undefined
  ) {
    return String(part);
  }
  if (part instanceof Error) {
    return `${part.name}: ${part.message}`;
  }
  return "[object]";
}

/**
 * At most `max` characters, cut after a whole word and ended with `…`: a name
 * marked only when the report is copied is removed as a whole word, so a word
 * cut in half would stay. A run with no space in reach is cut where it is.
 */
function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const atWord = /\s/.test(text.charAt(max - 1))
    ? head
    : head.replace(/\S+$/, "");
  return `${(atWord.trim() ? atWord : head).trimEnd()}…`;
}

/**
 * A console line as it is kept: redacted whole, then cut. A line longer than
 * `MAX_READ` is redacted up to there, and when the redaction shrinks what
 * comes before that cut into reach of the kept 200 characters, the text just
 * before the cut is dropped too, since a value cut there matches no pattern.
 */
function keptMessage(line: string): string {
  const personal = personalValuesOnPage();
  if (line.length <= MAX_READ) {
    return cutAtWord(redactForReport(line, { personal }), MAX_MESSAGE);
  }
  const redacted = redactForReport(`${line.slice(0, MAX_READ)}${READ_CUT}`, {
    personal,
  });
  const cut = redacted.indexOf(READ_CUT);
  const safe =
    cut === -1
      ? redacted
      : redacted.slice(
          0,
          cut < MAX_MESSAGE + READ_CUT_MARGIN
            ? Math.max(0, cut - READ_CUT_MARGIN)
            : cut,
        );
  const kept = safe.replace(/\S*$/, "").trimEnd();
  return cutAtWord(kept ? `${kept} …` : "…", MAX_MESSAGE);
}

function recordConsoleError(parts: readonly unknown[]) {
  const firstLine =
    parts.map(partWords).join(" ").split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (!firstLine) return;
  const message = keptMessage(firstLine);
  const last = consoleErrors.at(-1);
  if (last && last.message === message) {
    last.count += 1;
    last.at = Date.now();
    return;
  }
  keep(consoleErrors, { at: Date.now(), message, count: 1 });
}

function safely(parts: readonly unknown[]) {
  try {
    recordConsoleError(parts);
  } catch {
    // A message that cannot be read is skipped; console.error still prints it.
  }
}

/**
 * Keeps console errors, uncaught errors and unhandled rejections in the log.
 * `console.error` still prints exactly what it was given. Returns the undo,
 * which puts the previous `console.error` back.
 */
export function installConsoleErrorLog(): () => void {
  if (typeof window === "undefined" || consoleLogInstalled) return () => {};
  consoleLogInstalled = true;
  const original = console.error;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    safely(args);
    return original.apply(this, args);
  };
  console.error = wrapped;
  const onError = (event: ErrorEvent) => {
    safely([event.error ?? event.message]);
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    safely(["Unhandled rejection:", event.reason]);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    consoleLogInstalled = false;
    if (console.error === wrapped) console.error = original;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/** The last `limit` API calls, oldest first. */
export function recentCalls(limit = 5): LoggedCall[] {
  return calls.slice(-limit).map((call) => ({ ...call }));
}

/** The last `limit` console errors, oldest first. */
export function recentConsoleErrors(limit = 5): LoggedConsoleError[] {
  return consoleErrors.slice(-limit).map((entry) => ({ ...entry }));
}

/** Empties both logs (tests). */
export function clearProblemLog(): void {
  calls.length = 0;
  consoleErrors.length = 0;
  callByConfig = new WeakMap();
}
