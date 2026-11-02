/**
 * Pure helpers for preview-check.mjs (#5307): argument parsing, the base-URL
 * guard, the named-state grammar, secret redaction, and the card comment.
 * Nothing here touches the network, the keychain or a browser, so every rule
 * that keeps the run safe is unit-tested in preview-check.test.mjs.
 */
import { parseArgs } from "node:util";

export const DEFAULT_BASE = "https://admin-preview.gogocash.co";
export const DEFAULT_REPO = "mygogocash/gogocash-monorepo";
/** Keychain service of the preview test admin's password (account = its email). */
export const KEYCHAIN_SERVICE = "gogocash-preview-admin";
/** Keychain service of the Cloudflare Access service token (accounts client-id, client-secret). */
export const ACCESS_KEYCHAIN_SERVICE = "gogocash-preview-cf-access";
/** gh accepts at most 50 attachments per comment. */
export const MAX_SHOTS = 50;

/**
 * Production hosts. A run refuses them as its base, and the browser aborts any
 * request to them, so a preview build that points at production is caught
 * instead of browsed.
 */
const PRODUCTION_HOSTS = new Set([
  "admin.gogocash.co",
  "admin-beta.gogocash.co",
  "api.gogocash.co",
  "api-beta.gogocash.co",
  "app.gogocash.co",
  "beta.gogocash.co",
  "gogocash.co",
  "www.gogocash.co",
  "gogocash-admin-production.up.railway.app",
  "gogocash-api-production.up.railway.app",
]);

/** The only remote hosts a run may use as its base: the preview admin and its staging alias. */
const PREVIEW_HOSTS = new Set([
  "admin-preview.gogocash.co",
  "admin-staging.gogocash.co",
]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Methods the browser is never allowed to send during a run. */
export const WRITE_METHODS = new Set(["PUT", "PATCH", "DELETE"]);

/**
 * Words a `click:` state may not name. A run is read-only browsing: nothing
 * that saves, applies, confirms or changes data is ever pressed.
 */
const WRITE_WORDS = [
  "save",
  "apply",
  "confirm",
  "submit",
  "approve",
  "reject",
  "decline",
  "delete",
  "remove",
  "send",
  "publish",
  "unpublish",
  "pay",
  "void",
  "freeze",
  "unfreeze",
  "merge",
  "import",
  "upload",
  "create",
  "add",
  "reset",
  "revoke",
  "rotate",
  "disable",
  "enable",
  "archive",
  "restore",
  "update",
  "edit",
  "invite",
  "sync",
  "refresh",
  "retry",
  "release",
  "mark",
  "assign",
  "transfer",
  "withdraw",
  "cancel",
  "undo",
  "duplicate",
  "move",
  "turn",
  "switch",
  "set",
  "change",
  "sign out",
  "log out",
  "logout",
  "signout",
];
const WRITE_WORD_PATTERN = new RegExp(
  `\\b(?:${WRITE_WORDS.map((w) => w.replace(/ /g, "\\s+")).join("|")})\\b`,
  "i",
);

export class UsageError extends Error {}
export class RefusalError extends Error {}

export function normalizeHost(hostname) {
  return String(hostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
}

export function isProductionHost(hostname) {
  const host = normalizeHost(hostname);
  return (
    PRODUCTION_HOSTS.has(host) || /-production\.up\.railway\.app$/.test(host)
  );
}

/**
 * Validates --base. Production is refused first, by name, so the message is
 * unambiguous; then only the preview admin (https) or a local admin passes.
 * Returns { origin, host, kind } where kind is "preview" or "local".
 */
export function assertAllowedBase(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new UsageError(`--base is not a URL: ${String(raw)}`);
  }
  const hostname = normalizeHost(url.hostname);
  if (isProductionHost(hostname)) {
    throw new RefusalError(
      `REFUSED: ${hostname} is a production host. This check runs on the preview admin only.`,
    );
  }
  if (url.username || url.password) {
    throw new RefusalError("REFUSED: --base must not carry a user or password.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new UsageError(
      "--base is an origin only, for example https://admin-preview.gogocash.co; pass routes with --page.",
    );
  }
  if (LOCAL_HOSTS.has(hostname)) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new UsageError("--base must be http or https.");
    }
    return { origin: url.origin, host: url.host, kind: "local" };
  }
  if (PREVIEW_HOSTS.has(hostname)) {
    if (url.protocol !== "https:") {
      throw new RefusalError("REFUSED: the preview admin is reached over https only.");
    }
    if (url.port) {
      throw new RefusalError("REFUSED: the preview admin takes no port.");
    }
    return { origin: url.origin, host: url.host, kind: "preview" };
  }
  throw new RefusalError(
    `REFUSED: ${hostname} is not the preview admin (${[...PREVIEW_HOSTS].join(", ")}) or a local admin.`,
  );
}

