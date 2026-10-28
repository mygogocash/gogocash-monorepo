# ProcessingTimeSection

The withdrawal processing time on the Fee structure page: the business days a member is told a withdrawal takes to be paid. It shows as a range ("3 to 5 business days") and is edited as two whole numbers, From and To.

## When to use

- On the Fee structure page, after the Withdrawal fee section, when the API carries both processing-time keys. An API that does not carry them shows no such section.

Not for:

- The member's view. The member sees the range on the withdraw screen and in the withdraw guide.
- The change history. Its rows read from the labels in `feeModel.ts`, as plain day counts.

## What you provide

- `fee`: the loaded fee structure. The save PATCHes `fee.id`.
- `processingDays`: `{ from, to }`, the stored range. The page passes it only when the record carries both keys.
- `canEdit`: true for an admin with `fee:manage` on a worldwide account. Otherwise the section is read only.
- `editing`, `editBlockedReason`, `onEdit`, `onCancel`, `onSaved`: the same contract as the Cashback fee and Withdrawal fee sections. Only one section edits at a time.

## The API keys

- `withdraw_processing_days_min`: From, a whole number from 1 to 30.
- `withdraw_processing_days_max`: To, a whole number from 2 to 30.

A save sends both keys in one PATCH to `/admin/update-fee-rate/:id`, and nothing else. The server writes both or neither. It records each change in the fee history in business days, with the labels "Withdrawal processing time, from" and "Withdrawal processing time, to".

## The rule text

Under the two inputs, always: "From 1 to 30 days, To 2 to 30 days, From no more than To".

A save the rules refuse shows the API's words, unchanged, in the section's error line:

- "withdrawal processing days need both from and to"
- "withdrawal processing days must be whole numbers"
- "withdrawal processing days from must be between 1 and 30"
- "withdrawal processing days to must be between 2 and 30"
- "withdrawal processing days from cannot be more than to"

## Anatomy and sizes

- Section: the Fee structure section, a bordered block with the title "Withdrawal processing time", one line under it, and Edit at the top right.
- View: one value, "3 to 5 business days", in card-title bold, with the caption "Members see this range when they withdraw."
- Edit: two number fields, From and To, side by side (220px minimum each). Under them, the rule text in caption, then the error line in danger caption, then the tick row with Cancel and "Save processing time".

## States

- View: the stored range.
- Edit: both fields hold the stored range. The tick is off, and Save stays off until a value changes.
- Invalid: the error line shows the rule's words, and both fields are marked invalid. The tick and Save stay off until the values are valid, as in the other Fee sections. Both fields empty reads "withdrawal processing days need both from and to".
- Refused: the server's message shows in an amber notice, "The withdrawal processing time was not saved: ...". The section stays in edit with the typed values, and the tick unticks for a retry.
- View only: the range with no Edit button, for an admin without `fee:manage` or on a country account (the global fee setting is HQ only).
- Absent: no section at all, when the API does not carry the two keys.

## Do / Don't

- Do save both keys together. The API refuses one key on its own.
- Do keep the rule text under the inputs. It is the rule the classic Fee form enforces too.
- Don't show a default range such as 3 to 5 for an API without the keys. That would show a setting the API does not have.
- Don't reword the API's words. Show them as the server sends them.

## Source

- `apps/admin/src/redesign/fee/ProcessingTimeSection.tsx`: the section, its view, edit and save.
- `apps/admin/src/redesign/fee/feeModel.ts`: `processingDaysOf`, `processingDaysPayload`, `PROCESSING_DAYS_RULE` and the history labels.
- `apps/admin/src/components/fee/withdrawProcessingDays.ts`: the rules and the key check, shared with the classic Fee form.
- `apps/api/src/admin/fee-rate-update.ts`: the server's rules and refusal words.
