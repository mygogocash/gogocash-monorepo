# BilingualFields

One text in Thai and English (and Vietnamese where a board draws it), side by side, with a character counter that counts Thai and Vietnamese as a reader sees them, and locked words such as {percent} that typing cannot remove while other text stays.

## When to use

- A member-facing text the admin writes in more than one language: the referral card's lines (page 45), a quest card line (59), a category's terms (38), a campaign's title and message (50).

Not for:

- One-language admin text. Use FormField.
- Search words. Use ChipsInput.
- A long text the board shows one language at a time behind a switch (pages 38 and 50 draw one). The kit has no switch yet: ask the kit owner rather than building one in the page.

## What you provide

- `label`: the group's name ("Card line"). `hint`: one line under it (why the text exists, where members read it).
- `languages`: the boxes in the board's order, for example `[{ code: "en" }, { code: "th" }]`. `optional: true` adds "(optional)" (page 50: Thai and Vietnamese).
- `value` and `onChange`: the text per language. `onChange` gets the whole value after an accepted edit.
- `placeholders`: the locked words, for example `["{percent}", "{limit}"]`.
- `maxCharacters`: the limit per box, counted as a reader sees characters unless `countAs` says otherwise. A reader's count is not the unit of the API's `@MaxLength`, which counts each Thai mark separately: "ผู้ใช้ที่ได้รับเงินคืน" is 13 to a reader and 22 to the API.
- `countAs`: `"reader"` (the default) or `"server"`. Pass `countAs="server"` whenever `maxCharacters` is an API `@MaxLength` limit. The counter then counts as the API's validator does (`serverLength` in `redesign/ui/serverLength.ts`: UTF-16 units, less one per surrogate pair and per emoji presentation mark), so a box shown within the limit is never refused. Edit quest's card lines (160) use it. Sibling still on the reader count: Create quest's card lines (`redesign/create-quest/CreateQuestPage.tsx:302`, the same 160 limit).
- `ids`: the `id` of each box by language, for example `{ th: "card-th", en: "card-en" }`. Pass it when the page focuses the box a problem names, such as Save finding a card line too long. A language left out gets the kit's own id.
- `multiline` and `rows`: textareas for long text.
- `onProblemsChange`: true while a box is too long, misses a locked word, or is a required box left empty. Keep Save off while it is true.
- `disabled`.

## Anatomy and sizes

- The group: the label in `body` bold, the hint under it in `caption` `ink-muted`.
- The boxes: FormField boxes in a grid with 16px gaps, side by side from the `md` width and one under another below it. Each box's label is its language.
- Under each box, one caption line: the locked words as chips (12px mono in a pill with a 12px lock, `subtle` fill and `line` border; `danger-soft` fill and `danger` border when missing), then the counter "4 of 20 characters" in `ink-faint`.
- Too long: the box turns `danger` with its ring, and the counter reads "21 of 20 characters, 1 too many".
- A locked word missing: the box turns `danger`, its chip turns red, and the line reads "{percent} is missing. Type it back where it belongs."
- Under the boxes: the status line (`caption`, `ink-muted`) that explains a refused edit.

## States

- Default, too long, a locked word missing (after a paste or a drop), a refused edit ("{percent} stays in the English text. Type around it."), disabled.
- A required box left empty is reported to the page (Save off) but not drawn red.
- Text that is only spaces counts as empty. Trim each value before saving, or an optional box can save " ".

## Keyboard and screen readers

- The boxes are a group named by the label and described by the hint. Each box is named by its language and carries `lang` (th, en or vi), so a screen reader reads it in that language.
- The chips, the counter and the problem line describe their box.
- The status line is a live region from the first render. The same refusal twice is announced twice.
- Nothing on a chip can be pressed: the locked words are text.

## Do / Don't

- Do let the component count. Never count with the string's length: "สวัสดี" is 6 code units and 4 characters.
- Do keep every locked word in every language. Thai word order may move it; type around it.
- Don't add a native `maxLength`: it counts code units and stops Thai typing early.
- Don't turn Save on while `onProblemsChange` says true.

## Source

- `apps/admin/src/redesign/ui/BilingualFields.tsx` and its test.
- Page 45 (#4234): English and Thai side by side; {percent} and {limit} locked; 1C a paste that lost one. Page 38 (#4226): three languages and 50,000 characters a language (see the unit note under `maxCharacters`). Page 50 (#4239): English required, Thai and Vietnamese optional. Page 59 (#4249): a card line with a counter.
- `docs/design/admin-redesign/v2/README.md`, section 11: Thai text uses combining marks.
