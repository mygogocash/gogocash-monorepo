# Product Requirements Document — GoGoCash GoGoQuest Sponsor & Partner Connect

## 1. Title, status, owners & related docs

| Field | Value |
|---|---|
| **Document** | `PRD-gogoquest-sponsor-partner-connect-ENG-READY-2026-09-06.md` |
| **Version** | **1.0-DRAFT-ENG** |
| **Date** | 6 Sep 2026 (Asia/Bangkok) |
| **Status** | **1.0-DRAFT-ENG approved (Pim product pass)** · **no eng until Week A (GGC-280) + priority unlock** · no outbound until Kunanon go |
| **Product owner** | Pim |
| **Commercial owner** | Kong |
| **Eng owner** | Tee (after Week A gate) |
| **Finance owner** | Wut (invoice sign-off) |
| **CEO / gate** | Kunanon / Manut |
| **Legal entity (invoices)** | **GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง (ประเทศไทย)** · reg. **0323568000161** |
| **Honesty lock** | **833** registered users (current base) · **4,000** = EOY target · do **not** invent live GMV, MAU, or reach % |

### Related documents (`/workspace/product/`)

| Path | Role |
|---|---|
| `PRD-gogoquest-sponsor-partner-connect-2026-09-06.md` | Phase 0 PRD v0.2 (Pim approve-with-edits) |
| `PRD-gogoquest-sponsor-partner-connect-pim-review-2026-09-06.md` | Pim critique / must-fixes |
| `gogoquest-hybrid-sponsor-spec-2026-09-06.md` | Hybrid sponsor product design |
| `gogoquest-hybrid-sponsor-pim-review-2026-09-06.md` | Hybrid sequencing locks |
| `kong-gogoquest-saas-agent-founder-locks-2026-09-06.md` | Founder locks (activated / OpenQuok / PromptPay / month-close) |
| `kong-openquok-webhook-contract-sketch-2026-09-06.md` | Proposed SaaS webhook sketch |
| `kong-openquok-month-close-playbook-2026-09-06.md` | Kong→Wut month-close |
| `kong-openquok-margin-worksheet-2026-09-06.md` | Margin floor worksheet |
| `kong-gogoquest-partner-connect-onepager-2026-09-06.md` | Partner-facing one-pager draft |
| `gogo-spring-gtm-packages-2026-09-06.md` | Commercial packages (Spark-only sell until Week A) |
| `12-attribution-lock-strategy-2026-08-22.md` | Week A attribution lock strategy |

---

## 2. Executive summary

GoGoQuest Sponsor & Partner Connect productizes how **ecom merchants** and **AI-agent-built SaaS** buy a **sponsored mission** on a Quest month board, receive a **mission-bound tracked link**, and pay a **hybrid** commercial model: **slot fee + CPA** on a defined billable event.

**Billable events (locked):**
- **Ecom:** CPA only on **confirmed conversion** (same definition as existing cashback confirm). Pending / rejected are visible but **not billable**.
- **SaaS:** CPA only on **`activated`**. `trial_started` is funnel-only (never billed). `paid_converted` is an **optional kicker** if SOW includes it.

**Design partners (locked):**
- **MVP-S (SaaS):** OpenQuok.
- **MVP-E (ecom):** existing affiliate merchant first (merchant identity **TBD** — Kong + Kunanon).

**Ops locks:** Slot pay = **PromptPay** (MVP). Month-close = **Kong prepares CSV · Wut signs off invoice**. Entity on invoices = GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง · **0323568000161**.

**Eng gate (hard):** Week A **GGC-280** (mint-on-session / login-then-mint) must ship **before any sponsor engineering**. Sequencing: **Week A → MVP-E → MVP-S → Portal → Partner Connect API**. Sponsored placement lives on the **Quest board only** in MVP; homepage CTA changes are **out of scope**.

**Trust locks:** SY-7 rejects clickless / unsigned SaaS `activated`. Partner reports are **aggregates only** (`click_id` OK; no phone/email/raw `user_id`; `user_ref` internal-only if used). **Decision B:** Quest points score month-on-month as they land; `after_days` = prize freeze only; **points pending ≠ CPA billable**. No partner SLA on impressions/GMV. Sell **Spark only** until Week A; prices remain private.

This PRD is the engineering contract for Tee after the Week A gate. It is **not** authorization to start code before that gate.

---

## 3. Problem / goals / non-goals

### 3.1 Problem

Partners want distribution on GoGoQuest. Today there is no productized way to:

1. Book a sponsored mission for a Quest calendar month.
2. Receive a tracked link bound to that mission.
3. Attribute shopper clicks to **confirmed ecom** or SaaS **`activated`** events.
4. Pay slot + CPA and reconcile without a custom spreadsheet war.

Shoppers need clear **Sponsored** labeling and the same fair mint/shop path as organic Quest (Week A). Admins need approve / kill / margin / month-close without leaking PII to partners.

### 3.2 Goals

| Layer | Goal |
|---|---|
| Business | Launch hybrid monetization (slot + CPA); prove with 1 ecom + 1 SaaS design partner path |
| Product | One object spine for ecom and SaaS (different billable event types); Partner Connect that agents can eventually paste-install |
| Trust | Brand reports = aggregates only; Sponsored badge always visible; orphan rate on sponsored taps not worse than post–Week A Shop Now |
| Ops | One reconcileable CSV month (Kong→Wut) per pilot before portal |

### 3.3 Non-goals (MVP / Phase 1)

- Public price marketplace or published list prices.
- Self-serve partner portal before **1 reconcileable month**.
- Partner Connect API before portal (API is Phase after Portal).
- Changing homepage CTA / Paste-and-Go (Week A Thai CTA is separate GGC-280 work).
- Sponsored placement off Quest board (homepage, wallet, compare) in MVP.
- Partner SLA on impressions, GMV, or activation guarantees.
- DEPA voucher-payable claims; SaaS enterprise SSO.
- Auto-send marketing / CS without HITL.
- MyCashback linking / inventing audience pools.
- Conflating MVP-E and MVP-S into one Definition of Done.
- Starting sponsor eng before Week A GGC-280.
- Inventing live traction beyond **833 registered / 4,000 EOY target**.

---

## 4. Personas & jobs-to-be-done

| Persona | Who | Primary JTBD |
|---|---|---|
| **Shopper (member)** | Logged-in GoGoCash user on Quest | See missions, tap Sponsored, mint/shop fairly, earn points per Decision B |
| **Guest** | Logged-out visitor | Login-then-mint when required; never default to cashback-less continue |
| **Partner — ecom** | Merchant already on affiliate rails | Buy Spark slot, get tracked link, pay CPA on **confirmed** only |
| **Partner — SaaS** | AI-agent-built SaaS (OpenQuok design partner) | Same + POST signed `activated` (etc.) with click join |
| **Admin — commercial (Kong)** | BD / affiliate | Approve deals, margin check, prepare month-close CSV |
| **Admin — finance (Wut)** | Finance | Sign off CPA / slot invoices; PromptPay ops path |
| **Admin — product/ops (Pim / Kunanon)** | Product / CEO | Kill switch, policy, Sponsored UX gate |
| **Admin — eng (Tee)** | Engineering | Tracking, webhooks, attribution — **after Week A** |
| **Design (Art)** | Design | Owns Sponsored badge / card chrome (not contested in this PRD) |

