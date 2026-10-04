/**
 * The 5-minute source checks while `run` applies (plan §7, "Future
 * collections", and the §6.1 windows; #3020):
 *
 * - Images. Every regular collection of the application database must have
 *   changeStreamPreAndPostImages enabled. A gap pages `images-missing`: the
 *   stream still applies its updates, but only by rebuilding each post-image
 *   from a delta (plan §7.1), and the D4 exit needs 0 namespaces without
 *   images.
 * - Window. The stored resume point (the last committed group's clusterTime)
 *   must stay inside the oplog and the pre/post-image window with the 24 h
 *   margin left on both: the rules `run`'s and clear-halt's checks apply
 *   (src/capture/preopen.ts). Less than the margin, or a resume point
 *   already outside a window, pages `margin-low` with RESUME_MARGIN_LOW or
 *   the re-seed code: a bridge stopped now would soon need, or already
 *   needs, a re-seed. Before the first commit the archive start is checked
 *   by the archive rules instead, which refuse at the margin: their code
 *   (START_*, or PREIMAGE_EXPIRY_OFF) pages `margin-low`, because any
 *   restart now meets the same refusal.
 *
 * Off the apply path: main() starts a run when one is due and never waits
 * for it, at most one runs at a time, and each read has a timeout, which
 * main() also sends to the server as the read's maxTimeMS. A read
 * that fails or times out is one value-free line on stderr, never a page, a
 * mark or a halt, and the next run tries again. A gap or a low margin that
 * persists pages again at most once an hour; one that changes (a new
 * namespace without images, another window code) pages at once.
 *
 * No I/O and no clock of its own: the caller passes every time in
 * milliseconds on its clock; only the read timeout uses a timer. Everything
 * it reports is codes, counts, durations and namespaces, never a document
 * value or an error message.
 */
import { formatDuration } from "./lag.ts";

export interface CheckLimits {
  /** A run is due this long after the last one started (5 minutes). */
  readonly intervalMs: number;
  /** Each read that takes longer counts as failed (30 s). */
  readonly timeoutMs: number;
  /** A gap or a low margin that persists pages again after this long (1 h). */
  readonly repageMs: number;
}

/** Plan §7: every 5 minutes. */
const PLAN_CHECK_LIMITS: CheckLimits = Object.freeze({ intervalMs: 300_000, timeoutMs: 30_000, repageMs: 3_600_000 });

/** What is left of each window at the resume point, in seconds (src/capture/preopen.ts WindowMargins). */
export interface WindowMargins {
  readonly oplogSeconds: number;
  readonly imageSeconds: number | "off";
  readonly marginSeconds: number;
}

/** The window verdict, as src/capture/preopen.ts windowCheck returns it. */
export type WindowResult =
  | { readonly ok: true; readonly marginLow?: boolean; readonly margins?: WindowMargins }
  | { readonly ok: false; readonly code: string; readonly reseed: boolean };

export interface CheckReads {
  /** The `db.coll` namespaces whose changeStreamPreAndPostImages is not enabled. */
  imagesMissing(): Promise<readonly string[]>;
  /** The window verdict at the stored resume point, or null when there is none to check yet. */
  window(): Promise<WindowResult | null>;
}

/** A page a run asks for: a kind, a value-free code, a namespace or null, and the stderr note. */
export interface CheckPage {
  readonly kind: "images-missing" | "margin-low";
  readonly code: string;
  readonly ns: string | null;
  /** Counts, durations and namespaces only. */
  readonly note: string;
}

/** Hears what a run finds, as each read settles. */
export interface CheckSink {
  page(page: CheckPage): void;
  /** One value-free line for a read that failed or timed out. */
  fail(line: string): void;
}