/** An admin route such as /conversion or /quest/rank-prizes?tab=x. */
export function parseRoute(raw) {
  const route = String(raw ?? "").trim();
  if (!route.startsWith("/") || route.startsWith("//")) {
    throw new UsageError(
      `--page takes a route that starts with one "/", for example /conversion (got "${route}").`,
    );
  }
  if (/[\s\\]/.test(route) || route.length > 300) {
    throw new UsageError(`--page has spaces, a backslash or is too long: "${route}".`);
  }
  const path = route.split(/[?#]/)[0];
  if (path.split("/").some((segment) => segment === "..")) {
    throw new UsageError(`--page must not contain "..": "${route}".`);
  }
  if (/^\/(?:api|signout|logout)(?:\/|$)/i.test(path)) {
    throw new UsageError(`--page must be an admin screen, not ${path}.`);
  }
  return route;
}

/**
 * --states grammar, ";" between states: `name=kind:arg`.
 *   query:<k=v&k2=v2>   open the page with these query parameters
 *   click:<name>        press a tab, button or link with this exact name
 *   row:<n>             press data row n (1-based), to open its side panel
 * A click whose name reads like a write (Save, Apply, Confirm...) is refused.
 */
export function parseStates(specs) {
  const list = (Array.isArray(specs) ? specs : [specs])
    .filter((s) => s !== undefined && s !== null)
    .flatMap((s) => String(s).split(";"))
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  return list.map((item) => {
    const eq = item.indexOf("=");
    const name = eq > 0 ? item.slice(0, eq).trim() : "";
    const rest = eq > 0 ? item.slice(eq + 1) : "";
    const colon = rest.indexOf(":");
    const kind = colon > 0 ? rest.slice(0, colon).trim() : "";
    const arg = colon > 0 ? rest.slice(colon + 1).trim() : "";
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/i.test(name)) {
      throw new UsageError(
        `State "${item}": the name before "=" must be letters, digits or "-" (e.g. approved=query:status=approved).`,
      );
    }
    if (name.toLowerCase() === "default" || seen.has(name.toLowerCase())) {
      throw new UsageError(`State name "${name}" is reserved or repeated.`);
    }
    seen.add(name.toLowerCase());
    if (kind === "query") {
      const params = new URLSearchParams(arg);
      if (!arg || [...params.keys()].length === 0) {
        throw new UsageError(`State "${name}": query: needs parameters, e.g. query:status=approved.`);
      }
      return { name, kind, arg: params.toString() };
    }
    if (kind === "click") {
      if (!arg || arg.length > 80) {
        throw new UsageError(`State "${name}": click: needs the control's visible name.`);
      }
      if (WRITE_WORD_PATTERN.test(arg)) {
        throw new RefusalError(
          `REFUSED: state "${name}" would press "${arg}". The preview check is read-only: never Save, Apply, Confirm or change anything.`,
        );
      }
      return { name, kind, arg };
    }
    if (kind === "row") {
      const n = Number(arg);
      if (!Number.isInteger(n) || n < 1 || n > 50) {
        throw new UsageError(`State "${name}": row: takes a row number from 1 to 50.`);
      }
      return { name, kind, arg: n };
    }
    throw new UsageError(
      `State "${name}": unknown kind "${kind}". Use query:, click: or row:.`,
    );
  });
}

const USAGE = `Usage: node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs \\
  --page <route> [--page <route> ...] [--states "<name>=<kind>:<arg>;..."] \\
  [--card <n>] [--base <url>] [--mobile] [--verdict pass|defect] [--note <text>] \\
  [--out <dir>] [--keychain-service <name>] [--dry-run]

  --page        admin route, repeatable or comma-separated (/conversion,/quest/rank-prizes)
  --states      named views, ";" between them: query:<k=v>, click:<name>, row:<n>
  --card        issue or PR number to comment on (required unless --dry-run)
  --base        admin origin (default ${DEFAULT_BASE}); production is refused
  --mobile      also capture at 390 wide
  --verdict     pass or defect, written into the comment
  --note        one line for the comment (what passed, or the defect)
  --out         screenshot folder (default .verify-evidence/preview-check/<stamp>)
  --keychain-service  keychain service for the password (default ${KEYCHAIN_SERVICE})
  --dry-run     capture and write comment.md, but post nothing

Env: PREVIEW_ADMIN_EMAIL (the test admin's email). The password is read only from
the macOS keychain: security find-generic-password -s <service> -a "$PREVIEW_ADMIN_EMAIL" -w`;

export function usage() {
  return USAGE;
}

/** Parses argv into validated options. Throws UsageError or RefusalError. */
export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        page: { type: "string", multiple: true },
        states: { type: "string", multiple: true },
        card: { type: "string" },
        base: { type: "string" },
        repo: { type: "string" },
        mobile: { type: "boolean" },
        verdict: { type: "string" },
        note: { type: "string" },
        out: { type: "string" },
        "keychain-service": { type: "string" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new UsageError(String(err?.message ?? err));
  }
  const v = parsed.values;
  if (v.help) return { help: true };

  // The base is checked first: a production URL is refused before anything
  // else is read, including the keychain.
  const base = assertAllowedBase(v.base ?? DEFAULT_BASE);

  const pages = (v.page ?? [])
    .flatMap((p) => p.split(","))
    .map((p) => p.trim())
    .filter(Boolean)
    .map(parseRoute);
  if (pages.length === 0) throw new UsageError("Give at least one --page.");

  const states = parseStates(v.states ?? []);
  const dryRun = Boolean(v["dry-run"]);

  let card = null;
  if (v.card !== undefined) {
    if (!/^[1-9][0-9]{0,6}$/.test(v.card)) {
      throw new UsageError("--card is an issue or PR number.");
    }
    card = Number(v.card);
  }
  if (!dryRun && card === null) {
    throw new UsageError("--card is required unless --dry-run.");
  }

  const repo = v.repo ?? DEFAULT_REPO;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new UsageError("--repo is owner/name.");
  }

  let verdict = null;
  if (v.verdict !== undefined) {
    if (v.verdict !== "pass" && v.verdict !== "defect") {
      throw new UsageError("--verdict is pass or defect.");
    }
    verdict = v.verdict;
  }
  if (verdict === "defect" && !v.note) {
    throw new UsageError("--verdict defect needs --note naming the defect.");
  }
  const note = v.note ? String(v.note).replace(/[\r\n]+/g, " ").slice(0, 500) : null;

  const keychainService = v["keychain-service"] ?? KEYCHAIN_SERVICE;
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(keychainService)) {
    throw new UsageError("--keychain-service is letters, digits, '.', '_' or '-'.");
  }

  const viewports = [{ width: 1280, height: 800 }];
  if (v.mobile) viewports.push({ width: 390, height: 844 });
  const shotCount = pages.length * (1 + states.length) * viewports.length;
  if (shotCount > MAX_SHOTS) {
    throw new UsageError(
      `${shotCount} screenshots is more than one comment can carry (${MAX_SHOTS}); split the run.`,
    );
  }

  return {
    help: false,
    base,
    pages,
    states,
    card,
    repo,
    dryRun,
    verdict,
    note,
    out: v.out ?? null,
    keychainService,
    viewports,
  };
}

