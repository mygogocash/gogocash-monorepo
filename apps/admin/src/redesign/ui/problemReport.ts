import { BANGKOK_UTC_OFFSET_MS, bangkokDayKey } from "@gogocash/contracts";

import {
  ADMIN_DESIGN_MIX_PIECES,
  resolveAdminDesignMix,
} from "@/config/adminDesignMix";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  loggedCallFor,
  recentCalls,
  recentConsoleErrors,
  type LoggedCall,
  type LoggedConsoleError,
} from "@/lib/diagnostics/problemLog";
import {
  personalValues,
  personalValuesOnPage,
  redactForReport,
  routeTemplate,
} from "@/lib/diagnostics/redact";
import { trimTrailingChar } from "@/lib/securityPrimitives";

import {
  describeError,
  errorFacts,
  type ErrorCase,
  type ErrorCaseKind,
  type ErrorOp,
} from "./errorCases";

/**
 * The problem report behind "Copy for AI" (#5710 E3): a Markdown block an AI
 * can diagnose from, with personal data removed. Built here and nowhere else,
 * so E7's Send to Super Admin sends the very same report.
 *
 * Fields (the card's list): what failed (a toast's subject), the action, the
 * error case, the words and details shown (the server's own words, when the
 * line showed them), the support code, the HTTP status and the API's error
 * code, the request id, the failing call when the log tagged it, the page's
 * route template, the time in Bangkok, the admin build, the admin's role and
 * scope kind, the design mix, the API mode, the browser, the viewport and
 * theme, the last 5 API calls as they were when the error came (method,
 * route template, status and duration only) and the last console errors.
 *
 * Every free-text value passes through `redactForReport`, which removes
 * shaped data (emails, phones, ids, tokens, amounts, query values), every
 * value the page marks as personal (`data-personal`) and the admin's own
 * name (word by word), email and id. A name no page marked has no shape, so
 * it is not removed (#5710 E5 marks the rest). The other fields are numbers,
 * the kit's case names, the time and a build sha checked by shape. The
 * request id is kept as the server sent it, only when it is a UUID or
 * `req_` and base32 (`errorFacts`), shapes no phone, id or name fits.
 */

export type ReportEnvironment = {
  /** Epoch ms of the copy. */
  now: number;
  /** The page's path and query, as the browser has them. */
  pageUrl: string;
  /** The admin build's commit, from `/env-manifest.json`; null when not known. */
  buildSha: string | null;
  /** The signed-in admin's API role (`superadmin`); null when not known. */
  role: string | null;
  /** `hq`, `region` or `country`, never the markets themselves; null when not known. */
  scopeKind: string | null;
  /** `designMixLabel(NEXT_PUBLIC_ADMIN_DESIGN_MIX)`. */
  designMix: string;
  apiMode: "real" | "mock";
  userAgent: string | null;
  viewport: { width: number; height: number } | null;
  theme: "light" | "dark";
  /** Oldest first, at most 5 are written: the calls as they were when the error came. */
  calls: readonly LoggedCall[];
  /** The call that failed with this error (`loggedCallFor`); null when the log did not tag one. */
  failingCall: LoggedCall | null;
  /** Oldest first, at most 5 are written. */
  consoleErrors: readonly LoggedConsoleError[];
  /** Values to remove wherever they appear (`RedactOptions.personal`). */
  personal: readonly string[];
};

export type ProblemReportInput = {
  /** The failure, as the client rejected it. */
  error: unknown;
  /** The case the line or toast showed; read from `error` when not given. */
  shown?: ErrorCase;
  /** Default `write`. */
  op?: ErrorOp;
  /** A toast's subject: what failed ("Brands list refresh"). */
  subject?: string;
  /** The request key's scope (`DescribeOptions.scope`), when `shown` is not given. */
  scope?: string;
  /**
   * How the report leaves the browser: `copy` (Copy for AI, the default) or
   * `send` (Send to Super Admin, E7). Only the report's own sentence about
   * that differs, so a report that was emailed never says it was only copied.
   */
  delivery?: "copy" | "send";
};

export type ProblemReport = {
  /** The Markdown block that is copied. */
  text: string;
  /** The facts E7 keeps as its minimal record, redacted the same way. */
  summary: {
    caseKind: ErrorCaseKind;
    route: string;
    status: number | null;
    errorCode: string | null;
    requestId: string | null;
  };
};

const MAX_LISTED = 5;
const SHA = /^[0-9a-f]{7,40}$/i;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `HH:mm:ss` in Bangkok, whatever the viewer's zone. */
function bangkokClock(ms: number): string {
  const shifted = new Date(ms + BANGKOK_UTC_OFFSET_MS);
  if (Number.isNaN(shifted.getTime())) return "--:--:--";
  return `${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}:${pad2(shifted.getUTCSeconds())}`;
}

