# Compare sha256 call logs from an inline swc-runtime Nest probe for move parity

- Lesson: For call-for-call parity across a move without writing scratch files, run one inline Nest probe from `apps/api` (`node -r ./scripts/register-swc-runtime.cjs -` via quoted heredoc) at the head and with moved files swapped in place to the merge base, and compare a sha256 of the whole call log (filters, projections, updates, options, sessions).
- Why: Comparing the hashed call log on `#6929`'s re-check matched `d91bd549d274e26b` and `dcb00f46ae140d5d` across both versions with zero untracked files.
- Source: #6929 (`notes/reviews/6929-e41f6ea.md`)
