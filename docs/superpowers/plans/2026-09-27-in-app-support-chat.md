# In-app support chat + "GoGoCash updates" — cut LINE OA cost, one inbox

> **For agentic workers:** this is a sliced implementation plan. Each slice lists
> the files it owns. Two builders never write the same file in the same wave.
> Run only the focused tests a slice names. Never run full suites, Playwright,
> Metro or adb from a workflow agent (180s watchdog). The main thread runs the
> broader gates before any PR. Do not commit, push, deploy, change production
> data or change LINE OA settings without explicit Gate 2 authority.

**Decision (owner, Gate 1 approved):** Option B. Native in-app support chat is
a **new channel of the existing support inbox** (`apps/api/src/support-inbox`),
answered by staff from the same admin Customer Inbox. Plus an official
**"GoGoCash updates"** channel next to it in the app, fed by admin campaigns
(`apps/api/src/notification-campaign`) through a new in-app channel. Both live
in the **Messages** segment of the v2 Activity tab (owner decision below).

**Owner decision 2026-09-27 (Activity + chat combined):** "for chat and
activity feature please combine together". This replaces the earlier default
of a separate `/chat` hub opened from a Home-header chat icon:
- There is **no `/chat` hub and no Home-header chat icon.**
- The v2 **Activity** tab (route `/wallet`; bottom bar Home / GoGoLink /
  Promos / Quest / Activity, `apps/app/src/navigation/customerShellVariant.ts`)
  becomes one hub with two top-level `PillTabs` segments:
  - **Activity** — today's transaction screen (`CustomerActivityV2Screen`). Its
    existing transaction-type `PillTabs` filter stays inside this segment.
  - **Messages** — a pinned **"GoGoCash updates"** row (→ `/wallet/updates`),
    then the member's **"GoGoCash Support"** row (→ `/wallet/support`).
- The Messages segment deep link is `/wallet?tab=messages`. The segment lives
  in the URL (router `replace`, so Back does not cycle segments); the default
  is Activity.
- Unread = support unread + updates unread, shown as a badge on the Activity
  bottom-bar tab. The Messages pill label carries the same count.
- New route files `apps/app/app/wallet/updates.tsx` and
  `apps/app/app/wallet/support.tsx` sit beside `app/wallet.tsx`, the same way
  `app/wallet/coupons.tsx` does today.
- Push taps, LINE links, analytics entry points and slices S8/S9/S12/S13 below
  are updated to match. The API push path already emits
  `/wallet/updates?focus=<id>` and `/chat/` is gone from the CTA allowlist.

**Why (owner cost driver):** LINE OA bills per message. Today every staff reply
to LINE goes through the paid Push endpoint (`LINE_PUSH_URL`,
`apps/api/src/support-inbox/support-provider-client.ts:3,45`), and the webhook
`replyToken` is thrown away (`extractLineEvents`,
`support-inbox.service.ts:490-523`). Announcements and auto-replies sent on
LINE are also billed. This plan moves announcements, first-line answers and
conversations to free in-app surfaces, and steers LINE users into the app only
through free LINE surfaces.

Inputs: architecture map, Mobbin chat research
(`.superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-reference/chat/`,
67 screens + `sources.json`), threat model (T1–T14), and the knowledge base
(`knowledge/product/customer-inbox.md`,
`knowledge/compliance/phase-1-channels.md`,
`knowledge/surfaces/v2-design-system.md`, `knowledge/delivery/kill-switches.md`).

---

## TL;DR

- **Result:** a 17-slice plan in 5 waves. The cost-saving work comes first:
  Launch A (the "GoGoCash updates" feed plus push nudges, and a monthly
  LINE-vs-in-app cost card in admin) ships before Launch B (in-app support
  chat with free auto-replies and self-serve answers). Launch C is ops work
  only: point LINE's free surfaces into the app.
- **Recommended shape:**
  - Support chat is a third provider, `in_app`, in the existing inbox. Every
    member read and write is keyed only on `(channel:'in_app',
    channel_user_id: req.user.sub)`.
  - Updates are a third campaign channel, `inbox`. One row per member is
    written inside the existing campaign claim loop and read from
    `/notifications/updates`.
  - Realtime is polling with ETag/cursor, plus a push "nudge" that carries no
    message text. No new infrastructure, no chat SaaS.
  - In the app, both live in the **Messages** segment of the v2 Activity tab
    (`/wallet?tab=messages`), with the combined unread count as a badge on
    the Activity tab (owner decision 2026-09-27).
- **Expected output:**
  - Admin shows LINE paid messages, LINE reply-acks, in-app messages and
    in-app update deliveries per month (Asia/Bangkok), with an estimated THB
    cost.
  - Members get announcements and support in the app at 0 THB per message.
  - Every new LINE message can get a free `replyToken` acknowledgement. This
    stays behind a flag until your Thai plan is checked.
- **Main tradeoff:** there is no typing indicator or instant delivery.
  Replies arrive within one poll interval (4–30s while the chat is open)
  or by push. Push is **off in production builds today**
  (`apps/app/eas.json` production pins
  `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS: "0"`). Until push ships, updates only
  reach members who open the app, so LINE broadcasts are only partly replaced.
- **Decisions needed:** 4 open owner questions (Q1–Q3 and Q5 below; Q4 is
  resolved). They block specific launches or flags, not the start of
  building. Wave 1 can start now.

---

## 0. Cost model — what actually saves money

### 0.1 Evidence

| Fact | Source | Status |
| --- | --- | --- |
| Push, multicast, broadcast and narrowcast messages count toward the plan. **Reply messages do not.** | LINE Messaging API pricing doc (fetched 2026-09-27) | verified (docs); **not yet verified for the owner's Thai plan** |
| One message is counted **per recipient** ("the number of people you send the message to"). A broadcast to N friends costs N. | LINE "Send messages" doc | verified (docs) |
| A reply token is single-use and must be used within about one minute of the webhook. | LINE "Send messages" doc | verified (docs). `knowledge/product/customer-inbox.md:26` says "dies in seconds"; correct that line in S17. |
| Pricing plans vary by country. Thailand has its own plan structure. | LINE pricing doc | Q1 |
| The repo has **no** broadcast, multicast or narrowcast code, and policy forbids it (`phase-1-channels.md`). | grep + knowledge | verified. Any LINE broadcasts are sent by hand from LINE OA Manager. S0 measures them. |
| Staff replies = 1 paid Push per message (`pushLineText`). | `support-provider-client.ts:34-58` | verified |
| LINE usage can be read (free GET calls): "Get the target limit for sending messages this month" and "Get number of messages sent this month". | LINE pricing doc | Confirm paths (`/v2/bot/message/quota`, `/v2/bot/message/quota/consumption`) in the API reference during S3. |
| Push nudges are free per message on Expo's push service. | Expo | Assumption. Confirm current Expo terms in S0. |
| Production push is off: `production` profile `"0"`, only `production-push-internal` is `"1"`. | `apps/app/eas.json` | verified. See Q5. |

### 0.2 Cost formula (used by the admin cost card)

```
LINE billable messages / month
  = OA-Manager broadcasts x recipients                    <- replaced by in-app updates (S2, S6, S8, S9)
  + inbox staff replies to LINE (Push)                    <- shrinks as chats move in-app (S10–S13, Launch C)
  + any Push-based auto-replies                           <- replaced by free replyToken ack (S5) + in-app auto-replies (S10)
est. THB = max(0, billable - plan_free_quota) x overage_price + plan_fee   (label: est)
```

`plan_free_quota` comes from the LINE quota endpoint. `overage_price` comes
from a non-secret env value, `LINE_EXTRA_MESSAGE_PRICE_SATANG`, which the owner
supplies after Q1. The card shows "est" and never presents the number as a bill.

**Plan fee unknown (review fix, 2026-09-27):** when the overage price, the
usage and the free quota are known but `LINE_PLAN_FEE_SATANG` is not, the API
still returns the overage part as `basis: "overage_est"` with `plan_fee` in
`missing`. The card labels it "overage estimate" and never as the monthly
cost. Any other missing input gives no amount. Documented in the
`CHANNEL_USAGE_SNAPSHOT_ENABLED` kill-switch row.

### 0.3 Levers, in slice order

| # | Lever | Mechanism | Saves | Slices | Blocked by |
| --- | --- | --- | --- | --- | --- |
| 1 | In-app "GoGoCash updates" + push nudge | Campaign channel `inbox`. The feed card is free; push is free. | OA Manager broadcasts (N recipients each) | S2, S6, S8, S9 | Q5 (reach), Q2 (promotional only); Q4 resolved |
| 2 | Free in-app auto-replies + self-serve | Server templates: instant ack, support hours, topic chips, real status of the member's own claim or withdrawal | Staff replies that would have been paid LINE pushes; staff time | S10, S12 | — (Q4 resolved) |
| 3 | Steer LINE users in-app via free surfaces | Rich menu, OA profile, greeting → `https://app.gogocash.co/wallet/support?src=line_*` (native via universal link, else web or the Mini App entry) | Future LINE threads | S13, O1 (ops) | Q3 |
| 4 | Free LINE auto-ack via `replyToken` | Reply API within about 60s of a new inbound message, at most once per 12h per thread | Any Push-based ack; gives a first response in seconds | S5 | Q1 (to turn the flag on) |
| 5 | Make the saving visible | Daily LINE quota snapshot + DB counts → admin card, 6 months | — | S3, S7 | Q1 (THB estimate only) |
| 6 | Maintainability | One inbox, one provider router, no chat SaaS | Vendor fees, a second tool | all | — |

### 0.4 Baseline (filled by S0; metadata only, never tokens)

| Metric (Asia/Bangkok month) | Jul | Aug | Sep | Source |
| --- | --- | --- | --- | --- |
| LINE plan tier / free quota / overage price | | | | LINE OA Manager (owner) |
| LINE messages consumed (total) | | | | quota consumption endpoint |
| OA Manager broadcasts (count, recipients) | | | | LINE OA Manager insights (owner) |
| Inbox Push replies to LINE | | | | `support_messages` outbound, channel `line_oa` |
| Inbound LINE / Messenger messages | | | | `support_messages` inbound |

---

## 1. Scope and non-goals

**In scope**
- `in_app` support channel: member API, admin reply path, wake push, free
  auto-replies, self-serve status answers, context cards, close, CSAT, and
  images (behind their own flag).
- `inbox` campaign channel: composer target, per-member feed, expiry,
  retraction, category (service/promotional), two-person approval for claims,
  and the `sent_by` fix.
- A Messages segment inside the v2 Activity tab (`/wallet?tab=messages`): a
  pinned "GoGoCash updates" row and a Support row, an unread badge on the
  Activity tab, the thread screen (`/wallet/support`) and the updates feed
  (`/wallet/updates`).
- LINE cost work: a `replyToken` auto-ack (flagged), a usage ledger, an admin
  cost card, and deep-link landings for LINE free surfaces.
- Fixing the existing gaps that block this work: G1 indexes, G2 provider
  branch, G3 relink, G4 permissions, G5 audit/scope/pagination, and G6 for
  the new collections.

**Non-goals**
- A third-party chat SaaS, an AI/LLM bot, WebSocket/SSE, typing indicators or
  presence.
- Changing the LINE or Messenger message flows. The only change is the
  optional free reply-ack. LINE/Messenger threads never show up in the app.
- Calling LINE broadcast, multicast or narrowcast (forbidden by
  `phase-1-channels.md`).
- Running production deploys, migrations, backfills, retention sweeps or LINE
  OA Manager changes. The plan specifies them; the owner authorizes them
  (Gate 2).
- Adding a bottom-bar tab for chat. The owner fixed the v2 bar to Home /
  GoGoLink / Promos / Quest / Activity on 2026-09-27, and chat lives inside
  the Activity tab (owner decision 2026-09-27).
- A separate `/chat` hub or a Home-header chat icon (dropped by the same
  decision).
- MFA for admin (recommended, separate project), SMS, and email changes.

---

## 2. Decisions I defaulted (reversible)

