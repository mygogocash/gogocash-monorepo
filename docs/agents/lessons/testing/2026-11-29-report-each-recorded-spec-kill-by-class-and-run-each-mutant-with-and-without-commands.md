# Report each recorded-spec kill by class, and run each mutant with and without the command log

- Lesson: Class each recorded-spec mutant by re-recording it into an empty folder and comparing answers, rows, logs and stand-in calls apart from driver commands, with the timeline order as its own class. Run each mutant twice, with and without `effects.commands`, in a `.git`-less clone against one verified replica set (`session.mjs`, 80 jobs in 8 minutes), and list the command-log-only kills by class.
- Why: A replay-mode runner counted five command-text-only kills (O2, C1, E1, E2, E6) as killed, and splitting commands from calls hid a pure reorder (V4). A report that says "killed" for a mutant that died only on the recorded command hides answer-level gaps (Q7, L6, S6 and S11 in the builder's table for slice B).
- Source: #7201 (`notes/reviews/6403-p3-outbox-local-5a562b8.md`, `notes/reviews/6403-p3-reconciliation-local-2e89fcd.md`)