---

## 5. Glossary

| Term | Definition |
|---|---|
| **Hybrid** | Commercial model = **slot fee + CPA** on billable events |
| **Slot fee** | Fixed fee for one sponsored mission on one Quest calendar month |
| **CPA** | Cost-per-action paid in arrears on billable events after reconcile |
| **Confirmed (ecom)** | Existing cashback **confirmed** status — only billable ecom event |
| **Pending / rejected (ecom)** | Visible in funnel; **not billable** |
| **`activated` (SaaS)** | Primary SaaS billable event; exact `meta.key_action` written in SOW with partner |
| **`trial_started`** | SaaS funnel event; **never billable** |
| **`paid_converted`** | Optional SaaS kicker; bill only if SOW includes it |
| **Spark** | Entry commercial SKU; **only SKU sold hard until Week A** |
| **Week A / GGC-280** | Attribution lock: mint-on-session + login-then-mint; eng gate for all sponsor work |
| **Mint-on-session** | Logged-in Shop Now / Sponsored tap mints tracked affiliate link in-session |
| **Login-then-mint** | Logged-out path: login, return, then mint — never `continued_without_cashback` |
| **Decision B** | Points score month-on-month as conversions land (pending OK for board); `after_days` = prize-payout freeze only; points pending ≠ CPA billable |
| **SY-7** | Reject clickless / unsigned SaaS billable events |
| **Attribution window** | Default **7 days** from last sponsored-mission click |
| **Last-click sponsored** | Within window, last Sponsored mission click wins for that campaign join |
| **`click_id`** | Opaque click identifier; OK to show partners in aggregates / join keys |
| **`user_ref`** | Optional internal anon hash; **never** in partner CSV; not reversible to phone/email |
| **Month-close** | Kong prepares CSV; Wut signs off invoice |
| **Orphan** | Shop / conversion without mint attribution (Week A problem) |
| **PromptPay** | MVP slot payment rail |
| **MVP-E** | Ecom pilot (existing affiliate merchant + confirmed CPA) |
| **MVP-S** | SaaS pilot (OpenQuok + signed `activated`) |
| **Partner Connect API** | Self-serve signed event API + keys (after Portal) |
| **UNKNOWN / TBD** | Explicitly not locked in this document — do not invent |

---

## 6. Scope by phase

**Locked sequencing:** Week A (GGC-280) → **MVP-E** → **MVP-S** → **Portal** → **Partner Connect API**. AI CS = separate eng track.

### 6.1 Week A (prerequisite — not sponsor scope)

| In | Out |
|---|---|
| Mint-on-session on Shop Now / mission tap | Sponsor objects, partner portal |
| Login-then-mint; kill cashback-less continue as default | Homepage CTA redesign as “Sponsored” |
| Thai primary shop CTA work under GGC-280 | Partner webhooks |

### 6.2 MVP-E (ship first after Week A)

| In | Out |
|---|---|
| Manual intake (form/Notion) → Kong approve | Self-serve portal |
| ≥1 Sponsored mission on **Quest board only** with Sponsored badge | Homepage Sponsored CTA |
| Mission-bound tracking link via existing affiliate wrapper + subIDs | New affiliate network onboarding as sponsor scope |
| CPA on **confirmed** only; pending/rejected not billable | SaaS webhooks |
| Slot via PromptPay recorded; mission not live until Paid (default) | Auto-billing |
| Partner CSV aggregates (`click_id` OK; no PII) | Partner SLA on impressions/GMV |
| Kong month-close CSV + Wut invoice sign-off once | Public prices |
| Margin check doc attached per deal | Multi-merchant exclusivity |

### 6.3 MVP-S (after MVP-E)

| In | Out |
|---|---|
| OpenQuok as design partner | Multiple SaaS webhooks in parallel |
| Concierge signed webhook (`POST /v1/partner/events` proposed) | Self-serve API keys |
| Billable = `activated` (+ optional `paid_converted`); `trial_started` funnel-only | Billing `trial_started` |
| SY-7: reject clickless / unsigned | Accept naked activated “for learning” as default |
| ≥1 sandbox success before go-live | Portal dashboard |
| One reconcileable SaaS CSV month + Kong→Wut | Agent paste marketplace |

### 6.4 Portal (after 1 reconcileable month)

| In | Out |
|---|---|
| Partner login: campaigns, links, QR, MTD aggregates, billing status | Full Partner Connect API |
| Admin console: approve, kill, margin attach, month-close workspace | Public price marketplace |
| Pre-live mission edit; post-live needs admin | Enterprise SSO |

### 6.5 Partner Connect API (after Portal)

| In | Out |
|---|---|
| Self-serve keys (`pk_test_*` / `pk_live_*`), OpenAPI, agent install guide | Changing MVP attribution rules |
| Rate limits, key revoke | Guaranteeing impressions |

---

## 7. System context diagram

```mermaid
flowchart LR
  subgraph Shoppers
    S[Shopper / Guest]
  end

  subgraph GoGoCash
    QB[Quest Board]
    MINT[Mint / Login-then-mint GGC-280]
    REDIR[Redirect /go/code]
    ATTR[Attribution Engine]
    CB[Cashback Confirm Pipeline]
    WH[Partner Events Ingest]
    ADM[Admin Ops Kong/Wut]
    INV[SponsorInvoice]
  end

  subgraph Partners
    ECOM[Ecom Affiliate Merchant]
    SAAS[OpenQuok SaaS]
    AFF[Affiliate Network]
  end

  S -->|tap Sponsored| QB
  QB --> MINT
  MINT --> REDIR
  REDIR -->|ecom subIDs| AFF
  AFF --> ECOM
  ECOM -->|track/confirm| CB
  CB --> ATTR
  SAAS -->|HMAC POST activated| WH
  WH --> ATTR
  ATTR --> ADM
  ADM -->|CSV| INV
  INV -->|PromptPay slot / CPA arrears| Partners
```

---

## 8. End-to-end flows

### 8.1 Shopper taps Sponsored ecom mission → mint → affiliate → track → confirm → billable

```mermaid
sequenceDiagram
  actor Shopper
  participant QB as Quest Board
  participant Auth as Auth / Session
  participant Mint as Mint Service
  participant Go as /go/{code}
  participant Aff as Affiliate Network
  participant Merch as Merchant
  participant Conv as Conversion Pipeline
  participant Attr as Attribution Engine
  participant Bill as Billable Store

  Shopper->>QB: Tap Sponsored mission card
  alt Logged out
    QB->>Auth: Redirect login (callback = mission)
    Auth-->>Shopper: Login
    Auth->>Mint: Return → login-then-mint
  else Logged in
    QB->>Mint: Mint-on-session
  end
  Note over Mint: Never continued_without_cashback
  Mint->>Go: Open tracked link (quest/mission/campaign ids)
  Go->>Attr: AttributionEvent(click) + click_id
  Go->>Aff: 302 with subIDs (contract Tee maps per network)
  Aff->>Merch: Shopper lands
  Merch-->>Conv: Track (pending)
  Conv->>Attr: Tag sponsor_campaign_id if within 7d last-click
  Note over Bill: Pending = NOT billable
  Merch-->>Conv: Confirm (cashback confirm)
  Conv->>Attr: Status confirmed
  Attr->>Bill: CPA billable row (ecom)
```

