# Run a recorded step alone through an env filter when the runner takes no jest option

- Lesson: `npm run test:mongo` takes spec paths only and passes no jest option, so `-t` cannot pick one step of a recorded suite. Read a step list from an environment variable in the spec (`SUPPORT_P9B_STEPS`), declare the chosen steps with `it.each` and the rest with `it.skip.each`, and run one process per step. `recordedServiceCalls().unreplayed()` excuses a recording whose owning test is skipped, so the folder check still passes on the narrowed run and stays strict on a full one.
- Why: #6468 Part 9b had to show that each step stands alone (pre-push checklist item 15) while the brief allowed MongoDB only through `test:mongo`; the runner refuses `-t` before it starts.
- Source: #6468 Part 9b (PR A, `apps/api/src/support-inbox/support-inbox-p9b.recorded.mongo.spec.ts`)
