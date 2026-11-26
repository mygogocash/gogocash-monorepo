# Diff and reuse a builder scratchpad Step-4 probe instead of rebuilding it

- Lesson: Check whether the builder's temporary Step-4 probe remains in their session scratchpad, diff its copy of `main`'s service against `main`, and re-run it with your own operations appended.
- Why: Reusing the builder's probe on #6935 ran 49 main-against-head operations in 3 seconds at a fraction of the cost of rebuilding from scratch.
- Source: #6935 (6935-7e5dc43.md), 23 Nov 2026
