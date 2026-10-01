#!/usr/bin/env node
/**
 * check-branch-protection — READ-ONLY G2 evidence for incident #2785.
 *
 * The lanes were rewritten by force-pushes made with real, possibly admin,
 * credentials. The repository's tripwires (check-hidden-code, provenance) can
 * only notice a rewrite; branch protection is the one control that refuses the
 * push. This verifier proves it is on for main, preview and production of
 * mygogocash/gogocash-monorepo, from GitHub's own answers:
 *
 *   GET repos/{o}/{r}                           merge settings
 *   GET repos/{o}/{r}/branches/{b}/protection   classic protection (404: none)
 *   GET repos/{o}/{r}/rules/branches/{b}        rules of the rulesets on {b}
 *   GET repos/{o}/{r}/rulesets/{id}             each ruleset's bypass actors
 *
 * POLICY (#2785 action 4, the lane layout the founder chose):
 *   repository   squash merges only (required signatures depend on it)
 *   every lane   force pushes and deletion blocked, and no admin or human can
 *                bypass: classic protection needs enforce_admins, and a
 *                ruleset may list only GitHub Apps as bypass actors
 *   main         pull requests required; a user or team in the classic
 *                bypass_pull_request_allowances fails it (an app is reported)
 *   preview,     no pull-request rule (promote.yml fast-forwards them), but
 *   production   pushes restricted; the allowed actors are reported, not judged
 *
 * A ruleset whose rules on a lane are only `update` / `creation` is a push
 * restriction: its bypass actors are the actors allowed to push, so they are
 * reported, except an admin role or org admin, which lets every admin push and
 * fails the lane. A bypass actor on any other ruleset also skips that
 * ruleset's force-push and deletion rules, so an admin role, org admin, team,
 * user or deploy key there fails the lane.
 *
 * The token comes from GH_TOKEN only, never argv. Classic protection and
 * ruleset bypass actors are visible only to a token that can read the
 * repository's administration settings. Only GET requests are made.
 *
 *   GH_TOKEN="$(gh auth token)" npm run check:branch-protection
 *
 * Prints a JSON report: failure codes (`<lane>:force-push-allowed`, ...) and
 * per-lane findings, no secret values. Exit 0 PASS, 1 FAIL, 2 usage error or
 * GitHub could not be read (fails closed).
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REPOSITORY = "mygogocash/gogocash-monorepo";

/** Per lane: must it require pull requests, and must its pushes be restricted? */
export const LANES = {
  main: { prRequired: true, pushRestricted: false },
  preview: { prRequired: false, pushRestricted: true },
  production: { prRequired: false, pushRestricted: true },
};

/** Rules that only limit who may push; their bypass actors are the allowed pushers. */
const PUSH_RESTRICTION_RULES = new Set(["update", "creation"]);
/** Bypass actors that grant every holder of a role, not one named identity. */
const ADMIN_GRANTS = new Set(["OrganizationAdmin", "RepositoryRole"]);
const WRITE_FLAG = /^--(fix|delete|push|write|apply|set|patch|put|post)\b/;

/** Minimal read-only GitHub REST client: one GET per call, status and body back. */
export function githubReader({ repository, token, fetchImpl = fetch }) {
  return {
    async get(path) {
      const response = await fetchImpl(
        `https://api.github.com/repos/${repository}${path ? `/${path}` : ""}`,
        {
          method: "GET",
          headers: {
            accept: "application/vnd.github+json",
            authorization: `Bearer ${token}`,
            "x-github-api-version": "2022-11-28",
            "user-agent": "gogocash-branch-protection",
          },
        },
      );
      return { status: response.status, body: await response.json().catch(() => null) };
    },
  };
}

async function read(reader, path, statuses = [200]) {
  const { status, body } = await reader.get(path);
  if (!statuses.includes(status)) throw new Error(`GET ${path || "(repository)"} → HTTP ${status}`);
  return { status, body };
}

function actorName({ actor_type: type, actor_id: id, bypass_mode: mode }) {
  const name =
    type === "OrganizationAdmin"
      ? "org-admin"
      : type === "DeployKey"
        ? "deploy-key"
        : type === "RepositoryRole"
          ? `repository-role:${id}`
          : `${String(type).toLowerCase()}:${id}`;
  return mode ? `${name} (${mode})` : name;
}

