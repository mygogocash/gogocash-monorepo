# Observe intermediate side effects when an update guard repeats the find predicate

- Lesson: When an update guard repeats a `find` predicate, any decoy slipping past the `find` is still blocked by the update and leaves the response unchanged; observe the side effect running between them (such as an outbox write) or the `find` predicate remains command-log-only.
- Why: In #6902, mutants A2 to A11 on the `find` predicate remained command-log-only because the update guard masked them.
- Source: #6902 (6902-eba595d.md), 23 Nov 2026
