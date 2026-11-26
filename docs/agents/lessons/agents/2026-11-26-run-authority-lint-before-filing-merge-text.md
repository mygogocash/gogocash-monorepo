# Run authority-lint before filing merge text

- Lesson: Do not write that a merge needs the founder's yes. A merge needs a clean binding review and green CI. Run `bin/authority-lint` on every issue body, pull-request body, merge note and brief before filing or launching it.
- Why: #7020 and #7011 said a merge needed the founder's yes. `bin/authority-lint` fails on those stale phrases.
- Source: #7020, #7011 (`notes/lessons-inbox.md`)
