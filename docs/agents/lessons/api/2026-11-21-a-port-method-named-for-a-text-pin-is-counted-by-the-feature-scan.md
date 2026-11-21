# A port method named for a text pin is counted by the feature scan

- Lesson: When a test outside `apps/api` pins a Mongoose method name in a service's source by span (`/\.countDocuments\(/` inside `deleteTier`, `/\.findByIdAndUpdate\(/` inside `updateTier`), name the port method after it, so the pinned text stays real code in the same place and order; never satisfy it with a comment. The mongo feature inventory reads any `.findByIdAndUpdate(` callee as a find-and-update use, so the service keeps a row there after the move: say so in the PR body.
- Why: On #6402 Part 21 `adminV2MembersQuest.contract-parity.test.ts` reads `membership.service.ts` and requires each name exactly once, after the RevenueCat refusal. It passes unedited with `MembershipPort.countDocuments` and `MembershipPort.findByIdAndUpdate`, and `mongo-feature-inventory.rows.jsonl` lists one find-and-update use in `MembershipService.updateTier`.
- Source: #6402 Part 21
