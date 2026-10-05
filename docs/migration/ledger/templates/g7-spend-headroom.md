---
step_id: g7-spend-headroom
environment: production
plan_digest: none
operator: founder
approver: founder
approval_quote: "<the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: none
run_id: dashboard
result: <PASS | FAIL | ABORTED>
spend_limit_before_usd: <Railway workspace hard limit before the change, whole USD, or none if no hard limit was set>
spend_limit_usd: <Railway workspace hard limit after the change, whole USD, or none>
projected_monthly_usd: <projected Railway spend per month, whole USD rounded up, from g7-cost-worksheet.md>
alert_thresholds_pct: <Railway usage alerts as a percent of the hard limit, a list such as [75, 90]>
database_alert_usd: <alert on the database's storage, backup and egress extras, whole USD, or pending-g3 while no database exists>
database_alert_on: <planetscale | cloudflare | pending-g3, the console that bills the database (Amendment A1.7)>
runner_region: <Depot runner region code or codes, lowercase and comma-separated, or unreported>
---

<One or two plain sentences: which dashboard settings changed, and that no new
Railway service existed before the hard limit was raised. No personal data,
credentials, hostnames or ids: screenshots go to the private evidence bucket,
referenced by their key.>
