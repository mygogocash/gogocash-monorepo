# A three-second typecheck can be incremental

- Lesson: `npm run typecheck -w gogocash-api` can finish in 3 seconds because tsc is incremental and reuses the gitignored `apps/api/tsconfig.tsbuildinfo`.
- Why: For a real answer run `npx tsc --noEmit --incremental false --listFiles`, count `error TS` lines, and confirm the new spec is among the listed files (a proved run listed 7552).
- Source: #2867
