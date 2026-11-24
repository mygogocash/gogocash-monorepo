# Move a refusal guard inside the read callback to prove no-store-read assertions

- Lesson: To prove a "no store read before refusal" assertion, place the "moved after read" mutant inside the read callback (after the store call and before any media or write) and verify in Jest JSON that kills land on the `store.calls` assertion line.
- Why: In #6872, moving the guard after the write was already killed by media and audit assertions, leaving the read assertion unproven.
- Source: #6872 (6872-31ee306.md), 23 Nov 2026
