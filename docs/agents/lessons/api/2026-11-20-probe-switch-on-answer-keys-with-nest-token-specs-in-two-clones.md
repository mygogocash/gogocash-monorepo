# Probe switch-gated answer shapes with Nest-token specs in main and head clones

- Lesson: To verify a declared answer-shape difference behind a switch, run one Nest-token probe spec in two disposable clones (`main`'s service and head) and print the answer's keys with the switch off and on.
- Why: Recordings stub `stampResult` as identity and hide switch-on shapes; on #6827, the probe showed matching keys off and `$__,$isNew,_doc,deeplink` on `main` vs 12 row fields on head with the switch on.
- Source: #6827 (6827-1878a89)
