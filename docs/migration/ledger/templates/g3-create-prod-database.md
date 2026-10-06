---
step_id: g3-create-prod-database
environment: production
plan_digest: none
operator: founder
approver: founder
approval_quote: "<the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: <manifest roles, observed roles, extra roles, drift from roles:diff --json, or none>
run_id: dashboard
result: <PASS | FAIL | ABORTED>
---

<One or two plain sentences. No personal data, credentials, hostnames or ids:
raw captures go to the private evidence bucket, referenced by key and sha256.>

Fill after [gogocash-prod-post-create.md](../../gogocash-prod-post-create.md).
This file is the gate template, not a signed entry. Copy to
`entries/<date>-g3-create-prod-database.md` only when the founder signs.

Known cluster (Console, 2026-10-06 13:11 ICT; not G3 PASS by itself):

- route: cloudflare-billed
- name: gogocash-prod
- org: gogocash
- engine: Postgres 18.6
- region: AWS ap-southeast-1
- sku: PS-5 HA, EBS, x86-64
- list price: 15 USD/mo on the Cloudflare invoice
- Hyperdrive: created 2026-10-06 ~14:15 ICT (`planetscale-gogocash-prod-main-hg1x`, id `f05ce9ae15dc48da9c318a000f88beac`, branch `main`, placement `aws:ap-southeast-1`). No longer unfinished. Uses Default (`postgres`) admin role. Re-point to a least-privilege app role after roles.sql. No Worker wrangler binding before cutover.
- passwords at create: Default (`postgres`) admin password issued ~14:03 ICT for Hyperdrive; reset after C1–C9 and roles.sql
- C1–C9: not run. G3/#3024 postponed.

C1–C9 (paste PASS/FAIL and value-free raw from the capture file; never a URL):

- C1 server_version:
- C2 postgres attributes:
- C3 roles:diff before roles.sql (expect FAIL): extra_roles: extra_memberships:
- C4 always-on extensions:
- C5 plan extensions default_version:
- C6 trusted CREATE EXTENSION:
- C6b pg_stat_statements after dashboard toggle + restart:
- C7 pg_strict GUCs:
- C8 datcollate / datctype / datlocprovider / icu_validation_level:
- C9 data_checksums:

roles.sql commit:

roles:diff after apply (want PASS):

Follow-up PR: add PlanetScale-only roles (`pscale_superuser` and the GRANTs
the snapshot names) to `packages/db/roles/provider-roles.json`. Cite this
snapshot. Do not add names by guess. Do not drop provider roles.

Step 7 JSON (blocks PASS unless the founder quotes a Console exception):

- region.json key + sha256:
- version.json key + sha256:
- ha-topology.json key + sha256:
- backup-schedule.json key + sha256:
- pscale sign-out confirmed:

IP-restriction decision (checklist step 8):
