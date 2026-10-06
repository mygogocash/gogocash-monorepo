---
step_id: <step id from the plan in lowercase kebab case, e.g. oplog-retention; for a g7-* step copy templates/g7-spend-headroom.md instead; for g1-processor-transfer-update copy templates/g1-processor-transfer-update.md instead; for g3-create-prod-database copy templates/g3-create-prod-database.md instead>
environment: <preview | production>
plan_digest: <16-hex plan_digest printed by ops-run --dry-run, or none>
operator: <who ran it; a per-person DB user after G6>
approver: founder
approval_quote: "<the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: <value-free counts before, or none>
post_counts: <value-free counts after, or none>
run_id: <Depot run id, Railway deployment id, or dashboard>
result: <PASS | FAIL | ABORTED>
---

<One or two plain sentences. No personal data, credentials, hostnames or ids:
raw evidence goes to the private evidence bucket, referenced by its key.>
