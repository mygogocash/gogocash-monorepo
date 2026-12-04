# A moved wrapper can be pinned by the inventory spec

- Lesson: Before you remove a transaction wrapper from a service, search `apps/api/src/audit/transaction-inventory.spec.ts` for the wrapper's name and its file. That spec pins some cases on the real repository. Its test "does not take a model call for a call to a wrapper of the same name" read the admin role service's `create` wrapper. When #6402 Part 18 opened the run in the method, the controller's calls became `(session work) roles.create` rows and the test failed. Only the full unit suite (`npm test -w gogocash-api`) found it. The targeted specs, the inventory audits and the affected MongoDB replay did not. Move a pinned case onto a fixture in the spec's `call forms the layer will add` block, and pin the new real rows beside it.
- Why: The shards matched the scan byte for byte, so the drift tests passed. The pin is a separate test that names one wrapper, and a move can remove that wrapper.
- Source: #6402 Part 18 (admin/roles)
