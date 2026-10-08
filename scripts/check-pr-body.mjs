#!/usr/bin/env node

/**
 * PR body lint — fail when a pull request body would auto-close an issue or
 * signal "do not merge" in prose that automation cannot honor.
 *
 * Why. GitHub treats closing keywords in PR bodies as close commands, including
 * negated phrases like "Does not close #3103" (wrongly closed #3103 via #3334).
 * Prose such as "Do not merge" / "Stay draft" also does not stop a merge on
 * GitHub Free (no branch protection); only draft state or a `do-not-merge`
 * label does. Automerge waits for every check to be green, so a red check here
 * stops automated merges even though a human can still click Merge.
 *
 * Usage:
 *   node scripts/check-pr-body.mjs
 *     Reads GITHUB_EVENT_PATH (pull_request.body + labels) or PR_BODY /
 *     PR_LABELS for local/fixture runs.
 *
 * Exit 0 clean, 1 violations, 2 could not read the body (fails closed).
 */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** GitHub closing keywords plus -ing forms authors use in negated prose. */
const CLOSING_KEYWORDS =
  "close|closes|closed|closing|fix|fixes|fixed|fixing|resolve|resolves|resolved|resolving";

/**
 * Issue reference shapes GitHub accepts after a closing keyword:
 *   #123
 *   owner/repo#123
 *   https://github.com/owner/repo/issues/123
 *   https://github.com/owner/repo/pull/123
 */
const ISSUE_REF =
  "(?:[\\w.-]+\\/[\\w.-]+)?#\\d+|https?:\\/\\/github\\.com\\/[\\w.-]+\\/[\\w.-]+\\/(?:issues|pull)\\/\\d+";

const CLOSING_RE = new RegExp(
  `\\b(?:${CLOSING_KEYWORDS})\\b\\s*:?\\s*(?:${ISSUE_REF})`,
  "gi",
);

const DO_NOT_MERGE_RE =
  /\b(?:do\s+not\s+merge|don['’]t\s+merge|stay\s+draft|keep\s+draft|not\s+ready\s+to\s+merge)\b/gi;

export const DO_NOT_MERGE_LABEL = "do-not-merge";

const CLOSING_HELP =
  "GitHub treats closing keywords (including negated forms like " +
  '"does not close #N") as close commands. Link issues with `Refs #N` only.';

const DO_NOT_MERGE_HELP =
  "Use GitHub draft state or the `do-not-merge` label instead of prose. " +
  "Link issues with `Refs #N` only.";

/**
 * Remove fenced code blocks and inline code so docs that quote the rule do not
 * trip the check.
 * @param {string} body
 */
export function stripCodeSpans(body) {
  const withoutFences = String(body ?? "").replace(/```[\s\S]*?```/g, " ");
  return withoutFences.replace(/`[^`\n]+`/g, " ");
}

/**
 * @param {string} body
 * @returns {{ kind: string, match: string }[]}
 */
export function findPrBodyViolations(body) {
  const text = stripCodeSpans(body);
  /** @type {{ kind: string, match: string }[]} */
  const violations = [];

  for (const match of text.matchAll(CLOSING_RE)) {
    violations.push({ kind: "closing-keyword", match: match[0] });
  }
  for (const match of text.matchAll(DO_NOT_MERGE_RE)) {
    violations.push({ kind: "do-not-merge-prose", match: match[0] });
  }
  return violations;
}

/**
 * @param {{
 *   body?: string | null,
 *   labels?: Array<string | { name?: string }> | null,
 * }} input
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function evaluatePrBody({ body = "", labels = [] } = {}) {
  /** @type {string[]} */
  const errors = [];
  const violations = findPrBodyViolations(body ?? "");

  for (const hit of violations) {
    if (hit.kind === "closing-keyword") {
      errors.push(`Closing keyword linked to an issue: "${hit.match}". ${CLOSING_HELP}`);
    } else {
      errors.push(`Do-not-merge marker in prose: "${hit.match}". ${DO_NOT_MERGE_HELP}`);
    }
  }

  const labelNames = (labels ?? []).map((label) =>
    typeof label === "string" ? label : String(label?.name ?? ""),
  );
  if (labelNames.some((name) => name.toLowerCase() === DO_NOT_MERGE_LABEL)) {
    errors.push(
      `PR has the \`${DO_NOT_MERGE_LABEL}\` label. Remove the label when the PR is ready to merge, or keep it draft.`,
    );
  }

  return { ok: errors.length === 0, errors };
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ body: string, labels: Array<string | { name?: string }> }}
 */
export function loadPrContext(env = process.env) {
  if (typeof env.PR_BODY === "string") {
    const labels = env.PR_LABELS
      ? env.PR_LABELS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    return { body: env.PR_BODY, labels };
  }

  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error(
      "No PR body source: set GITHUB_EVENT_PATH (CI) or PR_BODY (local/fixture).",
    );
  }

  let event;
  try {
    event = JSON.parse(readFileSync(eventPath, "utf8"));
  } catch (err) {
    throw new Error(
      `Could not read GITHUB_EVENT_PATH (${eventPath}): ${err instanceof Error ? err.message : err}`,
    );
  }

  const pr = event?.pull_request;
  if (!pr || typeof pr !== "object") {
    throw new Error(
      "GITHUB_EVENT_PATH has no pull_request payload; this check only runs on pull_request events.",
    );
  }

  return {
    body: typeof pr.body === "string" ? pr.body : "",
    labels: Array.isArray(pr.labels) ? pr.labels : [],
  };
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {{ log?: (msg: string) => void, error?: (msg: string) => void }} [io]
 */
export function main(env = process.env, io = {}) {
  const log = io.log ?? console.log;
  const error = io.error ?? console.error;

  let context;
  try {
    context = loadPrContext(env);
  } catch (err) {
    error(`::error::${err instanceof Error ? err.message : err}`);
    return 2;
  }

  const result = evaluatePrBody(context);
  if (result.ok) {
    log("PR body check passed (Refs #N only; no do-not-merge prose or label).");
    return 0;
  }

  for (const message of result.errors) {
    error(`::error::${message}`);
  }
  error(
    "PR body check failed. Use `Refs #N` for issue links, GitHub draft state or the `do-not-merge` label to hold a merge, and never write Closes/Fixes/Resolves (including negated forms).",
  );
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
