# NumberedSteps

The numbered steps of a flow, in ProgressSteps' look: numbered sections down a page, or the steps of a flow in one row above it.

## When to use

- `down`: a page that walks the admin through numbered steps, each with its content: Refresh from partner (page 22), Bulk attach Impact links (43).
- `across`: a flow shown one step at a time, with its steps on top: Create quest (59), Create brand.

Not for:

- Where one claim stands. Use ProgressSteps (the five fixed claim steps).
- A list row. Use StatusPill.

## What you provide

- `steps`: in order, each with `title`, an optional `sub` (one caption fact), `state` (`done`, `current` or `todo`) and, for `down`, its `content`.
- `label`: the list's accessible name ("Refresh from partner, steps").
- `direction`: `down` (the default) or `across`.

## Anatomy and sizes

- Dots and connectors are ProgressSteps': a 24px dot with a tick once done or the step's number, and a 2px connector that is `accent` only between two done steps.
- `down`: the 24px dot column, a 12px gap, then the title (`card-title`, a level-2 heading), the sub line (`caption`, `ink-faint`), and the step's content 12px under it; 32px between steps.
- `across`: one row. Each step is its dot, its title (`body`) and sub line, then a connector that fills the space to the next step.

## States

- Done: a tick on `accent`. Current: an `accent` ring, a bold title, and `aria-current="step"`. Not yet: a `line-strong` ring and the title in `ink-muted`.

## Keyboard and screen readers

- An ordered list named by `label`. Each title says its state in words: "(done)", "(current step)", "(not yet)".
- The steps are not links or buttons: the page moves between them (Back and Next, or each part's Edit).

## Do / Don't

- Do keep step titles short and unique.
- Don't make the dots or titles clickable.

## Source

- `apps/admin/src/redesign/ui/ProgressSteps.tsx` (`NumberedSteps`, below the unchanged ProgressSteps) and its test.
- Pages 22 (#4207) and 43 (#4231): "3 numbered steps" on one page. Page 59 (#4249): "the 4 steps on top".
