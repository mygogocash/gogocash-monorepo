# Toast

A short "it worked" message, top right, announced to screen readers. It closes on its own after 6 seconds or with its close button.

## When to use

- After a save or an export: "Saved", "Export done", "Shopee TH - CPS saved".

Not for:

- An error or a refusal of the page's own action. Show it where the admin acted, with ErrorLine.
- A background event, or a failure of one: ToastStack.
- Something the admin must read later. Use a green Notice confirmation.

## What you provide

- `message`: `{ title, text?, action? }` or null. `title` is past tense; `text` is one line on what, by whom and when ("Top brands · admin.ad (you) · 28/10/2026 · 09:30"). A new object starts the 6 seconds again and is announced again, even when its text is identical.
- `action`: `{ label, onAction }`, only for the step that reverses what the message reports: "Undo" ("mali.t is now Viewer · Undo", Admin users, #5705). Pressing it closes the message, then calls `onAction`, so a message `onAction` sets itself ("Undone") is the one shown.
- `onClose`: called after 6 seconds or on Close message; the page sets `message` to null.

## Anatomy and sizes

- Fixed top right: 80px from the top (under the frame's top bar), 24px from the right, above the page. It is drawn at the body through a portal, so a transformed page column does not move it.
- Box: 420px wide (at most the window less 32px), `surface`, 1px `line`, `radius-xl`, `shadow-dialog`, padding 14px 10px 14px 16px, gap 12px.
- A 20px tick circle in `accent`, the title in `body` bold, the line in `caption` `ink-faint`, and a 28px close button named "Close message".
- With an action: a text button before Close message, `body` medium in `accent`, underlined, as the Create brand board's toast draws it (`Fee.dc.html`, board 4C).

## States

- Shown: for 6 seconds. It pauses while the pointer or focus is inside it, and resumes with the time left when they leave. A parent re-render does not restart the time.
- Closed: nothing on screen; the live region stays in the page, empty.

## Keyboard and screen readers

- A polite `status` region that is always in the page, so each new message is read out, including an identical one.
- It never takes focus itself, and it opens from no control, so Escape does nothing. If focus enters it (Close message), the timer waits until focus leaves. A new message replaces only the text, so focus on Close message stays put. Close message with focus on it moves focus to the page's main panel, never the body (#5710 round 3).
- An action's `onAction` should move focus to what it changed (Admin users: the row's More), since the message closes under it; otherwise focus goes to the page's main panel.

## Do / Don't

- Do write what was saved and who saved it.
- Don't use this toast for an error; a background failure goes in ToastStack.
- Don't stack these toasts; a new message replaces the old one. ToastStack is the stack, at most 3.

## Source

- `apps/admin/src/redesign/ui/Toast.tsx` and its test.
- `docs/design/admin-redesign/canvas/project/BrandsStates.dc.html` line 919 (the toast) and line 1401 (6 seconds). That board draws it bottom right; ticket #4351 moves it top right.
