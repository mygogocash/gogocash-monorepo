# Impact portal ground-truth playbook (founder)

**Owner:** Kunanon (portal clicks only — agents cannot export these CSVs)
**Account:** Impact partner `6999675` (GOGO HOLDING)
**Media property:** GoGoCash Website `8023911` (`https://gogocash.co`)
**Related:** [GGC-345](https://linear.app/gogocash/issue/GGC-345) · Phase 0 MCP inventory `docs/ops/impact-phase0-inventory-2026-09-06.md` · Wave 0 checklist `docs/ops/impact-wave-0-apply-checklist.md`

## GateGuard facts (creation receipt)

1. **Callers:** New ops docs only. Cross-links: this file ↔ `docs/ops/impact-phase0-inventory-2026-09-06.md` (Portal merge) ↔ `docs/ops/impact-wave-0-apply-checklist.md` (before-first-click). Linear GGC-345 description/comment will link absolute paths. No runtime code imports these files.
2. **Duplicate search:** `find docs knowledge playbook -iname '*impact*'` and Glob `**/impact*` → **0 existing files**. Only prior ops doc in `docs/ops/` is `posthog-inbox-waves-2026-09-04.md` (unrelated).
3. **Data files (future founder exports, not written by agent):** CSV paths `docs/ops/exports/impact-my-brands-YYYY-MM-DD.csv` and `docs/ops/exports/impact-pending-contracts-YYYY-MM-DD.csv`. Expected fields (names vary by portal): Program/Brand name, Program ID, Contract status, Allow Deep Linking, Payout/commission text, Terms notes. Date format: `YYYY-MM-DD`. Example synthetic row: `Central Affiliate,49932,Active,true,"7% CPS",""`.
4. **User instruction (verbatim):** "portal-ground-truth — You CANNOT export portal CSV yourself. Create playbook/checklist doc that tells founder exact portal clicks (My Brands Export + Pending Contracts), and merge Phase 0 MCP inventory into a durable repo artifact under docs/ or playbook/ (copy key summary + Wave 0 targets). Do not invent brands/rates."

## Why this exists

Impact MCP cannot list **My Brands** (joined/Active/Expired contracts) or **Pending Contracts**. Phase 0 MCP export (2026-09-06) returned **0 joined** and **0 pending** from available tools — portal CSVs are the definitive ground truth before apply waves and before eng mint.

## Hard rules

- Do **not** invent commission rates. Copy portal-stated payout text only.
- Do **not** ask an agent to call Impact apply / contract-accept / mutate APIs for Wave 0.
- TikTok Shop is **out of scope** (Involve path). Impact ≠ TikTok fix.
- Drop exports into this folder (or Desktop) and update the inventory merge section when done. Filenames suggested below.

---

## Export A — My Brands (joined contracts)

Goal: definitive Active / Expired / Declined contract list + deep-link / cashback allowability signals.

### Clicks (Impact Partner portal)

1. Sign in to [Impact Partner](https://app.impact.com/) as **GOGO HOLDING** (account `6999675`).
2. Open **My Brands** (left nav / Marketplace → My Brands, depending on portal skin).
3. Confirm filters show **all** relationships you care about (Active, Expired, Declined — do not leave “Active only” if you need Expired history).
4. Use **Export** / **Download** / **My Brands Export** (Impact help center labels this **My Brands Export**).
5. Save CSV as:
   `docs/ops/exports/impact-my-brands-YYYY-MM-DD.csv`
   (or Desktop first, then copy into repo when ready to commit).

### What to verify in the CSV

| Column / field (names vary by portal) | Why it matters |
| --- | --- |
| Program / Brand name + Program ID | Join key to MCP `search_products` / Wave 0 checklist |
| Contract / relationship status | Active vs Expired vs other |
| Allow Deep Linking (or equivalent) | Required for Shop Now / GoLink later |
| Payout / commission text | Portal-stated only — paste into inventory, never invent |
| Terms / restrictions notes | Hard-skip crypto/gambling / explicit cashback ban |

### After export

- Paste row counts into `docs/ops/impact-phase0-inventory-2026-09-06.md` → section **Portal merge (founder)**.
- If any Program ID matches Wave 0 dogfood targets (`49932`, `12389`, `15608`) and status is **Active**, tell eng Phase 2 gate is unblocked.

---

## Export B — Pending Contracts

Goal: applications already submitted but not yet Active (avoids duplicate applies).

### Clicks (Impact Partner portal)

1. Still signed in as GOGO HOLDING.
2. Go to **Reports** → **More Reports**.
3. Open **Contract** → **Pending Contracts** (Impact help center path; confirmed in Phase 0 notes).
4. Export / download the report.
5. Save as:
   `docs/ops/exports/impact-pending-contracts-YYYY-MM-DD.csv`

### What to verify

- Program ID + brand name + pending since date.
- Cross-check Wave 0 checklist: mark any already-pending rows as `PENDING_PORTAL` — do **not** re-apply.

### After export

- Update inventory **Portal merge** pending count.
- Update Wave 0 checklist status column for matches.

---

## Optional (same session)

| Action | Purpose |
| --- | --- |
| Event Notifications / postback settings (account-level) | Confirm partner postbacks exist; per-program enablement still UNKNOWN until Active + eng |
| Marketplace search for Central / Sephora Thailand / Airalo | Confirm apply UI reachable before Wave 0 clicks |
| Contract T&Cs on each Wave 0 brand | Hard-skip if cashback/loyalty banned |

---

## Agent / ops handoff checklist

After both CSVs exist:

1. [ ] My Brands CSV path recorded in inventory Portal merge
2. [ ] Pending Contracts CSV path recorded
3. [ ] Joined count + Pending count filled (numbers from CSV, not MCP guess)
4. [ ] Wave 0 checklist statuses updated (`NOT_JOINED` / `PENDING_PORTAL` / `ACTIVE`)
5. [ ] Comment on GGC-345 with CSV dates + counts (no secret tokens)

**Status of this playbook alone:** founder action required — exports not yet in repo.
