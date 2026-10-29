# ProgressSteps

Progress steps show where one claim stands, in five fixed steps from the member filing it to the member being able to withdraw.

## When to use

Use it as the first block of a claim's side panel, so the admin sees the next step before the details. Use it for any record that moves through the same five steps.

Do not use it for:

- A list row. Use StatusPill with a caption line instead.
- Steps that differ from claim to claim. The five titles are fixed.
- The numbered steps of a flow the admin walks through (pages 22, 43, 59, Create brand). Use NumberedSteps, in the same file.

## What you provide

- `steps`: exactly five items, in this order: Member filed the claim, Partner has the order, Partner approved the order, Partner paid GoGoCash, Member can withdraw.
- Each item has `title` (the fixed title), `sub` (one caption line: a date and time, who submitted it, the partner's answer, or what comes next) and `state`: `done`, `current` (the next step), `failed` or `todo` (shown as "not yet").
- The page sets the state. The component draws the dot, the ring, the connector, the mark and the words for screen readers.

## Anatomy and sizes

- List: 1px `line` border, `radius-xl` (12px), padding 14px 16px 2px.
- Dot: 24px circle with a 12px bold mark: ✓, ✕ or the step number.
  - Done: `accent` fill, `on-accent` mark, no ring.
  - Current: `surface` fill, 2px `accent` ring, number in `accent`.
  - Failed: `danger-soft` fill, 2px `danger-strong` ring, ✕ in `danger-strong`.
  - Not yet: `surface` fill, 2px `line-strong` ring, number in `ink-faint`.
- Connector: 2px wide, at least 10px tall, between two dots. `accent` when the steps on both sides are done, otherwise `line`. None under step 5.
- Title: `label` (14/20, weight 500) in `ink`. The current and failed titles are bold (`body-strong`). Not yet titles are in `ink-muted`.
- Sub line: `caption` (12/16) in `ink-faint`, 2px under the title (`space-2`). 14px of space below each step.
- Columns: a 24px dot column, 12px gap (`space-12`), then the text column.
- Width: this card shows four lists side by side, about 205px each. In the side panel the list takes the full width.
- Equal height: lists in one row stretch to the tallest, so their bottom edges line up.

## States

- Done: the step has happened.
- Current: the next step, the one the admin acts on or the partner has to answer.
- Failed: the claim was rejected at this step. Later steps stay not yet.
- Not yet: the step has not happened and is not next.

## Do / Don't

- Do show all five steps on every claim, so the next step is always visible.
- Do keep each sub line to one fact.
- Don't mark steps 3 to 5 from the admin's side. They move only with the partner's conversion.
- Don't repeat the steps in a notice or banner under them.

## Source

- `parts/blocks_d.html` isSteps (markup, sizes and colours).
- `parts/M.html` STEP_TITLES and steps() (the states, the sub lines and the titles).
