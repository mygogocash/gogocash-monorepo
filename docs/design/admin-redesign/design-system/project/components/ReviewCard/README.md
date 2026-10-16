# ReviewCard

Green summary card for one reward in the "Ready to give" list, so the admin can check it before the list is given.

## When to use

- In the "Ready to give" list on Rewards and compensation. Each reviewed reward adds one card, in the order they were added.
- To show one reward the admin has checked and can still remove before giving.

Not for:

- Rewards already given. Those are rows in the history table.
- Editing a reward. The card has no edit control. Remove it and review the reward again.
- Giving the list. The action row sits under the cards (see TickConfirm).

## What you provide

- `cols`: two columns. Column 1 rows are Member, Payout, Amount and Paid date. Column 2 rows are Given by and Reason.
- Member: `user` (username, bold), `id` (user ID, mono) and `country`. Example: "somchai.p · 66f1c2a9e4b07d3a1c5e8f20 · Thailand (TH)".
- Payout: `type`, plus `reference` when there is one. Example: "Giveaway · Campaign LINE-1014".
- Amount: `amount` in THB, bold. Example: "30.00 THB".
- Paid date: `date`, plus `time` when there is one, and a pill. The pill is "Scheduled" when the paid date and time are after now, otherwise "Now".
- Given by: the signed-in admin. Example: "admin.ad (you)".
- Reason: `reason`.
- `removeLabel`: the remove button name. Example: "Remove somchai.p from the list".
- `remove`: takes this card out of the list.

## Anatomy and sizes

Card
- Grid with two columns, `minmax(0, 3fr)` and `minmax(0, 2fr)`, 32px column gap, no row gap.
- Fill `accent-tint`, 1px `accent-tint-line` border, `radius-xl` (12px).
- Padding 12px on the top and bottom, 16px on the left, 52px on the right. The right padding leaves room for the remove button.
- Cards stack with a 10px gap.

Rows
- Grid: 96px label column and a flexible value column, 12px gap, 32px minimum height.
- Label: `ink-muted`, 6px top padding.
- Value: parts separated by a muted `·`, 6px gap, wrapping. Padding-top 6px.
- Username: `body-strong`. User ID: `id-body` (mono). Other text: `body`.
- Amount: `body-strong`.
- Member row: the username, the user ID and the country are each kept whole. Each `·` stays at the end of the part before it, so a wrapped line never starts with a dot. At 900px the country wraps to a second line.

Pills
- `caption-strong`, padding 2px 8px, `radius-pill`.
- Scheduled: `info` text on `info-soft`.
- Now: `ink-muted` text on `subtle`.

Remove button
- 32 × 32 px, `radius-md` (8px), transparent, `ink-muted` icon at 16px with a 2px stroke. Placed 10px from the top and right edges.

## States

- Scheduled: the paid date is after now. The pill reads "Scheduled".
- Now: the paid date is now or earlier, or there is no date. The pill reads "Now".
- Focus: the remove button uses the standard 2px focus ring.

## Do / Don't

- Do show the paid date on one line as `dd/mm/yyyy · hh:mm`.
- Do say the paid state in words with the pill: "Scheduled" or "Now".
- Do show the user ID in mono (`id-body`) on the member line.
- Don't add an edit or give button to the card. Giving happens under the list.
- Don't use another tint for review cards. They use accent-tint, like the other confirmations.

## Source

- `parts/blocks_d.html` `isBatch` card markup (lines 433 to 457). The card grid is at line 436, the rows at lines 439 to 451, and the remove button at line 454.
- `parts/R.html` card builder (lines 243 to 268): `part()`, `line()`, the pill constants, and `cards`.
- The approved row has no copy button on the user ID, and this card matches it.
