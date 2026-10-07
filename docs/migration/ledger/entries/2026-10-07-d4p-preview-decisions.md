---
step_id: d4p-preview-decisions
environment: preview
plan_digest: none
operator: founder
approver: PENDING-FOUNDER
approval_quote: "PENDING-FOUNDER"
approved_at: PENDING-FOUNDER
pre_counts: none
post_counts: none
run_id: dashboard
result: PENDING-FOUNDER
---

D4-P preview defaults, founder choice 2026-10-07 16:51 ICT, with K-D2
changed 2026-10-07 16:59 ICT. Scope is preview only. It never applies to
production.

K-D2: preview cluster B, PS-5 single node (5 USD/mo), Postgres 18, AWS
ap-southeast-1 (checklist section 2). The D4-P exit failover drill needs
HA, so preview must be resized to cluster A before that drill.

K-D3: preview data provenance Option A, synthetic re-seed (checklist
section 11).

K-D4: founder-owned and pending. The founder scopes or disconnects the MCP
connectors. Required before `gogocash-preview` is created.

K-D5: G4 evidence source `OPS_RUN_G4_SOURCE=github` (GitHub check-runs plus
a founder-supplied run id; ref PR #3365). The latest scheduled restore
drill must PASS within 7 days or less.

K-D6: ops-run uses a dedicated preview-only Mongo user for
`OPS_RUN_MONGO_URI`, least privilege per the g6-identities plan.

K-D7: registry `ghcr.io/mygogocash`.

K-D8 (#3151): `bridge_rw` grants come from #3026 generated grants. For
preview, the founder applies `roles.sql`, owns the schemas and applies
`sync-schema.sql`. Keep `backup_ro` as the one-group design and the
`bridge_cdc` delta as the #3015 docs state.

K-D9: runbook Q1 — #3014 owns the seed archive; Q2 — `--register-status any`
on synthetic only; Q4 — verify before `init` and defer uniques; Q7 — approve
the proposed step ids `d4p-preimage-storage`, `d4p-failover-rehearsal` and
`d4p-flip-drill`.

Deferred, not decided: #3042 decisions 2, 4 and 5, and #3046.

#3048: the private evidence bucket must exist before the preview backup.

Founder merge of this pull request is the approval record (D5 waived). Fill
`approval_quote`, `approved_at` and `approver` at merge; set `result: PASS`
only when those fields are filled. Do not invent them.
