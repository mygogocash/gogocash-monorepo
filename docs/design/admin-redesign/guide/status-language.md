# Status language

A status pill always says its state in words, so colour is never the only signal. Pills are `caption-strong` text with 2px × 8px padding and `radius-pill`. Use only the pairs below. Each row gives the colours the approved pages draw. Where two approved pages draw the same pill differently, the row names both, and `issue-drafts/handoff/ds.md` lists the question for the founder. A line under a pill, in `caption` and `ink-faint`, adds the one fact the admin needs. Leave it out when there is nothing to add.

## Missing conversions (Page 5, the reference)

| Pill | Colours | Line under it | Meaning |
|---|---|---|---|
| New | `info` on `info-soft` | none | The member filed the claim. Nobody has sent it to the partner yet. |
| Tracking | `ink-muted` on `subtle` | none | The partner had already tracked this order before the claim. Nothing to send. The claim follows that conversion. |
| Submitted | `ink-muted` on `subtle` | the submit date, e.g. 13/10/2026 | An admin filed it in the partner's Missing Conversion Tool. Waiting for the partner. |
| Approved | `accent-strong` on `accent-soft` | Not paid yet | The partner approved its conversion but has not paid GoGoCash. The member cannot withdraw yet. |
| Paid | `accent-strong` on `accent-soft` | none | The partner paid GoGoCash. The member can withdraw. |
| Rejected | `danger-strong` on `danger-soft` | the partner's reason | The partner declined. Closed. |

Tracking notes are plain `caption` text under the order ID, never pills. "*Shop Now link failed" means our link failed when the member tapped it. "*No tracking found" means no Shop Now tap before the purchase.

Page 3's missing-claim rows on the MemberC board still show the older amber New and blue Submitted pills. Build them with this table, not the board.

## Withdraw (Pages 1–2)

