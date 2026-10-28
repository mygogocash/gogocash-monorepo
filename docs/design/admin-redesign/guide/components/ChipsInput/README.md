# ChipsInput

Words as chips in one box: type a word, press Enter or a comma, and it becomes a chip with its own remove button.

## When to use

- The search words of a search rule (page 35), in Thai and English.

Not for:

- One value. Use FormField.
- A choice from a fixed list. Use a select or a segmented control.
- Member-facing text. Use BilingualFields.

## What you provide

- `label` ("Search words"), `values` (the words, in order) and `onChange` (the whole list after each add or remove).
- `hint` (default "Press Enter or type a comma after each word."), `placeholder` (shown only while the list is empty), `disabled`.

## Anatomy and sizes

- The label above; one box at least 40px high (`field` fill, `line-strong` border, `radius-md`, 6px padding) that grows with the chips; the focus ring goes round the whole box.
- Chips: 28px pills on `subtle` with a `line` border, the word in `body` `ink`, and a 24px round remove button with a 12px close icon in `ink-muted`.
- The hint and the status line under the box, in `caption` `ink-muted`.

## States

- Empty (with the placeholder), with chips, typing, a word refused because it is already there, disabled.

## Keyboard and screen readers

- Enter, a comma, or leaving the box adds the typed word. Enter never submits the form around the box, and the Enter that confirms an input method (Vietnamese Telex) adds nothing.
- Pasting "nike, adidas, puma" adds every word before the last comma; the last one stays typed. A list pasted one word per line, or a spreadsheet row (tab separated), splits the same way.
- A word already there, in any case or Unicode form, is not added again; the status line says so.
- Each remove button is named "Remove <word>". Removing a word puts focus back in the box.
- The status line is a live region from the first render; the same message twice is announced twice.

## Do / Don't

- Do let the server store the words as it does today (lower case). The box keeps them as typed.
- Don't use chips for one value.

## Source

- `apps/admin/src/redesign/ui/ChipsInput.tsx` and its test.
- Page 35 (#4222), board 1B: "the words as chips (Thai and English)"; today's keywords are comma separated and stored in lower case.
