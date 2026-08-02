# GoGoCash release and incident control plane

This runbook connects existing GoGoCash resources without making Slack, an AI
assistant, or analytics authoritative for production.

Canonical policy:
[`knowledge/delivery/release-evidence.md`](../knowledge/delivery/release-evidence.md).

## One release thread

Use a single low-noise Slack operations channel (recommended:
`#gogocash-ops`) and the existing `#incidents` channel.

The thread key is:

```text
<environment>:<full commit SHA>
```

The release-envelope generator produces the safe JSON and Markdown payload:

```bash
RELEASE_PHASE=deploy \
RELEASE_ENVIRONMENT=preview \
RELEASE_SERVICE=gogocash-api \
RELEASE_COMMIT_SHA="$GITHUB_SHA" \
GITHUB_REPOSITORY=mygogocash/gogocash-monorepo \
node scripts/deployment/release-envelope.mjs
```

Only post:

- failed or cancelled checks/deployments;
- recovery replies;
- successful production acceptance;
- scheduled weekly aggregate cost/quality summaries.

Do not post every successful preview job.

## Integration routing

### GitHub → Slack

Install the official GitHub Slack app only for
`mygogocash/gogocash-monorepo`. Subscribe the operations channel to pull
requests, reviews, default-branch commits, and deployments. Depot remains the
check runner; the GitHub check/deployment record is the bridge to Slack.

### Railway → Slack

Store an incoming Slack webhook in Railway/Depot secret storage, never in the
repository. Route deployment failure and recovery events. Messages must include
environment, service, commit SHA, Railway deployment ID, and evidence links.

### PostHog → Slack

Invite the PostHog app only to `#incidents` and, after aggregate responses
exist, `#feedback`. Route managed threshold alerts to `#incidents`. Survey
summaries require at least five responses and must exclude raw open text and
person-level fields.

### incident.io

Escalate an existing release thread into incident.io when production customer
impact is confirmed or a P0/P1 threshold fires. Repeated occurrences update one
incident and one GitHub issue.

## Assistant access matrix

| Capability | Cursor | Codex | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| CodeGraph/repo knowledge | Read | Read | Read | Via reviewed artifacts |
| GitHub/Depot/Railway/PostHog query | Read | Read | Read | Read |
| Draft issue/PR/incident summary | Yes | Yes | Yes | Yes |
| Repository write | Author role only | Author role only | Reviewer by default | No |
| Merge/deploy/rollback | Human initiated | Human initiated | Human initiated | Human initiated |
| Slack send | Human-reviewed draft | Human-reviewed draft | Human-reviewed draft | Human-reviewed draft |
| Money-path or analytics mutation | Explicit founder action only | Explicit founder action only | Explicit founder action only | Explicit founder action only |

The author agent never approves its own R0/R1 work. Mutation tools are not
auto-approved.

## Verification drill

Before production cutover:

1. Open a harmless preview PR.
2. Confirm the aggregate Depot gate reaches GitHub.
3. Build and scan the preview image.
4. Deploy the immutable digest to Railway preview.
5. Run acceptance and generate the final release envelope.
6. Confirm exactly one Slack thread contains the PR, check, digest, deployment,
   PostHog link, acceptance result, and rollback target.
7. Trigger and resolve one safe test alert.
8. Confirm neither Slack nor PostHog contains secrets, PII, raw prompts, tool
   arguments, tool responses, or person-linked financial data.
