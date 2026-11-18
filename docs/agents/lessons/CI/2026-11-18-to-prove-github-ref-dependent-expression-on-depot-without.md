# To prove a github.ref-dependent expression on Depot without dispatching

- Lesson: To prove a github.ref-dependent expression on Depot without dispatching, read a scheduled run with depot ci workflow show (its ref metadata is empty) and a scheduled job guarded by if: github.ref == 'refs/heads/main' (branch-hidden-code-scan.yml:28): finished, not skipped, means expressions see refs/heads/main.
- Why: The empty ref in the run metadata nearly made me call L3's "a dispatch on main replaces a stuck night" unproven (#6724 review).
- Source: #6724 ([6724-6caf8b0])
