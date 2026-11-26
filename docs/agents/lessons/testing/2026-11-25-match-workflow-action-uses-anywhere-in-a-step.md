# Match workflow action uses on any line of a step, not only - uses:

- Lesson: In workflow contract tests counting steps that use action `X`, match `uses: X@` on any line of a step rather than anchoring on `- uses:`.
- Why: Workflow steps may start with `- name:` (`automerge.yml:61-62`), so a regex anchored on `- uses:` lets a name-first duplicate slip past an "exactly once" check.
- Source: #6997 (`notes/reviews/6997-7ddf9ae.md`)
