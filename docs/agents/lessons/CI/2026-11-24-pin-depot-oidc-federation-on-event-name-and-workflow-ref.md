# Pin Depot OIDC federation rules on event_name and workflow_ref too

- Lesson: In OIDC federation rules for Depot CI, pin `event_name` and `workflow_ref` in addition to `subject` and `ref`, never `subject` or `ref` alone.
- Why: Depot CI mints an OIDC token for any requested audience (HTTP 200) during `pull_request` runs and local `depot ci run` invocations, not only `workflow_dispatch` on `main`; only `event_name`, `ref` and `workflow_ref` (empty for `depot ci run`) distinguish them.
- Source: #6976 (claims probe, coordinator inbox)
