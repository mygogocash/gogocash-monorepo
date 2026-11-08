# ConfirmDialog

A modal question before a step that changes what members see or stops or removes something: the consequence, an optional reason saved to Platform activity, an optional "I checked" tick, Cancel, and a button that names the result.

## When to use

- Before a step that switches something off or removes it.
- When Platform activity must record why (a reason) or the admin must confirm a check (a tick).

Not for:

- A step that records an action and can never be unticked. Use TickConfirm.
- A step that moves money (a payout, a withdrawal, a fee). Its inline tick box unlocks the button on the page. `page-patterns.md` ("Ticks that confirm an action") and `Button/README.md` say not to add a separate confirm dialog.
- A plain save. Use the section's own Save, or the UnsavedBar.

## What you provide

- `open`, `onCancel` (Cancel or Escape; the page closes the dialog), `onConfirm(reason)` (the trimmed reason, "" without a reason field).
- `title`: the question in sentence case, "Switch off Shopee TH?".
- `consequence`: one sentence on what happens, "Members stop seeing Shopee TH until it is switched on again."
- `confirmLabel`: the result, "Switch off Shopee TH". Never "OK", "Yes" or "Confirm".
- `tone`: `danger` for a step that stops or removes something; `primary` otherwise (default).
- `reason`: `{ required, label? }`. The field reads "Reason" (or `label`), "(optional)" when not required, with the helper "Saved to Platform activity". The page sends the reason with the action; the server writes it to Platform activity.
- `check`: the "I checked ..." sentence beside a tick box.
- `busy`: the action is running. Every control is off, focus rests on the dialog, and Escape does nothing.
- `error`: the server's refusal, shown as it came.

## Anatomy and sizes

- Scrim: `ink` at 55% over the whole window, the dialog centred, 16px from the edges. It is drawn at the body through a portal, so a transformed page column (`PageTransition`) cannot pull it down.
- Dialog: up to 520px wide and no taller than the window less 32px; `surface`, `radius-2xl`, `shadow-dialog`. It scrolls inside itself, so the title and the buttons stay reachable at 200% zoom.
- Head: padding 16px 24px over a `line` hairline; the question in `card-title` bold.
- Body: padding 16px 24px, gap 12px: the consequence in `body` `ink`, the reason field (FormField textarea), the tick row (18px box, `body` sentence), the refusal in `body` `danger`.
- Foot: padding 16px 24px under a `line` hairline, buttons right aligned 8px apart: Cancel (secondary), then the result button (primary or danger), 36px.

## States

- Open: focus on the reason field, else the tick, else Cancel.
- Reason required and empty, or tick not ticked: the result button is off.
- Busy: all controls off; focus rests on the dialog, so Tab cannot leave it.
- Refused: the server's words in red above the buttons; the admin can change the reason and try again.
- Every opening starts with an empty reason and an unticked box, even one made while the last is still leaving.
- Motion (#5709 M2; see the Motion card): in the frame it opens and leaves with the Dialog's motion by itself, so a page writes nothing. Focus is back on the opener at once, and the leaving dialog is inert and hidden from assistive tech while it fades. Outside the frame it goes at once, as before. The exit plays only while ConfirmDialog stays mounted and closes with `open={false}`: one the page takes off the page (`{id ? <ConfirmDialog open … /> : null}`) leaves at once.

## Keyboard and screen readers

- A modal dialog named by its question and described by the consequence.
- Tab and Shift+Tab stay inside, also while busy. Escape cancels, and it is handled before the page sees it, so a side panel behind the dialog stays open. Closing returns focus to the control that opened it.
- Cmd+K or Ctrl+K, which moves focus to the top bar's search box, cannot take focus out of the dialog: it comes back to the control that had it, so a typed reason goes on in the dialog (#5309).
- Clicking the dimmed page does nothing: the dialog stays open and focus stays where it was, so a typed reason is never lost by a stray click and Tab cannot reach the page behind.

## Do / Don't

- Do name the result on the button, with the object: "Switch off Shopee TH".
- Do say the consequence once, in the body.
- Don't ask with the browser's own `confirm()`: it has none of these rules, and `apps/admin/src/lib/redesignPortalsGate.test.ts` fails on it under `src/redesign` (#5457).
- Don't add a close icon; Cancel and Escape close it.
- Don't reword the server's refusal.
- Don't use this dialog to gate a money step; use the inline tick.
- Don't open it, or a Toast, from inside the legacy `Modal` (`components/ui/modal`, a native `<dialog>`; no redesign page uses it since #5457). `showModal()` makes everything outside that dialog inert and draws it on top, so a dialog drawn at the body would sit under it and ignore clicks.

## Source

- `apps/admin/src/redesign/ui/ConfirmDialog.tsx` and its test. It is drawn in the kit Dialog (`Dialog/README.md`), which holds the portal, the scrim and the focus and key rules.
- The modal look follows `apps/admin/src/redesign/ui/ProofPhoto.tsx` (scrim and dialog) and Brands' dialog in `apps/admin/src/redesign/brands/parts.tsx` (520px).
