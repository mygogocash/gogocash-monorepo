# Jest turns import() into require, so prove a loader in the built image

- Lesson: When built code loads a CommonJS file that swc compiled, load it with `require()`, not `import()`, and prove the load by running the built `dist` or image, because no Jest spec can tell the two apart.
- Why: `.swcrc` sets `ignoreDynamic`, so `dist` keeps a native `import()`, and Node's import of swc's CommonJS output cannot see its named exports (`PrismaClient` was undefined, `default.PrismaClient` a function), while Jest rewrites `import()` to `require` and passed the real Postgres boot spec and every other spec with the `import()` mutant in place.
- Source: #6408 (PR B)