### 8.2 Shopper taps Sponsored SaaS mission → activate webhook → billable with click join

```mermaid
sequenceDiagram
  actor Shopper
  participant QB as Quest Board
  participant Mint as Mint / Redirect
  participant Attr as Attribution Engine
  participant SaaS as OpenQuok
  participant WH as POST /v1/partner/events
  participant Bill as Billable Store

  Shopper->>QB: Tap Sponsored SaaS mission
  QB->>Mint: Mint-on-session or login-then-mint
  Mint->>Attr: AttributionEvent(click) + click_id
  Mint->>SaaS: Redirect with click_id + campaign ids
  Shopper->>SaaS: Signup / key action
  SaaS->>WH: POST signed event (activated)
  WH->>WH: Verify HMAC + idempotency_key
  alt Missing/bad signature OR no click join in window
    WH-->>SaaS: 401/403/400 — reject (SY-7)
    Note over Bill: NOT billable
  else Valid + click join + ids match
    WH->>Attr: Join click_id within 7d
    Attr->>Bill: CPA billable (activated)
    Note over Bill: trial_started = funnel only
  end
```

### 8.3 Partner apply → approve → PromptPay → live → month-close

```mermaid
sequenceDiagram
  actor Partner
  participant Intake as Form/Notion Intake
  participant Kong as Kong (Commercial)
  participant Tee as Tee (Eng after Week A)
  participant Pay as PromptPay Ops (Wut)
  participant QB as Quest Board
  participant Wut as Wut (Finance)

  Partner->>Intake: Apply (company, mission brief, month)
  Intake->>Kong: Review queue
  Kong->>Kong: Margin floor check + checklist
  alt Fail margin / prohibited
    Kong-->>Partner: Reject or renegotiate
  else Pass
    Kong->>Tee: Create SponsorCampaign + SponsoredMission + SponsorLink
    Kong->>Pay: Issue slot invoice (PromptPay)
    Partner->>Pay: Pay slot
    Pay->>Kong: Mark Paid
    Kong->>QB: Mission Live (Sponsored badge)
    Note over QB: Shoppers tap → attribution runs
    Kong->>Kong: Month-end freeze events / prepare CSV
    Kong->>Partner: Soft-share aggregate draft (48h dispute)
    Kong->>Wut: Submit CPA invoice draft + CSV
    Wut->>Wut: Sign off
    Wut-->>Partner: CPA invoice issued (arrears)
  end
```

---

## 9. Detailed functional requirements

Convention: **Given / When / Then** acceptance. IDs are stable for tickets.

### 9.1 Shopper (SH)

#### SH-1 — Sponsored labeling
- **Description:** Sponsored Quest missions are visually distinct from organic missions.
- **Acceptance:**
  - **Given** a live SponsoredMission on the Quest board  
  - **When** a shopper views the board  
  - **Then** the card shows a **Sponsored** badge (Art owns visual) and is not indistinguishable from organic.
- **Edge cases:** Paused/killed missions must not appear as live Sponsored; draft never shopper-visible.
- **Errors:** Publish blocked if badge flag missing (AD-8).

#### SH-2 — Same mint/shop path as Shop Now
- **Description:** Sponsored tap uses Week A mint path only.
- **Acceptance:**
  - **Given** Week A GGC-280 is live  
  - **When** a logged-in shopper taps Sponsored  
  - **Then** system mints tracked link on-session.  
  - **Given** a logged-out shopper taps Sponsored  
  - **When** they complete login  
  - **Then** system returns and mints (login-then-mint).  
  - **Then** path never defaults to `continued_without_cashback`.
- **Edge cases:** Session expiry mid-mint → re-auth then mint; guest abort → no orphan click billed.
- **Errors:** If mint fails, show recoverable error; do not open raw merchant URL without tracking.

#### SH-3 — Points follow Decision B; pending ≠ CPA
- **Description:** Quest points and CPA are decoupled clocks.
- **Acceptance:**
  - **Given** a sponsored conversion lands  
  - **When** points rules apply  
  - **Then** points score month-on-month as they land (pending OK for board).  
  - **Then** `after_days` applies only to prize-payout freeze after campaign end.  
  - **Then** points pending does **not** imply CPA billable.  
  - **Then** sponsored multiplier respects campaign cap.
- **Edge cases:** Confirm arrives next calendar month → points may count for landing month; CPA still waits confirm/activated rules.
- **Errors:** Multiplier above admin cap rejected at publish.

#### SH-4 — No PII sold to partner
- **Acceptance:**
  - **Given** any partner report or webhook echo  
  - **When** data leaves GoGoCash to partner  
  - **Then** no email, phone, or raw `user_id` is included.  
  - **Then** `user_ref` (if any) is internal-only and omitted from partner CSV.
- **Errors:** Export job fails closed if PII columns present in partner template.

#### SH-5 — Guest login prompt
- **Acceptance:** Same as Week A guest/login behavior for Shop Now; Sponsored does not invent a parallel guest shop path.

---

### 9.2 Partner — ecom (PE)

#### PE-1 — Apply for Quest month mission
- **Description:** MVP intake via form/Notion → Kong approve.
- **Acceptance:** Required fields captured (legal name, tax ID, contact, merchant URL/catalog id, target month, titles TH/EN, logo, desired multiplier, proposed CPA, B2B consent).
- **Edge cases:** Merchant not on affiliate rails → route to onboard-first (out of MVP-E happy path).
- **Errors:** Incomplete application cannot reach Approve state.

#### PE-2 — Mission-bound tracking link
- **Acceptance:**
  - **Given** approved campaign  
  - **When** Tee/system issues SponsorLink  
  - **Then** link carries `quest_id`, `mission_id`, `sponsor_campaign_id` through affiliate subparams (exact names = Tee contract per network).
- **Errors:** Link create fails if campaign missing quest_id.

#### PE-3 — Slot via PromptPay
- **Acceptance:** Slot invoice issued; status **Paid** before go-live (default). Policy exception requires Kunanon/Wut note.
- **Errors:** Attempt to set mission `live` while slot unpaid → blocked (unless exception flag).

#### PE-4 — CPA on confirmed only
- **Acceptance:** Only conversions with status **confirmed** within attr window are billable; pending/rejected not billable; default window 7 days; last-click sponsored.
- **Edge cases:** Confirm after window → not billable; reject after confirm → clawback path **TBD** (finance).
- **Errors:** Double-confirm same conversion_id → one billable (idempotent).

#### PE-5 — Monthly aggregate report
- **Acceptance:** CSV columns: clicks, tracked, confirmed, GMV if contracted, CPA owed — aggregates; `click_id` OK; no phone/email/`user_ref`/raw user_id.
- **Errors:** Partner export omitting required aggregate columns fails validation.