/** The browser and its system in a few words ("Chrome 142 on macOS"): never the whole user agent. */
export function browserLabel(userAgent: string | null | undefined): string {
  if (typeof userAgent !== "string" || userAgent.trim() === "") {
    return "not known";
  }
  const ua = userAgent;
  const version = (pattern: RegExp) => pattern.exec(ua)?.[1];
  const browsers: Array<[string, RegExp]> = [
    ["Edge", /\bEdg(?:e|A|iOS)?\/(\d+)/],
    ["Opera", /\bOPR\/(\d+)/],
    ["Samsung Internet", /\bSamsungBrowser\/(\d+)/],
    ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+)/],
    ["Chrome", /\b(?:HeadlessChrome|Chrome|CriOS)\/(\d+)/],
    ["Safari", /\bVersion\/(\d+)[\d.]*(?: Mobile\/\w+)? Safari\//],
  ];
  let browser = "Unknown browser";
  for (const [name, pattern] of browsers) {
    const major = version(pattern);
    if (major) {
      browser = `${name} ${major}`;
      break;
    }
  }
  const system = /\b(?:iPhone|iPad|iPod)\b/.test(ua)
    ? "iOS"
    : /\bAndroid\b/.test(ua)
      ? "Android"
      : /\bWindows\b/.test(ua)
        ? "Windows"
        : /\bCrOS\b/.test(ua)
          ? "ChromeOS"
          : /\bMac OS X\b/.test(ua)
            ? "macOS"
            : /\bLinux\b/.test(ua)
              ? "Linux"
              : "an unknown system";
  return `${browser} on ${system}`;
}

/** The design mix as set: `all`, `none`, or the pieces that are on, A to Z. */
export function designMixLabel(value: string | undefined): string {
  const on = resolveAdminDesignMix(value);
  if (on.size === 0) return "none";
  if (on.size === ADMIN_DESIGN_MIX_PIECES.length) return "all";
  return [...on].sort().join(", ");
}

function callLine(call: LoggedCall, clean: (text: string) => string): string {
  const time = bangkokClock(call.at);
  const what = `${clean(call.method)} ${clean(call.route)}`;
  if (call.status !== null) {
    const took = call.durationMs === null ? "" : ` in ${call.durationMs} ms`;
    return `${time} ${what} → ${call.status}${took}`;
  }
  const why =
    call.outcome === "cancelled"
      ? "cancelled"
      : `no answer (${clean(call.outcome ?? "no answer")})`;
  const took = call.durationMs === null ? "" : ` after ${call.durationMs} ms`;
  return `${time} ${what} → ${why}${took}`;
}

/**
 * The report for one failure, from the browser facts in `env`. Pure: the
 * caller reads the browser (`readReportEnvironment`), so the same input
 * always gives the same report.
 */
export function buildProblemReport(
  input: ProblemReportInput,
  env: ReportEnvironment,
): ProblemReport {
  const op = input.op ?? "write";
  const shown =
    input.shown ?? describeError(input.error, { op, scope: input.scope });
  const facts = errorFacts(input.error);
  const clean = (text: string) =>
    redactForReport(text, { personal: env.personal });
  const route = clean(routeTemplate(env.pageUrl || "/"));
  const errorCode = facts.code === null ? null : clean(facts.code);
  const sha =
    env.buildSha !== null && SHA.test(env.buildSha)
      ? env.buildSha.slice(0, 12).toLowerCase()
      : null;
  const day = bangkokDayKey(env.now) ?? "unknown day";
  const calls = env.calls.slice(-MAX_LISTED);
  const consoleErrors = env.consoleErrors.slice(-MAX_LISTED);

  const lines: string[] = [
    "## GoGoCash admin problem report",
    "",
    `Personal data is removed (names the admin pages mark, emails, phones, member and user ids, tokens, cookies, amounts and query values). ${
      input.delivery === "send"
        ? "It was sent by the admin who pressed Send to Super Admin."
        : "This report was only copied: nothing was sent."
    }`,
    "",
    "### The error",
  ];
  if (input.subject?.trim()) {
    lines.push(`- What failed: ${clean(input.subject.trim())}`);
  }
  lines.push(
    `- Action: ${op}`,
    `- Case: ${shown.kind}`,
    `- Words shown: ${clean(shown.title)}`,
  );
  if (shown.detail?.trim()) {
    lines.push(`- Details shown: ${clean(shown.detail.trim())}`);
  }
  lines.push(
    `- Support code: ${clean(shown.code)}`,
    `- HTTP status: ${facts.status ?? "none (no answer came back)"}`,
    `- API error code: ${errorCode ?? "none"}`,
    `- Request id: ${facts.requestId ?? "none (the answer carried no x-request-id)"}`,
  );
  if (env.failingCall) {
    lines.push(`- The failing call: ${callLine(env.failingCall, clean)}`);
  }
  lines.push(
    "",
    "### Where and when",
    `- Page: ${route}`,
    `- Time (Bangkok, UTC+7): ${day} ${bangkokClock(env.now)}`,
    `- Admin build: ${sha ?? "not known"}`,
    `- Admin role: ${env.role ? clean(env.role) : "not known"}`,
    `- Scope kind: ${env.scopeKind ? clean(env.scopeKind) : "not known"}`,
    `- Design mix: ${clean(env.designMix)}`,
    `- API: ${env.apiMode === "real" ? "real, through the admin proxy" : "mock (no NEXT_PUBLIC_API_URL)"}`,
    `- Browser: ${clean(browserLabel(env.userAgent))}`,
    `- Viewport: ${env.viewport ? `${Math.round(env.viewport.width)} × ${Math.round(env.viewport.height)}` : "not known"}`,
    `- Theme: ${env.theme}`,
    "",
  );
  if (calls.length === 0) {
    lines.push("### Last API calls", "- None recorded.");
  } else {
    lines.push(`### Last ${calls.length} API calls (oldest first)`);
    calls.forEach((call, i) =>
      lines.push(`${i + 1}. ${callLine(call, clean)}`),
    );
  }
  lines.push("");
  if (consoleErrors.length === 0) {
    lines.push("### Recent console errors", "- None recorded.");
  } else {
    lines.push("### Recent console errors (oldest first)");
    consoleErrors.forEach((entry, i) => {
      const times = entry.count > 1 ? ` (${entry.count} times)` : "";
      lines.push(
        `${i + 1}. ${bangkokClock(entry.at)} ${clean(entry.message)}${times}`,
      );
    });
  }
  lines.push("");

  return {
    text: lines.join("\n"),
    summary: {
      caseKind: shown.kind,
      route,
      status: facts.status,
      errorCode,
      requestId: facts.requestId,
    },
  };
}

