# A symlinked root node_modules points at the donor packages

- Lesson: Make the worktree's root node_modules a real directory that links every entry from the installed checkout except @gogocash, and recreate @gogocash/<pkg> as ../../packages/<pkg> (mobile as ../../apps/app). That holds only while package-lock.json matches. When main bumps a lockfile entry the helper must refuse, unless an allow-list accepts drift limited to named packages the checks never load. Never reinstall the main checkout while agents run on its node_modules. A root package.json change gates every workspace, so each apps/*/node_modules must be linked too.
- Why: On 29 Oct 2026 a symlinked root node_modules resolved @gogocash/* to the installed checkout's packages/, so the pre-push api typecheck failed on exports that exist only in the worktree. On 30 Oct, re2js and systeminformation drifted (#4667).
- Source: #6655 (this PR), coordinator's notes, 29 Oct
