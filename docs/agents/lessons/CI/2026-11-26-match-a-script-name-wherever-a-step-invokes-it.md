# Match a script name wherever a step invokes it

- Lesson: A sweep for builds behind package scripts must match the script name wherever it appears. `node --run <name>` and `npm run --silent <name>` both skip a pattern that only matches `npm run <name>` with the name straight after `run`.
- Why: #7034's `npm run depot:bake` pattern missed `node --run depot:bake` and `npm run --silent depot:bake`.
- Source: #7034 (`notes/reviews/7034-108f2e1.md`)
