# A shared save helper must not decide what a surface does with a local write error

- Lesson: Split a shared save into the server audit write and the local writes after it. Let the caller decide what a failed local write means. A helper that catches every error turns a surface's unhandled rejection into a visible message, and a sibling surface then shows a failure text it never showed before.
- Why: The web banner let a local grant write error escape with no message and no dismissal. The first shared helper caught it and returned false, so the banner started to show the save-failed text, which the reviewer flagged as a web change. A component handler that starts the save with `void` drops the promise, so a test cannot await the rejection there. Pin the sequence in a function that returns the promise instead.
- Source: #5954 round 2, the phone consent alert (9 Nov 2026); `apps/app/src/pdpa/consentChoice.ts`
