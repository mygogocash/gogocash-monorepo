# Copy server words off a record, not a `{ message }` cast

- Lesson: When a page copies the server's words into the kit's own error object, read `message` off `data as Record<string, unknown>`. A cast written `as { message?: unknown }).message` is the raw-error-message guard even when the page never draws that string itself.
- Why: Member merge appended an unanswered-send note onto the refusal the kit shows. The first copy used the cast the guard searches for, and `check-redesign-guards` failed on `MemberMergePage.tsx`. The same copy through a Record read stayed clean and the kit still showed the server's words.
- Source: #5710 (Members section, 11 Nov 2026)