#### PE-6 — Pause creative pre-live
- **Acceptance:** Partner (or Kong on their behalf) can edit creative pre-live; post-live edits require admin.

---

### 9.3 Partner — SaaS (PS)

#### PS-1 — Shared sponsor objects
- **Acceptance:** Same as PE-1…PE-3, PE-5, PE-6 using shared SponsorAccount / Campaign / Mission / Link / Invoice.

#### PS-2 — Written `activated` definition
- **Acceptance:** Campaign stores written definition (e.g. `first_channel_connected`); billable `activated` must match `meta.key_action`.

#### PS-3 — POST signed events
- **Acceptance:** Phase MVP-S: concierge webhook; later `POST /v1/partner/events` + HMAC. Unsigned rejected.

#### PS-4 — Billable event types
- **Acceptance:** Only `activated` (and optional `paid_converted` if SOW) billable; `trial_started` visible in funnel only.

#### PS-5 — Sandbox test events
- **Acceptance:** ≥1 successful sandbox test before production go-live.

#### PS-6 — Agent paste-ready guide (later)
- **Acceptance:** One-pager + OpenAPI labeled **proposed until built**; not blocking MVP-S concierge.

---

### 9.4 Admin (AD)

#### AD-1 — Approve/reject applications
- **Acceptance:** Checklist: merchant live **or** SaaS webhook-ready; margin floor pass; prohibited categories skipped.

#### AD-2 — Margin check before accept
- **Acceptance:** Formula documented (Appendix); fail → adjust multiplier/slot/CPA or decline; worksheet attached to campaign.

#### AD-3 — Pause/kill live mission
- **Acceptance:** Immediate; shopper card hidden or disabled; new clicks stop minting to that mission.

#### AD-4 — Kong prepares month-close CSV
- **Acceptance:** Includes clicks, events, billable counts, CPA estimate, disputes, exclusions.

#### AD-5 — Wut signs off invoice
- **Acceptance:** No CPA invoice send without Wut sign-off; slot invoices also under finance ops.

#### AD-6 — Configure attr window & multiplier cap
- **Acceptance:** Per campaign; defaults 7d / safety cap; changes audited.

#### AD-7 — Internal join view
- **Acceptance:** Internal-only: user, points liability, margin — never partner-visible.

#### AD-8 — Enforce Sponsored labeling
- **Acceptance:** Cannot publish mission without Sponsored badge requirement satisfied.

---

### 9.5 System / tracking (SY)

#### SY-1 — Click creates AttributionEvent
- **Acceptance:** Stores `link_id`, quest/mission/campaign ids, `click_id`, timestamp, user session ref (internal).

#### SY-2 — Ecom redirect via existing affiliate wrapper
- **Acceptance:** subIDs carry mission + campaign (+ quest) ids; Tee documents mapping per network.

#### SY-3 — Ecom conversion tag on track + confirm
- **Acceptance:** Track tags campaign; **billable only on confirm**.

#### SY-4 — SaaS webhook verifies signature + idempotency
- **Acceptance:** Reject unsigned / bad HMAC; same `idempotency_key` + same body → idempotent success; same key different body → 409.

#### SY-5 — First-party last sponsor click (7d default)
- **Acceptance:** Cookie/first-party storage of last sponsor click; configurable per campaign.

#### SY-6 — Idempotent event ingestion
- **Acceptance:** One billable row per `idempotency_key` (SaaS) or per confirmed `conversion_id` (ecom).

#### SY-7 — SaaS billable requires click join
- **Acceptance:**
  - **Given** an `activated` or `paid_converted` event  
  - **When** ingest runs  
  - **Then** billable only if `click_id` (or last sponsor click) within attr window **and** quest/mission/campaign ids match.  
  - **Then** naked / clickless / unsigned events are **rejected** (not silently non-billable only — reject at API).
- **Edge cases:** `trial_started` without click may be stored as funnel with low trust flag **TBD**; still never billable.
- **Errors:** 400/401/403 as specified in API contracts.

---

## 10. Data model

> Storage technology TBD (SQL vs document). Field list is the contract. Timestamps ISO-8601; prefer Asia/Bangkok (+07:00) in partner-facing payloads.

### 10.1 `SponsorAccount`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (ulid/uuid) | yes | PK |
| `legal_name` | string | yes | Invoice name |
| `legal_name_th` | string | no | Thai legal name if provided |
| `tax_id` | string | yes | Partner tax ID |
| `billing_email` | string | yes | B2B contact |
| `billing_phone` | string | no | Ops only |
| `partner_type` | enum(`ecom`,`saas`) | yes | |
| `status` | enum(`prospect`,`active`,`suspended`,`closed`) | yes | |
| `merchant_catalog_id` | string | conditional | Required for ecom when mapped |
| `saas_app_id` | string | conditional | Required for SaaS |
| `dpa_accepted_at` | datetime | no | Before portal; MVP CSV email OK |
| `created_at` / `updated_at` | datetime | yes | |

**Indexes:** unique(`tax_id`) soft-unique TBD; index(`status`); index(`partner_type`).

### 10.2 `SponsorCampaign`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | PK · `sponsor_campaign_id` |
| `account_id` | string | yes | FK SponsorAccount |
| `quest_id` | string | yes | Target Quest |
| `month` | string `YYYY-MM` | yes | Calendar month |
| `sku` | enum(`spark`,`launch`,…) | yes | MVP sell Spark only until Week A |
| `slot_fee_thb` | decimal | yes | Private; not public price |
| `cpa_type` | enum(`fixed_thb`,`percent_gmv`) | yes | SaaS usually fixed_thb |
| `cpa_value` | decimal | yes | Negotiated |
| `paid_converted_kicker_thb` | decimal | no | Optional SaaS |
| `attr_window_days` | int | yes | Default **7** |
| `multiplier_cap` | decimal | yes | Safety cap |
| `activated_definition` | text | conditional | Required for SaaS |
| `margin_worksheet_url` | string | yes | Kong attach before accept |
| `status` | enum(`draft`,`pending_payment`,`paid`,`live`,`closed`,`reconciled`) | yes | |
| `slot_exception_unpaid_live` | bool | no | Default false; Kunanon/Wut only |
| `created_at` / `updated_at` | datetime | yes | |

**Indexes:** unique(`account_id`,`quest_id`,`month`) TBD; index(`status`); index(`quest_id`).

**Status machine:** `draft → pending_payment → paid → live → closed → reconciled`.

### 10.3 `SponsoredMission`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | PK · `mission_id` |
| `campaign_id` | string | yes | FK |
| `merchant_id` | string | conditional | Ecom |
| `saas_app_id` | string | conditional | SaaS |
| `title_th` | string | yes | |
| `title_en` | string | no | |
| `description_th` | text | no | |
| `cta_label_th` | string | yes | |
| `creative_url` | string | yes | Logo/creative |
| `destination_url` | string | yes | Final merchant/SaaS URL |
| `multiplier` | decimal | yes | ≤ campaign.multiplier_cap |
| `sponsored_badge_required` | bool | yes | Must be true to publish |
| `placement` | enum(`quest_board`) | yes | MVP fixed `quest_board` |
| `status` | enum(`draft`,`approved`,`live`,`paused`,`ended`) | yes | |
| `created_at` / `updated_at` | datetime | yes | |

