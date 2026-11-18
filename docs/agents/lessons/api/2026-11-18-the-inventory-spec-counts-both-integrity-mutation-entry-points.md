# The inventory spec counts both integrity mutation entry points

- Lesson: When a policy service moves from `withIntegrityMutation` (the session bridge) to `withIntegrityMutationWithTx`, its call sites leave the first `via` in `tx-sites` and join the second. `transaction-inventory.spec.ts` counts the callers of both towards its floor of 30, so later Parts that move more callers keep the floor without editing it.
- Why: #6462 Part 5 moved seven callers. The spec counted only the bridge, fell from 33 to 26 and failed `src/audit`, though the scan still found every caller through another object.
- Source: #6462 Part 5
