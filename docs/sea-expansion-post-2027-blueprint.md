# SEA Expansion Blueprint (Post-2027): Philippines (`PH`) → Vietnam (`VN`) → Laos (`LA`)

> **Operating Lock Authority (2026-09-01):**
> 2026–2027 is **strictly Thailand only (`TH`)**. Target: **4,000 registers by 31 Dec 2026**, **100,000 registers by 31 Dec 2027**, and **70M THB/month GMV by EOY 2027**.
> Multi-country expansion work is **files-only / backlog** and will **NOT** launch in 2026 or 2027.
> Sibling Tracking: Linear [GGC-257](https://linear.app/gogocash/issue/GGC-257), [GGC-311](https://linear.app/gogocash/issue/GGC-311).
> Resolves and supersedes GitHub Epic [#1889](https://github.com/mygogocash/gogocash-monorepo/issues/1889).

---

## 1. Strategic Sequencing & Guiding Principles

1. **Thailand Focus First:**
   100% of product, marketing, and engineering bandwidth through 2026–2027 is dedicated to Thailand profitability (GoGoSpend, GoGoCompare, GoGoPass, core affiliate cashback). No SEA market shall be unpaused or launched until Thailand hits its 100k user and 70M THB/month GMV milestones.

2. **Superseded vs Active Sequencing:**
   - **Superseded (Obsolete):** The mid-2026 "Vietnam-first" rapid unpause plan is retired.
   - **Active Sequencing (Post-2027):** **Philippines (`PH`) first → Vietnam (`VN`) second → Laos (`LA`) third**. Taiwan (`TW`), South Korea (`KR`), and Japan (`JP`) remain long-term backlog. Strictly no Indonesia (`ID`).

3. **Production State Baseline:**
   - Multi-market database and API architecture is already fully implemented on `main`.
   - `MarketAvailability` controls country visibility and payout capability independently.
   - Current Production Matrix:
     - **TH:** Placement Open, Payouts Running (THB Bank, PromptPay, USDT).
     - **PH:** Placement Open, Payouts **PAUSED** (`assertWithdrawalRequestsEnabledForMarket` returns 503).
     - **VN:** Placement Open, Payouts **PAUSED** (`assertWithdrawalRequestsEnabledForMarket` returns 503).
     - **LA:** Closed.

---

## 2. Phase Breakdown (When Resumed Post-2027)

```mermaid
graph TD
    TH[2026-2027: Thailand Focus] -->|Hits 100k Users & 70M GMV| PH[Milestone 1: Philippines Launch #1898]
    PH -->|Stable PH Cashflow & Payouts| VN[Milestone 2: Vietnam Launch #1893, #1894, #1895]
    VN -->|Stable VN Cashflow| LA[Milestone 3: Laos Launch #1899]
```

### Milestone 1: Philippines (`PH`) Launch (Issue [#1898](https://github.com/mygogocash/gogocash-monorepo/issues/1898))
- **Role:** First international expansion market. High English fluency, mature affiliate ecosystem, large mobile shopping adoption.
- **Affiliate Supply:** Involve Asia PH catalog (Shopee PH, Lazada PH, Agoda, Klook, local merchants). Target ≥25 active merchants.
- **Ledger & Rail:** USD ledger with pinned PHP ingest FX rate (`ingest_fx_rate`). Payout via USDT (min $5, fee $1). Local fiat rail (GCash / Maya via [#1900](https://github.com/mygogocash/gogocash-monorepo/issues/1900)) evaluated later.
- **Unpause Gate:**
  1. Confirm ≥25 verified merchant hops in Involve PH.
  2. Verify end-to-end PHP conversion credits USD accurately.
  3. Operator unpauses PH payouts in Admin Markets (`https://admin.gogocash.co/markets`).

### Milestone 2: Vietnam (`VN`) Launch (Issues [#1893](https://github.com/mygogocash/gogocash-monorepo/issues/1893), [#1894](https://github.com/mygogocash/gogocash-monorepo/issues/1894), [#1895](https://github.com/mygogocash/gogocash-monorepo/issues/1895))
- **Role:** Second international expansion market. Fast-growing e-commerce, high Shopee/TikTok Shop penetration.
- **Affiliate Supply ([#1893](https://github.com/mygogocash/gogocash-monorepo/issues/1893)):**
  - Reinstate paused Involve hop for `Shopee VN - CPS` (Offer 5051) and `Kaspersky VN - CPS` (Offer 4151).
  - Target ≥20 healthy, verified single-country VN offers (currently only 17 tagged).
- **Localization ([#1894](https://github.com/mygogocash/gogocash-monorepo/issues/1894)):**
  - Native Vietnamese review of customer app money paths, withdrawal prompts, and legal disclaimers.
- **Compliance ([#1895](https://github.com/mygogocash/gogocash-monorepo/issues/1895)):**
  - Legal review of crypto payout compliance in Vietnam.
- **Unpause Gate:**
  1. Real VN member earns USD from a VND conversion with pinned `ingest_fx_rate`.
  2. Operator flips VN payouts to active in Admin Markets.
  3. Member files first USDT withdrawal (`POST /withdraw/request-manual`).
  4. Approver marks paid and verifies member sees status `paid`.

### Milestone 3: Laos (`LA`) Launch (Issue [#1899](https://github.com/mygogocash/gogocash-monorepo/issues/1899))
- **Role:** Third expansion market. Cross-border commerce linked to Thailand and regional travel.
- **Affiliate Supply:** Hand-curated cross-border catalog (Trip.com, Agoda, cross-border Shopee/Lazada).
- **Ledger & Rail:** USD ledger, USDT payout only.
- **Unpause Gate:**
  1. Founder approves cross-border catalog and fee minimum.
  2. Admin Markets flips LA from Closed to Open.

---

## 3. Financial & System Safety Invariants

1. **No Autonomous Unpause:**
   Under no circumstances may an automated script, CI workflow, or subagent unpause payouts for VN, PH, or LA. The payout brake is founder-controlled via Admin Markets.
2. **Zero FX Bleed:**
   Conversions originating in foreign currencies (PHP, VND, LAK) must pin `ingest_fx_rate` at transaction ingestion time. Member balances never float with live market FX fluctuations.
3. **Strict Two-Ledger Isolation:**
   Personal diary features (GoGoSpend) remain completely isolated from affiliate cashbacks and payouts across all markets.
4. **Sanctions & Compliance:**
   All on-chain USDT/USDC payouts must pass OFAC / sanctions screening (`src/withdraw/sanctions-check.ts`).

---

## 4. Issue Correlation Table

| GitHub Issue | Title | Milestone | Status |
| :--- | :--- | :--- | :--- |
| **[#1889](https://github.com/mygogocash/gogocash-monorepo/issues/1889)** | Epic: SEA expansion | Parent Epic | **Deferred / Post-2027** |
| **[#1898](https://github.com/mygogocash/gogocash-monorepo/issues/1898)** | Philippines launch | Milestone 1 (PH) | Post-2027 Backlog (`p2`) |
| **[#1893](https://github.com/mygogocash/gogocash-monorepo/issues/1893)** | VN affiliate supply | Milestone 2 (VN) | Post-2027 Backlog (`p2`) |
| **[#1894](https://github.com/mygogocash/gogocash-monorepo/issues/1894)** | Native vi review | Milestone 2 (VN) | Post-2027 Backlog (`p2`) |
| **[#1895](https://github.com/mygogocash/gogocash-monorepo/issues/1895)** | Counsel VN/PH stablecoins | Milestone 2 (VN) | Post-2027 Backlog (`p2`) |
| **[#1899](https://github.com/mygogocash/gogocash-monorepo/issues/1899)** | Laos launch | Milestone 3 (LA) | Post-2027 Backlog (`p2`) |
| **[#1897](https://github.com/mygogocash/gogocash-monorepo/issues/1897)** | iOS non-TH crypto tab | Watch / Backlog | Backlog (`p2`) |
| **[#1900](https://github.com/mygogocash/gogocash-monorepo/issues/1900)** | Local fiat payout rails | Future Payout Rail| Backlog (`p2`) |
