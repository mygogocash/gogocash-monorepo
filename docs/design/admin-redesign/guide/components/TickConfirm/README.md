# TickConfirm

Tick box that confirms one step. A tick that records an action is one-way, and the record line replaces it. A tick that only unlocks a final button (Give N rewards) can be unticked until that button is pressed.

## When to use

- A step that records an action or unlocks a final button. For example, the admin filed a claim in the partner's tool (one-way: it records the action), or checked a list before rewards are given (it can be unticked until Give is pressed).
- In a claim panel, under "The action". In a list, as the footer row under the cards.

Not for:

- A reversible choice or a setting. Use a form field.
- A confirmation that writes no record. Use a plain button.
- The partner's answer. The partner decides, so the admin does not tick for it.

## What you provide

Standalone box (claim panel)

- `checkText`: the sentence beside the box. It says what the tick confirms and what it does. Example: "I filed this order in Involve Asia's Missing Conversion Tool."
- `checked`: false until the admin ticks. The record line replaces the box once the claim is submitted.
- `toggleCheck`: marks the claim as submitted. It has no untick path.
- `sent`: the admin and the time, for example `ploy.k` and `13/10/2026 · 10:20`. The record line reads "Submitted by ploy.k · 13/10/2026 · 10:20".

List footer (Give rewards)

- `checkText`: the tick sentence, with the count. Example: "I checked both members, amounts and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here."
- `checked` and `toggleCheck`: the tick state for the list. It can be unticked until `giveBtn` is pressed, and it resets when the list changes.
- `clearList`: the Clear list action. Always enabled.
- `giveBtn`: the action label, from the count. Example: "Give 2 rewards".
- `giveDisabled`, `giveBg`, `giveCursor`, `givePick`: the Give button state and action.

## Anatomy and sizes

Standalone box
- Box: `accent-tint` fill, 1px `accent-tint-line` border, `radius-xl` (12px), padding 14px 16px, column gap 12px.
- Row: flex, gap 10px, top aligned. Checkbox 18 × 18 px with `accent-color: accent` and a 1px top margin.
- Sentence: `body` (14/20), `ink`.

Record line
- 1px `accent-tint-line` border, `radius-lg` (10px), padding 10px 14px, `accent-tint` fill, `accent-strong` text.
- Text: `body` (14/20). The date and time sit on one line as `dd/mm/yyyy · hh:mm`.

List footer
- Row: wraps, gap 8px 12px, centred, padding-top 2px.
- Tick label: flex 1 1 360px, gap 10px. Checkbox 18 × 18 px. Sentence in `body`, `ink`.
- Clear list: 36px high (`control-height`), padding 0 16px, 1px `line` border, `radius-md` (8px), `surface-raised` fill, `ink` text, `label` (500).
- Give N rewards: 36px high (`control-height`), padding 0 16px, `radius-md` (8px), `label` (500), `on-accent` text. Enabled: `accent` fill and border, pointer cursor. Disabled: `ink-disabled` fill and border, not-allowed cursor.

## States

- Not ticked: the box shows the sentence and nothing else.
- Ticked (standalone box): the box is replaced by the record line. There is no untick.
- List footer, not ticked: Give is disabled.
- List footer, ticked: Give is enabled. Clear list is enabled in both states.
- List footer, unticked again: Give is disabled. The tick also resets when the list changes. Pressing Give is final.

## Do / Don't

- Do say the effect in the sentence: "Each reward goes into its member's wallet on its paid date, and this can't be undone here."
- Do show the record line after the tick, with only who did it and when.
- Don't add an untick control or an undo link to the standalone box.
- Don't repeat the tick sentence in a notice above the box.
- Don't colour the Give button until the box is ticked.

## Source

- `parts/blocks_d.html` `isTickAction` (line 413) for the standalone box. The list footer is in the `isBatch` block (line 433).
- `parts/M.html` `submit()` (line 205) marks the claim submitted. The record line is the `isBanner` built at line 380.
- `parts/R.html` ready block, `mk('isBatch', …)`, for the list footer.
