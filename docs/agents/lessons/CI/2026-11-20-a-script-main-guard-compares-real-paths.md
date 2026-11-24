# A script's main guard compares real paths, or it exits 0 when run through a symlink

- Lesson: Guard a Node script's `main()` with `realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))`, not `path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)`, and test it by running the script through a symlink.
- Why: Node loads the main module from its real path while `process.argv[1]` keeps the link, so the plain comparison skips `main()` and exits 0 with no output. `scripts/lint-postgres-migrations.mjs` passed a refused migration that way before its first push; 13 other scripts under `scripts/` use that comparison (`lint-model-injection.mjs` and `lint-money-arithmetic.mjs` among them), and `risk-tier.mjs` compares `pathToFileURL(process.argv[1])` the same way.
- Source: #6408 (Part 4)
