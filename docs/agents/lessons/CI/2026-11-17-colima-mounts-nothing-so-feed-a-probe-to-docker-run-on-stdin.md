# Colima mounts no host folder, so feed a probe to docker run on stdin

- Lesson: To run a throwaway script inside an image on Colima, pipe it in (`docker run -i --entrypoint node ... - < probe.cjs`); do not bind-mount a file from the scratchpad.
- Why: `colima.yaml` has `mounts: []`, so `-v <scratchpad>/probe.cjs:/probe.cjs:ro` left no file in the container and `node /probe.cjs` failed with `Cannot find module '/probe.cjs'`.
- Source: #6408 (PR B)