| # | Default | Why | How to reverse |
| --- | --- | --- | --- |
| D-1 | Support channel value `in_app`; campaign channel value `inbox` | `in_app` already names the Activity ledger channel (`NOTIFICATION_ACTIVITY_CHANNEL`). Using a different campaign value avoids Activity parity collisions. | Rename before first production write (enum-only). |
| D-2 | **One in-app thread per member.** The existing unique `(channel, channel_user_id)` index enforces it. Context cards separate issues. | Needs no new key and matches the schema. | Per-issue threads need a new `topic_key` in the unique index (expand). |
| D-3 | **Superseded by the owner decision of 2026-09-27** ("for chat and activity feature please combine together"). Entry point: the v2 Activity tab. Its Messages segment (`/wallet?tab=messages`) holds the updates and support rows, and the Activity bottom-bar tab carries the combined unread badge. Plus a Me row "Help & chat" (→ `/wallet/support`) and contextual entries. No Home-header chat icon; the bar stays Home / GoGoLink / Promos / Quest / Activity. | Owner decision; one place for "what happened to my money" and "what GoGoCash told me", without a new tab. | Owner call only. The routes `/wallet/updates` and `/wallet/support` would not change if the entry moved. |
| D-4 | Polling + ETag/cursor + text-free push nudge. No SSE, typing indicator or presence. | No realtime infrastructure exists. Polling re-checks `session_version` on every request (T12). | Add SSE later (§6.4 criteria). |
| D-5 | Staff show as a single identity, **"GoGoCash Support"**. No individual names or aliases in v1. | No staff PII, no alias admin UI. | Add `sender_display_name` aliases later (the field exists from S4). |
| D-6 | No AI in v1. Auto-replies are fixed templates plus real source status. | Truthfulness, cost, PDPA. | Agent drafts use the reserved `awaiting_draft/draft_ready` statuses. |
| D-7 | Support hours come from config (`SUPPORT_HOURS_JSON`). If unset, **no hours copy and no ETA** is shown. | Never invent an SLA. | Set the env. |
| D-8 | Images: jpeg/png/webp, ≤3 per message, ≤5MB each, own flag `SUPPORT_CHAT_ATTACHMENTS_ENABLED` **off** at first launch. | T4 is HIGH. Text-first launch; turn on after security review. | Flip the flag. |
| D-9 | Updates have two categories. `service` can ship. `promotional` sends are refused until `PROMO_UPDATES_ENABLED=1`. | Consent basis is open (Q2). | Flip the flag once legal agrees. |
| D-10 | A campaign cancelled mid-send is hidden. Retract hides immediately. Expired items show dimmed with no CTA for 7 days, then disappear. | Truthfulness (T6). | Change the read filter. |
| D-11 | Support-reply push honours `PUSH_ENABLED_MARKETS` / `PUSH_INTERNAL_USER_IDS` as well as `PUSH_ENABLED` and `push_enabled`. | That list is the transactional rollout gate (G8). | Drop the check. |
| D-12 | Built-in viewer keeps inbox read access in v1. Inbox reads are audited (`recordAdminRead`) and market-scoped (S14). **Owner-pending (wave 4 review):** as built, repeat reads are coalesced: at most one access-log row per admin, read action, thread and set of members every 5 minutes, per API process and in memory (it resets on restart). A read that shows a member not in the last logged set is logged at once (`support-inbox-read-audit.ts`). So "every read" means "every distinct view within 5 minutes", not every poll. | Changing role grants is an auth-model change. Audit + scope closes most of T3. The admin polls the list every 15s and the open thread every 5s (D-19); logging each poll would write thousands of identical rows per staff member per day, each kept for a year. | The owner can remove `inbox:view` from viewer later (as for `legal`/`sponsor`). Coalescing: the owner confirms the 5-minute window, or asks to log every read (delete the `readAudit.isDue` check in `AdminSupportInboxController.auditRead`) as the other `ADMIN_READ_ACTIONS` routes do. |
| D-13 | `retain_until` (last activity + 730 days, per draft privacy notice row 5) is computed from S4 onward. The **retention sweep is built but off.** | A sweep deletes production LINE/Messenger rows (T5/D4). | Legal approval, then dry-run, then enable. |
| D-14 | Member text: 1–2000 characters after NFC + control/bidi stripping. Too long gives 400 (no silent clip). Staff cap stays 5000. | T7. | DTO constant. |
| D-15 | LINE auto-ack is flag-off and plain CS copy with no promo. It is sent only on a new (non-duplicate) message, at most once per thread per 12h. An app link in the ack waits for Q3. | Cost + `phase-1-channels.md`. | Flag / copy table. |
| D-16 | App flags are **fail-closed** (literal `"1"`, like push), plus runtime app-chrome slots `feature.chat` and `feature.support_chat` for per-market hide without a rebuild. | App flags otherwise fail open (`gogocash-feature-flags`). | Flip the flag or slot. |
| D-17 | Member endpoints live at `/support/chat/*` and `/notifications/updates/*`. | Matches the module families. | Route rename before launch. |
| D-18 | Chat works in the Expo web build (`app.gogocash.co`, also the Mini App entry) with the same code. | The free LINE surfaces can open it without an install. | — |
| D-19 | Admin polling: thread list every 15s, open thread every 5s, only while the tab is visible. | Copies `adminNotificationQueries.ts` (`ADMIN_NOTIFICATIONS_POLL_MS = 30_000`). | Constants. |
| D-20 | The member sees "Seen" on their message once `staff_last_read_at ≥ message.created_at`. No typing indicator. | Truthful and cheap (the field exists). | Hide the label. |

---

## 3. Owner questions (true blockers only)

| # | Question | Blocks | Does not block |
| --- | --- | --- | --- |
| **Q1** | LINE OA Thailand plan: which tier, what monthly free quota, what overage price? Does your plan confirm that **reply messages are not counted**? (Owner test: send one reply-ack to a staff LINE account and compare "messages sent this month" before and after.) | Turning on `LINE_REPLY_ACK_ENABLED` (S5) and the THB estimate on the cost card | Building S5, S3, S7 |
| **Q2** | Krit: legal basis for **promotional** in-app updates. Opt-in preference, or notice + opt-out? The privacy notice update also needs in-app chat and attachments as a purpose, Expo as a processor, and in-app added to row 10. | `PROMO_UPDATES_ENABLED=1` | Service updates, all code |
| **Q3** | Can we change the LINE **rich menu / greeting / OA profile** (and optionally the reply-ack) to say "Chat with us in the GoGoCash app" before Krit's LINE PDPA pack? `phase-1-channels.md` bans rich-menu *promo*; this is CS routing. | O1 (Launch C) and the app link in the ack | Everything else |
| **Q4** | ~~Land the v2 redesign on `codex/gogocash2.0` (commit + PR).~~ **Resolved 2026-09-27:** the v2 redesign is committed on `codex/gogocash2.0` as PR #2843 (per the owner). App slices branch from it once it merges, or from that branch by agreement. | — (was: app slices S8, S9, S12, S13, S15-app, S16-app) | API and admin slices (branch from `main`) |
| **Q5** | Approve shipping **push in production** with Launch A: a native build with `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS="1"`, plus API `PUSH_ENABLED=1` and `PUSH_ENABLED_MARKETS=TH`. Per memory, the 1.0.10 build is waiting on the react-native-line RC blocker. | Updates reaching members who don't open the app, so full LINE-broadcast replacement | The feed itself (works for app openers) |

**Later decisions (not launch blockers):** remove chat-body access from the
viewer role (T3/D1); MFA for `support` and `notification:manage` (T3/D2);
enable the 2-year retention sweep including existing LINE/Messenger rows
(T5/D4); turn on images (D-8); the real support hours (D-7); confirm or
drop the 5-minute coalescing of inbox read audit rows (D-12, T3).

---

## 4. Architecture