async function checkLane(reader, lane, policy, fail, rulesets) {
  const branch = encodeURIComponent(lane);
  const protection = await read(reader, `branches/${branch}/protection`, [200, 404]);
  const classic = protection.status === 200 ? protection.body : null;
  const { body: rules } = await read(reader, `rules/branches/${branch}?per_page=100`);

  const typesByRuleset = new Map();
  for (const { type, ruleset_id: id } of rules) {
    if (!Number.isInteger(id)) throw new Error(`a rule on ${lane} has no numeric ruleset_id`);
    typesByRuleset.set(id, [...(typesByRuleset.get(id) ?? []), type]);
  }
  const active = [];
  for (const [id, types] of typesByRuleset) {
    if (!rulesets.has(id)) rulesets.set(id, (await read(reader, `rulesets/${id}`)).body);
    const ruleset = rulesets.get(id);
    if (ruleset.enforcement === "active") active.push({ id, types, bypass: ruleset.bypass_actors });
  }
  const ruleTypes = new Set(active.flatMap((ruleset) => ruleset.types));

  const summary = { lane, classic_protection: Boolean(classic), rulesets: active.map((r) => r.id) };
  if (!classic && active.length === 0) {
    fail(
      `${lane}:unprotected`,
      "no active ruleset, and classic protection answered 404 (none, or the token cannot read it)",
    );
    return summary;
  }

  const pushActors = [];
  const bypassActors = [];
  const bypassers = [];
  if (classic?.restrictions) {
    const { users = [], teams = [], apps = [] } = classic.restrictions;
    pushActors.push(
      ...users.map((user) => `user:${user.login}`),
      ...teams.map((team) => `team:${team.slug}`),
      ...apps.map((app) => `app:${app.slug}`),
    );
  }
  if (classic && classic.enforce_admins?.enabled !== true) {
    bypassers.push("classic protection does not enforce admins");
  }
  const allowances = classic?.required_pull_request_reviews?.bypass_pull_request_allowances;
  if (allowances != null) {
    const { users = [], teams = [], apps = [] } = allowances;
    if (typeof allowances !== "object" || ![users, teams, apps].every(Array.isArray)) {
      throw new Error(`${lane}: bypass_pull_request_allowances is not users/teams/apps arrays`);
    }
    // Whoever is listed may push without a pull request. A GitHub App may, as on a ruleset.
    const humans = [
      ...users.map((user) => `user:${user.login}`),
      ...teams.map((team) => `team:${team.slug}`),
    ];
    bypassActors.push(...humans, ...apps.map((app) => `app:${app.slug}`));
    if (policy.prRequired && humans.length) {
      bypassers.push(`classic pull-request bypass: ${humans.join(", ")}`);
    }
  }
  for (const ruleset of active) {
    if (!Array.isArray(ruleset.bypass)) {
      fail(
        `${lane}:ruleset-bypass-unreadable`,
        `ruleset ${ruleset.id}: bypass actors not returned; the token needs admin read on the ruleset`,
      );
      continue;
    }
    const pushOnly = ruleset.types.every((type) => PUSH_RESTRICTION_RULES.has(type));
    for (const actor of ruleset.bypass) {
      const name = actorName(actor);
      if (ruleset.types.includes("update")) pushActors.push(name);
      if (!pushOnly) bypassActors.push(name);
      // A push restriction may name a team, user, deploy key or app. An admin
      // role or org admin there is the ruleset form of enforce_admins off.
      const allowed =
        actor.actor_type === "Integration" || (pushOnly && !ADMIN_GRANTS.has(actor.actor_type));
      if (!allowed) bypassers.push(`ruleset ${ruleset.id}: ${name}`);
    }
  }

  const findings = {
    ...summary,
    force_push_blocked:
      classic?.allow_force_pushes?.enabled === false || ruleTypes.has("non_fast_forward"),
    deletion_blocked: classic?.allow_deletions?.enabled === false || ruleTypes.has("deletion"),
    pr_required: Boolean(classic?.required_pull_request_reviews) || ruleTypes.has("pull_request"),
    signatures_required:
      classic?.required_signatures?.enabled === true || ruleTypes.has("required_signatures"),
    push_restricted: Boolean(classic?.restrictions) || ruleTypes.has("update"),
    push_actors: pushActors,
    bypass_actors: bypassActors,
  };
  if (!findings.force_push_blocked) {
    fail(`${lane}:force-push-allowed`, "nothing blocks a force push");
  }
  if (!findings.deletion_blocked) {
    fail(`${lane}:deletion-allowed`, "nothing blocks deleting the branch");
  }
  if (bypassers.length) {
    fail(`${lane}:admins-can-bypass`, bypassers.join("; "));
  }
  if (policy.prRequired && !findings.pr_required) {
    fail(`${lane}:pr-not-required`, "changes can land without a pull request");
  }
  if (policy.pushRestricted && !findings.push_restricted) {
    fail(`${lane}:push-not-restricted`, "anyone with write access can push");
  }
  return findings;
}