**Indexes:** index(`campaign_id`,`status`); index(`placement`,`status`).

### 10.4 `SponsorLink`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | PK · `link_id` |
| `mission_id` | string | yes | FK |
| `code` | string | yes | `/go/{code}` |
| `destination_kind` | enum(`affiliate_wrap`,`saas_redirect`) | yes | |
| `affiliate_network` | string | conditional | Ecom; Tee maps subIDs |
| `subid_map_json` | json | conditional | Contracted mapping snapshot |
| `is_active` | bool | yes | |
| `created_at` | datetime | yes | |

**Indexes:** **unique(`code`)**; index(`mission_id`).

### 10.5 `AttributionEvent`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | PK · `event_id` |
| `link_id` | string | conditional | Clicks always; webhook may join via click_id |
| `type` | enum(`click`,`track`,`confirm`,`reject`,`trial_started`,`activated`,`paid_converted`) | yes | |
| `quest_id` | string | yes | |
| `mission_id` | string | yes | |
| `sponsor_campaign_id` | string | yes | |
| `click_id` | string | conditional | Required for billable SaaS join |
| `conversion_id` | string | conditional | Ecom |
| `gmv_thb` | decimal | no | Ecom if available |
| `idempotency_key` | string | conditional | Required SaaS POSTs |
| `user_id_internal` | string | no | Internal only |
| `user_ref` | string | no | Anon hash; internal; omit from partner CSV |
| `signature_valid` | bool | conditional | SaaS |
| `billable` | bool | yes | Computed per rules |
| `billable_reason` | string | no | e.g. `confirmed`, `activated`, `rejected_sy7_no_click` |
| `occurred_at` | datetime | yes | |
| `received_at` | datetime | yes | |
| `meta_json` | json | no | `key_action`, plan, source, env |
| `sandbox` | bool | yes | Default false; sandbox never billable in prod CSV |

**Indexes:**
- **unique(`idempotency_key`)** where not null (SaaS idempotency)
- unique(`conversion_id`,`type`) TBD for ecom confirm
- index(`sponsor_campaign_id`,`type`,`billable`)
- index(`click_id`)
- index(`occurred_at`)

### 10.6 `SponsorInvoice`

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | PK |
| `campaign_id` | string | yes | FK |
| `kind` | enum(`slot`,`cpa`) | yes | |
| `amount_thb` | decimal | yes | Pre-VAT |
| `vat_thb` | decimal | no | Wut |
| `currency` | string | yes | `THB` |
| `status` | enum(`draft`,`pending_signoff`,`issued`,`paid`,`void`) | yes | |
| `promptpay_ref` | string | no | Slot |
| `prepared_by` | string | yes | Kong |
| `signed_off_by` | string | conditional | Wut required before `issued` for CPA |
| `signed_off_at` | datetime | conditional | |
| `entity_legal_name` | string | yes | GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง |
| `entity_reg` | string | yes | `0323568000161` |
| `csv_brand_path` | string | no | Month-close artifact |
| `csv_internal_path` | string | no | Internal only |
| `due_at` | datetime | no | Default M+1 day 14 for CPA |
| `created_at` / `updated_at` | datetime | yes | |

**Indexes:** index(`campaign_id`,`kind`); index(`status`).

**Status machine:** `draft → pending_signoff → issued → paid` (Wut on signoff). `void` allowed with audit.

---

## 11. API contracts (proposed / not built)

> **All APIs below are PROPOSED.** Not built until after Week A + priority unlock. Priority: internal admin + redirect (MVP-E) → concierge partner events (MVP-S) → portal APIs → Partner Connect self-serve.

### 11.1 Internal admin CRUD (sketches)

| Method | Path | Purpose | Phase |
|---|---|---|---|
| POST | `/internal/sponsor/accounts` | Create account | MVP-E |
| PATCH | `/internal/sponsor/accounts/{id}` | Update status | MVP-E |
| POST | `/internal/sponsor/campaigns` | Create campaign | MVP-E |
| POST | `/internal/sponsor/campaigns/{id}/approve` | Kong approve + margin attach | MVP-E |
| POST | `/internal/sponsor/campaigns/{id}/mark-slot-paid` | PromptPay ref | MVP-E |
| POST | `/internal/sponsor/missions` | Create mission | MVP-E |
| POST | `/internal/sponsor/missions/{id}/live` | Go live (requires paid unless exception) | MVP-E |
| POST | `/internal/sponsor/missions/{id}/pause` | Kill/pause | MVP-E |
| POST | `/internal/sponsor/links` | Issue `/go/{code}` | MVP-E |
| GET | `/internal/sponsor/campaigns/{id}/month-close.csv` | Kong brand CSV | MVP-E |
| GET | `/internal/sponsor/campaigns/{id}/month-close-internal.csv` | Internal | MVP-E |
| POST | `/internal/sponsor/invoices/{id}/signoff` | Wut only | MVP-E |

AuthZ: internal admin roles only (see §16).

### 11.2 Redirect / click endpoint behavior

```
GET /go/{code}
```

**Behavior:**
1. Resolve `SponsorLink` by `code` (404 if missing/inactive).
2. Resolve mission/campaign; if mission not `live` → 410 or friendly Quest fallback (**TBD** UX).
3. Require mint-on-session / login-then-mint upstream (Sponsored tap must not deep-link past mint).
4. Create `AttributionEvent(type=click)` with new `click_id`.
5. Persist first-party last sponsor click (attr window).
6. **Ecom:** 302 to affiliate wrapper with subIDs per Tee network map.
7. **SaaS:** 302 to destination with `click_id`, `quest_id`, `mission_id`, `sponsor_campaign_id` query params (exact names locked with OpenQuok).

### 11.3 SaaS `POST /v1/partner/events`

```
POST {GOGO_API_BASE}/v1/partner/events
Authorization: Bearer {GOGO_PARTNER_KEY}    # pk_test_* sandbox · pk_live_* later
Content-Type: application/json
X-Gogo-Signature: sha256={hmac_hex}         # HMAC-SHA256(partner_secret, raw body)
```

`GOGO_API_BASE` = proposed (e.g. `https://api.gogocash.co`) — **not live**.

#### Headers

| Header | Required | Notes |
|---|---|---|
| `Authorization` | yes | Bearer partner key |
| `Content-Type` | yes | `application/json` |
| `X-Gogo-Signature` | yes | `sha256=` + hex HMAC over **exact raw body** |

