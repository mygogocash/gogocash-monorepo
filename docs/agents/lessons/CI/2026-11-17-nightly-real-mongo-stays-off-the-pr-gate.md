# Nightly real-Mongo specs stay off the PR gate

- Lesson: A workflow that runs `npm run test:mongo -w gogocash-api` with no path arguments belongs on `schedule` and `workflow_dispatch` only. Do not add a pull request or push trigger, and do not call that script from `ci.yml`. Size `timeout-minutes` from one full local run of that command, with headroom for a cold mongod download, because the runner forces `maxWorkers=2` and the api-test job never runs these specs.
- Why: CI and pre-push stayed green while recorded real-Mongo tests were failing on main. Putting the suite on the PR gate would slow every pull request; leaving it unscheduled left those failures unseen.
- Source: #6694