```
                 ┌──────────── apps/admin ────────────┐
                 │ Customer Inbox (LINE | Messenger | │     Campaign composer
                 │ In-app) + Channel cost card         │     (Push | Email | In-app updates)
                 └──────┬──────────────────────┬──────┘              │
      /admin/customer-inbox/*       /admin/channel-usage     /admin/notification-campaigns/*
                        │                      │                      │
┌───────────────────────┴───── apps/api ───────┴──────────────────────┴───────────────┐
│ support-inbox module                          channel-usage module   notification-campaign │
│  SupportChannelRouter (exhaustive switch)      daily LINE quota       send → outbox →        │
│   line_oa  → Push (paid) / Reply-ack (free)    snapshot + DB counts   claim loop:            │
│   messenger→ Send API (24h window)                                     push | email | inbox  │
│   in_app   → DB insert → wake push (no text)                           inbox → campaign_     │
│  /webhooks/line-messaging, /facebook-messenger                         inbox_items (1/member)│
│  /support/chat/* (member; key = channel_user_id = sub)                 /notifications/updates│
└──────────────┬──────────────────────────────────────────────────────────┬───────────────────┘
        PushDispatcherService (existing; never throws; push_outbox retry)  │
               │ Expo / Web Push                                            │
┌──────────────┴───────────── apps/app (v2) ─────────────────────────────────┴──────────┐
│ Bottom bar: Home / GoGoLink / Promos / Quest / Activity (badge = support + updates)   │
│ Activity tab /wallet: PillTabs [Activity | Messages]  (/wallet?tab=messages)          │
│   Messages: [GoGoCash updates ✓ (pinned)] [GoGoCash Support]                          │
│ /wallet/support (thread, composer, topics, context cards)  /wallet/updates (read-only)│
│ polling while focused + refetch on resume + invalidate on push received               │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 5. API contracts

### 5.1 Shared contracts (`packages/contracts`)

- **New `src/support-chat.ts`** (created in S4, extended in S10):
  - `SUPPORT_CHANNELS = ["line_oa","messenger","in_app"]`
  - `SUPPORT_THREAD_STATUSES` (+ `self_serve`)
  - `SUPPORT_MESSAGE_KINDS = ["text","topic","context","self_serve_outcome","system","auto_reply","csat_prompt"]`
  - `SUPPORT_TOPICS = ["missing_cashback","withdrawal","coupon","account","other"]`
  - `SUPPORT_CONTEXT_TYPES = ["missing_order","withdrawal"]`
  - `MEMBER_THREAD_STATES = ["new","self_serve","with_team","waiting_for_you","closed"]`
  - `SupportChatMemberMessage`, `SupportChatThreadSummary`
  - `SUPPORT_CHAT_TEXT_MAX = 2000`, `SUPPORT_CHAT_PAGE_MAX = 50`
  - `SUPPORT_CHAT_ERROR_CODES`
  - Export it from `src/index.ts`.
- **Extend `src/notification-campaign.ts`** (S2):
  - `NOTIFICATION_CAMPAIGN_CHANNELS = ["push","email","inbox"]` (l.88)
  - `CAMPAIGN_CATEGORIES = ["service","promotional"]`
  - `CAMPAIGN_CTA_PATH_PREFIXES` (allowlist: `/shop/`, `/brand`, `/quest`, `/coupons`, `/wallet`, `/missing-orders`). `/chat/` was dropped with the owner decision of 2026-09-27; `/wallet` already admits `/wallet/updates` and `/wallet/support` (a prefix matches itself, or itself followed by `/` or `?`).
  - `CAMPAIGN_CTA_LABEL_MAX = 24`, `CAMPAIGN_EXPIRY_MAX_DAYS = 90`
  - `CampaignUpdateItem`, `CampaignUpdatesSummary`
  - Keep these in this existing file so `index.ts` is untouched.
- **`src/app-chrome.ts`** (S8): add `feature.chat` and `feature.support_chat` to `APP_CHROME_SLOTS`.

### 5.2 Error shape

This follows the existing pattern (`offer.service.ts:1461`,
`rewarded-ads.service.ts:290`): a Nest `HttpException` whose body is
`{ statusCode, code, message }`, where `code` is a stable UPPER_SNAKE string
from the contracts. `message` is safe for staff and never echoes member text.
The global `ValidationPipe` (whitelist + forbidNonWhitelisted) keeps its
default 400 body. The app maps `code` values to localized copy, never
`message`.

### 5.3 Member — support chat (`/support/chat`, S10)

Guards, in this order: `FirebaseAuthGuard → TermsAcceptanceGuard →
RateLimitGuard`. Also `@TermsAccess('essential')`, so a member blocked on
terms can still reach support (T5). The subject is always `requireSubject(req)`.
**No route takes a thread id or user id.** The thread is found with
`{channel:'in_app', channel_user_id:String(sub)}` and asserts
`gogocash_user_id == sub`. If `SUPPORT_CHAT_ENABLED` is not `1`, every route
returns 404 `SUPPORT_CHAT_DISABLED`.

| Method + path | Request (class DTO) | 2xx | Errors | Rate limit |
| --- | --- | --- | --- | --- |
| `GET /support/chat` | – (`If-None-Match` optional) | 200 `{ thread: SupportChatThreadSummary \| null, topics, support_hours: {open_now, next_open_at} \| null, attachments_enabled }`, `ETag`, `Cache-Control: private, no-cache`; 304 when unchanged. **Does not create a thread.** | 404 disabled | 120/min principal, 300/min client |
| `GET /support/chat/messages` | `before?` or `after?` (opaque cursor ≤64 chars), `limit` 1–50 (default 30) | 200 `{ items: SupportChatMemberMessage[], next_before: string\|null, latest: string\|null }`; no thread gives `items: []` | 400 `CURSOR_CONFLICT` (both given), 400 `INVALID_CURSOR` | 120/min |
| `POST /support/chat/messages` | `SendMemberSupportMessageDto { client_message_id: UUIDv4; kind: 'text'\|'topic'\|'context'\|'self_serve_outcome'; body?: string; topic?: SupportTopic; context?: {type, ref_id: MongoId}; outcome?: 'helped'\|'need_help'; attachment_ids?: string[≤3] }` | 201 `{ message, thread }` on first write (creates the thread with `$setOnInsert`); **200 with the same body on replay** | 400 `MESSAGE_EMPTY` / `MESSAGE_TOO_LONG` / `KIND_FIELDS_MISMATCH`; 404 `CONTEXT_NOT_FOUND` (not owned: 404, never 403); 409 `IDEMPOTENCY_KEY_REUSED` (same key, different payload); 409 `SUPPORT_THREAD_GONE` (thread erased during the send; row removed, safe to retry); 403 `SUPPORT_CHAT_PAUSED {until}` (staff mute); 429 `RATE_LIMITED` | 10/min principal (`maxPerClient` 30) + 200/day per thread (service check on the `{thread_id, createdAt}` index) |
| `POST /support/chat/read` | `{ through: cursor }` | 204 (idempotent; the read position `(member_last_read_at, member_last_read_id)` = max(existing, cursor `(time, id)`), so a same-millisecond message after the cursor stays unread; a future cursor is clamped to now) | 400 `INVALID_CURSOR` | 60/min |
| `POST /support/chat/csat` (S16) | `{ score: 'helpful'\|'not_helpful'; reason?: 'not_solved'\|'too_slow'\|'unclear' }` | 204 | 409 `THREAD_NOT_CLOSED` / `CSAT_ALREADY_SUBMITTED` | 10/min |
| `POST /support/chat/attachments` (S15, flag) | multipart `files[]` ≤3, ≤5MB, jpeg/png/webp (magic bytes) | 201 `{ attachments: [{id, width, height}] }` (unattached for 30 min) | 404 `ATTACHMENTS_DISABLED`, 400 `UNSUPPORTED_IMAGE` / `IMAGE_TOO_LARGE` / `TOO_MANY_FILES` | 5/h, 20/day |
| `GET /support/chat/attachments/:attachmentId` (S15) | – | 302 to a signed R2 URL, TTL ≤300s (or stream with `image/webp`, `nosniff`, `Content-Disposition: inline; filename="attachment.webp"`, `Cache-Control: private, no-store`) | 404 when the attachment's thread is not this member's | 120/min |

**Idempotency.**
- `provider_message_id = "in_app:" + sub + ":" + client_message_id`. The
  namespace stops one member's key from blocking another member's messages
  (T9).
- The existing unique `(channel, provider_message_id)` index is the fence. On
  E11000 the service loads the existing row, compares a payload hash
  (`kind|body|topic|context`) and returns it or 409.

**Cursor.** `base64url(createdAtMs + ":" + objectId)`, ordered by
`(createdAt, _id)`. Decode, validate and reject anything else.
An `after` page also repeats the messages from the 2 seconds just behind the
cursor: `createdAt` is taken before the insert commits, so a write can become
visible after a newer one was already polled. The app merges pages by id, and
`latest` only moves forward (stress fix, 2026-09-28).

**Member serializer** (`support-chat-serializer.ts`):
`{ id, author: 'me'|'support'|'system', kind, body?, topic?, context?, outcome?, attachments?: [{id,width,height}], created_at, delivery: 'sent'|'seen' }`.
- System and auto-reply bodies are rendered in the viewer's locale from
  `system_code` + `system_vars`, in English or Thai only (owner decision
  2026-09-27, §7); any other locale, including `vi`, reads English.
- It **never** returns `sent_by_admin_id`, `provider_message_id`,
  `channel_user_id`, the member snapshot, staff names, attachment keys or
  hashes.

**Member thread state mapping:**

| Internal status | Member state |
| --- | --- |
| no thread | `new` |
| `self_serve` | `self_serve` |
| `open`, `awaiting_draft`, `draft_ready` | `with_team` |
| `waiting_customer` | `waiting_for_you` |
| `closed` | `closed` |

**Status rules for `in_app`:**
- `topic`, `context` and `self_serve_outcome:'helped'` keep the thread in
  `self_serve` and do not put it in the staff queue.
- `text` or `self_serve_outcome:'need_help'` sets `open`.
- A staff reply sets `waiting_customer`. Close sets `closed`.
- The next member message after close re-opens the thread: `self_serve` if it
  is structured, `open` if it is text.

### 5.4 Member — updates (`/notifications/updates`, S2)

A new `CampaignUpdatesController` in the notification-campaign module. It
takes the same guard pair as `NotificationController`, plus `RateLimitGuard`
and `@TermsAccess('current_required')`. If `CAMPAIGN_INBOX_ENABLED` is not
`1`, it returns 404 `UPDATES_DISABLED`.

| Method + path | Request | 2xx | Errors |
| --- | --- | --- | --- |
| `GET /notifications/updates` | `cursor?`, `limit` 1–50 (default 20), `locale` ∈ en/th/vi | 200 `{ items: CampaignUpdateItem[], next_cursor }` where an item is `{ id, category, title, body, cta: {label, path} \| null, sent_at, expires_at \| null, state: 'active'\|'expired', unread }` | 400 `INVALID_CURSOR` |
| `GET /notifications/updates/summary` | `locale` | 200 `{ unread_count (0–99), has_more_unread, latest: {id, title, sent_at} \| null }` + `ETag` / 304 | – |
| `GET /notifications/updates/:campaignId` | `locale` | 200 `CampaignUpdateItem` | 404 unless a `campaign_inbox_items` row exists for `(campaignId, sub)` **and** the campaign is visible (T1) |
| `POST /notifications/updates/read` | `{ through_sent_at: ISO }` | 204 (upserts the per-member cursor; idempotent, monotonic) | 400 |

Read rules, enforced by the server:
- The campaign status must be `sending` or `sent`.
- It must not be retracted.
- Expired items stay visible for 7 days after `expires_at`, with `cta: null`
  and `state: 'expired'`. After that they are hidden.
- Copy is resolved server-side with `resolveCampaignCopy(copy, locale)`
  (whole-message en fallback).
- `path` is re-validated against `CAMPAIGN_CTA_PATH_PREFIXES`. If it fails,
  `cta` is null.
- Rate limit: 60/min per principal.

### 5.5 Admin — customer inbox (S4, S11, S14)

`@Controller('admin/customer-inbox')` with `AuthAdminGuard, RolesGuard`. S4
adds `@RequirePermission('inbox:view')` to reads and
`@RequirePermission('inbox:manage')` to writes (fixes G4). Writes keep
`@AdminNativeWriteCapability(SUPPORT_INBOX_SEND)`, so native admin stays
refused.

| Route | Change |
| --- | --- |
| `GET /admin/customer-inbox` | Expand-only paging. With `paged=1`: `?channel=&status=&unanswered=1&cursor=&limit≤50` returns `{items, next_cursor}`, sorted by `last_message_at desc, _id`. Without `paged`, the legacy array is unchanged until admin migrates, then the legacy branch is removed (contract step, S11 follow-up). S14 adds market scope and `recordAdminRead('support_inbox.thread_list_viewed')`. |
| `GET /admin/customer-inbox/:threadId` | With `paged=1&before=&limit≤50`, messages are paged. It returns `kind`, `context`, attachment metadata and `delivery_state`. S14 adds scope 404 and `recordAdminRead('support_inbox.thread_viewed', subject_ids=[gogocash_user_id])`. |
| `POST …/:threadId/send` | DTO gains optional `client_request_id: UUIDv4`. The service **claims first**: it inserts the outbound row `delivery_state:'pending'` with `provider_message_id = "out:" + threadId + ":" + client_request_id`, calls the provider through the router, then marks it `sent` or `failed`. A duplicate returns the existing row with no second provider call (T9). Messenger's 24h check is unchanged. **Review fixes (2026-09-27):** (1) without `client_request_id` (today's admin UI) the key is server-derived, `out:<threadId>:auto:<sha256(staff id, text) prefix>:<2-minute bucket>`, reusing an existing claim from the previous bucket, so a retry or double-click is one send; the same staff member sending identical text to the same thread within ~2 minutes sends once (a client key opts out). (2) Each claim stores `provider_retry_key` (UUID) and every LINE attempt sends it as `X-Line-Retry-Key`; LINE answers a repeat with 409, which counts as delivered, so a retry after an ambiguous failure is billed at most once (LINE keys are valid for 24 hours). (3) Once the provider accepted the message, a failed state or thread write is logged (codes only) and the sent result is returned, never a 500; the row stays `pending` and keeps fencing retries. (4) Messenger sends carry the claim key as Send API `metadata`; the page echo carrying it is not stored as a second outbound row, and it marks a `pending`/`failed` claim `sent`. |
| `POST …/:threadId/link` | 409 `THREAD_LINK_FORBIDDEN` when `channel==='in_app'`. 409 `THREAD_ALREADY_LINKED` when `gogocash_user_id` is already set (G3). Audit `append` with ids only. |
| `POST …/:threadId/close` (new, S10 API / S11 UI) | Sets `status:'closed'`, `closed_at`, `closed_by_admin_id`, `resolved_via:'staff'`, and adds a system message. For `in_app` it also inserts a `csat_prompt` (S16). Idempotent. |
| `POST …/:threadId/read` (new) | `staff_last_read_at = now` (idempotent). |
| `POST …/:threadId/mute` (new, S14) | `{ until: ISO ≤30d }` sets `support_blocked_until` (T7). Audited. |
| `POST …/:threadId/attachments/:id/redact` (S15) | Deletes the R2 object, leaves a tombstone, audits. |

### 5.6 Admin — campaigns (S2)

- **DTO:**
  - `channels` accepts `inbox`.
  - `category` is required when `inbox` is chosen (400 `CATEGORY_REQUIRED`).
  - `expires_at` is optional for service and required for promotional. It
    must be in the future and ≤90 days out (400 `EXPIRY_REQUIRED` /
    `EXPIRY_OUT_OF_RANGE`).
  - `copy[locale].cta_label` is ≤24 characters and needs `path`.
  - With `inbox`, `path` must match the allowlist (400 `CTA_PATH_NOT_ALLOWED`).
- **Send guards, added to `send()`:**
  - 503 `CAMPAIGN_INBOX_DISABLED` when `inbox` is chosen and the flag is off.
  - 409 `PROMO_UPDATES_LOCKED` for promotional while
    `PROMO_UPDATES_ENABLED` is not `1`.
  - 409 `APPROVAL_REQUIRED` when the copy is promotional or has a claim token
    (`/\d|%|฿|THB|บาท|up to/i`) and has no `approved_by` from someone other
    than `created_by` (and the last editor) whose `approved_content_hash`
    still matches the current content.
  - **Approval pin (review fix, 2026-09-27):** approve stores
    `approved_content_hash` = SHA-256 of the copy (all locales), channels,
    category, CTA path, expiry, market and audience. Send re-derives the hash
    and refuses a mismatch (409 `APPROVAL_REQUIRED`), and its atomic
    `draft -> sending` transition is conditional on the same `approved_by` and
    `approved_content_hash` still being on the document. Every edit unsets
    both, so an edit racing an explicit send loses cleanly (409
    `CAMPAIGN_CHANGED`) even in the same millisecond, where an `updatedAt` pin
    alone cannot tell. The scheduled path pins the same way.
- **`POST /admin/notification-campaigns/:id/approve`**: new permission
  `notification:approve`, granted to built-in `admin`/`superadmin` (API
  `approver`/`superadmin`) only. It is in the frozen snapshot
  (`packages/contracts/src/built-in-admin-role-permissions.ts`), both live
  catalogs (API `BUILT_IN_ADMIN_ROLES`, admin `ROLE_PERMISSIONS` and
  `PERMISSION_CATALOG`) and both lock tests. Self-approval gives 403
  `SELF_APPROVAL_FORBIDDEN`. It is audited.
  - **Body (review fix, 2026-09-27):** optional
    `{ expected_updated_at: ISO-8601 }` (`ApproveNotificationCampaignDto`),
    the `updated_at` of the campaign version the approver reviewed. The admin
    composer sends it. When it no longer matches the stored `updatedAt` (or
    the row records none), the approval is refused with 409
    `CAMPAIGN_CHANGED` before anything is written, so a stale screen cannot
    approve copy the author saved after it loaded. Without it (an older admin
    build posting `{}`), the write is pinned to the version this request
    loaded, as before. A non-ISO value gives 400.
  - **Same-approver retry:** when `approved_by` already equals the caller,
    the call is a no-op 200 that returns the campaign (`changed: false`
    internally) and writes no second audit row. Any edit clears the approval,
    so the stored copy is still the one this admin approved. The check runs
    before the `expected_updated_at` comparison on purpose: the approval
    write itself bumps `updated_at`, so a retry from the same screen would
    otherwise get a false 409.
  - A campaign that is not in an editable status gives 409
    `APPROVAL_NOT_ALLOWED`.
- **`POST /admin/notification-campaigns/:id/retract`**: `{ reason: 1..200 }`,
  permission `notification:manage`. Sets
  `retracted_at/retracted_by/retract_reason`. Idempotent and audited. It hides
  the item from member reads at once.
- **Preview** also returns
  `{ inbox_reachable (= audience count), push_reachable, email_reachable }`.
- **Fixes:**
  - `sent_by = requireAdminActor(req).id`. Today the controller reads
    `req.admin?.id`, which is always `undefined`.
  - Set `created_by`/`updated_by`.
  - Store the `auditNotificationCampaignAudience` report on the campaign at
    send time.

### 5.7 Admin — channel usage (S3)

`GET /admin/channel-usage?months=1..12` (default 6). It requires `viewer`
plus `@RequirePermission('inbox:view')` and returns:

```
{ months: [{ month: "2026-09",                          // Asia/Bangkok
  line:      { quota_limit|null, quota_consumed|null, snapshot_at|null,
               inbox_push_sent, reply_ack_sent, inbound },
  messenger: { sent, inbound },
  in_app:    { member_messages, staff_replies, auto_replies, threads_started,
               self_serve_resolved, median_first_response_s|null },
  updates:   { campaigns_sent, items_delivered, push_sent },
  est_line_cost: { amount_satang|null, basis: "est"|"overage_est", missing: string[] } }] }