#### Payload JSON schema (proposed)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["event", "occurred_at", "idempotency_key", "quest_id", "mission_id", "sponsor_campaign_id"],
  "properties": {
    "event": { "enum": ["trial_started", "activated", "paid_converted"] },
    "occurred_at": { "type": "string", "format": "date-time" },
    "idempotency_key": { "type": "string", "minLength": 8 },
    "quest_id": { "type": "string" },
    "mission_id": { "type": "string" },
    "sponsor_campaign_id": { "type": "string" },
    "click_id": { "type": "string" },
    "user_ref": { "type": "string", "description": "Optional opaque hash; internal use only" },
    "meta": {
      "type": "object",
      "properties": {
        "key_action": { "type": "string" },
        "plan": { "type": "string" },
        "source": { "type": "string" }
      }
    }
  },
  "additionalProperties": false
}
```

**Do not send:** shopper email, phone, raw partner user id, payment card data.

#### Response codes

| Code | When | Body (sketch) |
|---|---|---|
| **200** | Accepted & processed (or idempotent replay of same body) | `{ "event_id": "evt_...", "billable": true|false, "reason": "..." }` |
| **400** | Schema invalid / missing required / SY-7 click join fail for billable event types | `{ "error": "..." }` |
| **401** | Bad/missing API key | `{ "error": "unauthorized" }` |
| **409** | Same `idempotency_key`, different body | `{ "error": "idempotency_conflict" }` |
| **429** | Rate limit exceeded | `{ "error": "rate_limited", "retry_after_sec": N }` |

> Note: webhook sketch historically mentioned 202/403; eng-ready contract standardizes on **200/400/401/409/429**. Bad signature → **401** (or 400 with `invalid_signature` — Tee picks one and documents; prefer **401**). Sandbox alternate path: `POST /v1/partner/sandbox/test-event` (proposed).

#### SY-7 enforcement at API
For `event` in (`activated`,`paid_converted`): require valid signature **and** resolvable click join within window with matching ids; else **400** (not stored as billable).

---

## 12. Tracking ID propagation

### 12.1 IDs that travel together

| ID | Shopper-visible | Partner-visible | Internal |
|---|---|---|---|
| `quest_id` | no | yes (aggregates) | yes |
| `mission_id` | no | yes | yes |
| `sponsor_campaign_id` | no | yes | yes |
| `click_id` | no | yes (join / aggregates) | yes |
| `merchant_id` / `saas_app_id` | no | limited | yes |
| `user_id` | no | **never** | yes |
| `user_ref` | no | **never** (CSV) | optional |

### 12.2 Affiliate subID contract (Tee must map per network)

On ecom redirect, Tee documents a per-network mapping table:

| Logical field | Network A param | Network B param | Notes |
|---|---|---|---|
| `quest_id` | TBD | TBD | Truncation limits UNKNOWN |
| `mission_id` | TBD | TBD | |
| `sponsor_campaign_id` | TBD | TBD | |
| `click_id` | TBD | TBD | May equal network click id |

**Contract rule:** Mapping snapshot stored on `SponsorLink.subid_map_json` at issue time so month-close can explain joins. Changing mapping mid-campaign requires new link version.

### 12.3 SaaS query param contract (OpenQuok)

Destination redirect includes at minimum: `click_id`, `quest_id`, `mission_id`, `sponsor_campaign_id`. Partner must round-trip these on webhook (required for prod billable). Exact param names locked in SOW (**TBD** with OpenQuok).

---

## 13. Attribution rules engine

### 13.1 Common

| Rule | Value |
|---|---|
| Window | Default **7 days** from last sponsored-mission click (per campaign override) |
| Conflict | **Last-click sponsored** within window for that campaign join |
| Kill | Paused/ended mission: no new billable joins from new clicks |

### 13.2 Ecom

| Step | Billable? |
|---|---|
| click | no |
| track (pending) | no |
| confirm | **yes** (if tagged to campaign within window) |
| reject | no |

### 13.3 SaaS

| Event | Billable? | Extra |
|---|---|---|
| `trial_started` | **no** (funnel) | |
| `activated` | **yes** (primary) | Signature + SY-7 click join + ids + `key_action` match |
| `paid_converted` | optional | Only if SOW kicker on; same SY-7 |

### 13.4 SY-7 (hard)

Reject clickless / unsigned SaaS `activated` / `paid_converted`. Do not accept “learning month naked activated” as default billable policy.

### 13.5 Decision B interaction

Points pending on board does **not** create CPA liability. Ecom CPA waits **confirmed**. SaaS CPA waits signed billable event + click join.

---

## 14. Payments

### 14.1 Slot (PromptPay MVP)

| Item | Rule |
|---|---|
| Rail | PromptPay / transfer |
| Timing | 100% upfront for Spark/Launch |
| Go-live | Mission not `live` until slot **Paid** (default) |
| Ops owner | Wut (QR / ref who generates — **TBD** ops path) |
| Entity | GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง · **0323568000161** |

### 14.2 CPA invoice lifecycle

| State | Owner | Meaning |
|---|---|---|
| `draft` | Kong | Built from frozen event set |
| `pending_signoff` | Kong → Wut | CSV + amounts ready |
| `issued` | Wut | Sent to partner |
| `paid` | Wut | Received |
| `void` | Wut | Audit required |

Timeline (Asia/Bangkok): see month-close playbook — freeze M+1 d1–2; draft share + 48h dispute; Wut sign-off ~d6–7; due ~d14 default.

### 14.3 Currency / VAT

THB. VAT if applicable — **Wut**. Prices private; Spark only until Week A.

### 14.4 No partner SLA

No contractual SLA on impressions, GMV, or activation volume.

---

## 15. UI wireframe-level requirements

### 15.1 Shopper — Quest board (MVP)

| Screen | Key components |
|---|---|
| Quest board | Mission grid/list; **Sponsored** badge (Art); Thai-first copy |
| Sponsored mission detail | Title, sponsor disclosure, CTA; no dark-pattern force over organic |
| Mint / login gates | Same Week A components as Shop Now |

**Out of scope MVP:** homepage Sponsored CTA, wallet Sponsored modules.

### 15.2 Partner (MVP manual / Portal later)

| Screen | Phase | Components |
|---|---|---|
| Intake form | MVP | Fields §PE-1 |
| Link delivery | MVP | Code URL + QR (manual email OK) |
| Portal overview | Portal | MTD clicks / billable / CPA estimate |
| Portal missions | Portal | Pre-live editor; download link/QR |
| Portal billing | Portal | Slot paid?; CPA estimate; invoices |
| Help | Portal | “How attribution works” ecom vs SaaS |

### 15.3 Admin

| Screen | Components |
|---|---|
| Application queue | Approve/reject, checklist, margin attach |
| Mission control | Live/pause/kill, badge enforcement |
| Month-close workspace | Kong CSV generate → Wut sign-off queue |
| Internal join | User/points/margin (restricted) |

Art owns Sponsored badge; product does not reopen visual ownership here.

---

## 16. Permissions / authZ matrix

| Action | Shopper | Partner | Kong | Wut | Tee | Pim/Kunanon |
|---|---|---|---|---|---|---|
| View Sponsored card | yes | — | yes | yes | yes | yes |
| Tap / mint | yes | — | — | — | — | — |
| Apply campaign | — | yes | — | — | — | — |
| Approve campaign | — | — | yes | — | — | override |
| Mark slot paid | — | — | assist | **yes** | — | — |
| Issue / rotate webhook secret | — | — | ops | — | **yes** | — |
| Pause/kill mission | — | request | yes | — | yes | yes |
| View partner CSV | — | own aggregates | yes | yes | yes | yes |
| View internal CSV / PII join | — | **no** | yes | yes | yes | yes |
| Sign off CPA invoice | — | — | prepare | **yes** | — | escalate |
| Publish without badge | — | — | **no** | — | **no** | **no** |
| Feature flag kill switch | — | — | request | — | yes | **yes** |

---

## 17. Privacy & security requirements

| ID | Requirement |
|---|---|
| PRV-1 | Partner reports = aggregates only; `click_id` OK |
| PRV-2 | Never send phone/email/raw `user_id` to partner |
| PRV-3 | `user_ref` internal-only if used; omit from partner CSV; not reversible to phone/email |
| PRV-4 | Shopper Privacy Notice: sponsored/affiliate as today — no “we sell your data to brands” |
| PRV-5 | B2B DPA-lite before Portal; MVP CSV email acceptable with aggregates-only |
| PRV-6 | HMAC signatures required for SaaS billable events; unsigned rejected |
| PRV-7 | Rate limits on partner event API (429) |
| PRV-8 | Secrets rotation ops (Phase 1 manual via Kong/Tee) |
| PRV-9 | Prohibited categories skipped (gambling, predatory lending, vape, adult, etc.) |
| PRV-10 | Fraud: human approve first partners; sandbox keys cannot bill |

---

## 18. Observability

### 18.1 Logs (structured)

- Click mint success/fail with `mission_id`, `click_id` (no PII).
- Affiliate redirect mapping used.
- Webhook receive: signature valid/invalid, idempotency hit, SY-7 reject reason.
- Month-close export runs.

### 18.2 Metrics

| Metric | Purpose |
|---|---|
| `sponsor_click_total` | Funnel |
| `sponsor_mint_fail_total` | Week A regression |
| `sponsor_orphan_rate` | Sponsored taps orphaned — **must not worsen vs post–Week A Shop Now** |
| `sponsor_confirm_billable_total` | Ecom |
| `sponsor_activated_billable_total` | SaaS |
| `sponsor_webhook_fail_total` | Ingest errors |
| `sponsor_unsigned_reject_total` | SY-7 / auth |
| `sponsor_clickless_reject_total` | SY-7 |
| `sponsor_idempotency_conflict_total` | 409s |

### 18.3 Alerts

| Alert | Condition (sketch) |
|---|---|
| Orphan rate spike | Sponsored orphan rate > Shop Now baseline + threshold **TBD** |
| Webhook fail | Fail rate > **TBD** over 15m |
| Unsigned rejects surge | Possible key misconfig / attack |
| Month-close blocked | Missing Paid slot or unsigned events dominating |

---

## 19. Analytics events to emit

| Event name | When | Properties (no PII) |
|---|---|---|
| `sponsor_mission_impression` | Card seen | mission_id, campaign_id, quest_id |
| `sponsor_mission_tap` | Tap | mission_id, logged_in |
| `sponsor_mint_success` | Mint OK | click_id, mission_id |
| `sponsor_mint_fail` | Mint fail | reason |
| `sponsor_login_then_mint` | Guest path | mission_id |
| `sponsor_redirect` | /go 302 | destination_kind |
| `sponsor_track_tagged` | Ecom track join | conversion_id hash, campaign_id |
| `sponsor_confirm_billable` | Ecom confirm billable | campaign_id |
| `sponsor_webhook_received` | SaaS POST | event, sandbox |
| `sponsor_webhook_rejected` | 4xx | reason (`unsigned`,`clickless`,`schema`,…) |
| `sponsor_activated_billable` | SaaS billable | campaign_id |
| `sponsor_mission_killed` | Admin pause | mission_id |
| `sponsor_month_close_prepared` | Kong CSV | campaign_id, month |
| `sponsor_invoice_signed_off` | Wut | invoice_id, kind |

---

## 20. Rollout / feature flags / kill switch

| Flag | Default | Purpose |
|---|---|---|
| `sponsor_mvp_e_enabled` | off until Week A + unlock | Show ecom Sponsored missions |
| `sponsor_mvp_s_enabled` | off until MVP-E done | OpenQuok path |
| `sponsor_quest_board_placement` | on when MVP | Only Quest board |
| `sponsor_homepage_cta` | **off** (OOS) | Must stay off in MVP |
| `sponsor_partner_events_api` | off | Webhook ingest |
| `sponsor_kill_all` | off | Global kill — hide all Sponsored cards, stop billable joins |

Kill switch AD-3 per mission + global `sponsor_kill_all`. Spark-only commercial sell until Week A remains a **GTM policy**, not only a flag.

---

## 21. Test plan

### 21.1 Unit

- Attribution window inclusive/exclusive boundaries.
- Last-click sponsored resolution.
- Idempotency same-body vs conflict.
- HMAC verify positive/negative.
- SY-7 reject matrix (no click, bad sig, id mismatch).
- Billable flags: pending/confirm/reject; trial/activated/paid_converted.
- Multiplier cap enforcement.
- Partner CSV column allowlist (PII absence).

### 21.2 Integration

- /go/{code} → AttributionEvent(click) → affiliate 302 with mapped subIDs.
- Conversion confirm webhook/pipeline → billable row.
- Partner POST events sandbox vs live keys.
- Invoice sign-off cannot issue without Wut role.
- Mission cannot go live unpaid (default).

### 21.3 E2E — MVP-E

1. Seed existing affiliate merchant + Spark campaign + Paid slot.
2. Logged-in shopper taps Sponsored → mint → click logged.
3. Simulated track → pending not in CPA.
4. Simulated confirm → billable.
5. Kong export brand CSV (no PII) + internal CSV.
6. Wut sign-off → issued.
7. Pause mission → card gone; new taps blocked.

### 21.4 E2E — MVP-S

1. OpenQuok sandbox key; ≥1 sandbox `activated` success.
2. Prod click → redirect with ids → signed `activated` with click_id → billable.
3. Unsigned `activated` → 401/reject; not billable.
4. Clickless `activated` → 400 SY-7; not billable.
5. `trial_started` → funnel count only.
6. Replay same idempotency_key → single billable.
7. Month-close SaaS CSV + Kong→Wut.

---

## 22. Open questions & assumptions

### 22.1 Open questions

| # | Question | Owner |
|---|---|---|
| 1 | Exact CPA THB / `activated` for OpenQuok | Kong + Kunanon |
| 2 | Exact `activated` / `meta.key_action` definition with OpenQuok | Kong + OpenQuok |
| 3 | Floor margin number | Kunanon / Wut |
| 4 | First **ecom** pilot merchant for MVP-E | Kong + Kunanon |
| 5 | When Agent SKUs / ladder go public | Kunanon |
| 6 | Portal MVP scope after first CSV month | Pim |
| 7 | PromptPay QR generation ops path | Wut |
| 8 | Confirm clawback if later rejected | Wut / Tee |
| 9 | Per-network subID character limits | Tee |
| 10 | Response code for bad HMAC: 401 vs 400 | Tee (prefer 401) |
| 11 | Whether `trial_started` without click is stored | Tee + Pim |

### 22.2 Assumptions

- Week A GGC-280 ships before sponsor eng starts.
- Existing affiliate confirmation pipeline remains source of truth for ecom **confirmed**.
- 833 registered / 4,000 EOY are the only traction figures used externally.
- Art delivers Sponsored badge without blocking data/tracking eng once scoped.
- Almostmind / Seller Pao remain commercial backups; not in MVP-S eng scope.
- AI CS remains a separate track.

---

## 23. Definition of Done

### 23.1 MVP-E checklist

- [ ] Week A live; sponsored tap uses mint-on-session / login-then-mint
- [ ] ≥1 Sponsored mission on **Quest board only** (not homepage CTA) with Sponsored badge
- [ ] Tracking IDs on click end-to-end via affiliate subIDs (Tee map documented)
- [ ] **Confirmed** → billable; pending/rejected not billable
- [ ] Partner CSV aggregates only (`click_id` OK; no `user_ref` / phone / email / raw user_id)
- [ ] Slot PromptPay recorded; unpaid cannot go live (default)
- [ ] Kong month-close CSV + Wut invoice sign-off once
- [ ] Margin check doc attached
- [ ] No public prices; Spark-only sell policy held; **no partner SLA on impressions/GMV**
- [ ] Entity on invoice: GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง · **0323568000161**
- [ ] Orphan rate on sponsored taps not worse than post–Week A Shop Now
- [ ] Feature flag + kill switch tested
- [ ] Observability metrics/alerts for orphan + mint fail live

### 23.2 MVP-S checklist

- [ ] All MVP-E tracking/privacy bars still hold
- [ ] Written `activated` definition with OpenQuok
- [ ] Concierge signed webhook + ≥1 sandbox test
- [ ] SY-7: reject clickless / unsigned `activated`
- [ ] Billable = `activated` (+ optional `paid_converted` kicker); `trial_started` funnel-only
- [ ] One reconcileable SaaS CSV month + Kong→Wut close
- [ ] Webhook fail / unsigned reject metrics + alerts
- [ ] Decision B still holds: points pending ≠ CPA billable

---

## 24. Appendix

### 24.1 Example payloads

**SaaS activated (proposed):**

```json
{
  "event": "activated",
  "occurred_at": "2026-09-06T12:00:00+07:00",
  "idempotency_key": "act_01JEXAMPLE",
  "quest_id": "q_202609",
  "mission_id": "m_openquok_01",
  "sponsor_campaign_id": "sc_202609_oq",
  "click_id": "clk_01JEXAMPLE",
  "meta": {
    "key_action": "first_channel_connected",
    "plan": "cloud_trial",
    "source": "openquok"
  }
}
```

HMAC signature required. Unsigned rejected. `user_ref` omitted from partner-facing examples on purpose.

**Brand CSV columns (ecom MVP-E sketch):**

| Column | Notes |
|---|---|
| `month` | `YYYY-MM` |
| `quest_id` | |
| `mission_id` | |
| `sponsor_campaign_id` | |
| `clicks` | Aggregate |
| `tracked_count` | Aggregate |
| `confirmed_count` | Billable count |
| `confirmed_gmv_thb` | If contracted |
| `cpa_estimate_thb` | |
| `notes` | Disputes / exclusions |

**Brand CSV columns (SaaS):** see `kong-openquok-month-close-playbook-2026-09-06.md` (`trial_started_count`, `activated_count`, `paid_converted_count`, …). Never include email/phone/name/raw user_id/`user_ref`.

### 24.2 Decision B — one-liner

Quest points score **month-on-month as conversions land** (pending OK for board). `after_days`/prize freeze applies **after campaign end only**. **Points pending ≠ CPA billable** (ecom CPA waits **confirmed**; SaaS CPA waits signed billable event + click join).

### 24.3 Margin floor formula

```
expected_net_to_GoGo
  − expected_cashback_or_equivalent
  − expected_quest_point_cost(multiplier)
  − proposed_CPA_payout
  ≥ floor_margin
