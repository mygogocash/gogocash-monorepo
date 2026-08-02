# Promote attestation — #1190 withdraw envelope (#1194 docs already on tip)

## Why

`npm run promote:preview` refused tip `78295cbb` because GitHub associates that
merge commit with PostHog-authored PR #1190, which has no admin APPROVE review
and cannot use admin-author attestation (`app/posthog` is not admin/maintain).

## Founder signal

Founder requested **promote** after #1190 + #1194 merged to `main` (2026-07-30).
This admin-authored PR is the release-readiness trust anchor so the promote
chain can fast-forward `preview` / `production` to the same tip.

## Scope covered by the promote

| Commit | PR | Content |
| --- | --- | --- |
| `10ff1144` | #1194 | Store-release promote + AASA evidence (docs) |
| `78295cbb` | #1190 | `updateMethodData` returns create envelope; client unwrap; expected 4xx withdraw outcomes stay out of Error Tracking |

## Checks on tip before attestation merge

- `CI / CI gate` SUCCESS on `78295cbb`
- `DevSecOps / Release readiness · DevSecOps` SUCCESS on `78295cbb`
