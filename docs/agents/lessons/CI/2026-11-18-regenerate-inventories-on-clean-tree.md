# Regenerate the inventories on a clean tree

- Lesson: Regenerate the inventories on a clean tree: generate-api-route-inventory.ts exits DIRTY_API_TREE while apps/api has uncommitted changes (a re-record in progress), and audit:script-inventory already drifts by 3 lines on main (migrate-withdraw-method-index.ts gains a document caller), so compare with a bare origin/main before blaming a PR.
- Why: The regeneration ran during a re-record and failed, and the drift looked like the PR's.
- Source: #6771 ([6771-bff972d])
