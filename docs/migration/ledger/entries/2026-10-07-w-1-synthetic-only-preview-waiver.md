---
step_id: w-1-synthetic-only-preview-waiver
environment: preview
plan_digest: none
operator: founder
approver: founder (KunanonJ)
approval_quote: "Yes, draft the synthetic-only preview waiver; G1 and G2 still required for production"
approved_at: 2026-10-07T09:48:00Z
pre_counts: none
post_counts: none
run_id: dashboard
result: PASS
data_class: synthetic
applies_to: preview
revoked_if: real-data-detected
---

Scope is preview only: `gogocash-preview`, the mongo-preview sync-bridge, the
preview loader, and the preview G5/G6 steps. It never applies to production.

Conditions: preview holds synthetic data only, produced by
`scripts/migration/synthetic-preview-seed.mjs` and the Option A re-seed in
the D4-P preview checklist. No production Mongo dump, credential or personal
data may reach `gogocash-preview`. mongo-preview must be re-seeded synthetic
before any dump that feeds the preview mirror.

Expiry: revoked automatically if any real customer data is detected on
preview. A later FAIL or a real-data finding withdraws this waiver. G1 and
G2 stay required for production and for any real customer data.

Quote and time come from the founder's chat approval
2026-10-07T09:48:00Z. Merge of this pull request confirms them (D5
waived). G1 and G2 stay required for production and for any real
customer data.