/** The whole check over an injected reader; throws when GitHub cannot be read. */
export async function checkBranchProtection(reader) {
  const failures = [];
  const fail = (code, detail) => failures.push({ code, detail });

  const { body: repo } = await read(reader, "");
  const merge = {
    allow_squash_merge: repo?.allow_squash_merge,
    allow_merge_commit: repo?.allow_merge_commit,
    allow_rebase_merge: repo?.allow_rebase_merge,
  };
  if (Object.values(merge).some((value) => typeof value !== "boolean")) {
    fail(
      "repo:merge-settings-unreadable",
      "merge settings not returned; the token needs push access",
    );
  } else {
    if (merge.allow_merge_commit) {
      fail("repo:merge-commits-allowed", "merge commits bring unsigned PR commits onto main");
    }
    if (merge.allow_rebase_merge) {
      fail("repo:rebase-merge-allowed", "rebase merges rewrite PR commits unsigned");
    }
    if (!merge.allow_squash_merge) {
      fail("repo:squash-merge-disabled", "squash merges must stay enabled");
    }
  }

  const rulesets = new Map();
  const lanes = [];
  for (const [lane, policy] of Object.entries(LANES)) {
    lanes.push(await checkLane(reader, lane, policy, fail, rulesets));
  }
  return { result: failures.length ? "FAIL" : "PASS", failures, merge_settings: merge, lanes };
}

/**
 * GitHub tokens (classic and fine-grained) use letters, digits and `_`; `-` and
 * `.` are allowed too, since fetch never escapes them in an error message.
 */
const TOKEN_SHAPE = /^[A-Za-z0-9_.-]+$/;

/** No arguments are accepted. Values are never echoed: a pasted token must not reach a log. */
export function parseArgs(argv) {
  for (const arg of argv) {
    const flag = arg.split("=")[0];
    if (flag === "--token") {
      throw new Error("refusing --token: the token is read from GH_TOKEN only, never argv");
    }
    if (WRITE_FLAG.test(flag)) throw new Error(`refusing ${flag}: this check is read-only`);
    if (flag.startsWith("--")) throw new Error(`unknown argument: ${flag}`);
    throw new Error("positional arguments are not accepted (value not echoed)");
  }
  return {};
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  fetchImpl = fetch,
  out = console.log,
  err = console.error,
} = {}) {
  try {
    parseArgs(argv);
  } catch (error) {
    err(`check-branch-protection: ${error.message}`);
    return 2;
  }
  // `GH_TOKEN="$(cat token-file)"` or a paste can carry surrounding whitespace.
  const token = (env.GH_TOKEN ?? "").trim();
  if (!token) {
    err(
      'check-branch-protection: GH_TOKEN is required (GH_TOKEN="$(gh auth token)"); refusing to report a pass it could not check.',
    );
    return 2;
  }
  // fetch quotes a header value it rejects back in its error, where a newline,
  // quote or backslash could be escaped past redaction. Refuse before any request.
  if (!TOKEN_SHAPE.test(token)) {
    err(
      "check-branch-protection: GH_TOKEN holds whitespace or other characters a GitHub token never has (value not echoed); refusing to send it.",
    );
    return 2;
  }
  let report;
  try {
    report = await checkBranchProtection(
      githubReader({ repository: REPOSITORY, token, fetchImpl }),
    );
  } catch (error) {
    err(
      `check-branch-protection: could not verify: ${String(error.message).replaceAll(token, "[redacted]")}`,
    );
    return 2;
  }
  out(
    JSON.stringify(
      { check: "branch-protection", issue: 2785, repository: REPOSITORY, ...report },
      null,
      2,
    ),
  );
  return report.failures.length ? 1 : 0;
}

/**
 * Node resolves symlinks in import.meta.url but not in argv[1], so a string
 * compare skips main() when the script is started through a symlink, and the
 * process exits 0: the PASS code. Compare real paths instead.
 */
function startedAsScript() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = await main();
}
