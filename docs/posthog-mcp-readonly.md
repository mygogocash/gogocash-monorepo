# PostHog Phase 5 — Read-Only MCP Pilot (PH-5.1)

Scope: how an AI agent (this assistant, or any future one) is allowed to use
the PostHog MCP server against this project's PostHog data. This is a usage
policy, not new production code — no repo-level MCP config exists for
PostHog today (MCP server config lives in the operator's user-level Cursor
settings, not in this repository), so there is nothing in-repo to modify.
If a repo-level `.cursor/mcp.json` for PostHog is ever added, apply this
checklist to it.

## Pin production project

- All PostHog MCP calls in this pilot must target the **pinned production
  project** — "GoGoCash" (project id `214303`, org id
  `0198fb35-2759-0000-21fb-47b5212fde4c`), not a scratch/sandbox project.
- Any `switch-project` / `switch-organization` MCP call during a pilot
  session must be treated as R1 (announce it, state why, and switch back
  when done) — never leave a session pointed at the wrong project silently.

## Read-only tools only

Permitted (read/query only — no state mutation):

- `execute-sql`, `read-data-schema`, all `query-*` insight tools
  (`query-trends`, `query-funnel`, `query-retention`, `query-stickiness`,
  `query-paths`, `query-lifecycle`, `query-web-*`, `query-llm-traces-list`,
  etc.)
- `*-get`, `*-retrieve`, `*-list` tools for inspecting existing entities
  (insights, dashboards, cohorts, feature flags, experiments, surveys,
  session recordings, error tracking issues, logs).
- `docs-search` for PostHog documentation lookups.

**Disabled for this pilot** (anything that mutates state):

- `*-create`, `*-update`, `*-delete`, `*-destroy`, `*-partial-update`
  variants for every entity type (insights, dashboards, cohorts, feature
  flags, experiments, surveys, actions, alerts, workflows, etc.).
- `feature-flags-bulk-*`, `experiment-launch`, `experiment-ship-variant`,
  `experiment-end`, `experiment-pause`/`resume`, and anything else that
  changes what real users experience.
- `person-*` write/delete endpoints, `cohorts-add-persons-to-static-cohort`,
  and any endpoint that touches an identified person's data.
- `event-definition-update`, `property-definition-update`,
  `path-cleaning-rules-update` — schema-shaping mutations.
- Anything under `llma-*` that creates/updates prompts, evaluations, or
  review queues.

This mirrors PH-4.2's experiment stance: **design and inspect via MCP;
launch/mutate only through explicit, reviewed, human-initiated action** —
never as a side effect of an agent answering a question.

## Human review before sharing

- Any query result, dashboard summary, or experiment-read pulled via the
  PostHog MCP that will be shared outside the immediate working session
  (e.g. pasted into a doc, a PR description, a Linear ticket, or sent to
  someone else) requires a human skim first for:
  - Person-level identifiers (distinct_id, email, phone) that shouldn't
    leave the tool.
  - Precise financial values tied to an identifiable person (see
    `docs/posthog-warehouse-pilot.md` for the same rule applied to the
    warehouse pilot).
- Aggregate, de-identified metrics (weekly counts, funnel conversion rates,
  dashboard-level KPIs) do not require this review — the concern is
  person-level and financial-value leakage, not analytics generally.

## Session hygiene

- Treat every MCP session as read-only by default. If a task genuinely
  requires a mutation (e.g. actually creating the `gototrack-education-v1`
  flag from `docs/posthog-experiments.md`), that is an explicit, separate,
  human-approved action — not something this pilot authorizes implicitly.
- Log (in the PR/commit description, not silently) whenever a
  PostHog MCP call was used to inform a decision, so the data source is
  traceable later.

## If a repo-level MCP config is added later

Add this checklist as a comment block directly above the PostHog server
entry in `.cursor/mcp.json`, and where the client supports it, scope the API
key/token used by that config entry to read-only scopes at the PostHog
project settings level — do not rely on usage discipline alone once a
config file exists to enforce it structurally.
