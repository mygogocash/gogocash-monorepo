---
step_id: g3-create-prod-database
environment: production
plan_digest: none
operator: founder
approver: founder
approval_quote: "<paste the approval, quoted exactly>"
approved_at: <ISO 8601 UTC timestamp of the approval>
pre_counts: none
post_counts: <manifest roles, observed roles, extra roles, drift from roles:diff --json, or none>
run_id: dashboard
result: <PASS | FAIL | ABORTED>
---

Unsigned draft for founder paste. Not a signed ledger entry: Fingerprint
remains PENDING-FOUNDER. Do not copy into ledger/entries/ until the founder
registers the signing key and signs. Do not treat Console create as G3 PASS.

Cluster (founder Console, 2026-10-06 13:11 ICT):

- route: cloudflare-billed
- name: gogocash-prod
- org: gogocash
- engine: Postgres 18.6
- region: AWS ap-southeast-1
- sku: PS-5 HA (1 primary + 2 replicas), EBS, x86-64
- list price: 15 USD/mo billed by Cloudflare
- status at create: Initializing
- Hyperdrive: created 2026-10-06 ~14:15 ICT (`planetscale-gogocash-prod-main-hg1x`, id `f05ce9ae15dc48da9c318a000f88beac`, branch `main`, placement `aws:ap-southeast-1`). No longer unfinished. Uses Default (`postgres`) admin role (password ~14:03 ICT). Re-point to a least-privilege app role after roles.sql, then reset that password. No Worker wrangler binding before cutover.
- passwords at create: Default (`postgres`) admin password issued ~14:03 ICT for Hyperdrive; reset after C1–C9 and roles.sql
- C1–C9: not run. G3/#3024 postponed.

C1–C9 from `$HOME/.g3-evidence/c1-c9-after-c6.txt` (value-free only):

- C1:
- C2:
- C3 (expect FAIL before roles.sql): extra_roles: extra_memberships:
- C4:
- C5:
- C6:
- C6b:
- C7:
- C8:
- C9:

roles.sql commit (git rev-parse HEAD):

roles-diff after apply (want PASS). If FAIL on extra PlanetScale roles,
follow-up allowlist PR citing this snapshot (`pscale_superuser` and the
GRANTs named there). Do not guess names. Do not drop provider roles.

Step 7 JSON (still required for G3 PASS):

- region.json:
- version.json:
- ha-topology.json:
- backup-schedule.json:
- pscale sign-out:

IP-restriction decision:
