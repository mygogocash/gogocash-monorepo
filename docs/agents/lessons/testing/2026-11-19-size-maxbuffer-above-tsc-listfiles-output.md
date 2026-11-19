# Set maxBuffer above tsc --listFiles output size in Node probes

- Lesson: Pass a `maxBuffer` larger than the expected listing to `spawnSync` or `execFileSync` when probing `tsc --listFiles` on `apps/api`.
- Why: Node default 1 MiB `maxBuffer` truncates the 1.67 MB `apps/api` listing and kills `tsc`, which looks like exit 1 with changed specs missing from the program.
- Source: #6784 (6784-3262814-r2)