| Pill | Colours | Meaning |
|---|---|---|
| Pending | `warning` on `warning-soft` on Page 2. Page 1 draws it white, with `ink-muted` text and a 1px `line` border (open question in #3507 (`issue-drafts/handoff/ds.md`)). | Waiting for an admin to approve, reject or ask. |
| Needs review | `warning` on `warning-soft`, with a 1px `notice-line` border. On Page 1 the warning icon sits in its own table column, not in the pill. | Pending, and something needs a look (new payout account, phone not verified). |
| Awaiting details | `info` on `info-soft` (Page 2 draws `#2457C5` on `#EAF0FB`). | The admin asked the member to fix their details. Shows "Expires in N days" under it. |
| Expired | `ink-muted` text on `#EEF1EF` (Page 2 panel, proposed with #3473; `subtle` is `#F4F6F5`). | The member didn't update their bank details within 15 days. The full amount, fee included, went back to the balance. |
| Approved | `accent-strong` on `accent-soft` | The admin approved and attached the payment slip. |
| Paid | `accent-strong` on `accent-soft` | The payout reached the member (crypto marked paid). |
| Rejected | Pages 2–3 draw `#C2410C` on `#FDEDE6` (`danger` on an off-token fill). Page 5 draws `danger-strong` on `danger-soft`. Open question in #3507 (`issue-drafts/handoff/ds.md`). | The admin rejected with a reason. |
| Returned | `ink` on `line` on Page 2. Page 3's withdrawal rows draw `info` (`#2457C5` on `#EAF0FB`). Open question in #3507 (`issue-drafts/handoff/ds.md`). | The bank sent the transfer back. The full amount, fee included, went back to the balance. |
| Verified / Unverified | `accent-strong` on `accent-soft` / `warning` on `warning-soft` on Page 1. Page 3's contact rows draw Unverified in `ink-muted` on `subtle`. | The member's identity check, next to their name in the queue. |

## Rewards and compensation (Page 4)

| Pill | Colours | Meaning |
|---|---|---|
| Prize | `gold` on `gold-soft` | Quest ranks and contests. |
| Giveaway | `accent-strong` on `accent-soft` | Campaigns and live events. |
| Compensation | `violet` on `violet-soft` | Making up for a problem GoGoCash caused. |
| Scheduled | `info` on `info-soft` | The paid date and time is later than now. Shown under the amount in tables. |
| Now | `ink-muted` on `subtle` | Paid when the admin gives it. Shown on the Paid date line of each green review card. |
| Freeze | `danger-strong` on `danger-soft` | The member's wallet is frozen, so it can't receive rewards. Shown with the Member ID check. |

Giveaway is the one reward type drawn in a state colour (`accent-strong`). The board draws it that way, so builds keep it.

## Member profile (Page 3)

| Pill | Colours | Meaning |
|---|---|---|
| GoGoPass Plus | `plus` on `plus-soft` | Membership. |
| Gold tier | `gold` on `gold-soft` | The credit tier beside the credit score. Tiers: Bronze 0–200, Silver 201–500, Gold 501–800, Platinum 801–1000. |
| Frozen / Unfrozen | Frozen: `#C2410C` on `#FDEDE6`, as on Page 2. Unfrozen: `accent-strong` on `accent-soft`. | Wallet freeze log entries. |
| Partner source (Involve, Optimise…) | `ink-muted` on `subtle` | Where a conversion came from. |
| Admin and role ("Admin · krit.s") | `ink-muted` on `subtle` | Who gave a reward or made a change. Role word first, then the person's name (D4 / #4348); never the raw API rank alone. |

## Conversion types and referrals (Page 3)

| Pill | Colours | Meaning |
|---|---|---|
| Affiliate, Missing claim | `ink-muted` on `subtle` | How a conversion was earned. |
| GoGoQuest | `info` on `info-soft` (the board draws `#2457C5` on `#EAF0FB`). Open question in #3507 (`issue-drafts/handoff/ds.md`). | A quest reward. |
| Referral | `plus` on `plus-soft`. Open question in #3507 (`issue-drafts/handoff/ds.md`). | An invite reward. |
| Pending | `warning` on `warning-soft` | The conversion is not approved yet. |
| Approved | `accent-strong` on `accent-soft` | The conversion is approved. |
| Done | `accent-strong` on `accent-soft` | The invited friend created their account. The date is on the line under the pill. |
| Default | `accent-strong` on `accent-soft` | The default payout account. |
| Active | `accent-strong` on `accent-soft` | A membership or subscription that is running. |
| Can withdraw | `accent-strong` on `accent-soft` | Money the member can withdraw now. |
| Monthly | `ink-muted` on `subtle` | The billing period of a membership. |
| From the last tap | `ink-muted` on `subtle` | Where a claim's partner came from, in the claim panel. |
| Undone | `ink-muted` on `subtle` | An invite change that was undone. |

## Brands (Page 6)

Approved on 23 October 2026 (#3513). The owner's 22 October changes replace the draft: Paused replaces "Hidden by partner", and a program that can't go live is Inactive with its reason on the line under the pill, so "Cashback not allowed" and "Rejected" are no longer pills of their own here.

| Pill | Colours | Line under it | Meaning |
|---|---|---|---|
| Live | `accent-strong` on `accent-soft` | none | The partner approved GoGoCash and allows cashback, and the program is switched on. A brand is Live while it has a live program. |
| Inactive | `ink-muted` on `subtle` | the reason: "Switched off", "Cashback not allowed", "Not approved by the partner"; on a brand row, "No live program" | Members don't see it. |
| Waiting for review | `info` on `info-soft` | "Applied dd/mm/yyyy" when the date is known | GoGoCash applied and the partner has not answered yet. |
| Paused | `warning` on `warning-soft` | "Since dd/mm/yyyy" when the date is known | The partner stopped promoting the program. |
| Not chosen yet | `warning` on `warning-soft` | "Pick one of N programs" | The brand has two or more live programs in this country and none is the main link yet. With no live program the Main link cell shows "—" and "No live program" instead. |
| Main link | `ink` fill with `on-accent` text (a dark tag, not a soft pair) | none | The program whose rate members see for the brand in that country. |
| Top brand | `gold` on `gold-soft` | none | A category tag under the brand's name, never a state. |
