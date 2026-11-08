# KeyShownOnce

A new key shown one time, with Copy, a warning, and an "I copied the key" tick before Done.

## When to use

- Right after the server makes a key: a partner app's test or live key (page 75).

Not for:

- A key that already exists. Show it masked, as page 75's key list does.
- Any value the admin may need to read again.

## What you provide

- `title` ("New test key for MiniPay") and `description` (one line: "Test key · made 28/10/2026 · 14:05").
- `secret`: the key as the server sent it, read once when the dialog mounts.
- `onDone`: called once, after the tick and Done (or Escape after the tick). Drop your own copy of the key there.
- Mount one per new key, in `KitPresence` (`redesign/ui/MotionRoot.tsx`) so Done plays the Dialog's exit in the frame: `<KitPresence>{newKey ? <KeyShownOnce key={newKey.id} ... /> : null}</KitPresence>`. A page that keeps it mounted gets the exit too.

## Anatomy and sizes

- A modal dialog over the dimmed page (`ink` at 55%), 520px wide, `radius-2xl`, `shadow-dialog`.
- Head: the title (`card-title`, bold) and the description (`body`, `ink-muted`) over a `line` hairline.
- Body: the key in a `subtle` box (`id-body` mono, wraps anywhere) with the boxed 32px Copy; the amber rule notice; the tick.
- Foot: Done, the 36px primary button, off until the tick.
- It is placed on the page body, so the page's transition wrapper cannot pin it.
- It is never taller than the window: it scrolls inside itself, so Done stays reachable at 200% zoom.

## States

- Open with Done off; ticked with Done on; copied (Copy shows its tick and says "Copied"); closed (the key is gone from the component and from the page). In the frame (#5709 M2), focus is back on the opener at once; the leaving dialog still draws the key as it fades, inert and hidden from assistive tech, and the key leaves the page when the fade ends.

## Keyboard and screen readers

- A dialog named by its title and described by the warning. Focus moves to Copy on open, Tab wraps inside (from the dialog itself it enters at Copy), and focus returns to the opener on close. While the key is made, keep the opener focusable: mark it `aria-disabled` and ignore presses until the reply lands, rather than `disabled`. A disabled button cannot take focus back, and `aria-disabled` alone does not stop a click, so a second press would make a second key that is never shown.
- Escape is caught before a side panel under the dialog sees it, so the panel stays open. Before the tick, Escape moves focus to the tick (closing would throw the key away); after the tick, Escape is Done.
- A press on the dimmed page does nothing and keeps focus inside, so Tab cannot reach the page behind. The same rules as ConfirmDialog.
- A focus move behind the dialog (Cmd+K or Ctrl+K to the top bar's search box) comes back to the control that had it (#5309).
- It never closes by itself.

## Do / Don't

- Do drop the key from your own state in `onDone`.
- Do keep the key out of logs, toasts, Platform activity and the URL.
- Don't add a close button or close it on a click outside: the tick is the way out.
- Don't expect it on the server: it renders nothing there, by design.

## Source

- `apps/admin/src/redesign/ui/KeyShownOnce.tsx` and its test.
- Page 75 (#4267), board 1C: "a new key shown once with Copy and an 'I copied it' tick before Done".
- It is drawn in the kit Dialog (`Dialog/README.md`), which holds the portal, its client-only guard and the focus and key rules; KeyShownOnce keeps its own Escape rule.