```

Review fixes (2026-09-27):
- `updates.push_sent` counts `campaign_recipients.push_status ∈ {sent,
  partial}` only. The consumer (S2) writes `push_status` only when a push was
  attempted; `dispatch_status` keeps its transport meaning and is `'in_app'`
  when the feed item was the only delivery (never `'sent'`) and `'sent'` for
  an email. So neither in-app items nor emails read as pushes.
- `median_first_response_s` ends a wait only at a staff reply that was
  **sent** (absent `delivery_state` or `sent`); `pending`/`failed` claims do
  not count. Samples are bucketed by the Bangkok month of the reply, and the
  scan starts 30 days before the window, so a wait that began before the
  window and was answered inside it is measured.
- The route requires `viewer` + `inbox:view`, and the module imports
  `AdminRoleModule` so a custom role holding `inbox:view` resolves (without
  it every custom role was refused).

Counts come from `support_messages` (`delivery_kind` field, S4) and
`campaign_inbox_items`. That collection is read by raw collection name, and a
missing collection counts as 0, so S3 does not depend on S2 at compile time.
`channel_usage_snapshots` is written by a daily `@Cron` at 02:00 ICT, gated by
`CRON_ENABLED` and `CHANNEL_USAGE_SNAPSHOT_ENABLED`. It calls the two LINE
quota GET endpoints with the existing `LINE_MESSAGING_CHANNEL_TOKEN` in the
Authorization header (never logged), with a 5s timeout. On failure it logs the
status code only.

### 5.8 Schema changes (expand-only) and indexes

Every field is optional with a safe default, so existing rows stay valid. Enum
values are only added.

**`support_threads`** (S4):
- Enums:
  - `channel += 'in_app'`
  - `status += 'self_serve'`
  - `linked_how` value `'app_session'` (check whether `linked_how` is an enum
    before adding)
- New fields:
  - `last_message_at`
  - `member_last_read_at`, `staff_last_read_at`
  - `member_last_read_id` (the `_id` tie-break of the member read position;
    null covers the whole millisecond, as rows marked before it read)
  - `last_member_push_at`, `last_auto_ack_at`
  - `closed_at`, `closed_by_admin_id`
  - `resolved_via: 'staff'|'self_serve'|null`
  - `csat: {score, reason, at} | null`
  - `support_blocked_until`
  - `retain_until`
  - `assigned_admin_id` (reserved, unused in v1)

**`support_messages`** (S4):
- `kind` (default `'text'`)
- `system_code`, `system_vars` (ids and enums only)
- `topic`
- `context: { type, ref_id, snapshot: { shop_name, source_status, amount_minor|null, currency|null, occurred_at } }`
  - Money is copied from the source as stored and never recomputed.
- `outcome`
- `attachment_ids[]`
- `sender_display_name`
- `delivery_kind: 'line_push'|'line_reply'|'messenger_send'|'in_app'|null`
- `delivery_state: 'pending'|'sent'|'failed'` (absent = sent)
- `body` stays required: system messages store an en fallback so admin always
  has text. Image-only messages use the fallback `"[image]"` (G9).

**`notification_campaigns`** (S2):
- `category`, `expires_at`
- `retracted_at`, `retracted_by`, `retract_reason`
- `created_by`, `updated_by`, `approved_by`, `approved_at`,
  `approved_content_hash` (review fix: pins the approval to the content)
- `audience_audit` (counts only)
- `copy[locale].cta_label`

**New collections:**

| Collection | Fields | Indexes | Slice |
| --- | --- | --- | --- |
| `campaign_inbox_items` | `user_id, campaign_id, created_at` | unique `(campaign_id, user_id)`; `(user_id, created_at -1, _id -1)` | S2 |
| `campaign_inbox_cursors` | `user_id, read_through_at` | unique `user_id` | S2 |
| `channel_usage_snapshots` | `provider, date (ICT), quota_type, quota_value, total_usage, fetched_at` | unique `(provider, date)` | S3 |
| `support_attachments` | `thread_id, uploader: 'member'\|'staff', key, sha256, width, height, bytes, attached_message_id\|null, redacted_at, created_at` | `(thread_id, created_at)`; `attached_message_id`; TTL-free (sweep deletes) | S15 |

**Index bootstrap (G1, S4).** Add `ensureSupportIndexes()`. It uses the lazy
once-per-process `createIndexes` pattern from
`push-dispatcher.service.ts:398` and runs before the first write in
`storeInbound`, `sendReply` and member writes. It covers:
- `support_threads`:
  - unique `(channel, channel_user_id)`
  - `(last_message_at -1, _id -1)`
  - `(status, last_message_at -1)`
  - `(gogocash_user_id)`
  - `(retain_until, _id)` (the sweep's keyset order, no in-memory sort)
- `support_messages`:
  - unique `(channel, provider_message_id)`
  - `(thread_id, createdAt, _id)`
  - `(channel, direction, createdAt)` for usage counts

`createIndexes` is idempotent. If production already has **duplicate**
`(channel, channel_user_id)` rows, the unique build fails. S0.3 checks for
that first. The bootstrap logs `SUPPORT_INDEX_BUILD_FAILED` with a code only,
and **fails closed for member writes** (503 `SUPPORT_STORAGE_NOT_READY`) while
LINE/Messenger ingest keeps working.

**Backfill (Gate 2, owner-run):** `scripts/migrate-support-thread-last-message-at.ts`
(S4) sets `last_message_at = max(last_inbound_at, last outbound createdAt)`
where it is missing. It supports `--dry-run`, is resumable and idempotent, and
reports counts only. Until it runs, the paged list falls back to
`last_inbound_at` for rows that have no `last_message_at`.

---

## 6. Realtime approach

### 6.1 Member app (S8, S9, S12)

| Surface | Mechanism | Cadence |
| --- | --- | --- |
| `/wallet/support` focused, app active | `GET /support/chat/messages?after=<latest>` | 4s for 60s after a send or an incoming message → 10s → 30s after 5 min idle. Stops when unfocused or backgrounded. |
| Messages segment of `/wallet` shown (`?tab=messages`) | `GET /support/chat` + `GET /notifications/updates/summary` with `If-None-Match` | 30s, only while that segment is selected and the screen is focused |
| Activity bottom-bar tab badge | Same two summaries | On focus, on app resume and on push received. No interval. |
| Activity segment of `/wallet` | Nothing chat-related. It keeps today's transaction queries and does not poll chat. | – |
| Any screen | Push received (foreground listener) → invalidate `["support-chat", scope]` / `["campaign-updates", scope]` | Event |

- Extract `useRefetchOnLiveResume` from `src/quest/questRankResource.ts`
  (module-private today) into `src/hooks/useRefetchOnLiveResume.ts` and reuse
  it.
- Query keys are account-scoped with `resolveMobileSessionAccountScope`. Add
  them to `sessionQueryCacheBridge.ts` `removeQueries` (T13).
- No persisted cache.

### 6.2 Server

- ETags are weak and computed:
  `W/"<thread.updatedAt ms>-<unread>-<last_message_id>"`, and similarly for
  updates.
- `after=` is two indexed range reads (newer than the cursor, and the 2s
  overlap behind it). With no new rows it returns only that overlap, usually
  empty on an idle thread.
- Estimate: 50 members with the thread open at 10s is about 5 req/s of
  indexed reads. This is `est`; measure p95 in S17.

### 6.3 Admin

React Query `refetchInterval`: 15s for the list and 5s for the open thread,
with `refetchIntervalInBackground: false`. Optional admin bell kind
`support_thread_open` (unanswered in_app > 15 min during support hours).

### 6.4 When to add SSE (later, not in this plan)

Add SSE when p95 poll load exceeds 50 req/s, or when a UX need (typing) is
approved. Rules then:
- The token goes in the Authorization header only.
- Maximum lifetime 15 min, with `session_version` re-checked on reconnect.
- One stream per member.
- Polling stays as the fallback.

---

## 7. Free auto-replies and self-serve (S10 API, S12 app)

All of these are in-app, so no LINE message is spent. There is no LLM and
every answer is deterministic.

**Owner decision 2026-09-27 (support languages):** support is English and
Thai only for now, and text only. Every server-written support message (the
in-app ack, status answers, the coupon card, the closed line, the hours label,
the wake push and the LINE reply-ack) is English or Thai; a member in any other
locale, including `vi`, reads English. The copy tables stay keyed by locale
(`support-copy-locale.ts`), so Vietnamese can come back after a native review.
The app's own UI translations (en/th/vi) are not affected.

1. **Instant acknowledgement.**
   - When a member's `text` message moves the thread to `open` and there has
     been no auto-ack for this thread in 12h, the server inserts
     `kind:'auto_reply', system_code:'ack'`.
   - Copy: "Thanks — your message is with our team."
   - When `SUPPORT_HOURS_JSON` is set, it adds the hours ("We reply
     Mon–Fri 09:00–18:00 ICT") or, out of hours, "We're offline now — we'll
     pick this up from {next_open}".
   - It never gives an ETA.
2. **Suggested topics.** On an empty or closed thread the app shows topic
   chips from `SUPPORT_TOPICS`. They come from the contract and are not
   stored until tapped. A tap sends `kind:'topic'`.
3. **Self-serve from real data.**
   - `missing_cashback`: a picker of the member's own claims (existing
     `POST /offer/missing-order`, owner-scoped). A pick sends
     `kind:'context', context:{type:'missing_order', ref_id}`.
   - `withdrawal`: a picker from `GET /withdraw` (owner-scoped;
     `detail/:id` already IDOR-fixed). A pick sends
     `context:{type:'withdrawal'}`.
   - For both: the server checks ownership (`SupportChatContextService`,
     using the existing `MissionOrder` model in the module, plus the withdraw
     model added in S10). A mismatch gives 404. It stores a context snapshot,
     then inserts `auto_reply` `status_answer` with the **source state only**,
     for example "Claim for {shop} on {date}: Pending". There is no inferred
     next step and no promised date. After that come the chips "That
     answers it" (`self_serve_outcome:'helped'` →
     `closed, resolved_via:'self_serve'`) and "I still need help"
     (`need_help` → `open`).
   - `coupon`: a static help card that links to `/faqs` (coupon section) and
     `/coupons`, then the same two chips.
   - `account` / `other`: the ack plus the composer.
4. **Deflection metric:** `self_serve_resolved / threads_started` per month on
   the cost card.

---

## 8. LINE: free surfaces and the `replyToken` quick win

### 8.1 Reply-ack (S5, flag `LINE_REPLY_ACK_ENABLED`, off until Q1)

- `extractLineEvents` also returns `replyToken` in memory only. It is **never
  stored or logged**.
- After `storeInbound` returns `true` (a new message, not a duplicate or
  redelivery), the thread's `last_auto_ack_at` is older than 12h, the flag is
  `1` and the token is present, the service calls
  `replyLineText({channelToken, replyToken, text})` →
  `POST https://api.line.me/v2/bot/message/reply`:
  - 2s timeout
  - failures swallowed and counted (`support_line_ack_failed{status}`)
  - the webhook still returns 200 quickly
- On success it records an outbound `support_messages` row with
  `delivery_kind:'line_reply'`, `provider_message_id:"ack:"+inboundMessageId`
  (idempotent), `sent_by_admin_id:null` and `kind:'auto_reply'`, and sets
  `last_auto_ack_at`. Admins see it in the thread.
- Copy table (en/th only, owner decision 2026-09-27,
  `support-line-auto-ack.ts`): the ack plus hours when configured; a linked
  member in any other locale, including `vi`, gets English, and an unlinked
  sender gets Thai. **No app link until Q3.** After Q3 it adds
  `https://app.gogocash.co/wallet/support?src=line_ack`.
- Human replies stay Push (paid). They almost always come after the ~60s
  token window, and tokens are single-use.

### 8.2 Free steering (O1, ops; after Launch B + Q3)

In LINE OA Manager (owner-run, Gate 2):
- a rich menu tile "Chat in the app" → `https://app.gogocash.co/wallet/support?src=line_rich_menu`
- the greeting message line → `https://app.gogocash.co/wallet/support?src=line_greeting`
- the OA profile button → `https://app.gogocash.co/wallet/support?src=line_profile`

Support steering lands on the thread itself, not the Messages segment, because
the LINE copy promises a chat. The link opens the native app through
associated domains / intent filters, or the web build otherwise (the Mini App
entry is `app.gogocash.co`). `/wallet` is already an auth callback
(`buildProtectedLoginRedirect("/wallet")` in `app/wallet.tsx`); S13 makes sure
`/wallet/support` (with its query) survives the login round trip, so logging
in returns to the thread, and records `entry_point` from `src`. **Never** send
a paid LINE message to advertise the app.

---

## 9. Push copy rules

| Rule | Support reply (S10) | Update (S2) |
| --- | --- | --- |
| Trigger | A staff reply on an `in_app` thread only. Never for auto-replies or system messages. | A campaign that includes `push` |
| Gates | `PUSH_ENABLED=1`, `push_enabled` pref, `isPushRolloutAllowed(user.market)` (D-11), device present | Existing campaign gates (push opt-in; bypasses the rollout lists as documented) |
| Title / body | Generic from a server copy table: en "GoGoCash Support" / "You have a new reply". English and Thai only (owner decision 2026-09-27): th goes through the i18n workflow with native review, and any other locale, including `vi`, gets English. | Campaign copy (≤120 / ≤400), which passes the truthfulness rules below |
| Payload | `data:{tag:'support_reply', path:'/wallet/support'}` | `data:{campaign_id, path}`. When `inbox` is also chosen, `path` is `/wallet/updates?focus=<id>` (`updatesFocusPath` in `campaign-inbox-rules.ts`), so an expired offer lands on the dimmed card, not the destination. |
| Never | Message text, amounts, order ids, shop names, staff names, email | Member-specific data |
| Dedupe / coalesce | `dedupeKey support:reply:<messageId>`. At most 1 per member per 5 min (`last_member_push_at`). | Existing `campaign:<id>:<uid>` |
| Foreground | Suppressed while `/wallet/support` is focused (it refetches instead) | Shown |

**Push-tap rollout note (older app builds).** The app's tap handler
(`apps/app/src/push/PushNotificationBridge.native.tsx` →
`notificationResponsePath` → `safeNotificationPath` in
`src/push/pushLifecycle.ts`) accepts any absolute path that starts with a
single `/` and has no backslash, then calls `router.push(path)`. It does not
check that the route exists. Builds before S9 have **no
`app/+not-found.tsx`**, so a tap on `/wallet/updates` or `/wallet/support`
on such a build that lacks the route renders
expo-router's built-in "Unmatched Route" screen: no crash, and Back returns,
but it is a dead end. Today production builds pin
`EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS="0"` (`apps/app/eas.json`), so only
internal push builds (`production-push-internal`) can receive these pushes.
Rules:
- S9 adds `app/+not-found.tsx` (or an equivalent guard) that redirects unknown
  `/wallet/*` paths to `/wallet?tab=messages`.
- No campaign with `inbox` + `push`, and no support-reply push, targets an
  audience until the minimum app build for that audience carries the routes
  (S8 `/wallet/updates`, S12 `/wallet/support`) or the S9 fallback.
- The API already emits `/wallet/updates?focus=<id>`. `/chat/` is no longer in
  `CAMPAIGN_CTA_PATH_PREFIXES`; `/wallet` already admits both new routes.

**Truthfulness rules for updates**, enforced in S2 (server) and S6 (composer):
- Any number, `%`, `฿`/THB/บาท or "up to" needs a second-admin approval.
- "Up to" is flagged, per `knowledge/cashback/rate-display.md`.
- Promotional updates need `expires_at`.
- A shop CTA lands on the live shop page, so the live rate is what the member
  sees.
- The composer shows a claims checklist.

---

## 10. App UX spec (v2, Gojek pattern)

This follows `knowledge/surfaces/v2-design-system.md`:
- Compose from `src/components/v2/*` and `v2Tokens.ts`.
- Put v2 visuals in v2-only files.
- No colour on money.
- Rationed motion.
- `Link asChild` takes flat styles only.

All measurements come from the Mobbin research. `SEEN` refers to its cited
screens.