export function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? ""));
}

/**
 * Removes secret material from any text before it is printed or written.
 * Known values (the password, the Access token) are cut in every encoding a
 * log line could carry them in; tokens and auth headers are cut by shape.
 */
export function redact(input, secrets = []) {
  let out = String(input ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    const forms = new Set([
      secret,
      encodeURIComponent(secret),
      new URLSearchParams({ x: secret }).toString().slice(2),
      JSON.stringify(secret).slice(1, -1),
    ]);
    for (const form of forms) out = out.split(form).join("[REDACTED]");
  }
  return out
    .replace(/eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, "[REDACTED-JWT]")
    .replace(/\b(Bearer)\s+[^\s"',;]+/gi, "$1 [REDACTED]")
    .replace(
      /((?:__Secure-|__Host-)?next-auth\.(?:session-token|csrf-token|callback-url|pkce\.code_verifier|state)(?:\.\d+)?=)[^;\s"']+/gi,
      "$1[REDACTED]",
    )
    .replace(/(CF_Authorization=)[^;\s"']+/gi, "$1[REDACTED]")
    .replace(
      /((?:cf-access-client-id|cf-access-client-secret|cf-access-jwt-assertion|authorization|cookie|set-cookie|x-admin-forwarder)["']?\s*[:=]\s*["']?)[^\n"']+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /("(?:password|csrfToken|token|accessToken|refreshToken|access_token|refresh_token|sessionToken)"\s*:\s*")[^"]*(")/gi,
      "$1[REDACTED]$2",
    )
    .replace(
      /\b(password|csrfToken|token|access_token|refresh_token)=[^&\s"']+/gi,
      "$1=[REDACTED]",
    );
}

/** File-safe name for a route, e.g. /quest/rank-prizes -> quest-rank-prizes. */
export function routeSlug(route) {
  const slug = String(route)
    .replace(/^\/+/, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60);
  return slug || "home";
}

export function shotFileName(index, route, stateName, width) {
  const n = String(index).padStart(2, "0");
  const state = stateName && stateName !== "default" ? `--${stateName.toLowerCase()}` : "";
  return `${n}-${routeSlug(route)}${state}-${width}.png`;
}

/** The URL a capture opens: the route, plus the query of a query: state. */
export function targetUrl(origin, route, state) {
  const url = new URL(route, origin);
  if (state?.kind === "query") {
    for (const [k, v] of new URLSearchParams(state.arg)) url.searchParams.set(k, v);
  }
  return url.toString();
}

/** Flags a capture that needs a look, whatever the screenshot shows. */
export function captureProblems(result) {
  const problems = [];
  if (result.landedPath === "/signin") problems.push("landed on /signin (session lost)");
  if (result.landedPath === "/403") problems.push("landed on /403 (role cannot see it)");
  if (typeof result.status === "number" && result.status >= 400) {
    problems.push(`page answered ${result.status}`);
  }
  if (!result.redesignKit) problems.push("no redesign kit on the page (piece off?)");
  if (result.pageErrors > 0) problems.push(`${result.pageErrors} uncaught page error(s)`);
  if (result.failedCalls.length > 0) {
    problems.push(`${result.failedCalls.length} failed call(s)`);
  }
  if (result.stateError) problems.push(`state not reached: ${result.stateError}`);
  return problems;
}

function cell(text) {
  return String(text ?? "").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

/** The card comment. Images are referenced as ./file.png so gh can rewrite them. */
export function buildComment({
  base,
  manifest,
  role,
  startedAt,
  results,
  verdict,
  note,
  blockedWrites,
  blockedProduction,
}) {
  const lines = [];
  const verdictLine =
    verdict === "pass"
      ? "Pass"
      : verdict === "defect"
        ? "Defect"
        : "Not judged yet (screenshots only)";
  lines.push(`### Preview check: ${verdictLine}`);
  lines.push("");
  if (base.kind === "local") {
    lines.push(
      `> LOCAL admin (\`${base.origin}\`), not the preview admin. This is a dry proof of the tool, not the preview check.`,
    );
    lines.push("");
  }
  const build = manifest?.commit
    ? `build \`${manifest.commit}\`${manifest.builtAt ? ` (built ${manifest.builtAt})` : ""}`
    : "build unknown (no /env-manifest.json)";
  lines.push(
    `Base \`${base.origin}\` · ${build} · role \`${role ?? "unknown"}\` · ${startedAt} · \`preview-check.mjs\``,
  );
  lines.push("");
  if (note) {
    lines.push(`**Note:** ${note}`);
    lines.push("");
  }
  lines.push("| # | Page | State | Width | Landed | Kit | Console errors | Failed calls | Flags |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  results.forEach((r, i) => {
    const problems = captureProblems(r);
    lines.push(
      `| ${i + 1} | \`${cell(r.route)}\` | ${cell(r.state)} | ${r.width} | \`${cell(r.landedPath)}\` ${r.status ?? "-"} | ${r.redesignKit ? "yes" : "no"} | ${r.consoleErrors.length} | ${r.failedCalls.length} | ${problems.length ? cell(problems.join("; ")) : "none"} |`,
    );
  });
  lines.push("");
  lines.push(
    `Read-only run: no Save, Apply or Confirm was pressed; ${blockedWrites.length} PUT/PATCH/DELETE request(s) were blocked; ${blockedProduction.length} request(s) to a production host were blocked.`,
  );
  lines.push("");
  results.forEach((r, i) => {
    lines.push(`#### ${i + 1}. \`${cell(r.route)}\` · ${cell(r.state)} · ${r.width}px`);
    lines.push("");
    lines.push(`![${cell(r.route)} ${cell(r.state)} ${r.width}px](./${r.file})`);
    lines.push("");
  });
  return lines.join("\n");
}

/** Arguments for `gh issue comment`, run with cwd = the run folder. */
export function ghCommentArgs({ card, repo, files }) {
  const args = ["issue", "comment", String(card), "--repo", repo, "--body-file", "comment.md"];
  for (const file of files) args.push("--attach", `./${file}`);
  return args;
}

/** A copy-paste command for the same post, with cwd made explicit. */
export function ghCommentCommand({ runDir, card, repo, files }) {
  const quote = (s) => (/^[A-Za-z0-9_./:#=@-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
  const args = ghCommentArgs({ card: card ?? "<card>", repo, files });
  return `cd ${quote(runDir)} && gh ${args.map((a) => (a === "<card>" ? a : quote(a))).join(" ")}`;
}
