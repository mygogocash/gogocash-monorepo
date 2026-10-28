# ConfirmDialog

A modal question before a step that changes what members see or what money does: the consequence, an optional reason saved to Platform activity, an optional "I checked" tick, Cancel, and a button that names the result.

## When to use

- Before a step that switches something off, removes it, or moves money.
- When Platform activity must record why (a reason) or the admin must confirm a check (a tick).

Not for:

- A step that records an action and can never be unticked. Use TickConfirm.
- A plain save. Use the section's own Save, or the UnsavedBar.

## What you provide

- `open`, `onCancel` (Cancel or Escape; the page closes the dialog), `onConfirm(reason)` (the trimmed reason, "" without a reason field).
- `title`: the question in sentence case, "Switch off Shopee TH?".
- `consequence`: one sentence on what happens, "Members stop seeing Shopee TH until it is switched on again."
- `confirmLabel`: the result, "Switch off Shopee TH". Never "OK", "Yes" or "Confirm".
- `tone`: `danger` for a step that stops, removes or takes money; `primary` otherwise (default).
- `reason`: `{ required, label? }`. The field reads "Reason" (or `label`), "(optional)" when not required, with the helper "Saved to Platform activity". The page sends the reason with the action; the server writes it to Platform activity.
- `check`: the "I checked ..." sentence beside a tick box.
- `busy`: the action is running. Every control is off and Escape does nothing.
- `error`: the server's refusal, shown as it came.

## Anatomy and sizes

- Scrim: `ink` at 55% over the whole window, the dialog centred, 16px from the edges.
- Dialog: up to 520px wide, `surface`, `radius-2xl`, `shadow-dialog`.
- Head: padding 16px 24px over a `line` hairline; the question in `card-title` bold.
- Body: padding 16px 24px, gap 12px: the consequence in `body` `ink`, the reason field (FormField textarea), the tick row (18px box, `body` sentence), the refusal in `body` `danger`.
- Foot: padding 16px 24px under a `line` hairline, buttons right aligned 8px apart: Cancel (secondary), then the result button (primary or danger), 36px.

## States

- Open: focus on the reason field, else the tick, else Cancel.
- Reason required and empty, or tick not ticked: the result button is off.
- Busy: all controls off.
- Refused: the server's words in red above the buttons; the admin can change the reason and try again.
- Every opening starts with an empty reason and an unticked box.

## Keyboard and screen readers

- A modal dialog named by its question and described by the consequence.
- Tab and Shift+Tab stay inside. Escape cancels. Closing returns focus to the control that opened it.
- Clicking the dimmed page does nothing, so a typed reason is never lost by a stray click.

## Do / Don't

- Do name the result on the button, with the object: "Switch off Shopee TH".
- Do say the consequence once, in the body.
- Don't add a close icon; Cancel and Escape close it.
- Don't reword the server's refusal.

## Source

- `apps/admin/src/redesign/ui/ConfirmDialog.tsx` and its test.
- The modal look follows `apps/admin/src/redesign/ui/ProofPhoto.tsx` (scrim and dialog) and Brands' dialog in `apps/admin/src/redesign/brands/parts.tsx` (520px).
