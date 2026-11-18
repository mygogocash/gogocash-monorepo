# Pin port module imports, adapter @InjectModel metadata, and named-exception reads in CI-run specs

- Lesson: When a PR swaps a model for a port, update the module spec in the same PR to assert the port module import (`importsOf`), pin provider token to adapter class, service `design:paramtypes`, and `Reflect.getMetadata('self:paramtypes', Adapter)` for `@InjectModel` tokens, and add a CI-run stub test for any named-exception `select` and owner filter rather than relying on `*.recorded.mongo.spec.ts`.
- Why: Because `*.recorded.mongo.spec.ts` and real-Mongo e2e specs run only in the nightly workflow, dropping `UserDataModule` from `AdminModule` (`#6660`), swapping `@InjectModel` tokens or dropping providers (`#6773`, `#6778`), and widening projections or dropping owner filters (`#6717`) all left the PR-gate CI specs green.
- Source: #6660 ([6660-5b2f424]), #6717 ([6717-5f27377]), #6773 ([6773-15fc560-firstpass]), #6778 ([6778-88fc47b])