**Owner decision 2026-09-27** ("for chat and activity feature please combine
together"): chat and updates live in the **Messages** segment of the v2
Activity tab. There is no `/chat` hub, no Home-header chat icon and no new
bottom-bar tab. Routes:

| Route | Surface | Slice |
| --- | --- | --- |
| `/wallet` | Activity tab, Activity segment (default; today's transaction screen) | existing |
| `/wallet?tab=messages` | Activity tab, Messages segment | S8 |
| `/wallet/updates` (`?focus=<id>`) | "GoGoCash updates" feed (`apps/app/app/wallet/updates.tsx`) | S8 |
| `/wallet/support` (`?context=missing_order:<id>`, `?src=<line_*>`) | Support thread (`apps/app/app/wallet/support.tsx`) | S12 |

### 10.1 Entry points

- **Primary (S9): the Activity bottom-bar tab.** The bar stays Home /
  GoGoLink / Promos / Quest / Activity.
  - Badge = support unread + updates unread, on the Activity tab icon. Danger
    `#CD0D0D` with a 2dp ring in the bar colour; the count shows as `1–9`,
    then `9+`.
  - `accessibilityLabel`: "Activity, 3 unread messages" (plain "Activity" at
    0).
  - Tapping the tab opens `/wallet` on the Activity segment. The Messages
    pill label carries the same count ("Messages 3"), so the member can see
    where the badge comes from.
  - No badge unless `isChatHubEnabled()` and app-chrome `feature.chat` are
    live.
- **Me (S13).** A "Help & chat" `ListRowV2` in the help section of
  `meV2Model.ts` `PLACEMENTS`, above FAQs, opens `/wallet/support`. The menu
  "Help Center" (external `lin.ee/7om5sAr`) points to `/wallet/support` when
  support chat is enabled.
- **Contextual (S13):**
  - Missing-order claim detail and withdrawal detail get a "Need a hand? Chat
    with us" `SurfaceCard` (Gojek helping-hand geometry) with an outline
    primary button. It opens `/wallet/support?context=missing_order:<id>`.
  - `/faqs` gets a "Still need help? Chat with us" footer that opens
    `/wallet/support`.
- **Push tap:** `/wallet/support` or `/wallet/updates?focus=<id>`, going
  through `safeNotificationPath` (see the §9 rollout note for older builds).
- **LINE free surfaces (S13 + O1):** `/wallet/support?src=line_*` (§8.2).

### 10.2 Activity hub `/wallet` — Messages segment (S8)

- `/wallet` keeps its route, auth guard and `CustomerMenuScreen` title
  "Activity". `CustomerActivityV2Screen` gains a top-level `PillTabs` control
  with two segments: **Activity** and **Messages**.
  - **Activity** is today's screen, unchanged. Its existing transaction-type
    `PillTabs` filter (`activity-tabs`) stays inside this segment, below the
    top-level control.
  - **Messages** shows two fixed rows, in this order.
- The selected segment is in the URL: `?tab=messages` selects Messages; any
  other or missing value selects Activity. Switching segments uses router
  `replace`, so Back leaves `/wallet` instead of cycling segments.
- **Messages rows:**
  1. **GoGoCash updates ✓** (pinned first) → `/wallet/updates`.
     - Preview: the latest title.
     - Unread count pill.
     - Hidden when updates are disabled (404 / flag / slot).
  2. **GoGoCash Support** → `/wallet/support`.
     - 40dp logo plate plus a verified tick.
     - Preview: the last message, one line, or when empty "Ask about missing
       cashback, withdrawals or coupons".
     - Time on the right.
     - Unread pill.
     - Hidden when support is disabled (404 / flag / slot).
- **Row spec:**
  - Title 15/600 `inkStrong`; preview 15 regular with ellipsis.
  - Time caption 13 in `#55606B`, not `#7F7F7F`, which is 4.0:1.
  - Hairline `borderSubtle` inset to the text column. Minimum height 72dp.
- **Unread pill:** `primary #00CC99` with `onPrimaryDark #04231B` text
  (8.0:1), 18dp tall, 6dp padding, capped at "99+". It always has a text
  label.
- **States (Messages segment):**
  - loading: 2 `ShimmerBlock` rows
  - error: inline "Couldn't load messages · Try again"; the Activity segment
    is unaffected
  - one side disabled: only the other row shows
- **Flag or slot off** (`isChatHubEnabled()` false or `feature.chat` off, or
  both rows disabled): there is no top-level segment control, `/wallet` is
  exactly today's Activity screen, `?tab=messages` is ignored, and the tab
  shows no badge.

### 10.3 Updates feed `/wallet/updates` (S8)

- A stack route beside `app/wallet.tsx` (like `app/wallet/coupons.tsx`).
  Title "GoGoCash updates"; Back returns to `/wallet?tab=messages`. With the
  flag or slot off it redirects to `/wallet`.
- Read-only, reverse-chronological, with no composer.
- **Card:**
  - `SurfaceCard`, radius 16, `borderSubtle`, 16 gutter.
  - Title 17/700.
  - Body 15/22, at most 6 lines with "Read more".
  - Time caption at the top-right.
  - One full-width 44dp pill CTA in `primary` with `onPrimaryDark` text, with
    the label per locale.
  - A category chip only for `promotional` ("Offer").
  - Images are deferred (v1.1: 2:1, radius 12, admin alt text required).
- **Unread:** `primarySoft` tint plus a dot. Opening the feed calls `read`
  with `through_sent_at` = newest.
- **Expiry:**
  - `StatusChip` "Ends 30 Sep", or "Ends in 5h" when under 24h.
  - Once expired: the card is dimmed, the CTA is replaced by "This offer has
    ended", and the chip reads "Ended".
- `?focus=<id>` scrolls to the card and flashes it once (instant under Reduce
  Motion).
- **Empty:** illustration + "Updates from GoGoCash will appear here" /
  "New shops, cashback boosts and important account news."
- **Error:** full-view "Can't load updates / Try again".

### 10.4 Support thread `/wallet/support` (S12)

- A stack route beside `app/wallet.tsx` (`apps/app/app/wallet/support.tsx`).
  Back returns to `/wallet?tab=messages` (or to the screen that opened it,
  for contextual entries). With the flag or slot off it redirects to
  `/wallet`.
- **Header:**
  - back arrow, 32dp logo avatar, "GoGoCash Support" (17/700)
  - caption 13: the hours line from `support_hours` or nothing
  - no call button
- **Page:** flat `v2Surfaces.page`, no doodle.
- **Bubbles:**
  - Radius 16, no tail, 16 gutter, opposite margin ≥64 (max about 75%).
  - Padding 12/8. Body 15/22.
  - Spacing: 4 within a group, 12 between senders.
  - Outgoing: `primarySoft #D8F8EF` with `inkStrong #1F2421` (13.95:1).
  - Incoming: page surface with a 1dp `borderSubtle`, `inkStrong` text.
  - Timestamp inline at the bottom-right, caption 13 `#55606B` (5.68:1),
    Asia/Bangkok.
- **Date chip:** pill, 22dp, reading "Today" / "Yesterday" / "3 Jul".
- **System lines:** centred caption, no bubble ("Conversation closed", "You're
  chatting about claim #…"). The "Unread messages below" bar follows the LINE
  pattern.
- **Context card:**
  - `SurfaceCard`: 40dp shop logo, shop 15/600, date caption, amount in
    `v2Type.amount` `inkStrong`.
  - `StatusChip` with the source state (Pending / Approved / Rejected / Paid).
  - A "View" link.
  - It is pinned under the header while it is the active context.
- **Delivery states (outgoing).** Each has a screen-reader label.
  - sending: clock glyph
  - sent: ✓
  - seen: "Seen" (D-20)
  - failed: a danger row "Not sent · Tap to retry". An action sheet offers
    Retry (same `client_message_id`) and Delete (local only).
- **Topic chips:** right-aligned, stacked, 36dp, radius 999, `primarySoft`
  background, `inkStrong` 15/600. A picker sheet opens for
  missing_cashback / withdrawal. The "That answers it / I still need help"
  chips follow the answer.
- **Scroll-to-latest:** a 36dp `primary` circle with an arrow and an unread
  count. It auto-scrolls only when the view is already at the bottom.
- **Offline:** a caption banner "You're offline — messages will send when
  you're back". Messages queue as sending; they send in order on reconnect.
- **Loading:** shimmer bubbles. **Hard error:** "Can't load chat / Try again".

### 10.5 Composer (S12)

- **New primitive `ChatComposerV2`** (`src/components/v2/chat/`). It is the
  second v2 text box, next to `SearchPillV2`: amend the "only v2 text box"
  rule in S17 and register the box in `mobile-input-box-parity`.
- Multiline, 1–5 visible lines, placeholder "Type a message…".
- Counter shown from 1800/2000 characters.
- "+" (images, when enabled) on the left.
- Send: a 36dp circle, disabled and grey while empty, `primary` with text.
- Keyboard: RN `KeyboardAvoidingView` (no new dependency). The draft is kept in
  memory only and never written to AsyncStorage (T13).
- Before the first image pick, show: "Never send your ID card, OTP, password or
  full card number."

### 10.6 Attachments (S15, flag off at launch)

- "+" opens a v2 sheet with "Photo library" / "Take photo"
  (`expo-image-picker`, already a dependency, so no native build is needed;
  verify the permission strings in `app.config.js`).
- A full-screen preview on a dark scrim with a caption field. ≤3 images.
- Upload uses `postFormDataWithProgress`, with a per-bubble progress bar,
  failed and retry states.
- The server re-encodes to WebP, stripping EXIF/GPS, and checks the pixel
  limit.
- Picker temp files are deleted after upload.

### 10.7 Dark mode

`v2Surfaces` dark values:
- outgoing `#0D3D32` on `#E8ECEA` text (10.18:1)
- incoming `#1F2522` on `#E8ECEA` (13.09:1)
- timestamps `#9AA3A0` (4.69:1)
- `borderSubtle #242A28`
- flat cards, no shadows

### 10.8 Accessibility

- Every row, bubble and chip is ≥44dp with a combined label: "GoGoCash
  Support, 2:14 PM: {text}, seen".
- A new incoming message is announced politely
  (`AccessibilityInfo.announceForAccessibility`) only when the view is at the
  bottom.
- Dynamic type: bubbles reflow and the max width scales.
- Colour is never the only cue (pills and dots have labels).
- Focus order: header → messages → composer.
- Reduce Motion removes all transitions.

### 10.9 Motion

- A sent bubble appears at once, with a 150ms fade and 8dp rise. No spring.
- Incoming messages fade in.
- The chip tray and topic panel use a height transition, instant under Reduce
  Motion.
- The Messages segment and the feed use `useSessionEntrance` once per
  session. Switching segments is instant (no slide).
- No `spring.bouncy` anywhere in chat.

### 10.10 Privacy on device

- Session replay is deny-by-default
  (`SESSION_REPLAY_ALLOWLIST_PREFIXES` in
  `apps/app/src/analytics/sessionReplayPolicy.ts`). `/wallet` is **not** on
  the allowlist today (wallet surfaces are blocked by omission), so the
  Messages segment, `/wallet/updates` and `/wallet/support` are not recorded.
  They must stay off it: a test asserts `isSessionReplayAllowedPath` is false
  for `/wallet`, `/wallet?tab=messages`, `/wallet/updates` and
  `/wallet/support`. If `/wallet` is ever allowlisted, the Messages segment
  must be masked or replay paused while it is shown. Never draw chat as an
  overlay on `/`.
- Chat data lives in memory only and is cleared on logout
  (`queryClient.clear()`) and on identity churn (the bridge keys).
- Staff text renders only in `<Text>`: no markdown, no WebView. It
  auto-links only `https://*.gogocash.co` and shows the domain.

---

## 11. Admin changes

- **Customer Inbox (S11).**
  - Label map: LINE OA / Messenger / In-app. This replaces the 2-way ternary
    at `CustomerInboxPanel.tsx:104`.
  - `CustomerInboxThread.channel` union in `lib/api.ts:79`.
  - Page copy at `page.tsx:22` (S7): "LINE OA, Facebook Messenger and in-app
    chat".
  - `permissionCatalog` wording.
  - `mockApiCore` fixtures.
  - Filter chips: All / Unanswered / In-app / LINE / Messenger / Self-serve.
  - Polling (D-19). Paged lists with "Load earlier".
  - Rendering of `kind` (system, auto-reply, topic and context cards with a
    link to the user page).
  - Close and Mark read buttons.
  - Send passes a `client_request_id` generated once per compose and reused on
    retry.
  - For `in_app`: the link control is hidden, and the member is shown as "App
    member" with a link to the user page.
  - The Messenger 24h banner stays Messenger-only.
  - Every state is explicit: no silent saves, no generic toasts (see the
    `gogocash-admin` skill).
- **Channel cost card (S7)** at the top of `/customer-inbox`:
  - This month: LINE paid messages (consumed / quota), inbox pushes,
    reply-acks, in-app messages, in-app updates delivered, and the in-app share
    %.
  - A 6-month trend, with the dataviz rules for the chart.
  - "est THB" with the missing-input note.
- **Campaign composer (S6)** in `NotificationCampaignComposer.tsx`:
  - `ChannelMode` (l.51, l.83-97, radios l.512-527) becomes three checkboxes:
    Push / Email / In-app ("GoGoCash updates").
  - When In-app is ticked:
    - category radio (Promotional is disabled with a "Locked — legal review"
      badge until the API reports `promo_updates_enabled`)
    - expiry date-time in ICT
    - per-locale CTA label + path picker limited to the allowlist
    - a live preview of the in-app card
  - Reach per channel from preview. Confirm copy: "In-app posts reach all
    {n} members in the audience — no opt-in needed. Members see them in the
    app under Activity › Messages."
  - Claims checklist. Approve button for a second admin. A Retract action
    with a reason on sent campaigns.

---

## 12. Feature flags (all default OFF)

| Flag | Where | Semantics | Runbook row |
| --- | --- | --- | --- |
| `CAMPAIGN_INBOX_ENABLED` | API | Literal `1`. Off: `send()` with `inbox` returns 503, member updates return 404, and the consumer skips inbox rows (the campaign stays resumable). | S2 |
| `PROMO_UPDATES_ENABLED` | API | Literal `1`. Off: promotional sends return 409. | S2 |
| `CHANNEL_USAGE_SNAPSHOT_ENABLED` | API | Literal `1` plus `CRON_ENABLED`. Off: no LINE quota calls; DB counts still served. | S3 |
| `LINE_REPLY_ACK_ENABLED` | API | Literal `1`. Off: `replyToken` is ignored as today. | S5 |
| `SUPPORT_CHAT_ENABLED` | API | Literal `1`. Off: all `/support/chat/*` return 404, and admin send to `in_app` returns 409 `IN_APP_DISABLED`. Existing threads stay readable in admin. | S10 |
| `SUPPORT_CHAT_ATTACHMENTS_ENABLED` | API | Literal `1`. Off: upload/read return 404 and `attachment_ids` is rejected. | S15 |
| `SUPPORT_RETENTION_SWEEP_ENABLED` | API | Literal `1` plus `CRON_ENABLED`, and `--dry-run` first. | S14 |
| `EXPO_PUBLIC_ENABLE_CHAT_HUB` | App | Fail-closed literal `"1"` helper `isChatHubEnabled()`. Gates the Messages segment of the Activity tab (`/wallet?tab=messages`), the `/wallet/updates` route and the Activity-tab unread badge. Off: `/wallet` is exactly today's Activity screen. The name is kept from the earlier hub design (owner decision 2026-09-27). Pinned `"0"` in `eas.json` production, closedtest and beta, and in `Dockerfile.web*` ARGs. | S8 (+ `gogocash-feature-flags` check) |
| `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT` | App | Same pattern, `isSupportChatEnabled()`. Gates the Support row in the Messages segment, the `/wallet/support` route and the Me / contextual entries. | S12 |
| `feature.chat`, `feature.support_chat` | app-chrome slots | Runtime per-market hide with no rebuild or OTA. `feature.chat` hides the Messages segment and badge; `feature.support_chat` hides the Support row and its entries. | S8 |

`audit/kill-switch-inventory.spec.ts` forces every API flag into
`knowledge/delivery/kill-switches.md`. The same slice that reads a flag adds
its row. Rows are append-only, and the integrator resolves append conflicts
(see §19.0).

---

## 13. Security controls → slices

| Threat | Control | Slice | Proving test |
| --- | --- | --- | --- |
| T1 cross-member read | No id in member routes. Lookup on `channel_user_id=sub` + `gogocash_user_id==sub`. `in_app` threads only. Attachment 404. Updates need a recipient row. Serializer allowlist. | S10, S2, S15 | `support-chat.controller.spec` (a), `support-chat.service.spec` IDOR (b), `campaign-updates.controller.spec` |
| T2 in_app reply sent to Messenger | Exhaustive `switch` + `never` in `SupportChannelRouter`. `in_app` refused until S10, then DB-first with no external call. | S4, S10 | router spec (c): `sendMessengerText`/`pushLineText` never called for `in_app` |
| T3 staff misuse | `@RequirePermission`. `recordAdminRead` (3 new `ADMIN_READ_ACTIONS`; repeat reads coalesced to one row per 5 minutes, owner-pending, see D-12). `append` on send/link/close/mute/redact/retract/approve with ids and lengths only. `AdminScopeService` market scope (unlinked LINE/Messenger threads are HQ-only). Paging. Link allowlist warning. Native send stays refused. | S4, S14, S11 | admin controller spec (i) |
| T4 attachments | Magic bytes, `neutralizeEvidenceImage` + `limitInputPixels ≈40e6` + resize ≤2048, ≤3×5MB via Multer limits, private folder `SUPPORT_CHAT`, key `support/<threadId>/<uuid>.webp`, sha256, ownership-checked endpoint, redact action, separate flag. Never reuse `/admin/stored-media/stream`. | S15 | attachment spec (g) |
| T5 PDPA | `@TermsAccess('essential')` on chat. `retain_until` + sweep (off). `deleteForUser` deletes R2 before rows and covers `in_app` by `channel_user_id` too. Export adds attachment metadata + updates received. Notice update (Q2). | S14 | pdpa specs (j), sweep spec (k) |
| T6 untrue updates | category, expiry, retract, approver ≠ author, `sent_by` fix, CTA allowlist, audience audit stored | S2, S6 | campaign specs (l) |
| T7 flooding | Principal limits + daily cap. 2000-character reject. NFC + control/bidi strip. Mute. Push coalescing. Inbound spike alert. | S10, S14, S17 | validation (e), rate limit (f) |
| T8 push leakage | Generic copy table. `JSON.stringify(payload)` never contains the body. Foreground suppression. | S10, S9 | push payload spec (h) |
| T9 duplicates | Namespaced `client_message_id`. Staff `client_request_id` claim-first. Push dedupe. Idempotent read. Status updated after insert in `storeInbound`. | S4, S10 | idempotency spec (d) |
| T10 XSS | Text nodes only. https allowlist autolink. `<img>` only from our API. Admin CSP proposal (separate issue: `next.config.ts` sets no headers today). | S11, S12 | admin render test with a `<script>` fixture |
| T11 logs/analytics leakage | Log ids, lengths and counts only. Add `message, body, text, preview, caption, file_name, attachment_url, signed_url` to `FORBIDDEN_PII_KEYS` (check existing `path` usage before adding it). | S1, all | `project.test.ts` |
| T12 transport | Authenticated polling. `session_version` checked every request. | S8, S12 | – |
| T13 device residue | Memory-only cache, bridge `removeQueries`, no AsyncStorage drafts | S8, S12 | session-switch test |
| T14 data location | Existing private R2 bucket; no new vendor. Region confirmed in the privacy notice (Q2 pack). | S15, Q2 | – |

---

## 14. PDPA — consent, retention, deletion, export

- **Consent:**
  - Support chat runs under contract (s.24(3), draft notice row 5).
  - Service updates run under contract / legitimate interest (Q2 confirms).
  - Promotional updates are locked until Q2. The build supports an opt-in
    mode: the audience filter adds
    `NotificationPreference.marketing_in_app_enabled === true` when
    `PROMO_UPDATES_CONSENT_MODE=opt_in`, the default.
- **Retention (D-13):**
  - Threads: `retain_until = last activity + 730d`, paused while a linked
    missing-order dispute is open. The sweep deletes R2 objects, then
    messages, then threads. The flag is off, and it needs a dry-run report
    before enabling (Gate 2).
  - `campaign_inbox_items` / cursors: purge 12 months after `created_at`
    (same flag).
- **Deletion (S14):**
  - `deleteForUser` also deletes by `(channel:'in_app', channel_user_id:sub)`.
  - It deletes `support_attachments` objects before rows. If R2 fails, it
    throws so the purge cron retries (existing continue-on-failure pattern at
    `user.service.ts:2261`).
  - It deletes `campaign_inbox_items` + cursors. **Done in the Wave 1
    review fix (2026-09-27)** so `CAMPAIGN_INBOX_ENABLED` can never be turned
    on without it: `CampaignInboxMemberDataService.purgeForUser`, called from
    `UserService.purgeDueAccountDeletions` with the same retry-next-run rule
    (a failure skips the anonymizing write). `CampaignInboxDataModule`
    registers only its own schemas and is imported by `UserModule` and
    `PdpaModule`.
  - `campaign_recipients` stays as campaign evidence. Anonymizing `user_id`
    there is a legal call and is noted in `data-rights.md`.
  - Tripwire: `campaign-inbox-member-data.service.spec.ts` scans
    `notification-campaign/schemas/` and fails when a schema with `user_id`
    has no recorded decision (erased and exported, or retained with a
    reason). This is module-local; a repo-wide member-collection registry
    does not exist yet (G6).
- **Export (S14):** `gatherForUser` adds `kind`, topic/context type (no staff
  ids), attachment metadata and the member's own images as files, plus the
  updates received. **Updates part done in the Wave 1 review fix:** the
  bundle has `campaignUpdates` (`campaignId`, `category`, `title` in the
  member's locale with English fallback, `deliveredAt`) and
  `campaignUpdatesReadState` (`readThroughAt`, `updatedAt`); no operator
  fields. The `pdpa-export.service.spec.ts` HTML summary literal is updated.
- **Staff runbook (S17):** delete unsolicited sensitive data (draft notice
  :102) with the redact action.
- **Pre-existing gap G6:** `notificationdeliveries`, `notificationpreferences`,
  `push_devices` and `campaign_recipients` are not purged or exported. Verify
  in S14 and file a separate issue. This plan does not widen scope to fix them.

---

## 15. Analytics events (no text, URLs or paths)

These are added to `packages/analytics-schema` in S1 and emitted by the app
slices. Timestamps are Bangkok clock (see the `gogocash-posthog` skill).
Consent gating is unchanged.

| Event | Properties |
| --- | --- |
| `chat_hub_opened` (name kept; fires when the Messages segment of the Activity tab is shown) | `entry_point`, `support_unread_band` (0/1/2-5/6+), `updates_unread_band` |
| `support_chat_opened` | `entry_point`, `has_context` |
| `support_message_sent` | `kind`, `length_band` (1-20/21-100/101-500/500+), `has_attachment`, `is_retry` |
| `support_message_failed` | `error_code` |
| `support_topic_selected` | `topic` |
| `support_self_serve_outcome` | `topic`, `outcome` (helped/need_help) |
| `support_csat_submitted` | `score`, `reason_code` |
| `updates_feed_opened` | `entry_point`, `unread_band` |
| `update_viewed` | `campaign_id`, `category` |
| `update_cta_tapped` | `campaign_id`, `category`, `state` (active/expired) |
| `push_received` / `push_opened` (existing; S9 made `push_opened` active and emits it once per tap, `push_received` stays planned with no producer) | `campaign_id?`, `notification_type` (support_reply/campaign/transactional), `hours_since_sent?` (omitted: pushes carry no sent time) |

`entry_point` ∈ `activity_tab, me_row, faqs_footer, missing_order_detail,
withdraw_detail, push, line_rich_menu, line_greeting, line_profile, line_ack,
deep_link, activity_messages` (`CHAT_ENTRY_POINTS` in
`packages/analytics-schema`). Changed with the owner decision of 2026-09-27:
`home_header` became `activity_tab` and the in-hub row value became
`activity_messages`.
- `activity_tab`: the member opened the Messages segment themselves from the
  Activity tab.
- `activity_messages`: a row inside the Messages segment (opening the updates
  feed or the support thread from it).
- `line_*` come from the `?src=` value on `/wallet/support`, mapped by the app
  (never the raw string).

The server-side cost metrics (§16) are logs and metrics, not product
analytics.

---

## 16. Observability — metrics and alerts

Structured logs go through the existing Nest logger (PostHog logs shipping
where enabled). Sentry uses `beforeSend` redaction. Every log carries ids,
counts and codes, never bodies.

| Signal | Emitted by | Alert |
| --- | --- | --- |
| `line.messages_consumed` / `line.quota_limit` (daily snapshot) | S3 | Admin bell `line_quota_high` when consumption >80% of limit |
| `support.outbound{channel, delivery_kind}`, `support.inbound{channel}` | S4 / S10 | In-app inbound > 5x the 7-day hourly median → alert (T7) |
| `support.line_ack{result}` | S5 | Failure rate >20% over 1h → turn the flag off |
| `support.first_response_s{channel}` p50/p90, per month | S3 aggregate | – |
| `support.unanswered_open{channel}` older than 4 support-hours | S11 bell `support_thread_open` | Bell for `inbox:manage` holders |
| `support.wake_push{result}` | S10 | Failure rate >20% over 1h |
| `/support/chat/*` and `/notifications/updates/*` p95 latency, 5xx rate, 304 ratio | existing HTTP logging | 5xx >1% over 15 min |
| `campaign.inbox_items_inserted`, fan-out lag | S2 | Lag > 30 min while `sending` |
| `support.index_bootstrap{result}` | S4 | Any failure |

**Success signals:**
- LINE `quota_consumed` falls month over month once Launch A and C are live.
- In-app share of support conversations rises.
- The self-serve deflection rate is visible.

Targets are set by the owner after the S0 baseline. Proposed: in-app share
≥50% within 60 days of Launch C (`est`, unvalidated).

---

## 17. Rollout and rollback

| Stage | Includes | Turn on | Success signal | Rollback |
| --- | --- | --- | --- | --- |
| 0 Baseline | S0 | – | Baseline table filled | – |
| Dark deploy | S1–S5 API | nothing (all flags off) | Index bootstrap OK; no 5xx; LINE/Messenger unchanged | Revert the deploy (no data written) |
| **Launch A — Updates** | S2, S6, S8, S9 (+ S3/S7 card) | `CAMPAIGN_INBOX_ENABLED=1`; app flag in an internal build → production build (with Q5 push); app-chrome `feature.chat` TH | An internal campaign reaches staff under Activity › Messages; then one TH **service** update; `items_delivered` = audience; OA Manager broadcast count falls | `CAMPAIGN_INBOX_ENABLED=0` (feed 404 → row hidden), retract, `feature.chat` off (Messages segment and badge disappear; `/wallet` is today's Activity screen) |
| LINE ack | S5 | After Q1: `LINE_REPLY_ACK_ENABLED=1` | `line_reply` counts up; quota consumption does **not** rise with the ack | Flag off |
| **Launch B — Support chat** | S10–S14 | `SUPPORT_CHAT_ENABLED=1`; app `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT` internal build; `feature.support_chat` for internal → TH | Staff answer in-app threads from the inbox; median first response visible; no cross-member leak in tests | Flag off (member 404; admin keeps history read-only); `feature.support_chat` off |
| Images | S15 | After security review: `SUPPORT_CHAT_ATTACHMENTS_ENABLED=1` | Uploads neutralized; no EXIF in output | Flag off (existing images keep ownership-checked reads) |
| **Launch C — LINE steering** | S13 links + O1 | After Q3: rich menu / greeting / profile links (owner, Gate 2) | `entry_point=line_*` opens; LINE inbound share falls | Revert the LINE OA Manager settings |
| Retention | S14 sweep | After legal approval: dry-run report → flag | Counts match the dry-run | Flag off (deletions are irreversible — dry-run is the gate) |

**OTA vs native** (`gogocash-ota-vs-native`):
- Chat screens and flags are JS, so they are OTA-capable, and
  `expo-image-picker` is already a native dependency.
- Enabling production push (Q5) needs a native build.

**Push-tap paths and older builds** (details in §9). Push taps open
`/wallet/updates?focus=<id>` and `/wallet/support`. A build without those
routes (and without the S9 `app/+not-found.tsx` fallback) lands on
expo-router's built-in "Unmatched Route" screen, because the tap handler
`router.push`es any safe absolute path. Gate: do not send an `inbox` + `push`
campaign, or turn on support-reply push, for an audience whose minimum app
build lacks the routes or the fallback. Today only internal push builds
receive pushes (production pins `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS="0"`),
so the gate matters from the Q5 production push build onward.

---

## 18. Test plan

- **Unit/spec (API Jest):** the tests in §13. Plus these existing locks, which
  must stay green in the slice that touches the module:
  - `support-inbox.service.spec.ts`, `support-webhook-signature.spec.ts`
  - `body-dto-allowlist.spec.ts` (new class DTOs)
  - `legacy-cron-gate.sweep.spec.ts` (new crons behind `CRON_ENABLED`)
  - `contracts-import-path.sweep.spec.ts`, `mongoose-return-document.sweep.spec.ts`
  - `kill-switch-inventory.spec.ts`
  - `campaign-outbox-consumer.service.spec.ts`,
    `notification-campaign.service.spec.ts`,
    `notification-campaign-admin.controller.spec.ts`,
    `notification-campaign-audience.spec.ts`
  - `notification-activity.contract-parity.spec.ts` (do **not** add campaign
    keys to the Activity catalog)
  - `roles.guard.spec.ts`
  - `pdpa-gather.service.spec.ts`, `pdpa-export.service.spec.ts`
  - `event-emitter-inventory.spec.ts`
- **Contract:**
  - packages/contracts types compile in api, admin and app.
  - API schema enums import `SUPPORT_CHANNELS` and
    `NOTIFICATION_CAMPAIGN_CHANNELS` from contracts (a single source).
  - `analytics-schema` `project.test.ts` / `schema-contract.test.ts`.
- **Render (app Vitest render config):**
  - Activity hub segments (flag off: no segment control; Messages rows and
    states), updates card states (unread/expired/focus), thread bubbles and
    delivery states, topic chips, context card, composer counter, offline
    banner, dark tokens
  - Activity-tab badge count and label ("Activity, 3 unread messages"; none
    at 0 or when the flag/slot is off)
  - `<Text>`-only rendering
- **Model/flow (app Vitest):**
  - `expo-route-files`, `mobile-nav-coverage`, `protected-route-state-parity`
    (new `requiresAuth` routes)
  - `mobile-input-box-parity` (composer)
  - `i18n-screen-copy-coverage`, `frontend-user-flow-parity`
  - session-switch cache clearing
  - session-replay deny for `/wallet`, `/wallet?tab=messages`,
    `/wallet/updates` and `/wallet/support`
  - `?tab=messages` selects the segment; switching segments replaces the URL
  - push tap path (including the `+not-found` fallback for unknown `/wallet/*`)
  - foreground suppression
  - analytics payloads contain no text
- **Admin Vitest:**
  - new `CustomerInboxPanel.test.tsx` (labels, filters, polling,
    `client_request_id` reuse, inert `<script>` fixture, link hidden for
    `in_app`)
  - `NotificationCampaignComposer.test.tsx` (checkboxes, category lock,
    expiry, CTA allowlist, confirm copy)
  - `permissions.test.ts`
- **E2E (main thread only, after merge to a preview lane):**
  - Playwright web: login fixture → `/wallet?tab=messages` → seeded update
    visible (updates row → `/wallet/updates`) → CTA lands on the allowed
    path; `/wallet/support`: send a support message → admin inbox shows it →
    reply → member sees it within one poll.
  - One Android dev-build device pass for push tap + foreground suppression.
    Synthetic accounts only; never show real tokens in evidence (#2818/#2827).

**Focused commands** (the slice lists which files):
- API: `npm test -w gogocash-api -- --testPathPatterns='<pattern>'`
- App: `npm run test -w @gogocash/mobile -- <file>` or
  `npx vitest run --config vitest.render.config.ts <file>` in `apps/app`
- Admin: `npm run test -w gogocash-admin -- <file>`
- Packages: `npm run test -w @gogocash/analytics-schema`

Worktrees need `npm ci` first (memory: sc worktrees).

---

## 19. Sliced task list

### 19.0 Rules for builders

- **Branching.** API, admin and packages slices branch from `main` in their
  own worktree. App slices build on the v2 redesign (Q4, resolved: committed
  on `codex/gogocash2.0` as PR #2843) and branch from it.
- **Integrator-owned shared files.** Only one line is appended per slice, and
  the main thread merges slices one at a time:
  - `apps/api/src/app.module.ts`
  - `packages/contracts/src/index.ts`
  - `knowledge/delivery/kill-switches.md`
  - `apps/app/eas.json` + `Dockerfile.web*` flag pins
  - the i18n catalogs for `apps/app` (per `gogocash-i18n`: en + th + vi
    overlay together)
- **TDD.** Write RED first for executable behaviour and prove it fails for the
  intended reason.
- **Receipts.** Every check in the handoff is PASS/FAIL/SKIPPED with the exact
  command.
- **No production.** No commits without Gate 2, and no production calls. The
  LINE API is only touched through mocked `SupportHttpPost` seams.

### Wave 0 — verify and baseline (no code)

**S0 — Baseline and verification** · owner + read-only agent · size S
- Q1 evidence: plan tier, quota, overage, reply-not-counted confirmation, OA
  Manager broadcast history (3 months), and current OA Manager
  auto-response/greeting settings.
- Read-only production Mongo, owner-authorized, counts and metadata only:
  - `listIndexes` on `support_threads` / `support_messages` (G1)
  - a duplicate check on `(channel, channel_user_id)` and
    `(channel, provider_message_id)`
  - monthly inbound/outbound per channel
- Push readiness: `PUSH_ENABLED`, `PUSH_ENABLED_MARKETS`, the production EAS
  pin (Q5), and current Expo push terms.
- **Accept:** the §0.4 table is filled with metadata only; G1 duplicate status
  is known (0 duplicates, or a dedupe plan is attached).
- **Tests:** none (non-executable).

### Wave 1 — parallel (API + packages; from `main`)

**S1 — Analytics schema for chat** · size S
- **Owns:** `packages/analytics-schema/src/**` (event definitions, `FORBIDDEN_PII_KEYS` additions, tests).
- **Accept:**
  - the §15 events are declared with enum-typed props
  - forbidden keys are stripped
  - `path` is added only if no existing event uses it
- **Tests:** `npm run test -w @gogocash/analytics-schema` (project.test.ts, schema-contract.test.ts, consent.test.ts).

**S2 — API: "GoGoCash updates" campaign channel + member feed** · **COST #1** · size L
- **Owns:**
  - `packages/contracts/src/notification-campaign.ts`
  - `packages/contracts/src/built-in-admin-role-permissions.ts` (`notification:approve`)
  - `apps/api/src/notification-campaign/**`:
    - `campaign-outbox-consumer.service.ts`
    - `notification-campaign.service.ts`
    - `notification-campaign-audience.ts`
    - `notification-campaign-admin.controller.ts`
    - `dto/*`
    - `schemas/notification-campaign.schema.ts`
    - new `schemas/campaign-inbox-item.schema.ts`
    - new `schemas/campaign-inbox-cursor.schema.ts`
    - new `campaign-updates.controller.ts`
    - new `campaign-updates.service.ts`
    - new `campaign-inbox-enabled.ts`
    - `notification-campaign.module.ts` (guards per `NotificationModule` pattern)
    - specs
  - kill-switch rows for `CAMPAIGN_INBOX_ENABLED` / `PROMO_UPDATES_ENABLED` (integrator).
- **Do:**
  - consumer `wantsInbox`; do not park on push-disabled when inbox is wanted
    (l.210)
  - l.374 → `if (!doPush && !doEmail && !doInbox) continue;`
  - after claim, an idempotent upsert of `campaign_inbox_items`
    (lazy `createIndexes`)
  - preview reach counts; category/expiry/CTA validation
  - approve / retract endpoints; `sent_by` fix; `created_by`/`updated_by`;
    audience audit stored at send
  - member endpoints (§5.4) with server-side copy resolution and CTA allowlist
    re-check
  - promotional consent mode filter (§14)
- **Accept:**
  - an `inbox`-only campaign with push disabled still fans out
  - each audience member gets exactly one item, even on a retried batch
  - member A cannot read B's item (404)
  - retracted, cancelled and expired-plus-7d items are hidden
  - `sent_by === requireAdminActor(req).id`
  - a promotional send while the flag is off gives 409
  - claim copy without an approver gives 409
  - self-approval gives 403
  - push/email behaviour is unchanged for existing campaigns
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='notification-campaign|campaign-outbox|campaign-updates|kill-switch-inventory|body-dto-allowlist'`.

**S3 — API: channel usage ledger + LINE quota snapshot** · **COST #5** · size M
- **Owns:**
  - new `apps/api/src/channel-usage/**` (module, service, `@Cron` snapshot,
    `admin-channel-usage.controller.ts`, `line-quota-client.ts` with an
    injectable HTTP seam, schema, specs)
  - one import line in `app.module.ts` (integrator)
  - kill-switch row `CHANNEL_USAGE_SNAPSHOT_ENABLED` (integrator).
- **Accept:**
  - month buckets are Asia/Bangkok
  - counts come from `support_messages` by `delivery_kind`; rows without
    `delivery_kind` (pre-S4) are counted as `line_push` for `line_oa`
    outbound and `messenger_send` for messenger
  - a missing `campaign_inbox_items` collection counts as 0
  - the snapshot is idempotent per `(provider, date)`
  - the token is never in logs (spec asserts logger calls)
  - `est_line_cost` is null with `missing:['overage_price']` when the env is
    unset; overage only (`basis:'overage_est'`) when only the plan fee is
    unset
  - the cron is gated (legacy-cron sweep passes)
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='channel-usage|legacy-cron-gate|kill-switch-inventory'`.

**S4 — API: support-inbox hardening + schema expand (prerequisite)** · size M
- **Owns:**
  - `apps/api/src/support-inbox/**` (schemas, `support-inbox.service.ts`,
    `admin-support-inbox.controller.ts`, `dto/*`, new
    `support-channel-router.ts`, new `support-inbox-indexes.ts`, specs)
  - new `packages/contracts/src/support-chat.ts` + one export line in
    `index.ts` (integrator)
  - new `apps/api/scripts/migrate-support-thread-last-message-at.ts`
- **Do:**
  - §5.8 fields/enums and the index bootstrap (G1)
  - exhaustive router with `line_oa` / `messenger` / `in_app`
    (`in_app` → 409 `IN_APP_DISABLED`) (G2)
  - link guards (G3); `@RequirePermission` (G4)
  - claim-first staff send with `client_request_id` + `delivery_state` +
    `delivery_kind`
  - `last_message_at` maintained on every write
  - paged list/thread behind `paged=1`
  - `storeInbound` status update moved after the message insert (T9)
- **Accept:**
  - existing LINE/Messenger behaviour is unchanged (the existing spec passes
    unmodified except for the new fields)
  - an `in_app` thread can never reach `sendMessengerText`/`pushLineText`
  - linking an `in_app` or already-linked thread gives 409
  - a custom role with `inbox:manage` can send (roles guard)
  - a duplicate `client_request_id` gives one provider call
  - indexes are created once per process
  - a failed index build blocks only the new writes
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='support-inbox|support-webhook|roles.guard|body-dto-allowlist|mongoose-return-document'`.

### Wave 2 — parallel

**S5 — API: LINE `replyToken` auto-ack** · **COST #4** · size S · depends S4
- **Owns:**
  - `support-provider-client.ts` (add `LINE_REPLY_URL`, `replyLineText`)
  - new `support-line-auto-ack.ts` (copy table + gate)
  - the `ingestLineWebhook` / `extractLineEvents` section of
    `support-inbox.service.ts`
  - specs
  - kill-switch row `LINE_REPLY_ACK_ENABLED` (integrator)
- **Accept:**
  - flag off gives no reply call (spec)
  - on a new message the reply is called once, with no call on a duplicate or
    redelivery
  - at most once per 12h per thread
  - a reply failure still returns `{accepted}` and 200
  - the token never persists or logs
  - the outbound row has `delivery_kind:'line_reply'`
  - Push is still used for staff replies
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='support-inbox|support-line-auto-ack|kill-switch-inventory'`.

**S6 — Admin: composer in-app target, approve, retract** · **COST #1** · size M · depends S2 contract
- **Owns:**
  - `apps/admin/src/components/notification/**`
    (`NotificationCampaignComposer.tsx`, `NotificationsHub.tsx`, tests)
  - `apps/admin/src/lib/notificationCampaignApi.ts`
  - `apps/admin/src/app/(admin)/(others-pages)/notifications/**`
  - `apps/admin/src/lib/rbac/permissionCatalog.ts`
    (`notification:approve` entry only)
- **Accept:** all of §11 composer behaviour, with explicit error states for
  each API `code` and no silent saves.
- **Tests:** `npm run test -w gogocash-admin -- src/components/notification/NotificationCampaignComposer.test.tsx src/lib/rbac/permissions.test.ts`.

**S7 — Admin: channel cost card** · **COST #5** · size S · depends S3 contract
- **Owns:**
  - `apps/admin/src/app/(admin)/(others-pages)/customer-inbox/page.tsx`
    (card mount + copy l.22)
  - new `apps/admin/src/components/customer-inbox/ChannelUsageCard.tsx` + test
  - new `apps/admin/src/lib/channelUsageApi.ts`
  - the channel-usage mock route in `apps/admin/src/lib/mockApiCore.ts`
    (S11 touches it later, in Wave 3)
- **Accept:**
  - loading, empty, error and partial (no snapshot) states
  - the "est" label
  - the chart follows the dataviz rules (accessible, light/dark)
  - no THB when the price is missing
- **Tests:** `npm run test -w gogocash-admin -- src/components/customer-inbox/ChannelUsageCard.test.tsx`.

**S8 — App: Activity hub Messages segment + Updates feed** · **COST #1** · size L · depends S2 contract (Q4 resolved)
- Rewritten for the owner decision of 2026-09-27 ("for chat and activity
  feature please combine together"). No `app/chat/*` routes.
- **Owns:**
  - new `apps/app/app/wallet/updates.tsx` (beside `app/wallet.tsx`, like
    `app/wallet/coupons.tsx`)
  - `apps/app/src/screens/v2/activity/CustomerActivityV2Screen.tsx` (the
    top-level Activity | Messages `PillTabs` control and `?tab=messages`
    handling only; the transaction-type filter and list stay as they are)
  - new `apps/app/src/screens/v2/activity/messages/{ActivityMessagesSegmentV2,UpdatesFeedScreenV2,UpdateCardV2,activityMessagesModel}.tsx|ts`
  - new `apps/app/src/chat/{campaignUpdatesResource,supportChatSummaryResource,chatQueryKeys}.ts`
  - new `apps/app/src/hooks/useRefetchOnLiveResume.ts`, plus its import site
    in `src/quest/questRankResource.ts`
  - `src/navigation/routes.ts` (`wallet-updates` and `wallet-support`
    entries, `requiresAuth: true`; `/wallet` itself is unchanged)
  - `src/config/featureFlags.ts` (`isChatHubEnabled`, `isSupportChatEnabled`)
  - `src/account/sessionQueryCacheBridge.ts`
  - `packages/contracts/src/app-chrome.ts` (slots)
  - flag pins (integrator)
  - i18n keys (integrator)
  - tests
- **Accept:**
  - §10.2/10.3 states render; the Activity segment is unchanged
  - flag or slot off: no segment control, `?tab=messages` ignored,
    `/wallet/updates` redirects to `/wallet`
  - `?tab=messages` selects Messages; switching segments replaces the URL
  - routes are registered and protected
  - the feed marks read
  - `?focus=` works
  - `/wallet`, `/wallet?tab=messages` and `/wallet/updates` are not recorded
    by session replay
  - the cache is cleared on identity churn
- **Tests:** `npx vitest run --config vitest.config.ts src/__tests__/{expo-route-files,mobile-nav-coverage,protected-route-state-parity,i18n-screen-copy-coverage,sessionReplayPolicy,activity-v2-model,activity-messages-model,campaign-updates-resource}.test.ts` and `npx vitest run --config vitest.render.config.ts src/__tests__/{activity-v2-screen,activity-messages-v2,updates-feed-v2}.render.test.tsx` (`activity-messages-model`, `campaign-updates-resource`, `activity-messages-v2` and `updates-feed-v2` are new files named here).

### Wave 2b — after S8

**S9 — App: Activity tab unread badge + push integration** · **COST #1** · size M · depends S8
- There is **no Home-header chat icon**: `HomeV2Header.tsx` is not touched
  (owner decision 2026-09-27).
- **Owns:**
  - the v2 bottom-bar Activity item rendering (the builder confirms the file
    before editing, e.g. `apps/app/src/components/CustomerMobileBottomNav.tsx`;
    the bar items come from `src/navigation/customerShellVariant.ts`, which
    does not change)
  - new `apps/app/src/components/v2/ActivityTabBadgeV2.tsx`
  - new `apps/app/app/+not-found.tsx` (or an equivalent guard) that redirects
    unknown `/wallet/*` paths to `/wallet?tab=messages` (§9 rollout note)
  - `apps/app/src/push/PushNotificationBridge.native.tsx` (foreground
    received listener → invalidate; `push_opened` emit)
  - `apps/app/src/push/expoNotificationsAdapter.ts` (suppress while
    `/wallet/support` is focused)
  - `apps/app/src/push/pushLifecycle.ts` (only if a helper is needed)
  - tests
- **Accept:**
  - the Activity tab badge shows support + updates unread (`1–9`, `9+`) with
    the label "Activity, N unread messages"
  - no badge at 0 or when the flag or slot is off
  - a push received in the foreground invalidates chat queries
  - a tap routes via `safeNotificationPath`; `/wallet/updates?focus=<id>` and
    `/wallet/support` open their screens, and an unknown `/wallet/*` path
    lands on `/wallet?tab=messages` instead of "Unmatched Route"
  - `push_opened` carries `campaign_id`/type only
- **Tests:** `npx vitest run --config vitest.render.config.ts src/__tests__/bottom-nav-host.render.test.tsx src/__tests__/activity-tab-badge-v2.render.test.tsx` and `npx vitest run --config vitest.config.ts src/__tests__/push-clients.test.ts src/__tests__/push-notifications-flag.test.ts src/__tests__/expo-route-files.test.ts` (`activity-tab-badge-v2` is a new file named here).

**Launch A gate:** S1, S2, S3, S4, S6, S7, S8 and S9 are merged, with main-thread
gates green, plus Q5 (for full reach). Q4 is resolved.

### Wave 3 — parallel

**S10 — API: in-app support chat core + free auto-replies + self-serve** · **COST #2** · size L · depends S4, S5
- **Owns:**
  - new files in `apps/api/src/support-inbox/`:
    - `support-chat.controller.ts`
    - `support-chat.service.ts`
    - `support-chat-serializer.ts`
    - `support-chat-context.service.ts`
    - `support-auto-reply.ts`
    - `support-wake-push.ts` (copy table + gate)
    - `support-chat-enabled.ts`
    - `dto/support-chat-*.dto.ts`
  - `support-channel-router.ts` (the `in_app` case)
  - `support-inbox.service.ts` (the close/read admin methods and the
    `getOrCreateMemberThread` hook)
  - `admin-support-inbox.controller.ts` (close, read routes)
  - `support-inbox.module.ts` (imports `NotificationModule`, withdraw schema,
    Firebase/Terms guards)
  - `apps/api/src/notification/notification.module.ts` (export
    `NotificationPreferenceService` only)
  - `packages/contracts/src/support-chat.ts` (member types)
  - kill-switch row `SUPPORT_CHAT_ENABLED` (integrator)
- **Accept:**
  - §5.3 in full
  - member B gets 404 for anything of A's
  - a LINE thread linked to the member is never returned
  - replay returns 200 with the same message
  - a key reused with a different payload gives 409
  - 2001 characters gives 400; control/bidi characters are stripped
  - 429 limits
  - a staff reply to `in_app` makes no external call and sends one coalesced,
    text-free push (the payload spec asserts the body is absent)
  - an auto-ack once per 12h, with hours only when configured
  - a context not owned gives 404
  - the status answer uses the source status only
  - `helped` → closed / `self_serve`; `need_help` → open
  - the module has no circular import
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='support-chat|support-inbox|support-auto-reply|support-wake-push|notification.module|body-dto-allowlist|kill-switch-inventory'`.

**S11 — Admin: in-app channel in Customer Inbox** · **COST #2** · size M · depends S4 (API), builds against the S10 contract
- **Owns:**
  - `apps/admin/src/components/customer-inbox/CustomerInboxPanel.tsx` (+ new
    subcomponents in that folder, excluding `ChannelUsageCard`)
  - `apps/admin/src/lib/api.ts` (customer-inbox types/clients, l.79,
    l.1448-1500)
  - `apps/admin/src/lib/mockApiCore.ts` (customer-inbox fixtures)
  - `apps/admin/src/lib/rbac/permissionCatalog.ts` (inbox wording)
  - new `CustomerInboxPanel.test.tsx`
- **Accept:** everything in the §11 Customer Inbox list; the admin tests in
  §18.
- **Tests:** `npm run test -w gogocash-admin -- src/components/customer-inbox/CustomerInboxPanel.test.tsx src/lib/rbac/permissions.test.ts`.

**S12 — App: support thread, composer, topics, self-serve pickers** · **COST #2** · size L · depends S8, builds against the S10 contract
- **Owns:**
  - new `apps/app/app/wallet/support.tsx` (beside `app/wallet.tsx`)
  - new `apps/app/src/screens/v2/activity/support/**` (thread screen, pickers,
    model)
  - new `apps/app/src/components/v2/chat/**` (`MessageBubbleV2`,
    `ChatComposerV2`, `DateChipV2`, `ContextCardV2`, `TopicChipsV2`,
    `SystemLineV2`, `ScrollToLatestV2`)
  - new `apps/app/src/chat/supportChatResource.ts` (polling ladder,
    optimistic send with `client_message_id`, retry queue, read cursor)
  - the `mobile-input-box-parity` registration
  - i18n keys (integrator)
  - tests
- **Accept:**
  - everything in §10.4/10.5 and §10.7–10.10
  - the Support row in the Messages segment opens `/wallet/support`; flag or
    slot off redirects `/wallet/support` to `/wallet`
  - `/wallet/support` is not recorded by session replay
  - polling stops when unfocused
  - retry reuses the key
  - an offline queue sends in order
  - the analytics payload has no text
  - the draft is not persisted
- **Tests:** `npx vitest run --config vitest.config.ts src/__tests__/{mobile-input-box-parity,support-chat-resource,support-thread-model}.test.ts` and `npx vitest run --config vitest.render.config.ts src/__tests__/support-thread-v2.render.test.tsx`.

### Wave 4

**S13 — App: contextual entries + LINE landing** · **COST #3** · size M · depends S12
- **Owns:**
  - `apps/app/src/screens/v2/me/meV2Model.ts` (Help & chat row →
    `/wallet/support`)
  - the missing-order detail screen file(s) and the withdraw detail screen
    file(s) (the builder confirms paths via `routes.ts` before editing)
  - `apps/app/app/faqs.tsx` or its screen (footer → `/wallet/support`)
  - `src/design/webDesignParity.ts:3902` (Help Center target
    `/wallet/support`, when enabled)
  - `src/auth/routeGuard.ts` (only if `/wallet/support` or
    `/wallet?tab=messages` needs an explicit callback allowance beyond the
    registry; `/wallet` is already a callback)
  - the `?src=` → `entry_point` mapping on `/wallet/support` and
    `/wallet?tab=messages`
  - tests
- **Accept:**
  - entries show only when enabled
  - a context deep link (`/wallet/support?context=missing_order:<id>`)
    attaches the card after the ownership-checked POST
  - a logged-out `/wallet/support?src=line_rich_menu` returns to
    `/wallet/support` after login, and the event carries
    `entry_point=line_rich_menu`
  - no raw `src` values beyond the enum reach analytics
- **Tests:** `npx vitest run --config vitest.config.ts src/__tests__/{me-v2-model,frontend-user-flow-parity,deep-link-replay}.test.ts` (+ render tests for the touched screens).

**S14 — API: PDPA, retention, admin audit and scope** · size M · depends S10
- **Owns:**
  - `support-inbox.service.ts` (`gatherForUser`, `deleteForUser`, list/get
    scope)
  - `admin-support-inbox.controller.ts` (`recordAdminRead`, mute)
  - new `support-retention.service.ts` (sweep, dry-run)
  - `apps/api/src/admin/activity/admin-activity-read.ts` (3 actions)
  - `apps/api/src/pdpa/pdpa-gather.service.ts` + the export summary literal
  - the campaign inbox deletion hook: `apps/api/src/user/user.service.ts`
    purge call site only
  - specs
  - kill-switch row `SUPPORT_RETENTION_SWEEP_ENABLED` (integrator)
- **Accept:** everything in §14; the admin scope 404; reads audited with
  subject ids; mute blocks member send with 403 `SUPPORT_CHAT_PAUSED`.
- **Tests:** `npm test -w gogocash-api -- --testPathPatterns='support-inbox|support-retention|pdpa-gather|pdpa-export|admin-activity|legacy-cron-gate|kill-switch-inventory'`.

**Launch B gate:** S10–S14 are merged, the main-thread e2e passes, staff are
briefed (runbook in S17), and `SUPPORT_HOURS_JSON` is set or intentionally
unset.

### Wave 5 — after Launch B (optional for v1 launch)

**S15 — Images (flag off)** · size L · depends S14
- **Owns:**
  - API: new `support-attachments.service.ts` / controller routes / schema
  - `media/media-folders.config.ts` (`SUPPORT_CHAT` private)
  - `media/image-optimizer.service.ts` (`limitInputPixels` + resize, which
    also fixes the missing-order path)
  - redact route
  - admin thumbnail component
  - app picker/preview/upload in `src/components/v2/chat/attachments/**`
- **Accept:** everything in T4; the attachment tests in §18 (g).
- **Tests:** `--testPathPatterns='support-attachments|image-optimizer|missing-order-evidence|media'` plus admin and app render tests for the new files.

**S16 — Close + CSAT** · size S · depends S10–S12
- **Owns:** the API `csat` route and prompt insert, the admin CSAT display,
  and the app `CsatCardV2`.
- **Accept:** once per closure, skippable, stored as score and reason code.
- **Tests:** support-chat spec + render test.

**S17 — Knowledge, runbook, observability wiring** · integrator · size S · continuous, final
- **Owns:**
  - `knowledge/product/customer-inbox.md` (in_app channel; reply token ≈60s
    per LINE docs)
  - new `knowledge/product/in-app-chat.md`
  - `knowledge/surfaces/v2-design-system.md` (composer as the second v2 text
    box)
  - `knowledge/compliance/data-rights.md`
  - `knowledge/compliance/phase-1-channels.md` (only to record the Q3
    outcome)
  - `knowledge/delivery/kill-switches.md` rows
  - a staff runbook section (answering in-app, redaction, mute)
  - `knowledge/log.md`
- **Accept:** every flag is in the runbook, and there is no fiction: rows
  land only with the code that reads them.
- **Tests:** `--testPathPatterns='kill-switch-inventory'`.

**O1 — LINE free-surface steering (ops, owner, Gate 2)** · **COST #3** · after Launch B + Q3
- Rich menu tile, greeting line and OA profile button, pointing to the §8.2
  URLs. Optionally the app link in the reply-ack copy.
- **Accept:** `entry_point=line_*` events arrive; LINE inbound share trends
  down on the cost card.

### Dependency summary

```
S0 ─┐
S1 ─┼─(Wave 1, parallel)────────────────────────────────┐
S2 ─┼──> S6 (admin composer)                            │
    └──> S8 (Activity Messages segment + feed) ──> S9 (Activity badge + push) ── Launch A
S3 ────> S7 (admin cost card)                           │
S4 ────> S5 (LINE ack) ──> S10 (API chat) ──> S14 ──> S15, S16
     └─────────────────> S11 (admin inbox, vs S10 contract)
S8 ───────────────────> S12 (app thread, vs S10 contract) ──> S13 ── Launch B ── O1 (Launch C)
S17 continuous (integrator)
```

---

## 20. Residual risks

- **Reach.** Without production push (Q5), updates don't reach members who
  don't open the app. LINE broadcasts to those friends would still be the
  only channel. Track this on the cost card before retiring any LINE
  broadcast.
- **Policy.** The reply-ack and rich-menu changes depend on Q1/Q3. The plan
  never sends paid LINE messages to steer users.
- **Staff access.** There is no admin MFA, and viewer keeps inbox access (D-12).
  Mitigated by audit and scope. Recommend the MFA project before broad
  in-app launch.
- **v2 dependency.** App slices build on the v2 redesign (PR #2843, Q4
  resolved). They should branch after it merges, or rebase onto it, to avoid
  conflicts in `CustomerActivityV2Screen.tsx` and the bottom bar.
- **Existing gaps outside scope:** G6 purge/export for notification
  collections, the admin CSP, and `/admin/stored-media/stream` read audit.
  File them separately in the house issue style.
- **Rolling 24h member cap (200) is count-then-insert.** A parallel burst of
  service-level sends can overshoot it; over HTTP the 10/min per-member
  limiter bounds the overshoot to about that budget. A strict fix needs an
  atomic per-thread counter. Left as is (stress run 2026-09-28).
- **Withdrawal picker gets 10 items, not 20** (outside chat):
  `withdraw.controller.ts` `findAll` binds `@Param()` instead of `@Query()`,
  so `page`/`limit`/`search` are ignored and the API default of 10 applies.
  Fix: bind `@Query()` for `GetWithdrawTransactionsDTO`, then pass
  `?limit=20` from the picker.

## Sources

- LINE Messaging API pricing — https://developers.line.biz/en/docs/messaging-api/pricing/
- LINE Send messages (reply token, message counting) — https://developers.line.biz/en/docs/messaging-api/sending-messages/
- LINE Messaging API reference — https://developers.line.biz/en/reference/messaging-api/
- Mobbin evidence — `.superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gojek-reference/chat/sources.json`