const IMAGES_MISSING = "images-missing";
const MARGIN_LOW = "RESUME_MARGIN_LOW";
/** The archive rules' one verdict that is not a re-seed: a restart halts on it, so it pages. */
const EXPIRY_OFF = "PREIMAGE_EXPIRY_OFF";
/** The most namespaces an images-missing note names; the rest are counted. */
const NOTE_NAMESPACES = 10;
/** The shapes src/main.ts prints: anything else could carry a value. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const KEEPS_APPLYING = "nothing was paged and the stream keeps applying";

type Bounded<T> = { readonly value: T } | { readonly failed: string };

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}

/** A failed read as a line may print it: the error's name and, for a server error, its codeName. Never its message. */
function failureOf(error: unknown): string {
  const name = field(error, "name");
  if (typeof name !== "string" || !ERROR_NAME.test(name)) return "a non-Error value";
  const codeName = field(error, "codeName");
  return typeof codeName === "string" && CODE.test(codeName) ? `${name} ${codeName}` : name;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Seconds as hours, rounded down to one decimal (never more margin than is left): 23.0 h. */
function hours(seconds: number): string {
  return `${(Math.floor(Math.max(0, seconds) / 360) / 10).toFixed(1)} h`;
}

function imagesNote(missing: readonly string[]): string {
  const named = missing.filter((ns) => NAMESPACE.test(ns)).slice(0, NOTE_NAMESPACES);
  const rest = missing.length - named.length;
  const list = `${named.join(", ")}${rest === 0 ? "" : `${named.length === 0 ? "" : " and"} ${rest} more`}`;
  return `${plural(missing.length, "namespace")} without changeStreamPreAndPostImages: ${list}; turn the images on (ops-run images-on, plan §7)`;
}

const RESEED_WHY: Readonly<Record<string, string>> = {
  RESUME_BEFORE_OPLOG: "the live oplog no longer holds the stored resume point",
  RESUME_TOO_OLD_FOR_IMAGES: "the stored resume point's post-images have expired",
};

/** The archive rules' refusals: before the first commit any restart re-runs them on the archive start. */
const ARCHIVE_WHY: Readonly<Record<string, string>> = {
  START_BEFORE_OPLOG: "the live oplog no longer holds the archive start",
  START_MARGIN_TOO_SMALL: "the live oplog holds less than the margin before the archive start",
  START_TOO_OLD_FOR_IMAGES: "the archive start's post-images expire within the margin",
  [EXPIRY_OFF]: "pre-image expiry is off",
};

const BEFORE_FIRST_COMMIT = "the open stream keeps applying, but no group has committed yet, so any restart now";

function marginNote(result: WindowResult): string {
  if (!result.ok) {
    const archive = Object.hasOwn(ARCHIVE_WHY, result.code) ? ARCHIVE_WHY[result.code] : undefined;
    if (archive !== undefined) {
      return result.reseed
        ? `${archive}: ${BEFORE_FIRST_COMMIT} re-seeds (plan §6.1, §7.3)`
        : `${archive}: ${BEFORE_FIRST_COMMIT} halts (${result.code}) until G5's expireAfterSeconds is set again (plan §6.1)`;
    }
    const why = Object.hasOwn(RESEED_WHY, result.code)
      ? RESEED_WHY[result.code]
      : "the stored resume point is outside a retention window";
    return `${why}: the open stream keeps applying, but a restart or a clear-halt needs a re-seed (plan §7.3)`;
  }
  const margins = result.margins;
  if (margins === undefined) return "the stored resume point is under the margin on a retention window (plan §6.1)";
  const images =
    margins.imageSeconds === "off" ? "expire with the oplog (expireAfterSeconds off)" : `expire in ${hours(margins.imageSeconds)}`;
  return (
    `the stored resume point has ${hours(margins.oplogSeconds)} of oplog before it and its post-images ${images}, ` +
    `under the ${hours(margins.marginSeconds)} margin: a bridge stopped that long could not resume without a re-seed (plan §6.1, §7.3)`
  );
}

function isLimit(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export class SourceChecks {
  readonly limits: CheckLimits;
  /** When the last run started, or the checker was made, on the caller's clock. */
  #startedAt: number;
  #inFlight = false;
  #closed = false;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();
  /** The namespaces the last images-missing page reported, and when; null while there is no gap. */
  #imagesPaged: { readonly missing: ReadonlySet<string>; readonly at: number } | null = null;
  /** The code the last margin-low page carried, and when; null while the windows are healthy. */
  #marginPaged: { readonly code: string; readonly at: number } | null = null;

  /** `startedAt` starts the first interval: the first run is due one interval later. */
  constructor(startedAt: number, limits: Partial<CheckLimits> = {}) {
    const merged = { ...PLAN_CHECK_LIMITS, ...limits };
    for (const [name, value] of Object.entries(merged)) {
      if (!isLimit(value)) throw new RangeError(`check limit ${name} must be a positive finite number`);
    }
    this.limits = Object.freeze(merged);
    this.#startedAt = startedAt;
  }

  /**
   * Whether a run is due at `at`: one interval after the last started, none
   * in flight, and not closed. When it is, the run counts as started.
   */
  start(at: number): boolean {
    if (this.#closed || this.#inFlight || !Number.isFinite(at) || !(at - this.#startedAt >= this.limits.intervalMs)) return false;
    this.#startedAt = at;
    this.#inFlight = true;
    return true;
  }

  /**
   * The run start() just started at `at`: both reads at once, each under the
   * timeout, each reported to `sink` as it settles, so a slow read never
   * holds back the other's page. Resolves once both have settled, and never
   * rejects; after close() nothing more is reported.
   */
  async run(reads: CheckReads, at: number, sink: CheckSink): Promise<void> {
    const report = (deliver: () => void) => {
      if (this.#closed) return;
      try {
        deliver();
      } catch {
        // A sink that throws (a broken stderr) must not turn a check into a crash.
      }
    };
    try {
      await Promise.all([
        this.#bounded("image-option", () => reads.imagesMissing()).then((images) =>
          report(() => ("failed" in images ? sink.fail(images.failed) : this.#imagesPage(images.value, at, sink))),
        ),
        this.#bounded("window", () => reads.window()).then((window) =>
          report(() => {
            if ("failed" in window) return sink.fail(window.failed);
            const result = window.value;
            if (result === null) return;
            // Any other verdict that is not a re-seed (PREIMAGE_CONFIG_UNREADABLE) is a read failure.
            if (!result.ok && !result.reseed && result.code !== EXPIRY_OFF) {
              const code = CODE.test(result.code) ? result.code : "unprintable-code";
              return sink.fail(`the window check could not read the source (${code}); ${KEEPS_APPLYING}`);
            }
            this.#marginPage(result, at, sink);
          }),
        ),
      ]);
    } finally {
      this.#inFlight = false;
    }
  }

  /** Stops for good: no run starts, a run in flight reports nothing, and no timer is left behind. */
  close(): void {
    this.#closed = true;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers.clear();
  }

  /** `read()` under the timeout; a rejection, a throw or the timeout is a failure line. Never rejects. */
  #bounded<T>(what: string, read: () => Promise<T>): Promise<Bounded<T>> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#timers.delete(timer);
        resolve({ failed: `the ${what} check timed out after ${formatDuration(this.limits.timeoutMs)}; ${KEEPS_APPLYING}` });
      }, this.limits.timeoutMs);
      // A read that hangs must not keep the process alive after the run ends.
      timer.unref?.();
      this.#timers.add(timer);
      const settle = (result: Bounded<T>) => {
        clearTimeout(timer);
        this.#timers.delete(timer);
        resolve(result);
      };
      const fail = (error: unknown) => settle({ failed: `the ${what} check failed (${failureOf(error)}); ${KEEPS_APPLYING}` });
      try {
        read().then((value) => settle({ value }), fail);
      } catch (error) {
        fail(error);
      }
    });
  }

  #imagesPage(missing: readonly string[], at: number, sink: CheckSink): void {
    if (missing.length === 0) {
      this.#imagesPaged = null;
      return;
    }
    const last = this.#imagesPaged;
    const grew = last === null || missing.some((ns) => !last.missing.has(ns));
    if (!grew && at - last.at < this.limits.repageMs) return;
    this.#imagesPaged = { missing: new Set(missing), at };
    const only = missing.length === 1 ? missing[0]! : null;
    sink.page({ kind: "images-missing", code: IMAGES_MISSING, ns: only, note: imagesNote(missing) });
  }

  #marginPage(result: WindowResult, at: number, sink: CheckSink): void {
    const code = result.ok ? (result.marginLow === true ? MARGIN_LOW : null) : result.code;
    if (code === null) {
      this.#marginPaged = null;
      return;
    }
    const last = this.#marginPaged;
    if (last !== null && last.code === code && at - last.at < this.limits.repageMs) return;
    this.#marginPaged = { code, at };
    sink.page({ kind: "margin-low", code, ns: null, note: marginNote(result) });
  }
}
