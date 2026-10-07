---
step_id: g1-processor-transfer-update
environment: <preview | production>
plan_digest: none
operator: founder
approver: founder
approval_quote: "<the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: <dispatch counts, or none when a memo applies>
run_id: dashboard
result: <PASS | FAIL | ABORTED>
dpa_counterparty: <the counterparty or counterparties the founder names>
revision_version: <published notice version>
effective_date: <the date the revision takes effect>
content_digest: <sha256 of the published revision, as Legal Management shows it>
runner_region: <Depot runner region code or codes, lowercase and comma-separated, or unreported>
bucket_regions: <each bucket by role and region, or unreported: mongo backup, pg_dump primary, pg_dump offsite, private evidence>
subprocessor_channels: <each vendor and its channel type: email list, feed or portal>
ops_alert_check: <the check date and PASS or FAIL>
section_outcome: <notice section 20: founder record that it does not apply, or the dispatch date, channel and counts>
evidence_key: <private evidence store key of each filed document>
evidence_digest: <sha256 of each filed document>
---

<One or two plain sentences for the signed entry. Preview and production are
two entries; set environment on each copy of this template. No personal data,
credentials, hostnames, bucket names, account ids or persons: filed documents
go to the private evidence store, referenced by evidence key and sha256.>
