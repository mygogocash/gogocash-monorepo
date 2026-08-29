# GoGoQuest: two quests in one month — proposal and build blueprint

> **Status: NOT APPROVED.** Proposed 2026-08-28, declined at CEO review. Parked with the design
> finished and the backend work specified. **Nothing has been built.** Read
> [If this is revived](#if-this-is-revived) before acting on anything below.
>
> Visual version (the three-screen flow, drawn with real banner artwork):
> <https://claude.ai/code/artifact/049f331f-2916-4555-9f11-975f5382fc1e>
>
> Backend ticket already filed:
> [#2138](https://github.com/mygogocash/gogocash-monorepo/issues/2138) — its priority no longer
> reflects reality, see [If this is revived](#if-this-is-revived).

---

## Context

GoGoQuest today is a single monthly quest that rewards spending. This proposed running a **second
quest in the same month**, ranked by friends invited, so that the same competitive mechanic that
drives spend also drives acquisition.

- **Top Spend** — ranked by points. A friend's sign-up is worth 50 points.
- **Most Friends** — ranked by people. A friend's sign-up is worth 1.

Everyone is entered in both automatically; there is no opt-in.

---

# Part one — the proposal

## The ask

Approve building a second simultaneous quest — Most Friends — alongside Top Spend.

It reuses the quest machinery, the prize machinery and the quest page that already exist. There is
no new scoreboard to invent and no new prize system. It needs one change to a rule that currently
allows only one quest at a time, one new field so each quest can explain itself, and one new screen.

## What a customer does

Three taps. Two of the three screens already exist.

1. **Taps Quest** in the bottom nav bar — already there, nothing moves for anyone.
2. **Sees both races** — a chooser with one card per live quest. This is the only new screen, and
   it is skipped entirely when a single quest is running: the tab opens straight into it, exactly
   as today.
3. **Enters a race** — the quest page we already ship (How to score / Task / Leaderboard). It now
   knows which quest it is showing.

## Why a second quest, and not a bigger referral bonus

| | |
|---|---|
| **The gap** | Top Spend rewards volume from existing customers. It does nothing to bring new ones in. Referral exists, but it is a quiet flat bonus with no reason to act this week rather than next. |
| **The mechanism** | A flat bonus pays the same on the last day of the month as the first. A race with a visible board and a closing date does not. |
| **The compounding bit** | One sign-up scores twice — 1 person in the referral race, 50 points in the spend race. The two quests feed each other rather than competing for attention. |

## What it costs to build

**Already there — nothing to build**

- Prize table per quest (place → amount in baht), already sent to the app.
- Per-quest ranking — scoring a board for one named quest already works.
- Dates, the signed-in customer's place, and per-quest banner art in Thai and English.

**To build**

- **Behind the scenes:** let the system hold two live quests. It assumes one in three places.
- **Admin:** a short description per quest, Thai and English.
- **In the app:** the two-card chooser screen.

**Deliberately avoided**

- *No new scoreboard.* The referral quest scores 1 point per friend, so the ordinary points board
  already **is** the friend count. Condition: that quest carries no other scoring task.
- *No new prize system.* Prizes are already set per place. The card sums them.

## What could go wrong

### 1. Overlapping quests are blocked on purpose — the money risk

The system refuses to publish two quests on the same dates, and the payout run quarantines them if
it finds them. The reason written into the code: overlapping windows make **referral reward
attribution ambiguous** — it cannot tell which quest a sign-up belongs to, so it stops rather than
pay the wrong person. The proposed second quest is a referral quest, i.e. exactly the case that
guard was built to refuse.

**Why it is still safe:** that guard applies only to the older reward model. The newer one stamps
every award with the quest it came from, so the ambiguity does not exist. Unblock only the newer
model, leave the old path untouched, and run a payout dry-run over the pair before either quest
goes live.

### 2. "Total prize" is bigger than any winner gets

฿3,000 is the pool across all places. Someone reading it as first prize will be disappointed at the
finish. Either the card or the quest page has to say how it splits. **Unresolved.**

### 3. The card wants artwork made for its shape

The card banner is Facebook cover ratio (851×315). Existing quest art is 16:9 and loses a third of
its height in that frame. Future quests would need art briefed at cover ratio with the important
part kept central.

## Decisions taken at review

| Question | Outcome |
|---|---|
| "Join" or "Play" on the card button | **Play.** Everyone is auto-entered, so "Join" promised a step that does not exist. Our own banner already says คลิ๊กเพื่อเล่น. |
| Prize on the card, or only in the banner | Keep the row. The second banner carries no number, so removing it would make the two cards inconsistent. Brief future banners without the figure. |
| Commit to cover-ratio artwork | Recommended yes, and add it to the quest brief template. **Not confirmed.** |

---

# Part two — the blueprint

## Locked decisions — do not reopen

Each of these closed a real fork during design.

1. **Two cards, then the quest page.** Rejected: two leaderboards stacked on one page. A finished
   board sitting above a live one has nowhere to put "ended", and quest dates will not always line up.
2. **The chooser appears only when two or more quests are live.** One quest opens straight into
   itself, exactly as today. GoGoQuest is normally a single monthly quest, so the cards are the
   exception, not the new normal.
3. **One point per friend — no new scoring type.** The referral quest must carry no other scoring
   task. Top Spend keeps 50 points per sign-up; the same event scoring differently in two quests is
   intended.
4. **Lift the overlap block for the newer reward model only.** Old-model quests stay blocked.
5. **The card leads with quest information; rank is secondary.** Banner, total prize, intro, month
   track, then your place quiet at the bottom.
6. **Everyone is in both quests automatically.** No opt-in, no join step, no switching rules.
7. **Card follows the brand-card language** (`apps/app/src/components/BrandCard.tsx`) — cover art
   with a floating pill, label-left / value-right rows, the prize in the green slot where the
   cashback rate normally sits. Button is a 32pt pill inside a 44pt tap target, per
   `docs/UI_DESIGN_SYSTEM.md`.

## Settled facts from the code

Verified in this repository on 2026-08-28, not assumed. These are what make the estimate small.

| | Fact |
|---|---|
| **Free** | The prize table (place → amount, THB) is already in the public quest field list, so the app can total it itself. |
| **Free** | Per-quest ranking already exists — awards are stamped with the quest id and can be summed per quest. |
| **Free** | Start/end dates, the customer's own rank, and per-quest Thai/English banner art all reach the app today. |
| **Must change** | Publishing rejects overlapping windows (`assertNoPublishedOverlap`). |
| **Must change** | The "open quest" read returns exactly one quest, newest start date first (`getQuestOpen`). |
| **Must change** | The public leaderboard resolves one quest per date range (`findPublishedQuestCoveringRange`). |
| **Must add** | A per-quest description, Thai and English, with an admin box. No such field exists anywhere. |
| **Must add** | The quest `name` — it exists on the quest but is not in the public field list. |

## Build order

Each slice leaves the product working. Nothing customer-visible ships until the last two.

1. **Unblock overlap for the newer reward model.** Old-model overlap still fails exactly as now.
2. **Serve the list of live quests.** Keep the existing single-quest read so older app versions work.
3. **Scope boards by quest** — leaderboard and my-rank take a quest id rather than a date range.
4. **Intro field and quest name** — new description field with its admin box; name added to the
   public field list.
5. **The quest page learns which quest it is** — same screen, same tabs, now takes a quest id.
6. **The chooser screen** — two cards, skipped when only one quest is live. Built last, seen first.

### The gate

**Nothing customer-facing starts until slice 1 passes a payout reconciliation dry-run over two
overlapping quests.** Slice 1 relaxes a guard that protects payout correctness. If the dry-run
raises anything, the plan stops there — the design is worthless if the prizes cannot be paid out
cleanly. Everything after slice 1 is ordinary work.

## Where to look

- `apps/api/src/point/point.service.ts` — `getQuestOpen`, `findPublishedQuestCoveringRange`
- `apps/api/src/point/quest-revision.service.ts` — `assertNoPublishedOverlap`
- `apps/api/src/point/quest-task-v2-leaderboard.ts` — the per-quest ranking that already exists
- `apps/api/src/tasks/legacy-reward-reconciliation.ts` — the `overlapping_quest_windows` quarantine
- `apps/api/src/point/quest-public-fields.ts` — what the app receives
- `apps/api/src/point/schemas/quest.schema.ts` — quest fields, including `name` and `rewards`
- `apps/app/src/screens/CustomerQuestScreen.tsx` — the quest page
- `apps/app/src/components/BrandCard.tsx` — the card language the chooser card follows

## Still open

- **How the total prize splits between places.** Needs a line on the card or the quest page.
- **The prize figure for Most Friends.** ฿8,000 in the proposal is a placeholder; the real number is
  a commercial decision.
- **Cover-ratio artwork as a standing rule** for every future quest brief.

---

## If this is revived

1. **Re-verify the settled facts.** They were true on 2026-08-28. The quest area is actively worked
   on — confirm the three single-quest assumptions and the reward-model scoping still hold before
   quoting any of this.
2. **Check [#2138](https://github.com/mygogocash/gogocash-monorepo/issues/2138).** It was filed at
   **p0** on the assumption this was going ahead. Since the proposal was declined, that priority is
   wrong — it should be re-prioritised or closed, and reopened with this document if the feature
   comes back.
3. **The design is finished** and does not need redoing. The card, the flow and the states are all
   drawn in the artifact linked at the top.
4. **The banner artwork** used in the mock-ups is Facebook cover ratio (851×315). At the time of
   writing it lived outside the repository, in marketing assets rather than `apps/app/assets/`.

## Related

- `docs/UI_DESIGN_SYSTEM.md` — the 44pt tap target rule and the locked control shapes
- `docs/quest-task-click-analytics-plan.md` — the other live GoGoQuest plan
- `docs/legacy-quest-reward-reconciliation.md` — background on the payout guard this proposal touches
