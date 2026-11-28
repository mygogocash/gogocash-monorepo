# Log full sorted command and statement key sets as multisets in wire-options probes

- Lesson: In a wire-options probe, log every command's full sorted top-level key set and each statement's keys rather than a fixed option allowlist, then compare head and `main` as multisets.
- Why: In #6879, logging full key sets across 1,908 commands per side proved identical driver keys (`upsert`, `arrayFilters`) and 0 unexpected options while catching a planted `.maxTimeMS()` on 9 commands.
- Source: #6879 (6879-fa26aad.md), 23 Nov 2026