```

If fail → lower multiplier · raise slot · cut CPA · or decline.  
For pure SaaS Spark, `expected_net` ≈ slot amortized; cashback often 0; points are pure liability — keep multipliers conservative at **833** scale.  
`floor_margin` numeric value = **TBD** (Kunanon/Wut). Worked examples in margin worksheet are **illustrative only**, not committed economics.

### 24.4 Founder / product hard locks (index)

| Lock | Value |
|---|---|
| Model | Hybrid: slot fee + CPA |
| Ecom billable | Confirmed conversion (cashback confirm) |
| SaaS billable | `activated` (`trial_started` funnel-only; `paid_converted` optional kicker) |
| Design partner SaaS | OpenQuok (MVP-S) |
| MVP-E | Existing affiliate merchant first |
| Slot pay | PromptPay MVP |
| Month-close | Kong prepares CSV · Wut signs off invoice |
| Eng gate | Week A GGC-280 before any sponsor eng |
| Sequencing | Week A → MVP-E → MVP-S → Portal → Partner Connect API |
| Placement | Quest board only in MVP; homepage CTA OOS |
| SY-7 | Reject clickless/unsigned SaaS activated |
| Partner reports | Aggregates only; click_id OK; no phone/email/raw user_id; user_ref internal only |
| Decision B | Points MoM as they land; after_days=prize freeze; pending ≠ CPA |
| SLA | No partner SLA on impressions/GMV |
| Sell | Spark only until Week A; prices private |
| Entity | GOGO HOLDING (THAILAND) LIMITED PARTNERSHIP / หจก. โกโก โฮลดิ้ง · 0323568000161 |

### 24.5 Document control

| Ver | Date | Change |
|---|---|---|
| 1.0-DRAFT-ENG | 6 Sep 2026 | Engineering-ready PRD expanded from v0.2 Phase 0 + founder locks + OpenQuok ops pack |

---

*Status: 1.0-DRAFT-ENG. Eng starts only after Week A (GGC-280) + priority unlock. No code from this document alone. Honesty lock: 833 registered · 4,000 EOY target.*


---

## 25. Pim product pass (6 Sep 2026) — eng-ready approve

**Verdict:** Approve as **1.0-DRAFT-ENG**. Phase 0 locks held. Still **not** a Tee kickoff until Week A + unlock.

### Minor notes (locked into eng guidance)

1. **MVP-E build slice only:** First ship contract = §6.2 + redirect/admin/CSV. **Do not scaffold** §11.3 `POST /v1/partner/events` in MVP-E (that is MVP-S).
2. **`trial_started` without click:** Store as **funnel-only, never billable**. Do **not** apply SY-7 reject-at-API to `trial_started`. SY-7 applies to **`activated` / `paid_converted`** only.
3. **DoD observability:** Reuse PostHog / Week A orphan + mint-fail signals — do not invent a new metrics stack that delays first Spark month.
4. **Art:** Sponsored badge Art-owned when scoped; data path can proceed once badge requirement is satisfiable (not blocked on pixel-perfect chrome).

No further product edits required from Pim before Week A.
