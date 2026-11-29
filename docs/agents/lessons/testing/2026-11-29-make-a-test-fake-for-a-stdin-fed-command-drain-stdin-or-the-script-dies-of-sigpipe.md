# Make a test fake for a stdin-fed command drain stdin, or the script dies of SIGPIPE

- Lesson: A test fake for a command that real code feeds on stdin (`curl --data-binary @-`) must drain stdin: under `set -Eeuo pipefail` a writer that loses the race to a fake that exits first is killed by SIGPIPE and the script exits 141 instead of its own refusal code. Prove the cause with a mutant that delays only the writer, which gives the same `Expected: 64 / Received: 141`.
- Why: On the #7143 re-check at 0e977575e1 (28 Nov), `policy-category-integrity-qa.spec.ts:355` failed with `Expected: 64 / Received: 141`; the delayed-writer mutant reproduced it.
- Source: #7143 (`notes/reviews/7143-0e97757.md`)
