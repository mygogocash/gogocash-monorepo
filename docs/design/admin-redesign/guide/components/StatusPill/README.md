# StatusPill

A status pill names one state in words, with an optional caption line under it that gives the one fact the admin needs.

## When to use

Use a status pill for the state of one record: in a list row, in a side-panel header, or in a detail block. It also marks reward types (Prize, Giveaway, Compensation) and the Verified or Unverified check next to a member's name.

Coloured category pills (gold, violet, plus) are only for reward types and membership. Neutral pills (ink-muted on subtle) also label a partner source or an admin and role.

Do not use it for:

- A tracking note. Write it as plain `caption` text under the order ID.
- A count. Put the label and the number on one line instead, for example "32 claims · 7 to send". The one exception is "Could not check N of M" on the Platform dashboard's Needs you today heading (`unknown` tone, below): the UX audit of 7 Nov 2026 (item 2) asked for it as a pill, so a source that did not answer reads as a warning and never as "Nothing to do".
- A coloured category other than a reward type or membership.

## What you provide

- `pill`: the state in words, in sentence case, for example "Needs review".
- `bg` and `fg`: one token pair from `status-language.md`, for example `info-soft` and `info`.
- `sub` (optional): one caption line under the pill. Submitted shows the submit date. Approved shows "Not paid yet". Rejected shows the partner's reason. Awaiting details shows "Expires in N days", for example "Expires in 14 days".
- In the kit, `status` takes a word `statusTones.ts` registers (`STATUS_TONES`), and the word brings its one tone. Each word has exactly one tone. A word it does not register, such as a partner source or a person ("Admin · krit.s", from `personRoleLabel`), takes `label` and `tone` instead.
- `unknown` (#5705): a state the page could not read, in the warning pair (`warning` on `warning-soft`). Its one use is "Could not check N of M" on Needs you today, passed as `label` and `tone`; it is in `status-language.md` under "Could not check".
- The words the v2 pages add (#4350): Showing, Starts later, Ended, Needs a picture, Switched off, Live, Draft, Archived, Running, Not final, Locked, Prizes sent, Free trial, Payment failed, Waiting for approval, Waiting for payment, Waiting, Following, Muted, Blocked and Incomplete. Each word's tone follows its boards (option A, 10 Nov 2026), and its pair is in `status-language.md` under "Kit words for the v2 pages".

## Anatomy and sizes

- Pill: `caption-strong` text (12/16, weight 500), padding 2px 8px, `radius-pill`. The pill is 20px tall, or 22px for Needs review with its border.
- Fill and text come from one token pair.
- Needs review adds a 1px `notice-line` border, as on Page 1. The other pills in this card have no border. The Page 1 table also shows a separate 18px warning icon in its own column. That icon is not part of the pill, and this card does not include it.
- Sub line: `caption` (12/16) in `ink-faint`, 2px (`space-2`) under the pill in table cells. Leave it out when there is nothing to add. The Page 2 withdraw rows put 4px (`space-4`) under the pill; owner to align the two.
- Page 2 withdraw pills also carry a 6px dot in the pill's text colour, before the words. This card leaves the dot out (owner decision).
- Pills in a row: 8px apart (`space-8`), wrapping onto the next line.

## States

- The pill is static. The source has no hover, pressed or disabled look for pills.
- With or without a sub line.

## Do / Don't

- Do name the state in words. Colour supports the words and never replaces them.
- Do use only the pairs in `status-language.md`. Add a new pair there before using it.
- Do pass `status` for a registered word, so it keeps its one tone on every page.
- Do keep the sub line to one fact, in `caption`.
- Don't use the state colours (`info`, `accent-strong`, `warning`, `danger`) for categories. Giveaway is the one reward type the boards draw in a state colour: `accent-strong` on `accent-soft`, as listed in `status-language.md`. Page 3 also draws the GoGoQuest conversion type in `info`, which is an open question in #3507 (`issue-drafts/handoff/ds.md`).
- Don't turn a tracking note into a pill.

## Source

- `parts/M.html` STAGE (the Page 5 pill pairs) and `statusCell()` (the sub lines).
- `parts/common.js` LOOK (the pill pairs) and `P()` (a pill with a sub line).
- `project/Main.dc.html` LOOK.review (the Needs review colours and 1px `notice-line` border, Page 1).
- `project/Option2.dc.html` (the 6px dot before the pill label, Page 2).
- `design-system/project/status-language.md` (every pair, sub line and meaning, including Withdraw and Rewards and compensation).
- `apps/admin/src/redesign/ui/statusTones.ts` (every registered word and its tone; the #3961 picks for the #3507 questions, kept by D4 (a), #4348).
