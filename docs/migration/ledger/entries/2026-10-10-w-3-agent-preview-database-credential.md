---
step_id: w-3-agent-preview-database-credential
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

Amendment A1.19 (draft). On 2026-10-10 the founder chose to let the agent run
the preview-only database steps while travelling. This entry records one
agent credential, scoped to gogocash-preview only.

Pending before result can be PASS:
1. The founder creates a role on gogocash-preview in the PlanetScale
   dashboard and stores its connection string in the founder's macOS
   Keychain. The Keychain item name is recorded here; the value never is.
2. The agent's machine holds no Railway access that reaches production. A
   Railway project token scoped to the preview environment replaces the
   account login, or the connector is disconnected. Names only are recorded
   here.
3. Optional: a mongo-preview user limited to the preview database (K-D6),
   for the synthetic re-seed.

Allowed under W-1 (synthetic data only):
- D4-P step 8 (re-apply sync-schema.sql and roles.sql, then roles:diff)
- pg_trgm (#3026)
- synthetic seeding and loads
- compares
- G5/G6 preview rehearsals

Never allowed: gogocash-prod, production data, production variables, a
PlanetScale MCP, or an organization-wide pscale login.

Revoked if real customer data appears on preview, the credential is found
outside the Keychain, any production access is attempted, or 30 days pass.

The founder's merge of this pull request approves the A1.19 text (D5 waived).
