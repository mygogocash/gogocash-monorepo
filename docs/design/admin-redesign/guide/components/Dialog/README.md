# Dialog

The kit's modal shell: a dialog over a dimmed page with a title, an optional subtitle and close icon, the body, and the footer's buttons. ConfirmDialog, KeyShownOnce and every page pop-up are drawn in it: a page puts its own form inside it instead of writing the shell again, and asks its questions in ConfirmDialog, never with the browser's own `confirm()`, `alert()` or `prompt()`. ProofPhoto's photo viewer is drawn in it too (#5467).

## When to use

- A page form that needs the admin's full attention before anything else on the page: edit a tier, edit the terms of a category, a plan.
- A step with its own body that ConfirmDialog cannot hold: content side by side, several fields, a second step.

Not for:

- A yes or no question before a step. Use ConfirmDialog.
- A new key shown once. Use KeyShownOnce.
- One record beside its list. Use DetailPanel, which keeps the list usable.
- A step that moves money. Its inline tick box unlocks the button on the page (`page-patterns.md`, "Ticks that confirm an action").

## What you provide

- `title`: the dialog's name in sentence case, "Edit tier: GoGoPass Plus". It is the `h2` and names the dialog.
- `subtitle`: one line under the title. It describes the dialog, unless `describedBy` names another part.
- `describedBy`: the id of the part that says what the dialog is about, when that is not the subtitle (ConfirmDialog's consequence, KeyShownOnce's warning).
- `width`: 520 (the default), 560, 600, 640 or 760.
- `placement`: `"center"` (the default) or `"sheet"`, the frame's section sheet (#5707). A sheet is a bottom sheet the window's width below 768px, at most 85% of the window tall, with the home bar's safe area under it; from 768px it is a 320px side sheet the window's height at the start edge. Only its body scrolls, so the title and the close icon stay in view however long the list (#5707 review round 2 L1). Its close icon is a 44px touch target, a press that starts and ends on its scrim closes it (never while busy; a drag from inside that is let go on the scrim does not), and `width` does not apply. Only the frame's dock and tablet rail use it. `"palette"` is the frame's command palette (#5796): below 640px the whole window, with the notch's and the home bar's safe areas inside it and a 44px close icon; from 640px a centred box 12% down the window, at most 560px tall, up to its `width`. Its body takes what the head leaves, so a list inside scrolls under a head that stays put, and a press that starts and ends on its scrim closes it, as for a sheet. Only CommandPalette uses it.
- `closeLabel`: draws a close icon in the head with this name and tooltip, "Close". Leave it out when a footer button closes the dialog.
- `busy`: an action is running. Escape and the close icon do nothing, and focus rests on the dialog; Tab keeps it there, even past a control you leave on (a copy button). Turn your own controls off too.
- `onClose`: Escape and the close icon, never while busy. Close the dialog by unmounting it.
- `returnFocus`: where focus goes on close when the opener has left the page or is off, for example the page's heading, or a button that turns off while the dialog's data loads (Commission's Get best rate).
- `closeFocus`: asked on close, before the opener. A part it names that is on the page and takes focus gets focus instead of the opener; with null, the opener and `returnFocus` as usual. The frame's sheet names the page (`main`) when a link in it was followed, since the page changes under it (#5707).
- `initialFocus`: the part that takes focus on open when it is not the body's first control (Terms' text box, under its language switch). With none, or one that cannot take focus, the first control does.
- `children`: the body. `footer`: the buttons.
- Mount it while it is open: `{open ? <Dialog ... /> : null}`. Everything inside starts fresh on each opening. For the exit motion too, put that line in `KitPresence` (`redesign/ui/MotionRoot.tsx`) and key the dialog per opening (a counter), so one opened while the last still leaves starts fresh. Without the kit's motion, `KitPresence` lets it go at once, as before. ConfirmDialog, KeyShownOnce and the ProofPhoto viewer already do this themselves. A `KitPresence` inside a part that is leaving (a dialog left open in a closing side panel) lets its own part go at the same moment.

## Anatomy and sizes

- Scrim: `scrim` at 55% over the whole window, the dialog centred, 16px from the edges. `scrim` is ink's value in light and black in dark, so the dim stays dark in dark mode instead of a light wash (#5705). The frame's section sheet dims with it at the same 55% (#5707); the phone menu drawer it replaced dimmed at 40%. It is drawn at the body through a portal, so a transformed page column (`PageTransition`) cannot pull it down. The server draws nothing.
- Dialog: up to its width and no taller than the window less 32px; `surface`, `radius-2xl`, `shadow-dialog`. It scrolls inside itself, so the title and the buttons stay reachable at 200% zoom.
- Head: padding 16px 24px over a `line` hairline; the title in `card-title` bold, the subtitle 4px under it in `body` `ink-muted`; the 36px close icon on the right.
- Body: padding 16px 24px, its parts 12px apart.
- Foot: padding 16px 24px under a `line` hairline, the buttons right aligned 8px apart, 36px.

## States

- Open: focus on the part `initialFocus` names, else the body's first control, else the footer's first, else the dialog itself. The close icon is never the first stop.
- Motion (#5709 M2; see the Motion card): in the frame, the scrim fades in and the dialog grows from 98% to 100% on the kit spring; a sheet rises on a phone and slides in from its start edge from 768px. Focus moves on the first frame. Reduced motion: only the scrim fades. Inside `KitPresence` it also leaves with motion, and the moment it is let go it hands focus back, stops hearing Tab and Escape, and turns inert and hidden from assistive tech, so an answer on the page never waits for it.
- Busy: the controls are off and focus rests on the dialog. Tab and Shift+Tab keep it there, so nothing in it can be pressed by keyboard until the action ends.
- Closed: focus on the part `closeFocus` names, if any, else back on the opener, or on `returnFocus` when the opener has gone or is off, or when nothing had focus as the dialog opened (one shown when a reply lands). The opener is read as the dialog first draws, so a field inside that takes focus as it mounts does not replace it. A dialog drawn anew while it is open (a new `key`, as Markets does when a read changes the question) keeps the opener of the one it replaces.

## Keyboard and screen readers

- A modal dialog named by its title and described by its subtitle or `describedBy`.
- Tab and Shift+Tab wrap inside onto every stop the browser keeps: form controls and links, the summary that opens a `<details>`, an editing host (`contenteditable`), an iframe, an audio or video player with controls, and any part with a tabindex, such as SideBySideCompare's box while it scrolls. They skip what the browser skips: controls that are off (their own `disabled`, or inside a `<fieldset disabled>` but not in its legend), hidden (`hidden`, `display: none`, `visibility: hidden`), inside an inert part, or out of the tab order. A radio group is one stop, its ticked radio when it has one. From the dialog itself, Tab enters at the first control and Shift+Tab at the last. If focus has dropped to the page body, Tab brings it back in; with every control off, it brings it to the dialog.
- Escape closes the dialog before the page sees it, so a side panel behind stays open. While busy it does nothing.
- An open part inside the dialog that closes on Escape takes that Escape first: ReportProblem's panel, a CountryPicker's list, a RangeToggle's custom range. It carries `data-owns-escape` while open (`ownsEscape.ts`), the dialog gives way to a key pressed inside it, and the next Escape closes the dialog, so an edit dialog's draft is not lost to an Escape meant for the panel. A new part like that sets the same attribute while open and handles Escape itself.
- A focus move behind the dialog comes back to the control that had it, so typing goes on in the dialog: a script, or any shortcut that focuses a part of the page (#5309). Cmd+K and Ctrl+K open no command palette over an open dialog (#5796).
- A dialog opened over another is the top one. Only the top one keeps focus and hears Tab and Escape; the one under it takes over again when the top one closes.
- A press on the dimmed page does nothing and keeps focus where it was.

## Do / Don't

- Do turn the controls off while busy, and keep the server's refusal in the body as a `<p role="alert">`.
- Do give `returnFocus` when the opener can leave the page or turn off while the dialog is open.
- Don't write a portal, a Tab trap or an Escape listener in page code. Use this shell.
- Don't use `autoFocus` inside it to choose the first stop: the dialog moves focus to the body's first control itself. Name another part with `initialFocus`.
- Don't close the dialog on a press outside it.
- Don't put a money step behind a dialog; use the inline tick.
- Don't open it, or a Toast, from inside the legacy `Modal` (`components/ui/modal`, a native `<dialog>`). `showModal()` makes everything outside that dialog inert and draws it on top, so a dialog drawn at the body would sit under it.

## Source

- `apps/admin/src/redesign/ui/Dialog.tsx` and its test (#5210).
- Drawn in it: ConfirmDialog and KeyShownOnce, and the page pop-ups `commission/BestRateDialog.tsx`, `terms/TermsDialog.tsx`, `membership/TierDialog.tsx` and `DeleteBlockedDialog.tsx`, `subscription/PlanDialog.tsx`, `bulk-attach/LiveAddressDialog.tsx`, `contested/WhoOwnsItDialog.tsx`, and the referral receipt on `member/MemberReferralsPage.tsx` (#5457).
- Only the kit draws at the body: `apps/admin/src/lib/redesignPortalsGate.test.ts` fails when a file under `src/redesign` other than Dialog, DetailPanelDock and Toast does. Markets' waiting line is the one page part listed, with its reason: it is no dialog, and Toast holds no action.
- No pop-up round the kit (#5457). The same test reads each file's syntax tree, so a comment or a string never counts, and fails when:
  - a file under `src/redesign`, or any file a redesign page imports from the rest of `src`, draws a native `<dialog>` (the element, `createElement("dialog")` or `showModal()`) or imports the legacy `Modal` (a static or dynamic import, a re-export, or a mock of it). The createPortal check cannot see these.
  - a page or kit file under `src/redesign` calls the browser's `confirm()`, `alert()` or `prompt()`, bare or through `window`, `globalThis` or `self`. A function the file declares under one of those names is its own. The member Benefits page's Cancel moved off `window.confirm` onto ConfirmDialog in #5457.
  - a page or kit file under `src/redesign` writes `aria-modal` and is not in its list. The list holds this shell only: the frame's old menu drawer, which wrote its own, is gone, and the section sheets that replaced it are drawn in this shell (#5707).
