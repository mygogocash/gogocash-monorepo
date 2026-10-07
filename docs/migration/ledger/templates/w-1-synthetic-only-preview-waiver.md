---
step_id: w-1-synthetic-only-preview-waiver
environment: preview
plan_digest: none
operator: founder
approver: founder
approval_quote: "<the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: none
run_id: dashboard
result: <PASS | FAIL | ABORTED>
data_class: synthetic
applies_to: preview
revoked_if: real-data-detected
---

Preview-only waiver: D4-P (`gogocash-preview`, the mongo-preview sync-bridge,
the preview loader, and preview G5/G6) may proceed without a G1 or G2 PASS
while preview holds synthetic data only. Copy this template for the W-1
entry. Environment is always preview. Result is not PASS on the template.
No personal data, credentials, hostnames or ids.
