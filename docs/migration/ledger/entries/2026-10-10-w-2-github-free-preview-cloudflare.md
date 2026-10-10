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

Scope: uploading versions of gogocash-app-web-preview, gogocash-admin-preview,
gogocash-admin-synthetic-api-preview (the admin's only upstream, preview D2,
#3427) and gogocash-gateway-preview through .depot/workflows/workers-deploy.yml. The
token has the account permission Workers Scripts:Edit only, no zone
permission, an expiry of 90 days or less, and lives only as the Depot secret
CLOUDFLARE_WORKERS_PREVIEW_TOKEN.

Preconditions before result can be PASS:
1. #2785 human actions 1-5 done. MET: the founder confirmed in chat on
   2026-10-10 that all five are done.
2. Clean hidden-code branch sweep and provenance PASS on main. MET on
   2026-10-10:
   - Provenance (check-commit-provenance, workflow_dispatch mode): clean.
     Lane tips main 81824eba7c36, preview e1e448166c95 and production
     a850035f62b3 are verified, and no lane force push in the last week.
   - Branch sweep (check-hidden-code --ref on every remote branch tip): the
     first pass found the #2785 payload in 154 of 427 branches. Each was
     stale: payload commits dated 2026-06-21 to 2026-09-18, all unsigned, no
     branch tip after 2026-09-20, and no open pull request. main, preview and
     production were clean. With the founder's approval the 154 branches were
     deleted, each only after its tip still matched the swept SHA. The
     re-sweep found 0 findings on 273 remote branches, and 0 on the 35
     local branches of the founder's machine.
   - The branch list with tip and payload SHAs is evidence outside git, for
     the private evidence bucket.
3. A read-only list of the account's Workers recorded here. RECORDED on
   2026-10-10. The account holds 27 Workers:
   - 15 named gogocash-* or intranet-*, including the production landing
     page, admin-mcp, the docs and their CMS, and the intranet edge Workers
   - 12 others that appear to belong to other businesses
   A Workers Scripts:Edit token would expose all 27. The founder therefore
   did not create the token. Preview uploads run from the founder's machine
   with no new credential (entry cf-preview-upload-founder-mac). A CI token
   waits for a preview-only Cloudflare account. The result stays
   PENDING-FOUNDER because no token exists.

Revoked if hidden-code or provenance FAILs on main, real customer data is
detected on preview, the token is found outside Depot, or 90 days pass.

The founder's merge of this pull request approves the A1.17 text (D5 waived).
