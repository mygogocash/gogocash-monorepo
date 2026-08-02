---
type: Policy
title: Release evidence envelope
description: The correlation contract joining GitHub, Depot, Railway, PostHog, Slack, and AI-assisted operations.
tags: [audience:internal, delivery, observability]
timestamp: 2026-07-28T00:00:00Z
---

# Release evidence envelope

Every GoGoCash release and incident uses one correlation key:

`<environment>:<full commit SHA>`

The machine-readable schema is emitted by
`scripts/deployment/release-envelope.mjs`. It carries identifiers and trusted
evidence links only. It never carries secrets, person identifiers, raw survey
answers, financial values, prompts, tool parameters, or tool responses.

## Authority boundaries

| System | Authoritative for | Never authoritative for |
| --- | --- | --- |
| GitHub | reviewed code, PR discussion, independent approval, deployment evidence | runtime health |
| Depot | checks, scans, build identity, immutable image digest | customer impact |
| Railway | deployed service, deployment ID/status, runtime logs and metrics | source review |
| PostHog | consented aggregate customer impact and error trends | money, consent, deploy approval |
| Slack | notification and incident coordination | release approval or evidence retention |

Mongo/API remain authoritative for balances, payouts, withdrawal state,
consent, and audit records.

## Required lifecycle

1. A PR receives independent approval and passes the aggregate Depot
   release-readiness check.
2. Depot builds and scans an immutable image.
3. Railway preview pulls the reviewed digest.
4. Acceptance records the deployment ID and outcome under the same correlation
   key.
5. PostHog receives a release annotation only after acceptance succeeds.
6. Slack updates one thread for the correlation key.
7. Production requires a deliberate founder promotion and retains a rollback
   target.

The production artifact must be the preview-verified digest when runtime
configuration permits it. Frontend images with environment-specific public
build values remain separate artifacts until those values move to runtime.

## AI operator boundary

Claude, ChatGPT, Cursor, and Codex may read, investigate, compare, and draft.
The implementation author and reviewer must be different agents or humans for
R0/R1 changes. No agent may self-approve a change it authored.

Merge, production deploy, rollback, PostHog mutation, Slack send, and any
money-path action require an explicit human-initiated step. AI/MCP telemetry is
metadata-only: client, tool, duration, status, environment, and version.

## Closure rule

A merged PR is not incident closure. Closure requires the production deployment
identity, acceptance receipt, and telemetry proof that the customer symptom or
alert recovered.
