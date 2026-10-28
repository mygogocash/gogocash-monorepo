# UnsavedBar

A dark bar at the bottom of the page while there are unsaved changes, with the count, Discard, and a save that says what it writes and for which country.

## When to use

- A page that edits several values and saves them together: top brands, rails, banners for one country.

Not for:

- A section with its own Edit and Save (the Fee structure sections).
- A single change confirmed in a dialog. Use ConfirmDialog.

## What you provide

- `changes`: how many values differ from the saved ones. 0 draws nothing.
- `saveWhat`: what the save writes, after "Save": "top brands" reads "Save top brands for Thailand".
- `country`: the country the save writes to. Leave it out for a setting with no country ("Save the menu order").
- `onSave`; `saving` turns both buttons off and the save reads "Saving…".
- `onDiscard`: the page puts every value back to the saved one.

## Anatomy and sizes

- Place it as the last child of the page's content column. It sticks 16px above the bottom of the window while the page scrolls.
- Bar: `ink` fill, `radius-xl`, padding 12px 16px, gap 12px, wraps on narrow screens.
- Count: `body` 500 in `on-accent`, "1 unsaved change", "3 unsaved changes".
- Buttons, 36px: Discard (secondary), then the save (primary).

## States

- No changes: no bar.
- Changes: the bar with the count.
- Saving: both buttons off, the save reads "Saving…".
- Saved: the page clears the changes, the bar goes, and a Toast says "Saved".

## Keyboard and screen readers

- A region named "Unsaved changes". It opens nothing, so Escape does nothing here.

## Do / Don't

- Do name the country on the save when the page edits one country.
- Do put back the saved values on Discard; the page owns them.
- Don't show the bar with 0 changes.

## Source

- `apps/admin/src/redesign/ui/UnsavedBar.tsx` and its test.
- Ticket #4351 (the dark bar with Discard and "Save ... for <country>").
