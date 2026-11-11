# An own-account money check needs the actor that carries the admin's email, on every route

- Lesson: A check that refuses an admin acting on their own member account (`assertNotOwnMemberCredit`, `assertTwoPersonApproval`) compares the email on `requireMoneyApprovalActor(req)`; `requireAdminActor(req)` carries no email, and a blank email never matches, so a route that passes it switches the check off without a sound. When you add the check to a writer, switch every route that reaches it to `requireMoneyApprovalActor` and pin each route with a test that the service receives `email` (`src/admin/rewards/self-credit-actor.spec.ts`).
- Why: In #5862 R-M1 the self-credit refusal sat in the shared writer (`commitWalletAdjustment`), but the six credit routes (wallet adjust, Extra cashback approve, Give points now, Create Reward, its list, the quest rank prize) all passed `requireAdminActor`; the writer tests passed while production would never have refused.
- Source: #5862 (R-M1)
