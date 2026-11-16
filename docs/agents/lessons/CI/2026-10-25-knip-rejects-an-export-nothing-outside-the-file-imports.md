# Knip rejects an export nothing outside the file imports

- Lesson: The pre-push knip gate rejects an export that nothing outside its own file imports, even when local typecheck, lint, and Jest pass.
- Why: Specs that repeat a literal list make the constant file-local, which is what happened to `ADMIN_FORWARDER_HEADER` and the PDPA withdraw field constants. A knip failure is deterministic, not a load flake.
- Source: #4065