/** The signed-in admin, as far as the report may say: role and scope kind, plus what to remove. */
export type ReportAdmin = {
  role: string | null;
  scopeKind: string | null;
  /** The admin's own name, email and id: removed wherever they appear. */
  ownValues: ReadonlyArray<string | null | undefined>;
};

/** What the reporter saw when the error came, so later calls do not crowd it out. */
export type ReportSeen = {
  /** The error the report is for: its failing call is looked up in the log. */
  error?: unknown;
  /** The last calls as they were when the error came; the log's last calls now when not given. */
  calls?: readonly LoggedCall[];
};

/** The browser facts for a report, read now. */
export function readReportEnvironment(
  admin: ReportAdmin,
  seen: ReportSeen = {},
): ReportEnvironment {
  const browser = typeof window === "undefined" ? null : window;
  const nav = (globalThis as { navigator?: { userAgent?: unknown } }).navigator;
  return {
    now: Date.now(),
    pageUrl: browser
      ? `${browser.location.pathname}${browser.location.search}`
      : "/",
    buildSha: knownBuildSha(),
    role: admin.role,
    scopeKind: admin.scopeKind,
    designMix: designMixLabel(process.env.NEXT_PUBLIC_ADMIN_DESIGN_MIX),
    apiMode: isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)
      ? "real"
      : "mock",
    userAgent: typeof nav?.userAgent === "string" ? nav.userAgent : null,
    viewport: browser
      ? { width: browser.innerWidth, height: browser.innerHeight }
      : null,
    theme:
      typeof document !== "undefined" &&
      document.documentElement.classList.contains("dark")
        ? "dark"
        : "light",
    calls: (seen.calls ?? recentCalls(MAX_LISTED)).slice(-MAX_LISTED),
    failingCall: loggedCallFor(seen.error),
    consoleErrors: recentConsoleErrors(MAX_LISTED),
    // The admin's own name word by word too ("Hello Kunanon"): a word that
    // names a role or a route ("Admin") is never removed (`NOT_A_NAME` in
    // `redact.ts`), so route words stay.
    personal: [...personalValuesOnPage(), ...personalValues(admin.ownValues)],
  };
}

let buildSha: string | null | undefined;
let buildShaLoading: Promise<string | null> | null = null;

function manifestPath(): string {
  const base = trimTrailingChar(process.env.NEXT_PUBLIC_BASE_PATH ?? "", "/");
  return `${base}/env-manifest.json`;
}

/**
 * The admin build's commit. The build writes it to `/env-manifest.json`
 * (`scripts/write-env-manifest.mjs`, public and non-secret); it is not in the
 * bundle. Read once per tab, when "Report this problem" opens, with a plain
 * GET to the admin's own origin that carries no data (the same-origin cookies
 * go with it, as with any asset, so an edge sign-in such as Cloudflare Access
 * lets it through). A failed read is tried again the next time; a local
 * `next dev` has no manifest, so its reports say "not known".
 */
export function loadBuildSha(): Promise<string | null> {
  if (buildShaLoading) return buildShaLoading;
  buildShaLoading = (async () => {
    try {
      const response = await fetch(manifestPath(), {
        method: "GET",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("No manifest");
      const body: unknown = await response.json();
      const commit =
        typeof body === "object" && body !== null
          ? (body as { commit?: unknown }).commit
          : undefined;
      buildSha =
        typeof commit === "string" && SHA.test(commit)
          ? commit.slice(0, 12).toLowerCase()
          : null;
      return buildSha;
    } catch {
      buildShaLoading = null;
      return null;
    }
  })();
  return buildShaLoading;
}

/** The commit once `loadBuildSha` has read it; null until then or when the build has none. */
export function knownBuildSha(): string | null {
  return buildSha ?? null;
}

/** Forgets the commit (tests). */
export function resetBuildShaForTests(): void {
  buildSha = undefined;
  buildShaLoading = null;
}
