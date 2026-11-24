# Clear apps/api/tsconfig.tsbuildinfo before quoting a typecheck and check CI

- Lesson: An API typecheck finishing in about 1 second is reading a cached `apps/api/tsconfig.tsbuildinfo` (`"incremental": true`), and the pre-push gate's `npm exec -- tsc -p apps/api/tsconfig.json --noEmit` reads the same file. Delete `apps/api/tsconfig.tsbuildinfo` or pass `--incremental false`, quote the cold duration, and check CI's `api · typecheck` on the head.
- Why: On #6869 (`a527fe97b1`), a stale `tsbuildinfo` made incremental `tsc` and the pre-push gate pass in 1.0 s while a cold run (6.0 s) and CI's `api · typecheck` failed with `TS2352`.
- Source: #6869, #6402 (6869-a527fe9.md; coordinator inbox), 21 Nov 2026
