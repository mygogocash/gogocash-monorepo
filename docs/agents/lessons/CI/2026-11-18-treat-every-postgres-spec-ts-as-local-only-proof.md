# Treat every *.postgres.spec.ts as local-only proof

- Lesson: Treat every *.postgres.spec.ts as local-only proof: api · tests skips them (no PG18_BIN on the Linux runner), and no workflow runs test:pg.
- Why: #6690's money-path proof, like #6621's and #6629's, ran only on the Mac Studio.
- Source: #6690 ([6690-fd6bbfc])
