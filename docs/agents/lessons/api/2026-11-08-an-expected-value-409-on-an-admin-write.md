# An expected-value 409 on an admin write goes after the country gate and before the no-op

- Lesson: When a write takes the value the page read (`expectedRole`, `expected_updated_at`), compare it on the row the write's own transaction read, after the 404 and the country-scope 403, and before any "nothing changed" return or other 409. Give it its own allowlisted code, declared in the API source as `const NAME = 'CODE'` (the filter spec does not count a code imported from contracts), and treat a left-out or null value as no check.
- Why: Before the scope gate, a 409 tells an admin outside the target's countries what the stored value is; after the no-op, a stale Undo whose target already holds the asked value answers 200 instead of telling the admin it changed; a code the filter strips leaves the page unable to tell this 409 from the last-Super-Admin one.
- Source: card #5705 (follow-up to #5802 review round 2 L1)
