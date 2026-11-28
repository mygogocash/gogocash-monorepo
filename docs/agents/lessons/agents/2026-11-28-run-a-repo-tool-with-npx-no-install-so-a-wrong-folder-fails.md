# Run a repo tool with npx --no-install, so a wrong folder fails instead of fetching a package

- Lesson: Call a repo binary as `npx --no-install <tool>` (or through `node_modules/.bin`), and check the folder in the same command (`test -f apps/api/tsconfig.json && ...`). A plain `npx tsc` in a folder without the project's `node_modules` downloads and runs whatever the npm registry holds under that name.
- Why: On 28 Nov 2026 a `cd` to the Orca workspaces folder, one level above the worktree, made `npx tsc` install and run `tsc@2.0.4` from the registry. That package is a deprecated placeholder that prints a notice and exits 1, so nothing changed, but another name could have run anyone's code. With `--no-install` the same slip fails at once.
- Source: #7201 (#6403 Part 3, slice C)
