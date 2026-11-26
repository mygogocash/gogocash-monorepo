# Document single-step recorded replays with npx jest -t and loopback URI

- Lesson: In spec headers, instruct readers to run a single recorded step with `npx jest --runTestsByPath <spec> -t '<step>$'` and the loopback URI rather than `npm run test:mongo -- -t`.
- Why: `npm run test:mongo` refuses Jest options and exits printing `refused: -t`.
- Source: #6895 (`notes/reviews/6895-e734da2.md`)
