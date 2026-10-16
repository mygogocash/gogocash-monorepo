## What

`ClaimAttachConversionDto` uses the real incident #3103 values as its Swagger examples: the conversion ID, the member's user ID and the merchant order number. The API docs page shows those example values. It is served in every environment except production.

## Why it matters

- The examples tie a real member's account ID to a real order and conversion on a page that anyone with a preview or staging API link can open.
- Copied examples spread. The admin redesign handoff had picked up the same values as "sample" data; they were replaced before commit, in the handoff PR for #3506.

## Where to look

- `apps/api/src/admin/dto/claim-attach-conversion.dto.ts`: the `example` values of `conversion_id`, `user_id` and `order_id`.
- `apps/api/src/main.ts`: `SwaggerModule.setup(...)` serves the docs on every environment except production.
- Unverified: some specs reuse the same values (`conversion-claim-attach.spec.ts`, `admin-money-operations.service.spec.ts`, `team-attribution-decision.spec.ts`). Specs can move to fixture IDs.
- Keep the real values only where the incident fix needs them: `ISSUE_3103_CLAIM_ATTACH` in `apps/api/src/involve/claim-attach-unattributed.ts` and the incident runbook.

Suggested placeholders, same shapes: conversion `990000104` (the repo's seed band starts at 990,000,000), user `665f0c0ffee0000000000001`, order `1234567890120101`.

## Pre-existing

Yes. Found on main while reviewing the admin redesign handoff; no recent PR introduced it.

## Related

- #3506: admin redesign handoff
