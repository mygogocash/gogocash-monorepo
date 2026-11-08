# A part keyed per opening overlaps its leaving copy: give each opening its own ids and refs, and let nested presences follow

- Lesson: When a kit part leaves through `KitPresence` and is keyed per opening, derive its `aria-labelledby` ids from the opening (`${useId()}-${opening}`), hold any ref shared across openings through a callback ref that clears only its own node, and keep `propagate` on `KitPresence` so a dialog inside a leaving panel is let go with it.
- Why: In review round 1 of PR #5748 a reopened DetailPanel was named by the leaving panel's title (both had the same id), the leaving panel's unmount cleared the ref of the new one so a record switch stopped moving focus, and without `propagate` a ConfirmDialog with its own presence inside a closing panel stays live and keeps Tab and Escape.
- Source: #5709 (M2), review round 1 of PR #5748 (M1, L3)
