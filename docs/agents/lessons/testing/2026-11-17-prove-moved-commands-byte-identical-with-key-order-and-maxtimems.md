# Prove moved commands byte-identical with sent key order and maxTimeMS

- Lesson: Prove a data-access move emits identical commands by re-recording from scratch on `main` and on the PR head (`diff -r`), plus running a full-command probe across the merge-base old service and head adapter that dumps every driver command and reply in sent key order with `maxTimeMS`, compared via `cmp`.
- Why: The `recorded-service-call` replay ignores key order and drops `maxTimeMS`, so "replayed green" did not prove `#6650`'s claim; `#6663` verified 75 commands and 43 steps byte-identical this way.
- Source: #6650, #6663
