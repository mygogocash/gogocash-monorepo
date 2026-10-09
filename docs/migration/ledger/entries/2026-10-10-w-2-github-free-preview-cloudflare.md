---
step_id: w-2-github-free-preview-cloudflare
environment: preview
plan_digest: none
operator: founder
approver: founder
approval_quote: "PENDING-FOUNDER"
approved_at: PENDING-FOUNDER
pre_counts: none
post_counts: none
run_id: dashboard
result: PENDING-FOUNDER
applies_to: preview
data_class: synthetic
---

Amendment A1.17 (draft). On 2026-10-10 the founder was asked how to clear G2
and answered "keep on free plan". On GitHub Free a private repository has no
branch protection or rulesets, so this entry replaces "Buy GitHub Team and
enforce branch protection" for one preview-only Cloudflare Workers token.
Production still needs H0 step 3 in full.

Scope: uploading versions of gogocash-app-web-preview, gogocash-admin-preview
and gogocash-gateway-preview through .depot/workflows/workers-deploy.yml. The
token has the account permission Workers Scripts:Edit only, no zone
permission, an expiry of 90 days or less, and lives only as the Depot secret
CLOUDFLARE_WORKERS_PREVIEW_TOKEN.

Pending before result can be PASS:
1. #2785 human actions 1-5 done.
2. Clean hidden-code branch sweep and provenance PASS on main.
3. A read-only list of the account's Workers recorded here. Workers
   Scripts:Edit cannot be scoped to named Workers, so any non-preview Worker
   is exposed to this token.

Revoked if hidden-code or provenance FAILs on main, real customer data is
detected on preview, the token is found outside Depot, or 90 days pass.

The founder's merge of this pull request approves the A1.17 text (D5 waived).
