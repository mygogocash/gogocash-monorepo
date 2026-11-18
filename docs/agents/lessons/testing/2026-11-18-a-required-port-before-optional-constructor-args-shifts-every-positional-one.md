# A required port placed before optional constructor arguments shifts every positional one

- Lesson: Put a new required constructor port after the last required argument, and update every hand-built `new Service(...)` in the same commit. A spec that passes the optional arguments by position (`undefined`, `mintQuota as never`) now hands them to the wrong parameters, and `as never` keeps `tsc` quiet. Find them with `git grep -n "new <Service>(" -- apps`, as well as the `<Service>,` provider grep, and include specs outside the module's folder.
- Why: #6465 Part 3 added `InvolveStorageIndexPort` after `categoryIntegrity`. Of the 11 hand-built `InvolveService`s, 8 passed `opsAlerts`, `mintQuota`, `adminActivity` or `feedBaselines` by position. One of them, `affiliate/cap-currency-guard.mongo.spec.ts`, sits outside the module's folder and would have received its alert stand-in as the port.
- Source: #6465 Part 3
