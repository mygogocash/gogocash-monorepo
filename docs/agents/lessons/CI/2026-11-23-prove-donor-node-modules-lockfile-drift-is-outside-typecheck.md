# Prove donor node_modules lockfile drift sits outside the typecheck program

- Lesson: When a donor `node_modules` carries lockfile drift relative to head, run `tsc --noEmit --listFilesOnly` and grep the listed program paths for the drifted packages to prove the drift is outside the typecheck.
- Why: In the #6869 re-check, grepping the 8,693-file program proved 0 files came from the drifted `effect`, `kysely`, or `@prisma/config` packages.
- Source: #6869 (6869-89beefb-r2.md), 23 Nov 2026
