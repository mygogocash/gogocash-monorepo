# A Dockerfile copy guard parses each COPY source, the exec form included

- Lesson: A test that keeps a folder out of every image parses each `COPY` and `ADD` source (the shell form and the exec form, `COPY [".", "."]`), refuses a source that is the whole context or whose top folder is a glob that matches the folder (`*`, `t*`), finds every `railway.json` with `git ls-files`, and pins the root `.dockerignore` line that keeps `node_modules` out of the context.
- Why: The image test in `scripts/dependency-hygiene.test.mjs` matched `COPY . .` with a regex and read `railway.json` only under `apps/` and `scripts/`, so `COPY * ./` (the review's mutant I1), the exec form and a root-context service elsewhere passed it.
- Source: #6845
