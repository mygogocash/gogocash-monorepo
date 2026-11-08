# Mark personal data with `data-personal`; a pattern cannot find a name

- Lesson: When a redesign part shows a member's name, phone or email, put `data-personal` on the element that holds it (MemberCell's username does). "Copy for AI" (`redesign/ui/problemReport.ts`) removes every marked value, whole and word by word, from the report, the API call log and the console log; patterns in `redactForReport` only catch shaped data (emails, phones, ids, tokens, amounts, query values).
- Why: The planted-name test showed that "Somchai Jaidee" in a console line or a lowercase route word (`/admin/lookup/somchai`) passes every pattern untouched; only the page's own marking removes it.
- Source: #5710 (E3)
